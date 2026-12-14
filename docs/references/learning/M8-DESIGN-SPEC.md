# M8 Design Spec · Credit the Work Actually Done

> **Draft proposal (untested in Node 18 sandbox).** Verify exact table/column names and `TutorToolKit` signatures against live code before implementing.


Grounded in `src/server/study-store.ts` (currently `PRAGMA user_version=7`), `src/shared/chat.ts`, `src/server/chat.ts`, and `docs/learning.md`.

---

## 1. Shared Types & Validators (`src/shared/evidence.ts`)

Follow the pure type-guard pattern used in `src/shared/chat.ts` (`isToolArtifact`, `isVisualSpec`).

```ts
export const targetKinds = [
  'definition',
  'theorem',
  'procedure',
  'problem_family',
  'proof',
  'connection',
] as const
export type TargetKind = (typeof targetKinds)[number]

export const outcomes = ['correct', 'partial', 'missed', 'unclear'] as const
export type Outcome = (typeof outcomes)[number]

export const helpLevels = ['independent', 'assisted', 'unknown'] as const
export type HelpLevel = (typeof helpLevels)[number]

export const failureModes = [
  'recall',
  'recognition',
  'execution',
  'proof_gap',
  'variation',
  'pacing',
] as const
export type FailureMode = (typeof failureModes)[number]

export type Target = {
  id: string
  courseId?: string
  kind: TargetKind
  title: string
  action: string
  countsWhen: string
  sourceFileId?: string
  sourcePage?: number
  createdAt: number
}

export type Attempt = {
  id: string
  blockId: string
  promptAsShown: string
  intended: string[] // target IDs
  submittedAt: number
  originalRefs: string[] // e.g. turn:<id>, receipt:<room>:<deliveryId>, file:<id>
  helpRefs: string[] // hint turn IDs or assistance markers
  revisions: string[][] // revision 0 = originalRefs; revision k >= 1 = repair refs
  mode: string
  assessmentStatus: 'pending' | 'assessed' | 'disputed'
}

export type Observation = {
  id: string
  attemptId: string
  assessmentId: string // groups observations from one assessment pass
  targetId: string
  revision: number // 0 = first performance; >= 1 = repair
  sourceRef: string // validated against attempt's stored refs
  outcome: Outcome
  help: HelpLevel
  failureMode?: FailureMode
  reason: string
  createdAt: number
}

export type Assessment = {
  id: string
  attemptId: string
  turnId?: string // tutor turn that emitted it, if model-generated
  source: 'tutor' | 'user_override'
  effective: boolean // exactly one effective assessment per attempt
  supersedesId?: string
  note?: string
  createdAt: number
}
```

### Type-Guard Rules
- `id`: `/^[\w:-]+$/`, length `1..128`.
- `reason`: non-empty string, `<= 500` chars, no `\0`, well-formed.
- `failureMode`: optional; if present must be in `failureModes`. Should normally accompany `missed` | `partial` | `assisted` (or `pacing` even on `correct`).
- `revision`: safe integer `>= 0`.

---

## 2. SQLite Migration (`PRAGMA user_version=8` in `src/server/study-store.ts`)

Extend the existing `atomic()` versioned migration block (currently checking `version === 1..7`) to add `if (version < 8)` and update the fresh-DB initialization block to `PRAGMA user_version=8`. Use `STRICT` tables with foreign keys enabled:

