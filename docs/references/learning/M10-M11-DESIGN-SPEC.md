# M10–M11 Design Spec · Course Coverage, History Recall, Collaborative Tasks & Learner Profile

> **Draft proposal (untested in Node 18 sandbox, written before M8/M9 land).** Verify table versions (`user_version=9/10`), M8 `targets` columns, and Pi tool registration in `src/server/runtime.ts` before coding.

---

## 1. M10a–c · Course Coverage & Per-Course View (`CourseMap.tsx`)

### Schema Additions (`STRICT` tables)
```sql
CREATE TABLE IF NOT EXISTS sections (
  id TEXT PRIMARY KEY,
  courseId TEXT NOT NULL REFERENCES courses(id),
  parentId TEXT REFERENCES sections(id),
  ordinal INTEGER NOT NULL,
  title TEXT NOT NULL,
  sourceFileId TEXT REFERENCES files(id),
  fromPage INTEGER,
  toPage INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS section_targets (
  sectionId TEXT NOT NULL REFERENCES sections(id),
  targetId TEXT NOT NULL REFERENCES targets(id),
  PRIMARY KEY (sectionId, targetId)
) STRICT;

CREATE TABLE IF NOT EXISTS target_links (
  fromTargetId TEXT NOT NULL REFERENCES targets(id),
  relation TEXT NOT NULL CHECK(relation IN ('uses','implies','special_case','contrast','prereq')),
  toTargetId TEXT NOT NULL REFERENCES targets(id),
  conditions TEXT,
  sourceRef TEXT,
  PRIMARY KEY (fromTargetId, relation, toTargetId)
) STRICT;
```

### Per-Course View (`src/client/CourseMap.tsx`)
- Keep as a standalone component (do not inline into `src/client/main.tsx`).
- **Two view toggles:**
  - **By Chapter / Section:** collapsible tree of `sections` showing deduplicated counts (`untested` / `assisted` / `first_independent` / `delayed_independent`).
  - **By Type:** tabs/filters for `definition`, `theorem`, `procedure`, `problem_family`, `proof`, `connection`, plus a separate `Due` toggle.
- **Per-target row:** title, status pill (derived live from M9 `reviews.ts`), last `failureMode` badge (if missed/partial), link to canonical PDF page (`sourceFileId` + `sourcePage`), expandable attempt history links, and two quick actions: **Add to Today** and **Quick Check** (for `definition`/`theorem`).
- **Exam lockout:** return `403` from `/api/courses/:id/map` and hide UI tab while an M12 strict exam is in `sitting`, `frozen` or `extension`.

---

## 2. M10d · History Recall via SQLite FTS5 (Zero Prompt Bloat)

Mirror `pages_fts` in `src/server/study-store.ts` (with `LIKE` fallback when FTS5 is unavailable):

```sql
CREATE VIRTUAL TABLE history_fts USING fts5(
  text,
  entityType UNINDEXED, -- 'turn' | 'checkpoint' | 'parked' | 'observation'
  entityId UNINDEXED,
  blockId UNINDEXED,
  courseId UNINDEXED,
  createdAt UNINDEXED
);
```

### Pi Tool Allowlist (Normal / Planner turns only — omitted in cold attempts, Scratch, Demo, and M12 Exams)
1. `search_history(query: string, courseId?: string, limit?: number)` — returns up to `min(limit ?? 8, 15)` concise snippets with `blockId`, `date`, `entityType`, and `title`.
2. `read_block(blockId: string, fromOrdinal?: number, toOrdinal?: number)` — returns bounded excerpt (e.g., max 6 turn pairs) from a past block. Never returns Scratch or exam-locked blocks.
3. `get_target_history(targetId: string)` — returns chronological attempts + effective M8 observations + current M9 review state for one target.

---

## 3. M11 · Collaborative Right-Hand Task List, 5 AM Rollover & Learner Profile

### Schema Additions
```sql
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  studyDay TEXT NOT NULL,           -- 'YYYY-MM-DD' using studyDayStartHour
  courseId TEXT REFERENCES courses(id),
  sectionId TEXT REFERENCES sections(id),
  targetId TEXT REFERENCES targets(id),
  blockId TEXT REFERENCES blocks(id),
  kind TEXT NOT NULL CHECK(kind IN ('block','quick_check','manual')),
  title TEXT NOT NULL,
  criteria TEXT,                    -- human-readable countsWhen summary for graded tasks
  status TEXT NOT NULL CHECK(status IN ('suggested','active','done','dismissed')),
  ordinal INTEGER NOT NULL,
  createdBy TEXT NOT NULL CHECK(createdBy IN ('user','planner')),
  createdAt INTEGER NOT NULL,
  completedAt INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS tasks_day ON tasks(studyDay, status, ordinal);

CREATE TABLE IF NOT EXISTS learner_profile (
  scope TEXT PRIMARY KEY,           -- 'global' or 'course:<courseId>'
  content TEXT NOT NULL,            -- plain markdown, hard-capped (e.g. <= 1200 chars total across global + active course)
  updatedAt INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS app_prefs (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT; -- stores studyDayStartHour (default '5'), lastRolloverDay, etc.
```

### Behavioral Contracts
1. **No hard task cap:** Collapsible right-hand `TaskPanel.tsx` groups `active` tasks by course/chapter (collapsible) with `done` collapsed and `suggested` in a collapsible *Due / Suggested* drawer underneath.
2. **Propose-then-accept:** Planner tool `propose_tasks(...)` inserts rows with `status = 'suggested'` (or returns a proposal card). Only user acceptance promotes them to `active`.
3. **Criteria-backed auto-completion:**
   - For `kind IN ('block', 'quick_check')` with a `targetId`, **server code** marks the task `done` only when a validated M8 `Observation` satisfies `countsWhen` (e.g., `outcome = 'correct'`, `help = 'independent'`).
   - For `kind = 'manual'` (e.g., *"Add error formulas to cheat sheet"*), the user can toggle `done`; planner changes require acceptance. No manual completion creates evidence.
4. **5 AM Lazy Rollover (zero cron):**
   - On `GET /api/today` (or first API call of a new `toStudyDay(now, tz, studyDayStartHour)`):
     - If `currentDay > lastRolloverDay`, run inside `atomic()`:
       - Leave active blocks, drafts, timers and pending turns untouched, including across 05:00.
       - Move uncompleted `active` tasks from earlier days into a *"Carry over from yesterday?"* queryable set (`studyDay < currentDay AND status = 'active'`) so the user can 1-click **Carry over** or **Dismiss**.
       - Update `lastRolloverDay = currentDay`.
5. **Conversational energy / brain state:** Deterministic ranker in `Today` accepts optional `energy?: 'fresh' | 'normal' | 'fried'` extracted from the user's planning message (`fried` prioritizes `quick_check` recall, `manual` cleanup, and reviewing assisted steps over heavy unseen proofs).
6. **Compact learner profile (~300 tokens max):** User can view and edit `global` and per-course text directly in Settings/Profile. Tutor/Planner can call `propose_profile_update(scope, diffNote, proposedText)` only after repeated observations; server never silently overwrites `learner_profile` without user confirmation.
7. **Flat 3-layer prompt budget (`src/server/chat.ts`):**
   - Layer 1 (always-in-prompt, ~600–1,000 tokens): `learner_profile` (global + active course) + active block/target status + compact Today tasks slice + recent turns of active block.
   - Layer 2 (on-demand): M10d FTS5 history tools + M4 `search_files`/`read_pages`.
   - Layer 3 (checkpoint-on-close): 2–3 line summary saved on block finish/pause.