```sql
CREATE TABLE IF NOT EXISTS targets (
  id TEXT PRIMARY KEY,
  courseId TEXT REFERENCES courses(id),
  kind TEXT NOT NULL CHECK(kind IN ('definition','theorem','procedure','problem_family','proof','connection')),
  title TEXT NOT NULL,
  action TEXT NOT NULL,
  countsWhen TEXT NOT NULL,
  sourceFileId TEXT REFERENCES files(id),
  sourcePage INTEGER,
  createdAt INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS targets_course ON targets(courseId, kind);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  blockId TEXT NOT NULL REFERENCES blocks(id),
  promptAsShown TEXT NOT NULL,
  intended TEXT NOT NULL,       -- JSON array of target IDs
  submittedAt INTEGER NOT NULL,
  originalRefs TEXT NOT NULL,   -- JSON array of verified ref strings
  helpRefs TEXT NOT NULL,       -- JSON array of verified hint/help ref strings
  revisions TEXT NOT NULL,      -- JSON array of string[] (index 0 = original)
  mode TEXT NOT NULL,
  assessmentStatus TEXT NOT NULL DEFAULT 'pending'
    CHECK(assessmentStatus IN ('pending','assessed','disputed'))
) STRICT;
CREATE INDEX IF NOT EXISTS attempts_block ON attempts(blockId, submittedAt);

CREATE TABLE IF NOT EXISTS assessments (
  id TEXT PRIMARY KEY,
  attemptId TEXT NOT NULL REFERENCES attempts(id),
  turnId TEXT REFERENCES turns(id),
  source TEXT NOT NULL CHECK(source IN ('tutor','user_override')),
  effective INTEGER NOT NULL CHECK(effective IN (0, 1)),
  supersedesId TEXT REFERENCES assessments(id),
  note TEXT,
  createdAt INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_effective_assessment
  ON assessments(attemptId) WHERE effective = 1;
CREATE UNIQUE INDEX IF NOT EXISTS assessment_turn_idempotent
  ON assessments(attemptId, turnId) WHERE turnId IS NOT NULL;

CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY,
  attemptId TEXT NOT NULL REFERENCES attempts(id),
  assessmentId TEXT NOT NULL REFERENCES assessments(id),
  targetId TEXT NOT NULL REFERENCES targets(id),
  revision INTEGER NOT NULL CHECK(revision >= 0),
  sourceRef TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('correct','partial','missed','unclear')),
  help TEXT NOT NULL CHECK(help IN ('independent','assisted','unknown')),
  failureMode TEXT CHECK(failureMode IS NULL OR failureMode IN (
    'recall','recognition','execution','proof_gap','variation','pacing'
  )),
  reason TEXT NOT NULL,
  createdAt INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS obs_attempt ON observations(attemptId, assessmentId);
CREATE INDEX IF NOT EXISTS obs_target ON observations(targetId, createdAt);
```

### Why These Constraints Matter
- `one_effective_assessment`: Guarantees **at most one effective assessment per attempt** at the database level. Replacing or disputing an assessment marks the prior row `effective=0` and inserts a new `effective=1` row with `supersedesId`—never rewriting or deleting originals.
- `assessment_turn_idempotent`: Guarantees **retries never double credit** for the same `(attemptId, turnId)`.

---

## 3. Server-Side Validation Invariants (`src/server/evidence.ts`)

Every observation emitted by the tutor tool (or user override) MUST pass server-side checks before committing inside `atomic()`:

1. **Scoped target IDs only:** Every `targetId` must already exist in `targets` (and when a block is scoped to a course, belong to that course or be explicitly linked). Reject invented target IDs—do not silently auto-create targets from grading output.
2. **Valid `sourceRef` only:** Every `sourceRef` must match an actual stored reference on that `attempt` (e.g., a `turn:<id>` belonging to `attempt.blockId` or a `file:<id>` / `receipt:<room>:<deliveryId>` attached to that attempt). Reject invented filenames or cross-block refs.
3. **Chronology & help-level enforcement (critical):**
   - Inspect `attempt.helpRefs` and `turns` on `attempt.blockId` with `intent = 'hint'` (and `blocks.assistanceUsed`).
   - **Never infer `independent` when help data is missing or unreadable:** if a target's `sourceRef` occurred *after* a hint that covered that step—or if `help` is omitted—downgrade/clamp or reject rather than accepting `independent`.
   - **Step-level scoping:** A hint given *after* turn `k` (e.g., sign hint during factoring at turn 2) must **not** force an earlier independent step (e.g., cofactor expansion at turn 1) to be marked `assisted`. Compare `sourceRef` turn ordinal against `helpRefs` turn ordinals. Record affected targets when known. Store a durable ordered assistance marker at Scratch help time, never its private content. The legacy block flag alone cannot determine scope or chronology. Missing scope means unknown for potentially affected later steps, never retroactive demotion of known earlier work.
4. **No credit from Scratch / demo / stopped turns:** `record_observations` is **never** registered on `/api/scratch`, `/api/demo`, or private side work. Stop, disconnect and failed completion discard any staged grade.
5. **Save work before evaluation:** `Attempt` (revision 0) is committed to SQLite *before* dispatching the Pi model request. If the model call fails or is stopped, the attempt stays `assessmentStatus = 'pending'` for retry.
6. **First performance vs. repairs:** Keep `revision = 0` distinct from `revision >= 1`. Downstream M9 (`reviews.ts`) will fold only `effective = 1` assessments and `revision = 0` observations.

---

## 4. Pi Tool Contract (`record_observations`)

Register `record_observations` alongside `visualize` / `search_files` / `read_pages` on normal turns only (`src/server/runtime.ts`), passing the active block's scoped `targets` (IDs, `action`, `countsWhen`) and valid `sourceRef`s in the system prompt.

**Tool input:**
```ts
{
  attemptId: string,
  observations: Array<{
    targetId: string,
    revision: number,
    sourceRef: string,
    outcome: 'correct' | 'partial' | 'missed' | 'unclear',
    help: 'independent' | 'assisted' | 'unknown',
    failureMode?: 'recall' | 'recognition' | 'execution' | 'proof_gap' | 'variation' | 'pacing',
    reason: string
  }>
}
```

**Server behavior:**
- Validate against the invariants in §3.
- If valid: stage in turn memory only. On winning the pending → complete transition, commit in that same transaction: `assessments` + `observations` atomically, update `attempts.assessmentStatus = 'assessed'`, and persist a compact summary artifact on the turn so the UI can render observations inline with clickable `sourceRef` links.
- If malformed or an invariant fails: reject the tool call cleanly (return a concise validation error to Pi or log invalid payload) while keeping the tutor's readable explanation intact and leaving `attempt.assessmentStatus = 'pending'`.

---

## 5. Narrow HTTP Endpoints (`x-manta: 1`)

- `GET /api/targets?courseId=...` — list targets (filterable by `courseId`, `kind`).
- `POST /api/targets` — create a target (`kind`, `title`, `action`, `countsWhen`, optional `courseId`, `sourceFileId`, `sourcePage`).
- `GET /api/blocks/:id/attempts` — return attempts + their effective assessment and observations (plus history of superseded assessments when inspecting a dispute).
- `POST /api/attempts/:id/override` — user disputes or corrects an observation; atomically sets prior effective assessment to `effective = 0`, inserts a `source = 'user_override'`, `effective = 1` assessment with `supersedesId`, preserves originals, and returns updated derived state.

---

## 6. Required Unit & Acceptance Tests (`tests/unit/evidence.test.ts` — M8c)

1. **Step-level help scoping:** Eigenvalue attempt with independent cofactor expansion (turn 1), sign hint for factoring (turn 2), and independent null-space step (turn 3) → cofactor and null-space stay `independent`; factoring is `assisted`.
2. **Shortcut earns no unshown credit:** Triangular matrix shortcut records no cofactor-expansion observation.
3. **Alternate valid proof:** Valid different proof earns credit only for observed targets.
4. **Validation rejections:** Rejects invented `targetId`, invented `sourceRef`, cross-block `sourceRef`, and `independent` when help data is unknown/missing.
5. **Idempotent retries:** Re-submitting the same `(attemptId, turnId)` assessment creates zero duplicate rows and changes nothing.
6. **Dispute / override preserves originals:** Overriding a verdict flips `effective` cleanly, keeps the original assessment/observations readable, and updates derived target status.
7. **Scratch chronology:** Independent expansion → unscoped Scratch help → discard → reload → factoring. Expansion stays independent; factoring is unknown. No private transcript survives.
8. **Stop race:** Stop after tool validation but before completion leaves the attempt pending and zero new grades. Replay after completion cannot duplicate grades.
9. **Migration & restore safety:** Migrate an existing v7 `study.sqlite` fixture to v8 without data loss; verify export/import round-trip preserves `targets`, `attempts`, `assessments`, and `observations`.
