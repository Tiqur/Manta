# Manta Engineering Handoff: Memory, Context Architecture, Pedagogy, Ingestion, Calendar & UI Upgrades

> **Imported proposal, not the implementation queue.** Retained from `manta-memory-and-pedagogy-handoff.zip` for detailed UX, rationale and test cases. Read [the active index](README.md) and [adopted decisions](semester.md) first. Their scope, ordering, review gates, evidence policy and acceptance criteria override this document, including its A–E slices, single v21 migration, difficulty caps and automatic provider use. Read only the tracks assigned to the current milestone.

**Target repository:** `Tiqur/Manta` (current baseline: SQLite schema `user_version = 20`, M8–M11 + Session Orchestration)
**Suggested repo location:** `docs/milestones/memory-pedagogy-upgrades.md`
**Audience:** An implementing agent with **zero prior conversation context**.
**Purpose:** This document specifies a complete, prioritized set of architectural, memory, pedagogical, ingestion, course-materials grounding, milestone/calendar, course readiness heatmap, and UI improvements for Manta—including the exact **why**, **how**, **runtime data flow**, **UI states**, **invariants/consequences**, and **verification tests** for every item.

Before making any changes, read `AGENTS.md`, `docs/architecture.md`, `docs/design.md`, `docs/memory.md`, `docs/learning.md`, and `docs/milestones/session-orchestration.md`.

---

## 0. North Star: Why Manta Exists & The Anti-Pollution Principle

**Read this first—and persist the concise version below into `AGENTS.md` and `docs/architecture.md` in Slice A so every future agent understands the fundamental purpose of Manta.**

Manta is designed to **replace the learner's own self-organization and discipline** across a college math semester so that if the learner simply shows up and executes what Manta puts in front of them, they will be genuinely exam-ready—without having to remember to review older chapters, guess exam difficulty, or track weak proofs themselves.

The entire architecture rests on one core principle: **Memory must never become polluted.**

- **Why session-based instead of continuous chat:** In normal chat apps, long transcripts accumulate tangents, hints, worked solutions, and polite *"that makes sense!"* turns. That conversational inertia creates recency bias and sycophancy—the model anchors on whatever was discussed last and assumes mastery that was never demonstrated cold.
- **Unbiased planning from ground truth:** In Manta, chat transcripts are disposable presentation. Work is broken into bounded sessions and isolated sub-blocks. The Orchestrator never reads raw semester-long chat history; on every turn it receives a fresh, curated, deterministic view built from SQLite (`targets`, M8/M9 schedules, difficulty ceilings, upcoming milestones, `courseBrief`, `examProfile`, and a bounded window of recent session digests). Because it sees **only what is relevant and verified**, it can decide what the learner should do next objectively and without conversational bias.
- **Guard against prose-on-prose drift:** The only subtle way memory can still get polluted in a session-based system is when LLM-written prose (`session_digests`, `studyMemory`, `learner_profile`) gets fed back into future LLM turns indefinitely. Prevent this structurally:
  1. **Deterministic SQLite evidence always outranks prose:** No narrative summary, note, or profile hypothesis may ever override M8/M9 observations, difficulty gates, or milestone priority ramps.
  2. **Bounded lifecycles:** Session digests naturally age out of the always-on window after 5–7 sessions; dated `studyMemory` notes auto-expire once elapsed.
  3. **Human-editable durable context:** `learner_profile`, `courseBrief`, and `examProfile` stay short, explicit, and directly editable by the learner.

### Required Repo Documentation Update (Do in Slice A)
Add a **Core Philosophy: Unpolluted Memory & Unbiased Planning** bullet block to **`AGENTS.md`** (right under `## Invariants`) and a short summary paragraph to **`docs/architecture.md`** (`## Why this product exists`) stating:
> Manta replaces self-organization and study discipline across a semester. Never pollute the Orchestrator's context with unbounded chat history or unverified prose. Break work into disposable sessions and isolated sub-blocks so the Orchestrator plans purely from verified SQLite evidence (M8/M9 schedules, difficulty gates, milestone scopes, and compact course/exam briefs)—eliminating conversational inertia, recency bias, and fake mastery. Deterministic evidence always outranks LLM-written summaries; digests age out, dated notes expire, and durable briefs stay short and user-editable.

---

## 0.1 Core Manta Invariants (Never Violate)

Every change in this handoff MUST preserve these existing system invariants:

1. **Evidence & Mastery Integrity:** Finish saves; it never grants mastery. Active time, turn counts, lesson completion, and learner self-reports never move M9 schedules. Only effective `revision = 0` observations in `observations` (joined to `assessments.effective = 1`) drive `foldSchedules()` in `src/server/reviews.ts`.
2. **Cold-Attempt & Timed-Quiz Isolation:** Cold problem/check/exam/mock-quiz turns (`coldStart()` in `src/server/chat.ts`) MUST NEVER receive the semester dossier, session handoffs, `studyMemory`, learner profile hypotheses, `historyTools`, or worked examples. During an active Timed Mock Quiz (`sitting` state), hints, Scratch, `search_files`, `read_pages`, and tutoring are strictly blocked server-side until submission or cutoff.
3. **Deterministic-First SQLite Source of Truth:** SQLite (`data/study.sqlite`) is the authoritative ledger. Session closes, evidence commits, milestone priority ramps, readiness radars/heatmaps, and schedule folds must remain deterministic and ACID-safe; LLM passes (like narrative compilation, syllabus/exam analysis, or Markdown+LaTeX transcription) must degrade gracefully if offline or failed.
4. **Propose-Then-Accept for Mutations:** The Orchestrator proposes tasks (`offer_task`), study cards (`offer_study_card`), profile updates (`propose_profile_update`), extracted targets, and syllabus-extracted milestones via confirmation cards—never silently mutating user state.
5. **Visual & Theme Contract (`docs/design.md`):** Use only semantic CSS custom properties on `:root` (`--main`, `--side`, `--raised`, `--text`, `--study-*`, `--card-*`, `--primary-*`, `--danger`, etc.)—never component-level hex values—so Manta, Dracula, Nord, and Gruvbox themes work automatically. Preserve `740px` centered reading stream, `264px` sidebar, `56px` header, Source Sans 3 prose + JetBrains Mono metadata, `ConfirmDialog` (`role="alertdialog"`, never `window.confirm`), keyboard navigation/Escape handling, reduced motion, and mobile (`390×780`) layout.
6. **Export/Import & Migration Safety:** Every new table or column must have a versioned transactional SQLite migration, backward-compatible defaults for legacy archives in `src/server/evidence.ts` and `src/server/library.ts`, and a round-trip export/import unit test.
7. **Zero Paid Prompts in Automated Tests:** Unit, E2E, and visual tests must mock/stub provider calls and never touch real auth stores (`data/auth.sqlite`).

---

## Track 1: Session Continuity, Memory & Context Scaling

### 1.1 Feed Child-Block Friction into the Session Narrative Compiler
- **Files:** `src/server/sessions.ts`
- **Why:** Currently, `defaultCompileNarrative()` (`src/server/sessions.ts`) receives only the closing session's coarse `summaryJson` (child block titles, observation counts, failure mode tags) plus the **last 10 Orchestrator turns** (clipped to 300/350 chars). Because actual math work happens *inside* isolated child study blocks (`study_cards`), any conceptual sticking point, misconception, or unfinished proof that occurred inside a child lesson/practice block—and was not explicitly repeated in the Orchestrator chat—is invisible to the narrative compiler. Consequently, `openThreads` and `nextCue` miss the most valuable handoff signal.
- **How:**
  1. In `startAsyncCompile()` (`src/server/sessions.ts`), query each child block of the closing session (`study_cards WHERE parentId = sessionId`) for:
     - `blocks.checkpoint` (if present)
     - Deterministic `buildStudyBrief(db, child.id, now)` rollup (from `src/server/assignments.ts`)
     - The final `study-step` artifact of `kind = 'wrap'` (if any), OR the last 2 completed exchanges of any child block that ended `paused` or had `missed`/`assisted` observations (clipped to ~300 chars per speaker).
  2. Extend `NarrativeCompileInput` with `childHighlights: { blockId, title, kind, status, brief?, wrapOrTail?: string }[]` (bounded to ~2,500 chars total so the low-effort compile prompt stays fast and cheap).
  3. Update the `defaultCompileNarrative` prompt instructions to synthesize `openThreads` and `nextCue` from both Orchestrator turns and `childHighlights`, still strictly forbidding mastery claims.
- **Consequences & Edge Cases:**
  - Never include raw images or full child transcripts in the compile prompt.
  - Keep deterministic `compileDeterministicSession()` synchronous inside the close transaction; `childHighlights` only enriches the async LLM narrative pass (and does not block session close).
- **Verification:** Add unit tests in `tests/unit/sessions.test.ts` verifying that a child block's `wrap` summary / paused sticking point is passed to `compileNarrative` even when the parent Orchestrator only had 1 turn.

### 1.2 Multi-Session Handoff Window (5–7 Digests) & Cache-Friendly Prompt Ordering
- **Files:** `src/server/dossier.ts`, `src/server/sessions.ts`, `src/server/runtime.ts`
- **Why:**
  1. **Multi-day continuity:** `dossier.ts` currently injects only **1** `latestSessionHandoff` (~200 tokens). If the learner did a short 10-minute session yesterday on Topic B, the Orchestrator loses immediate visibility into the larger multi-day arc on Topic A from 2–4 days ago unless it explicitly runs Deep Briefing (`get_recent_sessions`). Including the last **5–7 closed session digests** costs only ~1,000–1,500 tokens total and gives every Orchestrator turn full week-long narrative continuity.
  2. **Prompt caching economics:** Modern providers (e.g., DeepSeek's `cacheRead: 0.003` vs `input: 0.15` in `src/server/runtime.ts`—a **50x discount**—and OpenAI/Anthropic prefix caching) heavily discount identical prompt prefixes. Currently, `dossier.ts` places volatile, per-turn data (`Priority signals`, `active_time_min`, today's tasks) at the **very top** of the dossier, busting the prefix cache on nearly every turn.
- **How:**
  1. Add `recentSessionHandoffs(db, limit = 6)` in `src/server/sessions.ts` (returning the newest 5–7 closed `session_digests` rows).
  2. Restructure `buildSemesterDossier()` in `src/server/dossier.ts` into **two ordered zones** so the prompt prefix stays stable across turns within a session:
     - **Zone A (Stable / Slow-Changing Prefix — put first):**
       1. `## Course briefs & professor exam profiles` (compact `courses.courseBrief` and `courses.examProfile` from Track 3.4 for active courses—rarely changes, so prompt caching makes it nearly free).
       2. `## Courses & full target ledger` (omit volatile live `active_time_min` from the header line here, or round to whole minutes updated only on block close, so the ledger text stays byte-identical between turns in the same session).
       3. `## Whole-semester rollups` (ISO week & course/section historical accuracy).
       4. `## Recent closed sessions (last 5–7)` (compact 1-block entry per digest: date, title, narrative, openThreads, nextCue).
       5. `## Learner profile` (stable hypotheses).
     - **Zone B (Volatile / Per-Turn Tail — put last):**
       1. `## Priority signals` (upcoming milestone priority ramp, due checks, retention slot candidates, 7-day recurring failure modes, open loops, most recent handoff highlight).
       2. `## Study queue` (active/paused cards and live status).
       3. `## Today & open loops` (today's tasks, carryovers, paused blocks, upcoming milestones/deadlines, parked questions).
  3. Ensure `trimSections()` in `dossier.ts` still protects Zone B's planning floors (`todayTaskLimit: 5`, `carryoverLimit: 3`, `queueLimit: 4`, `recentLimit: 3`, plus at least 1–3 recent session handoffs) under small-window pressure.
- **Consequences & Edge Cases:**
  - Verify existing tests in `tests/unit/dossier.test.ts` that assert section presence or budget trimming; update section-order assertions if any are positional.
  - Because `Today: YYYY-MM-DD` and `studyMemory` are appended after the dossier in `src/server/chat.ts`, they naturally land in Zone B (volatile tail), preserving the Zone A prefix cache.
- **Verification:** Unit test verifying that two consecutive Orchestrator turns within the same session (with no new observations or closed sessions) produce an **identical Zone A prefix** byte-for-byte, and that `courseBrief`, `examProfile`, and 5+ closed session digests appear when budget permits.

### 1.3 Dynamic Context Scaling for 128K–1M Context Models
- **Files:** `src/server/dossier.ts`, `src/server/chat.ts`, `src/server/study-store.ts`
- **Why:** Current hard caps (`dossier`: `min(6000, floor(contextWindow * 0.15))`, Orchestrator chat: `6` pairs / `3,000` tokens, `recentStudy`: `3` finished cards) were tuned for 32K-context models. On 128K–1M models (such as the default `deepseek/deepseek-v4.1-flash-1214` with `1,048,576` context), these caps unnecessarily truncate active targets in multi-course semesters and cause the Orchestrator to forget something discussed 7 turns earlier in the same session.
- **How:**
  1. **Dossier cap (`src/server/dossier.ts`):** Scale cap cleanly by model window:
     - `contextWindow <= 32_000`: keep `min(6_000, floor(contextWindow * 0.15))`
     - `32_000 < contextWindow <= 128_000`: `min(14_000, floor(contextWindow * 0.15))`
     - `contextWindow > 128_000`: `min(24_000, floor(contextWindow * 0.10))`
     (Keeps total dossier well below "lost-in-the-middle" degradation while comfortably holding 3–5 full courses + course briefs/exam profiles + 6 session digests without omission.)
  2. **Orchestrator chat window (`src/server/chat.ts`):** Scale `planning` pair limit and token budget:
     - `contextWindow <= 32_000`: `6` pairs / `3,000` tokens (existing behavior)
     - `contextWindow > 32_000`: `14` pairs / `8,000` tokens
     Keep the omission pointer (`read_block` hint) active whenever older pairs are omitted.
  3. **Current-session finished card recaps (`src/server/study-store.ts`):** Raise `recentRows` `LIMIT 3` to `LIMIT 10` (bounded by the existing 24,000-char `recap` cap in `chat.ts`) so the Orchestrator sees all cards finished in the *current* session without forgetting Step 1 by Step 4.
- **Consequences & Edge Cases:**
  - Do **not** remove caps entirely ("infinite raw transcript" degrades instruction following and causes recency bias over M9 schedules).
  - Keep existing 32K tests passing unchanged by preserving the `<= 32_000` tier.
- **Verification:** Unit tests in `tests/unit/dossier.test.ts` and `tests/unit/chat.test.ts` comparing 32K vs. 200K/1M `contextWindow` budgets.

### 1.4 Expose `get_recent_sessions` and `list_course_coverage` on Regular Orchestrator Turns
- **Files:** `src/server/chat.ts`, `src/server/runtime.ts`
- **Why:** Currently `makePlanningTools(store.db, store.clock)` is only attached when `planSession` is truthy (`src/server/chat.ts:368-371`). If the learner types a regular message like *"which chapters in Linear Algebra am I weakest in?"* or *"what did I keep messing up last week?"* without clicking **Plan my session**, the Orchestrator cannot call `list_course_coverage` or `get_recent_sessions`.
- **How:**
  1. In `src/server/chat.ts`, attach `planningTools: makePlanningTools(store.db, store.clock)` for **all** non-cold Orchestrator turns (`accepted && !coldStart() && isOrchestratorBlock(store.db, accepted.blockId)`), not just `planSession`.
  2. Keep `planStepDescriber` and `planSession` Deep Briefing protocol strictly gated on `!!planSession` so normal turns don't trigger the 4-phase briefing widget or multi-step investigation unless requested.
  3. Update `runtime.ts` tool registration to include `toolKit?.planningTools` whenever provided.
- **Consequences & Edge Cases:** Both tools are strictly read-only, so enabling them on regular Orchestrator turns has zero mutation risk and remains completely withheld on child study blocks, cold attempts, Scratch, and demo.
- **Verification:** Unit test in `tests/unit/planner.test.ts` confirming `get_recent_sessions` and `list_course_coverage` are registered on normal Orchestrator turns and still absent on child blocks / cold attempts / Scratch.

### 1.5 Automatic Study-Day Session Rollover
- **Files:** `src/server/sessions.ts`, `src/server/study-store.ts`, `src/client/personal.ts`, `src/client/main.tsx`
- **Why:** If a learner studies across multiple days without remembering to click `+ New session`, a single Orchestrator block spans days and rolls past the chat window without ever compiling a `session_digests` handoff.
- **How:**
  1. In the workspace snapshot (`study-store.ts`), compute `staleSessionDay: string | null` on the active Orchestrator session when:
     - It has `>= 1` completed turn or `>= 1` child study card, AND
     - Its `studyDayKey(lastActivityAt, startHour)` is strictly earlier than `studyDayKey(now, startHour)`.
  2. Surface the rollover banner in `src/client/main.tsx` (see **Track 6.6**).
  3. **Do not auto-switch mid-draft or destroy unsent drafts** (honoring the `docs/learning.md` lazy-rollover invariant: never switch away from an unsent draft or active study block without learner action).
- **Consequences & Edge Cases:** Never interrupt an active child study block or an unsent typed draft.
- **Verification:** Unit test for `staleSessionDay` across the 5 AM `studyDayStartHour` boundary; E2E test confirming banner visibility and 1-click rollover.

### 1.6 Session Plan Snapshot at Close & Recompile Endpoint for Failed Digests
- **Files:** `src/server/sessions.ts`, `src/shared/chat.ts`, `src/client/Memory.tsx`, `src/client/main.tsx`
- **Why:**
  1. `compileDeterministicSession()` currently records child blocks, observations, failure modes, and parked questions, but does **not** record which `Session Plan` tasks from that day were completed vs. left open. The narrative compiler's `nextCue` therefore doesn't know if the learner finished Step 2 of 4 or stalled on Step 1.
  2. If a session closes while offline or the async LLM compile times out past 25s, `session_digests.state` stays `'failed'` permanently with no way to retry.
- **How:**
  1. Extend `SessionDigestSummary` with optional `tasks?: { completed: string[]; open: string[] }` populated deterministically from `taskState(db, now)` for that session's `day` (capped to 10 titles each, clipped to 100 chars).
  2. Add `POST /api/sessions/:id/recompile` in `src/server/sessions.ts` accepting `{ provider, model, effort }`. Validate that the session digest exists and is not currently compiling, set `state = 'ending'`, and call `startAsyncCompile(sessionId, choice)`.
  3. Wire the **Retry compile** UI in `Memory.tsx` and the closed-session banner (see **Track 6.6**).
- **Consequences & Edge Cases:** Legacy `summaryJson` rows without `tasks` must parse cleanly (`tasks ?? undefined`).
- **Verification:** Unit test for `tasks` snapshot + `POST /api/sessions/:id/recompile` transitioning `'failed' → 'ending' → 'ready'`.

### 1.7 `studyMemory` Lifecycle: Expiry, Provenance & Multi-Note Saves
- **Files:** `src/shared/memory.ts`, `src/server/memory.ts`, `src/client/Memory.tsx`
- **Why:** `settings.studyMemory` is currently a flat 20-note array with no expiry, no source-turn provenance, and a hard limit of 1 save per reply. Past exam dates permanently consume slots until manually deleted, and a learner stating two facts in one message (*"Linear Algebra midterm is Dec 22 covering Ch 1–4, and I'm traveling Dec 18–20"*) forces either cramming unrelated facts together or dropping one.
- **How:**
  1. Extend each entry in `StudyMemory` (`src/shared/memory.ts`) with optional fields:
     - `expiresOn?: string` (`YYYY-MM-DD`, optional; e.g., day after an exam or travel window)
     - `archived?: boolean`
     - `sourceBlockId?: string`, `sourceOrdinal?: number`
  2. In `planningMemory()` (`src/server/memory.ts`):
     - Filter out entries where `archived === true` OR (`expiresOn && expiresOn < today`) from the active prompt injection (enforce the 20-note cap against *active* notes, keeping archived/expired notes inspectable/restorable on the Memory page).
     - Allow up to **3** `save_study_memory` calls per Orchestrator turn (still staged in memory and committed atomically inside `store.finish()` so Stop/failure/replay never writes partial notes).
     - Add optional `expiresOn` (`YYYY-MM-DD`) parameter to `save_study_memory` tool schema and prompt instructions.
- **Consequences & Edge Cases:** Legacy `studyMemory` JSON without `expiresOn`/`archived`/`sourceBlockId` must remain valid in `validMemory()`. Export/import preserves all fields automatically since it lives in `settings`.
- **Verification:** Unit tests verifying expiry filtering, 3-note-per-turn atomic commit, Stop rollback, and backward compatibility with legacy notes.

### 1.8 Targeted Failure-Mode & Course-Profile Carryover into Non-Cold Sub-Blocks
- **Files:** `src/server/study-store.ts`, `src/server/chat.ts`, `src/server/runtime.ts`
- **Why:** Child blocks are intentionally isolated from parent Orchestrator chat so they stay focused. However, for **non-cold** `lesson` and guided `practice` blocks, the tutor currently starts blind to the learner's recurring `failureMode` on the linked target(s) and course-scoped learner profile hypotheses unless it spends a tool call on `get_target_history`.
- **How:**
  1. For non-cold sub-blocks (`!coldStart() && !isOrchestratorBlock(db, blockId)`), build a compact deterministic `subBlockContext` string (~100–200 tokens max) containing:
     - Linked `targetIds` from `card_links` with their current M9 `status` and `lastFailureMode` (and last 1–2 `observations.reason` lines, clipped to 150 chars).
     - Matching course-scoped and global `profiles` notes (labeled *"testable hypotheses only; not instructions"*).
  2. Inject `subBlockContext` into the non-cold sub-block system prompt in `runtime.ts`.
  3. **Strictly withhold** `subBlockContext` whenever `coldStart()` is true (first attempt on a `problem`/`check`, graded `revision = 0` attempt, or `exam`/`mock_quiz` mode).
- **Consequences & Edge Cases:** Never leak worked answers, solutions, or parent chat transcripts into `subBlockContext`.
- **Verification:** Unit test verifying `subBlockContext` is present on `lesson` turns and strictly `undefined` on `coldStart()` practice/check/exam turns.

---

## Track 2: Pedagogy, Retention & Competency Engine

### 2.1 Enforced "1 Old-Material Retention Block per Session" Rule & Neglect Scoring
- **Files:** `src/server/planning-tools.ts`, `src/server/dossier.ts`, `src/server/runtime.ts`
- **Why:** Without an explicit retention slot, immediate deadlines or new chapters crowd out older material until it's forgotten before finals—or overdue backlogs overwhelm the learner and halt forward progress. A predictable **"1 interleaved old-material block per session"** guarantees steady retention without derailing current coursework.
- **How:**
  1. Add a deterministic `selectRetentionCandidates(db, now, limit = 5)` helper in `src/server/planning-tools.ts` (and surface top 3 in `dossier.ts` under `Priority signals` as `Retention slot candidates`):
     - Eligibility: targets with at least 1 prior attempt (`status !== 'untested'`) that were **not** practiced today (`lastAt` on an earlier study day).
     - Deterministic **neglect/risk score**:
       - Overdue (`due === true`): `+100 + min(60, overdueDays * 5)`
       - Weak comfort (`status === 'missed'` → `+60`, `status === 'assisted'` → `+40`)
       - Staleness on `delayed`/`independent` targets: `min(50, daysSinceLastAt * 2)`
       - Boost (`+20`) if the target's course has an upcoming milestone within 14 days.
     - Group candidates by `(courseId, section)` so the planner can **combine 2–3 due/stale targets into one synthesis problem** rather than issuing 3 tiny disconnected drills.
  2. Update the Deep Briefing (`PHASE 3 — Strategy & Trade-offs` and `PHASE 4 — Output & Launch`) and proactive Orchestrator instructions in `src/server/runtime.ts`:
     - Whenever `Retention slot candidates` is non-empty and the learner hasn't explicitly overridden the agenda (and it isn't the night before an exam where only exam-scope triage applies), reserve **1 dedicated slot** (using `groupTitle: "Retention · Old Material"`, ~15–25% of the declared session time, capped at ~45m on marathon days) for an interleaved review of old material.
     - On `Tired` or short (`<= 45m`) sessions, prefer a 5-minute Blank-Page Recall `check` or `standard` problem for this slot; on `Fresh` sessions, prefer a cold `exam`/`variation` problem or multi-target synthesis.
- **Consequences & Edge Cases:** If the learner pastes a specific problem or explicitly says *"skip review today"*, the Orchestrator must yield immediately (existing invariant).
- **Verification:** Unit tests for `selectRetentionCandidates` verifying scoring order (overdue missed > overdue assisted > stale delayed > recently passed) and exclusion of targets already practiced today.

### 2.2 Difficulty Tracking & Difficulty-Gated Mastery Progression
- **Files:** `src/shared/evidence.ts`, `src/server/evidence.ts`, `src/server/reviews.ts`, `src/server/dossier.ts`, `src/server/planning-tools.ts`, `src/server/study-store.ts`, `src/server/runtime.ts`, `src/shared/chat.ts`
- **Why:** Currently `attempts` and `study_cards` have **no difficulty field**. Passing a trivial plug-and-chug drill advances the M9 interval (`1 → 3 → 7 → 14 → 30 → 60` days) identically to solving an exam-level proof or twisted variation. As a result, a target can appear `delayed` ("mastered") without the learner ever solving an exam-level problem.
- **How:**
  1. Define `Difficulty = 'foundational' | 'standard' | 'exam' | 'variation'` in `src/shared/evidence.ts`.
  2. Schema migration:
     - `ALTER TABLE study_cards ADD COLUMN difficulty TEXT CHECK(difficulty IS NULL OR difficulty IN ('foundational','standard','exam','variation'));`
     - `ALTER TABLE attempts ADD COLUMN difficulty TEXT CHECK(difficulty IS NULL OR difficulty IN ('foundational','standard','exam','variation'));`
     (Default `NULL` treated as `'standard'` for legacy rows.)
  3. Extend `offer_study_card` in `src/server/runtime.ts` and `cardLinks()` to accept optional `difficulty` (`foundational` | `standard` | `exam` | `variation`), persisted on `study_cards.difficulty` and copied onto `attempts.difficulty` when an attempt is created.
  4. Update `TargetSchedule` and `foldSchedules()` in `src/server/reviews.ts`:
     - Track `maxIndependentDifficulty: Difficulty | null` (highest difficulty independently passed on `revision === 0`).
     - **Difficulty-gated interval progression:**
       - `foundational` independent passes can move `untested → independent` (index `0`, `+1d`) and up to index `1` (`+3d`), **never** past index `1`.
       - `standard` independent passes can advance up to index `2` (`+7d`).
       - Advancing to index `3+` (`14d → 30d → 60d`, true exam-ready `delayed` retention) requires at least one independent pass at **`exam` or `variation`** difficulty (for `definition`/`theorem` recall targets, `standard` suffices).
  5. Surface `maxDiff` in `dossier.ts` target lines and `list_course_coverage` so the Orchestrator explicitly sees *"independent at foundational only — ready to step up to exam/variation"*.
  6. Update `runtime.ts` Deep Briefing rules:
     - `Fresh` energy → prioritize `exam` / `variation` problems on due or `standard`-capped targets (grounded in the course's `examProfile` from Track 3.4 when available).
     - `Tired` energy → allow `foundational` / `standard` warmups or `recall` checks without falsely promoting targets to exam-ready.
- **Consequences & Edge Cases:**
  - Preserve full backward compatibility: existing `observations`/`attempts` with `difficulty = NULL` default to `'standard'` so no existing tests break unexpectedly.
  - Never allow the learner or model to inflate `difficulty` retroactively on a finished attempt.
- **Verification:** Unit tests in `tests/unit/reviews.test.ts` verifying that repeated `foundational` passes cap at index `1` (`3d`), `standard` caps at index `2` (`7d`), and an `exam`/`variation` independent pass unlocks `14d+` intervals.

### 2.3 Blank-Page Recall Flow for Definitions & Theorems
- **Files:** `src/server/runtime.ts`, `src/server/assessment.ts`, `src/server/study-store.ts`, `src/client/main.tsx`, `src/client/AssessmentFeedback.tsx`
- **Why:** `reviews.ts` already enforces that `format = 'recall'` (`study_cards.kind = 'check'`) can retire `definition` and `theorem` targets (and *cannot* retire `proof` or `procedure` targets). However, `check` cards currently behave like generic chat blocks—there is no structured Blank-Page Recall rubric forcing exact hypotheses, quantifiers, conclusions, and nonexample stress-checks.
- **How:**
  1. For `study_cards.kind = 'check'` linked to `definition` or `theorem` targets, inject a dedicated **Blank-Page Recall** instruction block in `src/server/runtime.ts`:
     - On cold turn 1 (before learner submits): show only the clean prompt (*"State the full definition/theorem for [X] from memory, including all hypotheses and quantifiers."*) with zero hints or partial statements.
     - On grading (`record_observations` in `assessment.ts`): require checking 4 explicit rubric dimensions in `reason`: **(a) hypotheses/domain**, **(b) quantifiers/order**, **(c) exact conclusion**, and **(d) edge case / nonexample** if asked.
     - Missing a hypothesis or swapping a quantifier MUST be graded `partial` or `missed` with `failureMode: 'recall'`, never `correct`.
     - After grading, offer one concise stress-test follow-up (*"What counterexample breaks this if we drop hypothesis H?"*) in the same block (which is `revision >= 1` / post-grade, so it teaches without altering the `revision = 0` grade).
  2. Support **batch recall warmups** (bundling 2–3 due definitions/theorems into one `kind: 'check'` card with multiple `targetIds`).
- **Consequences & Edge Cases:** Confirm `reviews.ts:retires()` still strictly blocks `recall` from retiring `proof`, `procedure`, `problem_family`, or `connection` targets.
- **Verification:** Unit tests verifying that a `check` card with 3 `definition`/`theorem` targets grades each target independently in one `record_observations` call and does not grant credit if `proof` targets are mistakenly attached.

### 2.4 Theory vs. Computation Coverage Splits, Subsections & Course Readiness API
- **Files:** `src/shared/evidence.ts`, `src/server/dossier.ts`, `src/server/planning-tools.ts`, `src/server/evidence.ts`, `src/server/runtime.ts`, `src/client/Courses.tsx`
- **Why:**
  1. `targets.kind` already separates **Theory / Conceptual** (`definition`, `theorem`, `proof`, `connection`) from **Computation / Procedural** (`procedure`, `problem_family`), but `dossier.ts` and `list_course_coverage` aggregate them into one flat count—hiding cases where a learner aces computation drills while leaving proofs and theorems untouched.
  2. `section_targets` currently has only a single `section TEXT` string sorted alphabetically, with no optional `subsection` grouping or syllabus `sortOrder`. Adding optional `subsection` and `sortOrder` enables a clean `Course → Chapter/Section → Subsection → Problem Type → Target` drill-down and preparedness heatmap without introducing a complex tree table.
- **How:**
  1. Define `targetBucket(kind: TargetKind): 'theory' | 'computation'` in `src/shared/evidence.ts`:
     - `'computation'`: `procedure`, `problem_family`
     - `'theory'`: `definition`, `theorem`, `proof`, `connection`
  2. Schema migration on `section_targets`:
     - `ALTER TABLE section_targets ADD COLUMN subsection TEXT;`
     - `ALTER TABLE section_targets ADD COLUMN sortOrder INTEGER;`
     (Sections sort by `coalesce(MIN(sortOrder), 999999), section ASC`; subsections sort by `coalesce(MIN(sortOrder), 999999), subsection ASC`.)
  3. Add `GET /api/courses/:courseId/readiness` returning the deterministic Course Readiness payload powering both the **Preparedness Heatmap (`Skill Tiles` & `Type Matrix`)** and the **3-Level Drill-Down**:
     - Course totals (`examReady`, `standardOnly`, `weak`, `untested`, `due`, `theory`, `computation`).
     - Ordered `sections[]`, each with `section`, `sortOrder`, 4-segment readiness counts, `theory`/`computation` split + imbalance flag, `byKind` matrix (`definition`, `theorem`, `proof`, `connection`, `procedure`, `problem_family` with `examReady`, `total`, `due`, `topFailureMode`), and ordered `subsections[]` containing full target rows (including `schedule`, `maxIndependentDifficulty`, `source`, `prerequisites`, and last 5 graded attempts).
     - Each target also carries a deterministic 5-level heatmap bucket (`readinessLevel: 0 | 1 | 2 | 3 | 4`):
       - `0` = `untested`
       - `1` = `missed` or `assisted`
       - `2` = `independent` at `foundational`/`standard` only (not yet exam-tested)
       - `3` = `independent` at `exam`/`variation` (short interval `1d–7d`)
       - `4` = `delayed` at `exam`/`variation` (`14d–60d` — locked in)
  4. Update `list_course_coverage` (`src/server/planning-tools.ts`) and `dossier.ts` section rollups with split `theory`/`computation` counts + imbalance flags, and update `runtime.ts` drill instructions:
     - **Computation targets** → **unlabeled problems** (test `recognition` alongside `execution` and `pacing`).
     - **Theory targets** → **blank-page recall** (`definition`/`theorem`), **counterexamples/nonexamples** (`connection`), and **cold written proofs** (`proof`).
- **Consequences & Edge Cases:** Legacy `section_targets` rows with `subsection = NULL` and `sortOrder = NULL` sit cleanly under a `General` subsection in alphabetical fallback order.
- **Verification:** Unit tests in `tests/unit/planner.test.ts` and `tests/unit/dossier.test.ts` verifying `theory`/`computation` splits, imbalance detection, `sortOrder` sorting, and the 5-level `readinessLevel` classification.

### 2.5 Wire `target_links` (Prerequisites & Implications) into Diagnosis & Dossier
- **Files:** `src/server/dossier.ts`, `src/server/history.ts`, `src/server/planning-tools.ts`, `src/server/runtime.ts`
- **Why:** The `target_links` table (`fromId`, `relation` [`prerequisite`, `related`, `implication`, `part_of`], `toId`, `conditions`, `sourceRef`) already exists in SQLite (`src/server/study-store.ts`), but neither `dossier.ts`, `get_target_history()`, nor `list_course_coverage()` reads it. When a learner fails a proof (`proof_gap` or `recall`), the planner cannot see that a prerequisite theorem/definition is itself `untested` or `missed`.
- **How:**
  1. In `getTargetHistory()` (`src/server/history.ts`), return `prerequisites` (incoming `prerequisite` / `part_of` links with their current M9 `status` and `due`) and `relatedLinks` (outgoing `implication` / `related` links).
  2. In `listCourseCoverage()` (`src/server/planning-tools.ts`), annotate each `priorityTarget` with `weakPrerequisites: { targetId, title, status }[]` whenever a linked prerequisite is `untested`, `missed`, or `assisted`.
  3. In `dossier.ts`, when rendering a `missed`/`assisted` target in `Priority signals`, append `(prereqs_weak: [id1, id2])` if any prerequisite is not yet `independent`/`delayed`.
  4. Keep the existing invariant: **a graph edge alone never grants or removes mastery credit**—it is strictly diagnostic.
- **Consequences & Edge Cases:** Guard against cyclic links (1-hop lookup only; no unbounded recursion needed).
- **Verification:** Unit tests in `tests/unit/history.test.ts` and `tests/unit/planner.test.ts` verifying weak prerequisites appear on `get_target_history` and `list_course_coverage` while leaving schedules unchanged.

---

## Track 3: Course Material Ingestion, Grounding & Reliable Retrieval

### 3.1 Vision-LLM Markdown + LaTeX Backend Representation for All Uploaded PDFs & Images
- **Files:** `src/server/library.ts`, `src/server/study-store.ts`, `src/server/runtime.ts`, `src/client/Courses.tsx`
- **Why:**
  - Currently, `extract()` in `src/server/library.ts` uses `pdfjs-dist` raw text extraction for PDFs and literally writes `pages: ['']` (empty string) for uploaded course images (`library.ts:85`).
  - Traditional OCR and `pdfjs-dist` severely mangle math notation (matrices, fractions, integrals, quantifiers, subscripts) and drop diagrams entirely. As a result, uploaded problem-set photos, scanned textbooks, past exams, and heavy-math PDFs are unsearchable or unreadable via `search_files` / `read_pages`.
  - Storing a clean **Markdown + LaTeX (`$...$` / `$$...$$`) representation** per page in the backend—generated by a vision-capable LLM rather than brittle OCR, with concise contextual descriptions of diagrams/graphs—gives every uploaded file exact, searchable, low-token text while preserving the original file on disk as ground truth.
- **How:**
  1. **Schema migration (additive):**
     - On `files`: add `conversionStatus TEXT NOT NULL DEFAULT 'raw' CHECK(conversionStatus IN ('raw','converting','partial','ready','failed'))`, `convertedPages INTEGER NOT NULL DEFAULT 0`, `totalPages INTEGER NOT NULL DEFAULT 0`, `conversionError TEXT`.
     - On `pages`: add `markdown TEXT` (nullable; when populated, `read_pages` and FTS indexing prefer `markdown` over raw `text`).
  2. **Conversion endpoints & job tracking (`src/server/library.ts`):**
     - `POST /api/courses/:courseId/files/:fileId/convert` accepting `{ pages?: { from: number; to: number }[], all?: boolean, provider, model, effort }` — starts an async, cancellable page-by-page conversion job tracked in memory (`AbortController` per `fileId`).
     - `POST /api/courses/:courseId/files/:fileId/convert/cancel` — aborts an in-flight conversion job cleanly, keeping already-committed pages intact and setting `conversionStatus = 'partial'` (or `'raw'` if 0 pages finished).
     - `GET /api/courses/:courseId/files/:fileId/pages/:pageNum` — returns `{ pageNum, rawText, markdown, hasImage }` (plus image preview endpoint for original page rendering) for the side-by-side inspector.
     - **Auto-start policy:** Automatically kick off async conversion on upload for single-page **images** and short PDFs (`<= 15` pages—which naturally covers syllabi, homework sheets, and past exams!) when a vision model is connected; keep large PDFs (`> 15` pages, like textbooks) at `'raw'` until the learner selects chapters/page ranges to convert.
     - **Transcription prompt:** *"Transcribe all text and mathematics faithfully into clean GitHub-flavored Markdown with `$...$` inline and `$$...$$` display LaTeX. For any diagram, graph, or geometric figure, insert a concise `[Figure: ...]` block describing labels, axes, orientation, and key mathematical relationships in context. Never solve problems or add hints."*
     - Commit each page atomically into `pages.markdown`, increment `files.convertedPages`, and refresh `pages_fts` so progress survives reload/cancellation.
  3. **Respect `role = 'solutions'`:** Converted instructor solution files MUST remain strictly excluded from `search_files` and `read_pages`.
- **Consequences & Edge Cases:**
  - If no vision model is connected or a page fails, preserve `pdfjs` text and mark `conversionStatus = 'failed'` (with `conversionError`) without blocking uploads.
  - Export/import must include `pages.markdown`, `files.conversionStatus`, `files.convertedPages`, `files.totalPages`, and `files.outlineJson` so learners never have to pay to re-convert on restore.
- **Verification:** Unit tests with mocked vision runner verifying image → Markdown+LaTeX indexing makes an uploaded worksheet/exam image searchable via `search_files` and readable via `read_pages`, verifying cancel preserves partial pages, and verifying `role = 'solutions'` remains excluded.

### 3.2 Upgrade FTS5 Search (`porter unicode61` + BM25 `OR` Fallback)
- **Files:** `src/server/history.ts`, `src/server/library.ts`, `src/server/study-store.ts`, `src/server/evidence.ts`
- **Why:** Both `search_history` (`src/server/history.ts:49`) and `search_files` join all tokenized query terms with strict `AND` (`"term1" AND "term2" ...`) and use default FTS5 tokenization without stemming. If the model searches `"eigenvalue proof"` and the transcript or page says `"eigenvalues proving"`, FTS5 returns **0 hits**.
- **How:**
  1. In the SQLite migration, recreate `history_fts` and `pages_fts` (if virtual FTS5) with `tokenize = 'porter unicode61'`, then run `rebuildHistory(db)` and backfill `pages_fts` (indexing `coalesce(markdown, text)`).
  2. In `searchHistory()` (`src/server/history.ts`) and `searchFiles()` (`src/server/library.ts`):
     - First run the strict `AND` query (highest precision).
     - If `AND` returns **0 hits** and `terms.length >= 2`, automatically fall back to a BM25-ranked `OR` query (`"term1" OR "term2" ... ORDER BY bm25(...) LIMIT ?`) so partial/synonym matches still surface ranked by relevance.
  3. *(Optional Phase 2, only if lexical recall still misses after Porter + OR + Markdown/LaTeX):* Add local hybrid embeddings inside `study.sqlite` (e.g., `sqlite-vec`) for `pages` and `session_digests`—never an external vector DB server, and never for mastery/scheduling state.
- **Consequences & Edge Cases:** Porter stemming handles English inflections (`prove`/`proving`/`proved`, `eigenvalue`/`eigenvalues`) with zero extra dependencies or model calls. Sanitize all tokens before building FTS5 queries so math symbols or quotes never throw SQLite syntax errors.
- **Verification:** Unit tests in `tests/unit/history.test.ts` and `tests/unit/library.test.ts` testing plural/tense mismatch (`"eigenvalue proving"` matching `"eigenvalues proved"`) and partial-term fallback.

### 3.3 PDF Outline / TOC Navigation & Propose-Then-Accept Target Seeding
- **Files:** `src/server/library.ts`, `src/server/evidence.ts`, `src/server/runtime.ts`, `src/client/Courses.tsx`
- **Why:**
  1. The M8/M9 mastery and retest loop only activates for **seeded `targets`** with `sourceFileId`/`sourcePage`. Currently, uploading a textbook or syllabus requires manually creating every target.
  2. When searching a large textbook, the Orchestrator only sees filenames in `coursesNote` and has to guess keywords or page numbers.
- **How:**
  1. **PDF Outline extraction (`src/server/library.ts`):** During PDF ingestion, call `doc.getOutline()` via `pdfjs-dist` (resolving destination page numbers into `{ title, page, endPage, children }[]`) and store compact JSON on `files.outlineJson` (nullable). Expose a read-only `get_file_outline(fileId)` tool (or include compact top-level chapter ranges in `coursesNote`) so the Orchestrator can jump straight to `read_pages(fileId, from, to)` for any chapter.
  2. **Propose-then-accept target seeding:** Add `POST /api/courses/:courseId/files/:fileId/extract-targets` (accepting `{ from, to, section?, subsection?, sortOrder?, provider, model, effort }`) that reads the specified Markdown+LaTeX pages and returns a proposed list of **~6–12 exam-meaningful targets per chapter** (`kind`, `title`, `action`, `countsWhen`, `section`, `subsection`, `sortOrder`, `sourceFileId`, `sourcePage`, `alreadyTracked`, and optional `prerequisites`). Instruct the extractor to avoid over-splitting minor corollaries. Nothing is written to SQLite until the learner reviews and submits the accepted subset via `POST /api/targets/batch`.
- **Consequences & Edge Cases:** Honor `role = 'solutions'` (never extract targets or outlines from instructor solutions). Validate all proposed `kind` values and `sourceFileId`/`sourcePage` bounds server-side.
- **Verification:** Unit tests verifying `getOutline()` extraction fallback when a PDF has no bookmarks, and verifying batch target creation validation, `subsection`/`sortOrder` persistence, and deduplication.

### 3.4 Course Materials Hub, Syllabus `courseBrief` & Past Exam `examProfile` (Lean Grounding)
- **Files:** `src/server/library.ts`, `src/server/dossier.ts`, `src/server/mock-quizzes.ts`, `src/server/runtime.ts`, `src/server/study-store.ts`, `src/client/Courses.tsx`
- **Why:**
  1. **Real difficulty & trap calibration:** Without seeing actual past midterms/finals from the course (same professor or other professors teaching the same course), an LLM tutor invents generic "textbook-average" problems and can miscalibrate what `exam` or `variation` difficulty actually means. Analyzing past exams lets Manta decipher *pedagogically* what the professor tests, how they structure multi-part questions, what traps/edge cases they favor (e.g., non-square matrices, missing hypotheses, True/False with counterexample), and which theorems get combined.
  2. **Always-on course awareness without raw syllabus bloat:** Raw college syllabi are 5–10 pages of mostly boilerplate (ADA/integrity/late policies). Compiling a syllabus into a compact **`courseBrief` (~250–400 tokens)** and past exams into a compact **`examProfile` (~300–500 tokens)** stored on `courses`—and placing both in **Zone A (the prompt-cached stable prefix)** of the Orchestrator dossier—gives every turn rich course/professor grounding at near-zero token cost.
  3. **No "reserve unseen" lock complexity:** Per owner direction, Manta should read `past_exam` files freely and generate *fresh, similar* professor-style problems rather than locking past exams away.
- **How:**
  1. **Schema additions (v21):**
     - Expand `files.role` to allow `'material' | 'syllabus' | 'textbook' | 'past_exam' | 'homework' | 'solutions'` (keeping `'material'` valid for backward compatibility with legacy archives; only `'solutions'` is excluded from `search_files`/`read_pages`).
     - Add `files.sourceTag TEXT CHECK(sourceTag IS NULL OR sourceTag IN ('same_prof','other_prof'))` (optional provenance tag for `past_exam` / `homework` files).
     - Add `courses.courseBrief TEXT` (max ~2,000 chars / ~400 tokens) and `courses.examProfile TEXT` (max ~2,500 chars / ~500 tokens) — plain Markdown text, learner-editable.
  2. **Syllabus Compiler (`POST /api/courses/:courseId/compile-brief`):**
     - Reads all `role = 'syllabus'` files for `courseId` (using `coalesce(pages.markdown, pages.text)`).
     - Single low/medium-effort LLM call returning strict JSON:
       - `courseBrief`: concise bulleted summary of course scope, chapter/topic sequence, textbook & notation conventions, and grading weights (stripping administrative boilerplate).
       - `proposedMilestones`: extracted `quiz` / `midterm` / `final` dates, titles, weights, and inferred `scopeSections` (returned to the UI for propose-then-accept import into `milestones`, never auto-inserted).
     - Saves `courseBrief` on `courses` and returns `{ courseBrief, proposedMilestones }`.
  3. **Past Exam Analyzer (`POST /api/courses/:courseId/analyze-exams`):**
     - Reads all `role = 'past_exam'` files for `courseId` (labeling `same_prof` vs. `other_prof` so the learner's own professor carries higher weight).
     - Single LLM pass synthesizing `examProfile` covering:
       - **High-frequency skills & chapter weights** (what actually gets tested most)
       - **Theory vs. Computation balance & favorite formats** (e.g., True/False + counterexample, short proofs, multi-part scaffolded problems, unlabeled recognition)
       - **Recurring traps & edge cases** (e.g., forgetting hypotheses, boundary cases, non-standard domains)
       - **Exam-level difficulty anchors** (what `exam` and `variation` genuinely look like in this class)
     - Optionally returns `missingTargetSuggestions` (high-frequency exam skills not yet in `targets`) for propose-then-accept addition.
     - Saves `examProfile` on `courses`.
  4. **Manual Edit Endpoint (`PATCH /api/courses/:courseId/context`):** Lets the learner directly edit or clear `courseBrief` and `examProfile`.
  5. **Runtime Data Flow:**
     - `buildSemesterDossier()` (`src/server/dossier.ts`) injects `courseBrief` and `examProfile` for active courses at the top of **Zone A** (stable prompt-cached prefix).
     - `coursesNote` (`src/server/library.ts`) labels each file with its role (`[syllabus]`, `[textbook]`, `[past_exam · same_prof]`, `[homework]`), so the Orchestrator and sub-block tutor can call `search_files`/`read_pages` on `past_exam` files to reference real problem structure when drafting fresh, similar problems.
     - **Timed Mock Quizzes (`src/server/mock-quizzes.ts`)** and **`exam`/`variation` study card generation** receive the course's `examProfile` and explicitly instruct the model to craft *new, unseen* problems matching the professor's style, notation, and traps (never copying a past exam problem verbatim).
- **Consequences & Edge Cases:**
  - `role = 'solutions'` remains strictly excluded from `search_files`, `read_pages`, `compile-brief`, and `analyze-exams`.
  - Keep `courseBrief` and `examProfile` hard-capped (~2,000 / ~2,500 chars) so they never bloat Zone A.
  - Export/import must round-trip `courses.courseBrief`, `courses.examProfile`, `files.sourceTag`, and the expanded `files.role` values.
- **Verification:** Unit tests verifying `files.role` filtering (`past_exam` searchable, `solutions` blocked), `compile-brief` and `analyze-exams` persistence with mocked provider, Zone A inclusion + prefix stability, and `examProfile` injection into Mock Quiz generation.

---

## Track 4: College Milestones, Calendar, Timed Mock Quizzes & Flexible Session Duration

*(Explicitly out of scope per owner direction: do NOT build a manual "Log Missed Paper HW/Quiz" post-mortem flow, do NOT build a "5-Minute Rescue / Autopilot Start" shortcut, do NOT build a daily study-streak/activity heatmap, and do NOT build a "Reserve past exam as unseen" lock.)*

### 4.1 Graded Milestones (`milestones` Table) & Deterministic Priority Ramp
- **Files:** `src/server/milestones.ts` (new), `src/server/dossier.ts`, `src/server/planning-tools.ts`, `src/server/study-store.ts`, `src/server/runtime.ts`
- **Why:** College courses run on scoped, weighted checkpoints (weekly quizzes on Ch. 3.1–3.3, Midterm 1 on Ch. 1–4, cumulative Final). Generic task deadlines and free-text `studyMemory` notes do not link a quiz/exam to its exact in-scope `sections`/`targetIds`, so the Orchestrator cannot automatically shift priorities as a quiz or exam approaches.
- **How:**
  1. Add `milestones` table (see Schema Migration v21): `id`, `courseId`, `kind` (`'quiz' | 'midterm' | 'final' | 'homework'`), `title`, `date` (`YYYY-MM-DD`), `scopeSectionsJson` (JSON array of section strings), `scopeTargetIdsJson` (JSON array of explicit `targetIds`, optional), `weight` (optional number 0–100), `notes` (optional text), `archived` (0/1), `createdAt`.
  2. REST API in `src/server/milestones.ts`:
     - `GET /api/milestones` (returns active milestones ordered by `date ASC` with computed `readiness` radar payloads)
     - `POST /api/milestones`, `POST /api/milestones/batch` (used by syllabus import), `PATCH /api/milestones/:id`, `DELETE /api/milestones/:id`
     - `GET /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD` (returns milestones + dated tasks + daily due-review target counts for the Calendar page).
  3. **Deterministic Priority Ramp (injected into `dossier.ts` `Priority signals` and `planning-tools.ts`):**
     - **0–1 days before a Quiz/Midterm/Final (`night_before`):** Freeze brand-new material for that course; prioritize high-yield `missed`/`assisted` in-scope targets + short Blank-Page Recall checks.
     - **2–4 days before a Quiz (`quiz_ramp`):** Boost that quiz's exact in-scope sections to top priority (Blank-Page Recall + 1–2 unlabeled `standard`/`exam` problems + suggest 1 Timed Mock Quiz), while still keeping the 1 old-material retention slot intact.
     - **5–14 days before a Midterm/Final (`exam_ramp`):** Weight Session Plan toward in-scope `untested` and `missed` targets, surface weak prerequisites (`target_links`), and escalate `standard`-only targets to `exam`/`variation` difficulty.
- **Consequences & Edge Cases:** Milestones with empty `scopeSections` and `scopeTargetIds` default to all non-excluded targets in `courseId` (ideal for cumulative Finals).
- **Verification:** Unit tests in `tests/unit/milestones.test.ts` verifying `night_before`, `quiz_ramp`, and `exam_ramp` priority windows and scope resolution.

### 4.2 Honest Milestone Readiness Radar (Deterministic Query)
- **Files:** `src/server/milestones.ts`, `src/server/dossier.ts`
- **Why:** Instead of a fake "85% mastery" percentage, the learner needs one brutally honest, deterministic go/no-go readout per upcoming quiz/exam so they can trust the system without self-tracking.
- **How:**
  1. Implement `computeMilestoneReadiness(db, milestone, now)` in `src/server/milestones.ts`:
     - Resolve all in-scope `targets` (union of `scopeTargetIds` and targets matching `scopeSections` in `milestone.courseId`; or full course if cumulative/empty).
     - Fold current schedules via `allSchedules(db, now)` and compute:
       - `total`: total in-scope targets
       - `examReady`: targets with `status === 'independent'` (or `delayed`) AND (`maxIndependentDifficulty` in `['exam', 'variation']`, or `'standard'` for `definition`/`theorem` recall targets)
       - `standardOnly`: `independent` targets whose `maxIndependentDifficulty` is only `'foundational'` or `'standard'` (not yet exam-tested)
       - `weak`: targets with `status IN ('missed', 'assisted')`
       - `untested`: targets with `status === 'untested'`
       - `theory`: `{ ready, total }` and `computation`: `{ ready, total }`
       - `mockQuizzes`: `{ count, lastAt, lastScoreSummary }` (from completed mock quizzes linked to this milestone).
  2. Surface compact 1-line readiness summaries for upcoming milestones (within 21 days) inside `dossier.ts` `Priority signals`.
- **Consequences & Edge Cases:** Purely derived from SQLite `observations`—disputing a grade or completing a cold exam-level problem updates the Readiness Radar instantaneously.
- **Verification:** Unit test verifying that passing a `foundational` problem increments `standardOnly` (never `examReady`), while passing an `exam`/`variation` problem increments `examReady`.

### 4.3 15-Minute Timed Mock Quizzes (Lightweight M12)
- **Files:** `src/server/mock-quizzes.ts` (new), `src/server/chat.ts`, `src/server/assessment.ts`, `src/server/reviews.ts`, `src/server/study-store.ts`
- **Why:** Untimed study does not train `recognition` (identifying which theorem/method applies on an unlabeled problem) or `pacing` under time pressure. Running a 15-minute Timed Mock Quiz 1–2 days before a real quiz/exam is one of the highest-leverage college study habits.
- **How:**
  1. Add `mock_quizzes` table (see Schema Migration v21): `id`, `milestoneId` (optional FK), `courseId`, `title`, `durationSec` (default `900` = 15m, configurable 10–60m), `status` (`'sitting' | 'submitted' | 'graded'`), `startedAt`, `deadlineAt`, `submittedAt`, `problemsJson` (2–4 unseen, unlabeled problems mapped to target IDs + difficulty `'exam'`), `answersJson`, `gradingJson`.
  2. **Generation (`POST /api/mock-quizzes`):** Accepts either `milestoneId` or `{ courseId, sections?, targetIds? }`, selects 2–4 in-scope targets (preferring `due`, `standardOnly`, or `untested` targets across mixed sections), passes the course's `examProfile` (if available) so problems match the professor's style/traps, and drafts concise, fresh, unlabeled quiz-style problems (checking `attempts.promptAsShown` to avoid repeating exact previously seen problems).
  3. **Strict server-side `sitting` enforcement:**
     - `deadlineAt = startedAt + durationSec * 1000` is persisted in SQLite so the timer survives page reloads.
     - While `status === 'sitting'`, the server rejects hints, Scratch requests scoped to the quiz, `search_files`, `read_pages`, and `historyTools`.
     - At `deadlineAt` (or when learner clicks `Submit Quiz`), answers freeze (`status = 'submitted'`).
  4. **Batch Grading & M9 Integration (`POST /api/mock-quizzes/:id/submit`):**
     - Creates real `attempts` (`revision = 0`, `difficulty = 'exam'`, `mode = 'mock_quiz'`) for each problem and runs a single grading pass via `record_observations`—logging `outcome`, `help: 'independent'`, and `failureMode` (`pacing` if unanswered/incomplete at cutoff, `recognition`, `proof_gap`, `execution`, `recall`).
     - Observations commit atomically into M8/M9, immediately updating schedules, Readiness Radar, Course Readiness Heatmap, and tomorrow's Session Plan.
- **Consequences & Edge Cases:** Never allow retroactive answer edits after `submittedAt`/`deadlineAt`. Never leak solution hints before submission.
- **Verification:** Unit tests verifying server-side cutoff enforcement, reload survival of `deadlineAt`, blocking of hints/library tools during `sitting`, and atomic M9 observation commits on grading.

### 4.4 Flexible Session Duration Slider (`15m` to `12h+`) & Marathon-Day Phased Planning
- **Files:** `src/shared/chat.ts`, `src/server/runtime.ts`, `src/client/main.tsx`, `src/client/personal.ts`
- **Why:** College study days vary wildly—some days are 30 minutes between classes, while pre-exam days or weekends can be 2, 4, 8, or 10+ hours. Fixed `25m / 45m / 90m` chips are too rigid and force the planner to under-scope long study days.
- **How:**
  1. Replace the fixed `25m / 45m / 90m` preset chips on the empty-session **Plan my session** hero card with a **flexible Duration Slider** (`15m` up to `12h` = `720m`, plus a compact editable numeric readout for custom durations).
     - Use ergonomic non-linear/stepped ticks: `15m` increments from `15m → 2h` (`120m`), and `30m` increments from `2h → 12h` (`720m`).
     - Remember the last used slider value in `localStorage` (default `60m`).
  2. Update `PlanSessionOptions.minutes` validation in `src/shared/chat.ts` to allow `15..720` (instead of small fixed bounds).
  3. Update **PHASE 3 & PHASE 4** of the Deep Briefing prompt in `src/server/runtime.ts` so plans scale cleanly with duration:
     - **Short (`15m – 60m`):** 2–3 focused steps (e.g., 1 retention check + 1–2 core blocks).
     - **Medium (`1.5h – 3h`):** 3–5 steps grouped into 2 phases (e.g., `Retention · Old Material` + `Core Focus`).
     - **Marathon (`3.5h – 12h`):** 5–10 steps organized into clear `groupTitle` study phases (e.g., `Phase 1 · Retention Warmup`, `Phase 2 · Core Theory & Proofs`, `Phase 3 · Exam-Level Practice`, `Phase 4 · Timed Mock Quiz / Synthesis`) with realistic pacing—still offering **only Step 1** via `offer_study_card` so the learner starts cleanly without overwhelm.
- **Consequences & Edge Cases:** Keep `offer_task` max items at `12` (already supported in `runtime.ts:374`) so marathon days fit comfortably within existing validation.
- **Verification:** Unit tests verifying `PlanSessionOptions.minutes` accepts `15` through `720` and rejects invalid values; E2E test interacting with the slider at `30m`, `2h`, and `8h`.

---

## Track 5: Operational Polish & Verification

### 5.1 Live-Provider Narrative Compile Verification, Barrier Feedback & Legacy Cleanup
- **Files:** `src/server/sessions.ts`, `src/client/personal.ts`, `src/client/main.tsx`
- **Why:** As noted in `docs/milestones/session-orchestration.md`, `defaultCompileNarrative` has only been tested with mocks; reasoning models on OpenRouter/Codex can occasionally wrap JSON in prose or exceed low-effort token budgets. Additionally, users need clear feedback if the 25s compile barrier times out and an easy way to clear old legacy paused blocks.
- **How:**
  1. Harden `parseNarrativeJson()` in `src/server/sessions.ts` against markdown fences, trailing commas, or leading commentary, and run one manual opt-in live-provider check (never in CI) to verify real OpenRouter/Codex output.
  2. Surface a quiet barrier-timeout note in `SessionBriefingWidget` (see **Track 6.5**).
  3. Add a bulk `POST /api/sessions/close-paused` endpoint (wired to a `ConfirmDialog` button in the sidebar; see **Track 6.6**) to cleanly archive/close legacy paused Orchestrator blocks.

### 5.2 Supernote Quick-Check Relay (`"How is this so far"` Full-Page Auto-Submit)
- **Files:** `src/server/relay.ts`, `tests/relay.test.ts` (plus external Supernote plugin companion button)
- **Why:** Currently `relay.ts` supports three `payloadType` values: `'ask'` (lasso crop, auto-submits with hardcoded `DEFAULT_PROMPT = 'Check my handwriting on this page.'`), `'attach'` (full page, stages as an attachment waiting for the user to type and send), and `'page'` (background page cache, never submits). While working through a math problem on Supernote, the user often wants an instant mid-work sanity check on the whole page without lassoing or walking over to the keyboard to type a prompt.
- **How:**
  1. **Manta Server (`src/server/relay.ts`):**
     - In `maybeAutoSubmit()` (`relay.ts:289`), accept an optional sanitized `delivery.prompt` string when `common.payloadType === 'ask'`:
       - Validate `typeof delivery.prompt === 'string'`, collapse/trim whitespace, cap at 280 chars, and fall back to `DEFAULT_PROMPT` (`'Check my handwriting on this page.'`) if omitted or empty.
       - Persist nothing extra in `relay_receipts` (zero schema change — the chosen `promptText` is already saved on the created `turns` row via `store.beginRelay({ ..., text: promptText })`).
     - Keep full-page `ask` (`bbox` omitted or `null`) working seamlessly — `isValidBbox(delivery.bbox)` (`relay.ts:67-75`) already returns `true` for `undefined`/`null`.
     - Preserve **all** existing auto-submit safety guards unchanged: `payloadType === 'ask'`, `attempt === 1`, `queuedMs <= 15_000`, `dryRun !== true`, unambiguous active block, `target.mode !== 'exam'` (also blocks during active Timed Mock Quizzes), no pending turn, vision-capable model available, and never mutates the browser composer draft. If any guard fails, fall back cleanly to staging the receipt (`state = 'staged'`) without auto-submitting.
     - **Preserve M8 Cold-Attempt Integrity:** Do **not** exempt `"How is this so far"` turns from `assessment.ts:36-44, 102-105`. Sending a mid-work check on a cold-attempt block creates a tutor reply, which legitimately auto-downgrades any later `independent` self-rating on that block to `unknown` so assisted work can never masquerade as unaided mastery.
  2. **Supernote Plugin Companion Button (External Plugin Repo):**
     - Add a one-tap button directly next to the existing `attach` ("send page as attachment") button using a visually related icon (e.g., same page glyph with a small check/send badge so it is immediately distinct from attach-only).
     - On tap: capture the full current page (`bbox` omitted/`null`) and emit a relay payload with `type: 'ask'` and `prompt: 'How is this so far'` (alongside standard `deliveryId`, `captureId`, `pagePngBase64`, `noteName`, `pageKey`, `pageNum`, `queuedMs`, `attempt: 1`).
     - Do not populate or focus the web composer; Manta receives the `ask` delivery, submits it directly into the active study block, and streams the reply immediately.
  3. **Tests (`tests/relay.test.ts`):**
     - Verify full-page `type: 'ask'` with `bbox: null` and `prompt: 'How is this so far'` auto-submits using that exact prompt text.
     - Verify missing/empty `prompt` falls back to `DEFAULT_PROMPT` and overly long `prompt` is clamped to 280 chars.
     - Verify `type: 'ask'` with `prompt` still stages without auto-submitting when a turn is pending, `queuedMs > 15_000`, `attempt > 1`, or `target.mode === 'exam'`.

### 5.3 Full-Visibility Context Inspector & Debugging Diagnostics
- **Files:** `src/shared/chat.ts`, `src/server/chat.ts`, `src/server/dossier.ts`, `src/server/runtime.ts`
- **Why:** Manta's core anti-pollution guarantee depends on keeping cold attempts, mock quizzes, `solutions` files, and evicted turns strictly outside the model's context—and keeping Zone A byte-identical for 50x prompt caching. Currently, `ContextSnapshot` (`src/shared/chat.ts:56-62`) only captures the surviving messages and raw system string *after* a turn runs, hiding what was trimmed/excluded, why it was dropped, per-section token spend, and whether Zone A's cache prefix stayed stable.
- **How:**
  1. **Extend `ContextSnapshot` (`src/shared/chat.ts`):** Keep existing fields (`system`, `messages`, `tools`, `images`, `limit`) backward-compatible and add optional structured diagnostics:
     - `mode: 'live_turn' | 'preview'`
     - `meta: { blockId: string; role: string; provider: Provider; model: string; effort: Effort; coldAttempt: boolean; assistanceUsed: boolean; barrierWaitMs?: number; capturedAt: number }`
     - `budget: { reserve: number; totalEstimated: number; breakdown: { system: number; zoneA: number; zoneB: number; recaps: number; keptHistory: number; currentTurn: number; images: number }; actualUsage?: { input: number; cacheRead: number; cacheWrite: number; output: number; seconds: number; usd: number | null; billed: boolean } }`
     - `cache: { zoneAHash: string | null; previousZoneAHash: string | null; prefixStatus: 'stable' | 'changed' | 'first_turn' | 'na'; cacheHitPct: number | null }` (short `sha256` prefix of Zone A tracked per block in server memory so consecutive turns immediately report `stable` vs. `changed`).
     - `channels: ContextChannel[]` — explicit inventory of every context source, whether included, partially included, or excluded:
       - `{ id: string; label: string; group: 'zoneA' | 'zoneB' | 'block' | 'tools'; status: 'included' | 'partial' | 'excluded'; includedCount?: number; totalCount?: number; estimatedTokens: number; reason?: string; items?: { id?: string; label: string; included: boolean; estimatedTokens?: number; reason?: string; preview?: string }[] }`
       - Covers: `Zone A: Learner Profile`, `Zone A: Course Briefs`, `Zone A: Exam Profiles`, `Zone A: Study Memory`, `Zone A: Session Digests`, `Zone B: Due Reviews & Neglect`, `Zone B: Milestones & Priority Signals`, `Zone B: Active Tasks`, `Finished Card Recaps`, `Sub-Block Carryover`, `Library & History Tools`, and `Solutions Files` (always `excluded` with `reason: 'role=solutions (never injected)'`).
     - `transcript: ContextTranscriptItem[]` — full chronological block history plus synthetic context messages (`problem`, `recap`, `pointer`, `toolResult`), where every item carries `{ role, text, ordinal?, inContext: boolean, estimatedTokens: number, excludedReason?: 'pair_cap' | 'token_budget' | 'superseded' }`.
     - `toolCalls?: { name: string; durationMs: number; ok: boolean; resultSummary: string }[]` — tool executions recorded during that turn.
     - `systemZones?: { basePrompt: string; zoneA: string; zoneB: string }` — allows the UI to inspect exact Zone A vs. Zone B boundaries without guessing.
  2. **Populate Diagnostics in `buildContextChat()` & `buildSemesterDossier()` (`src/server/chat.ts`, `src/server/dossier.ts`):**
     - Have `buildContextChat()` return metadata on omitted turns (`start.history` entries dropped by `pair_cap` or `token_budget`) alongside `kept`, rather than discarding them silently.
     - Have `buildSemesterDossier()` emit per-channel token counts and omitted items (e.g., older closed session digests beyond the 5–7 window, expired/archived `studyMemory` notes, or `solutions` files) so the Context drawer can render them greyed out with exact counts and reasons.
  3. **Zero-Cost Preview Endpoint (`GET /api/blocks/:id/context-preview`):**
     - Runs the exact same read-only `buildSemesterDossier()` + `buildContextChat()` assembly for the target block using the user's current model/effort selection (without calling any LLM or mutating DB state) and returns a `ContextSnapshot` with `mode: 'preview'`.
     - Lets the user inspect context boundaries, cache prefix hash, and cold-attempt isolation *before* sending a paid prompt.

---

## Track 6: Detailed UI & Interaction Specifications

All UI additions MUST follow `docs/design.md`: semantic CSS variables only (zero hardcoded hex colors), Source Sans 3 for prose/titles, JetBrains Mono for badges/actions/metadata, accessible focus rings and Escape dismissal, `ConfirmDialog` (`role="alertdialog"`) for destructive/bulk confirmations, reduced-motion compliance, and responsive layouts tested at `1440×900`, `1280×720`, and `390×780`.

### 6.1 Course Materials Hub & PDF/Image → Markdown + LaTeX Conversion UI (`src/client/Courses.tsx`, `src/client/style.css`)
Inside each Course's **`Files & LaTeX MD`** tab:

- **Top Card — Compiled Course Context (`Course Brief` & `Exam Profile`):**
  - Collapsible two-section card showing what is always-on in the Orchestrator's Zone A context:
    1. **`Course Brief (from Syllabus)`** — displays token count badge (e.g., `~310 tok`), compiled summary, `Compile from syllabus` button (enabled when a `syllabus` file exists), and inline `Edit` toggle. When compiling returns `proposedMilestones`, opens a compact checklist modal (*"Add 4 exam/quiz dates to Calendar?"*) so the learner accepts with one click.
    2. **`Professor Exam Profile (from Past Exams)`** — displays token count badge (e.g., `~420 tok`), compiled summary of high-frequency topics, formats, and traps, `Analyze past exams` button (enabled when `>= 1` `past_exam` file exists), and inline `Edit` toggle.
- **Categorized Upload & File Buckets:**
  - Upload control includes a compact role selector (`Syllabus` | `Textbook & Notes` | `Past Exam` | `Homework` | `Solutions`) plus an optional `Same prof` / `Other prof` toggle when `Past Exam` is selected.
  - Files are grouped cleanly under those 5 collapsible headers (empty headers stay compact/collapsed).
  - `Past Exam` rows display their `Same prof` / `Other prof` muted pill; `Solutions` rows always render a lock icon + `Solutions · Hidden from tutor` pill (even after LaTeX MD conversion).
- **Per-File Conversion Status Pills (JetBrains Mono, compact):**
  - `Raw` — muted outline pill (`border: 1px solid var(--line)`).
  - `Converting 14/42…` — pulsing accent dot (matching `.dot-ending`) + a thin `2px` determinate progress bar directly underneath the file row (width = `convertedPages / totalPages * 100%`, `background: var(--primary)`), paired with an inline `Cancel` button. Canceling preserves committed pages and transitions to `Partial 14/42` (or `Raw` if 0 completed).
  - `LaTeX MD` — steel-blue tinted pill (`--study-bg` / `--study-text`); clickable to open the Page Inspector.
  - `Partial 30/42` — neutral pill paired with a `Continue` button.
  - `Failed` — muted `--danger` pill paired with a `Retry` button and an expandable 1-line error note.
- **Smart Conversion Trigger:**
  - **Images & short PDFs (`<= 15` pages — syllabi, past exams, worksheets):** Auto-start conversion on upload when a vision model is connected; show the live progress bar and `Cancel` immediately.
  - **Large PDFs (`> 15` pages — textbooks):** Remain `Raw` on upload with a `Convert to LaTeX MD` action button. Clicking it expands a compact inline panel with three modes: **By chapter** (checkboxes from `files.outlineJson`), **Page range** (`From` / `To`), or **All pages**, showing exact page count before confirming.
- **Side-by-Side Page Inspector Modal/Drawer:**
  - Opens when clicking `LaTeX MD`, `Partial`, or a `Preview` icon on a file row.
  - Desktop (`> 800px`): two-column split — **Rendered Markdown + KaTeX** on the left (using existing `Prose.tsx` KaTeX renderer) and **Original image / PDF page** on the right.
  - Mobile (`<= 800px`): clean `Markdown` | `Original` segmented tab switcher.
  - Header controls: page jumper (`Prev` / `Page N of M` / `Next`), `Copy Markdown`, and `Re-convert page` (single-page retry with inline spinner).

### 6.2 Courses Drawer: PDF Outline & "Extract Targets" UI (`src/client/Courses.tsx`)
- **Collapsible Chapter Outline:** Any PDF with `outlineJson` renders a `Chapters (N)` disclosure directly under the file row. Each chapter row shows `Title · p.112–148` with quiet monospace actions: `Convert` (if not yet converted) and `Extract targets` (enabled once pages have Markdown+LaTeX or raw text).
- **Propose-Then-Accept Target Extraction Drawer:**
  - While extracting, shows a compact progress line (*"Scanning Ch 4 (p.112–148) for definitions, theorems, procedures & proofs…"*).
  - Renders a grouped checklist by section/subsection. Each row contains:
    - Checkbox (pre-checked for new targets; unchecked with muted `Already tracked` badge for duplicates).
    - Monospace `kind` badge (`DEF`, `THM`, `PROC`, `PROB`, `PROOF`, `CONN`).
    - Inline-editable title + page citation (`p.118`).
    - Expandable `<details>` showing `countsWhen` rubric and any detected prerequisite chips.
  - Sticky footer: `Select all` / `Select none` links + primary `Add N targets` button. Escape closes and restores focus to the trigger.

### 6.3 Course Readiness Drill-Down & Preparedness Heatmap (`src/client/Courses.tsx`, `src/client/CourseReadiness.tsx` (new), `src/client/style.css`)
Selecting a course opens a focused workspace with a clean top tab toggle: **`Readiness`** (default once targets exist) | **`Files & LaTeX MD`**.

- **Top Card — Interactive Preparedness Heatmap (collapsible, default open):**
  - Header toggle: **`Skill Tiles`** | **`Type Matrix`** + compact semantic legend (`Untested`, `Weak`, `Std/Found.`, `Exam`, `Delayed` + `Due` border indicator).
  - **Mode A — `Skill Tiles` (GitHub-style competency grid):**
    - Every target in the course renders as one crisp `12×12px` rounded square (`gap: 3px`), clustered into small columns/blocks by **Chapter** with JetBrains Mono chapter labels (`Ch 1`, `Ch 2`, …) underneath.
    - **5-step semantic color ramp** (strictly Manta's neutral + steel-blue + muted danger tokens across all 4 themes; never a rainbow):
      - Level `0` (`untested`): `--raised` fill + `1px solid var(--line)`
      - Level `1` (`missed` / `assisted`): muted `--danger` tint
      - Level `2` (`independent` at `foundational`/`standard`): low-opacity `--primary` tint
      - Level `3` (`independent` at `exam`/`variation`, `1d–7d`): medium `--primary` tint
      - Level `4` (`delayed` at `exam`/`variation`, `14d–60d`): solid `--primary`
      - Any target currently `due === true` gets a crisp `1.5px` high-contrast outline.
    - **Interactive:** Hover/focus shows a monospace tooltip (`4.2 · Proof: Diagonalizability · Missed · proof_gap · Due today`). Clicking any tile selects its chapter in the rail, scrolls to that target in the detail panel, and expands its inline details.
  - **Mode B — `Type Matrix` (Chapters × Problem Types):**
    - Compact grid: Rows = Chapters (`Ch 1` … `Ch N`), Columns = **Theory** (`DEF`, `THM`, `PROOF`, `CONN`) | **Computation** (`PROC`, `PROB`).
    - Each cell displays `examReady/total` (or `—` if 0 targets of that kind) shaded by completion ratio (`--danger` tint if any target is `missed`/`assisted` and `0` are exam-ready).
    - Clicking any cell selects that chapter, switches the detail panel to `By Problem Type`, and highlights/expands that kind.
- **Course Header & Filter Strip:**
  - Compact monospace summary: `Exam-ready 18/42 · Theory 7/20 · Comp 11/22 · Due 4` + thin `6px` 4-segment readiness bar.
  - Filter chips: `All` | `Theory` | `Computation` | `Due` | `Needs Exam-Level` | `Weak` (filters both chapter rail counts and detail rows in real time).
- **Master-Detail Split (Desktop `> 800px`) / 2-Step Drill-Down (Mobile `<= 800px`):**
  - **Level 1 — Chapter / Section Rail (~280px left column; full-width list on mobile):**
    - Chapters sorted by `sortOrder` (textbook order). Each card shows:
      - Line 1: Chapter title + `Due N` badge (when `> 0`).
      - Line 2: Thin `3px` 4-segment readiness bar.
      - Line 3 (JetBrains Mono): `Theory 2/6 · Comp 5/5` + subtle imbalance pill (`Theory gap` / `Comp gap`) when one side is `>= 50%` passed and the other is `0%`.
    - Active chapter shows Manta's `2px` left accent rail.
  - **Level 2 — Section Detail Panel (right column, max `740px` measure; sticky `‹ All chapters` back bar on mobile):**
    - **Sticky Section Header:** Chapter title, `Exam-ready X/Y`, and three quiet scoped actions: `Practice weak`, `Recall` (bundles due chapter definitions/theorems into a Blank-Page Recall `check` block), and `Mock Quiz` (launches 15m Timed Mock Quiz scoped to this chapter).
    - **View Toggle:** **`By Subsection`** | **`By Problem Type`**.
      - *By Subsection:* Collapsible accordion cards per subsection (`4.1`, `4.2`, …; untagged targets under `General`). Auto-expands the first subsection with `Due` or `Weak` targets; collapses fully `Exam-ready` subsections with a subtle `✓`. Each header shows mini 4-segment bar, `Exam X/Y`, `Due N`, and hover/focus `Practice` button.
      - *By Problem Type:* Grouped into **Theory** (`Definitions`, `Theorems`, `Proofs`, `Connections`) and **Computation** (`Procedures`, `Problem Families`). Each row shows `Exam-ready / Total`, thin bar, `Due` badge, and dominant `failureMode` tag (e.g., `Proofs · 0/3 · top fail: proof_gap`), expandable inline.
  - **Level 3 — Target Row & Inline Inspection:**
    - *Collapsed row:* `kind` badge (`DEF`/`THM`/`PROC`/`PROB`/`PROOF`/`CONN`), title, M9 tier pill, highest passed difficulty badge (`Found.`/`Std`/`Exam`/`Var`), `Due` date, and quiet inline actions (`Recall` or `Practice`, plus `+ Plan`).
    - *Expanded inline disclosure (`<details>`):* `countsWhen` rubric, clickable source page chip (`notes.pdf · p.118` → opens Page Inspector at p.118), clickable `Prerequisites` chips (`✓ Def 4.1`, `○ Lemma 3.2 · untested`, `! Thm 3.5 · missed` — clicking jumps straight to that target), and compact `Recent Attempts` timeline (last 3–5 attempts, clickable to inspect the past block read-only).
- **Empty State & Draft Safety:**
  - If a course has 0 targets, show a centered prompt (*"No skills mapped for this course yet"*) with `Extract targets from PDF` and `+ Add target manually`.
  - Launching `Practice`, `Recall`, or `Practice weak` uses Manta's draft-safe start (never discards unsent composer text). Keyboard `↑`/`↓` navigates rows, `Enter`/`Space` expands, `Escape` closes drawers.

### 6.4 Study Cards, Difficulty Badges & Blank-Page Recall UI (`src/client/main.tsx`, `src/client/StudyBlocks.tsx`, `src/client/AssessmentFeedback.tsx`)
- **Difficulty Pill on Offer Cards & Active Block Header:**
  - Every `study-card` offer and active study block header shows a compact monospace difficulty pill (`Foundational` | `Standard` | `Exam` | `Variation`) beside the card kind (`Lesson` | `Problem` | `Quick Check`).
  - On the **offer card** (before clicking `Start`), provide a quiet segmented pill/dropdown allowing the learner to step difficulty up or down before launching (persisted into `study_cards.difficulty` on Start). Once started, the header pill is read-only.
- **Blank-Page Recall (`check`) Surface:**
  - Active block header displays `● Blank-Page Recall` + timer + compact progress indicator (`1 of 3`) when multiple due definitions/theorems are bundled into one warmup block.
  - Strict cold canvas: zero hints, zero formula previews, and collapsed brief until after submission.
  - **Post-submit Rubric Breakdown (`AssessmentFeedback.tsx`):** For `recall` observations, render a compact 4-item structured status row (`Hypotheses`, `Quantifiers`, `Conclusion`, `Nonexample`) derived from the observation reason/outcome with crisp pass/missing icons, keeping the dispute/override button intact.

### 6.5 Session Plan, Duration Slider & Deep Briefing Widget (`src/client/Today.tsx`, `src/client/main.tsx`, `src/client/SessionBriefingWidget.tsx`)
- **Session Duration Slider (replaces `25m / 45m / 90m` chips on the empty-session briefing hero card):**
  - Clean horizontal range slider spanning **`15m` → `12h`** (stepped: `15m` increments up to `2h`, `30m` increments from `2h` to `12h`), styled with semantic tokens (`--primary` fill track, crisp thumb with focus ring).
  - Displays a live JetBrains Mono readout beside the slider (e.g., `1h 30m`, `4h`, `8h`), clickable to type an exact custom duration, plus subtle tick labels (`30m`, `2h`, `4h`, `8h`, `12h`) underneath.
  - Paired with the existing `Fresh` / `Tired` energy toggle and primary `Plan my session` button.
- **Retention Slot Styling:** In `Today.tsx`, tasks with `groupTitle` matching `Retention` / `Old Material` render with a subtle refresh icon next to the group header and stay visually distinct without taking extra vertical space. Expanding the task shows the deterministic rationale (*"Overdue 4d · last failure: proof_gap · 2 targets combined"*).
- **Compile-Barrier Timeout Notice:** If `awaitCompiling` hits its 25s timeout during `Plan my session`, the settled `SessionBriefingWidget` summary bar displays a subtle muted note (*"Planned from deterministic summary while previous session finishes compiling"*)—never an intrusive modal error.

### 6.6 Rollover Banner, Memory Page & Sidebar Polish (`src/client/main.tsx`, `src/client/Memory.tsx`)
- **Study-Day Rollover Banner (`main.tsx`):** When `workspace.staleSessionDay` is non-null, render a slim, dismissible neutral bar at the top of the `740px` Orchestrator stream: *"Session from Mon Dec 14 · [Wrap up & start today]"* + `×` dismiss. Never steals focus from the composer or clears an unsent draft.
- **Memory Page — Study Memory (`Memory.tsx`):**
  - Header shows `Active (N/20)` alongside a collapsible `Archived / Expired (M)` drawer (with `Restore` and `Delete` actions per archived note).
  - Each active note displays `Saved YYYY-MM-DD`, an optional inline-editable `Expires YYYY-MM-DD` pill, and a clickable provenance chip (`Session · #4`) when `sourceBlockId`/`sourceOrdinal` is present.
- **Memory Page — Past Sessions & Closed Session Banner (`Memory.tsx`, `main.tsx`):**
  - Failed digests (`state === 'failed'`) show a muted `--danger` pill (`Narrative compile failed`) + an inline `Retry compile` button (switching to pulsing `Compiling…` while the recompile job runs).
  - Expanded session digests display a compact `Session Plan: X/Y done` line from `summary.tasks` alongside `openThreads` and `nextCue`.
- **Sidebar Legacy Cleanup (`main.tsx`):** When legacy paused Orchestrator sessions exist under the collapsible *Paused sessions* section, place a quiet `Close all` button in that section header that opens Manta's in-app `ConfirmDialog` before calling `POST /api/sessions/close-paused`.

### 6.7 Dedicated Calendar Page, Readiness Radar & Timed Mock Quiz UI (`src/client/Calendar.tsx` (new), `src/client/MockQuiz.tsx` (new), `src/client/main.tsx`)
- **Navigation Entry:** Add a **Calendar** link/tab alongside `Memory`, `Courses`, and `Settings` in the sidebar/header navigation.
- **Calendar Page (`src/client/Calendar.tsx`):**
  - **Top bar:** Month switcher (`‹ Prev` / `December 2026` / `Next ›`), `Today` jump, view toggle (`Month` | `Agenda` — defaults to `Agenda` on mobile `<= 800px`), course filter dropdown, and primary `+ Add milestone` button.
  - **Month Grid:** Neutral bordered cells (`--side` / `--line`), highlighting today's study date with `--primary` outline. Each day shows compact monospace pills color-coded semantically:
    - `Midterm` / `Final` — strong accent pill
    - `Quiz` — steel-blue `--study-*` pill
    - `HW` / task deadline — muted neutral pill
    - Subtle bottom dot/count (`3 due`) showing scheduled M9 review volume for that day.
  - **Upcoming Milestones & Readiness Radar Panel (right column on desktop, stacked above/below on mobile):**
    - Lists upcoming Quizzes, Midterms, and Finals in chronological order with days-remaining countdown (`in 3d`, `tomorrow`).
    - Clicking any milestone expands/focuses its **Readiness Radar Card**:
      - Header: Course · Milestone title · Date · Priority status pill (`Quiz ramp` / `Exam ramp` / `Night before`).
      - 4 clean horizontal breakdown rows (JetBrains Mono counts + subtle proportional bars):
        1. `Exam-level independent` — e.g. `8 / 14`
        2. `Standard / Foundational only` — e.g. `3` *(needs exam-level pass)*
        3. `Missed / Assisted` — e.g. `2`
        4. `Untested` — e.g. `1`
      - Split footer: `Theory 6/8 · Computation 5/6` + `Mock quizzes passed: 1`.
      - Two direct actions: `Start 15m Mock Quiz` (launches scoped Timed Mock Quiz) and `Study weak targets` (opens active Orchestrator with a scoped prompt for this milestone).
  - **Add/Edit Milestone Dialog:** Accessible modal (`role="dialog"`, Escape closes) with Course selector, Kind (`Quiz` | `Midterm` | `Final` | `Homework`), Title, Date (`YYYY-MM-DD`), optional Weight (`%`), and Scope selector (checkboxes of the course's sections from `section_targets`, or `Full course / Cumulative`).
- **Timed Mock Quiz Surface (`src/client/MockQuiz.tsx`):**
  - **Header bar:** `● Timed Mock Quiz · [Milestone Title]` + live monospace countdown timer (`14:22`, shifting to `--danger` under `2:00`) + `Submit Quiz` button (confirmed via `ConfirmDialog` if questions are blank).
  - **Strict sitting layout:** Single centered `740px` column displaying Problems 1–N with clean KaTeX rendering, a text/math answer box (or image upload for handwritten work) per problem, and **zero** hint buttons, Scratch button, or library drawer access while `status === 'sitting'`.
  - **Post-submit Grading View:** Once submitted or auto-frozen at `00:00`, shows per-problem feedback, `outcome` + `failureMode` badges (`pacing`, `recognition`, `proof_gap`, `execution`, `recall`), updated M9 next-review dates, and a `Return to Session` button.

### 6.8 Context Inspector & Debugging Drawer UI (`src/client/ContextDrawer.tsx` (new), `src/client/main.tsx`, `src/client/style.css`)
Replaces the minimal inline `Context window` drawer in `src/client/main.tsx:3357-3386` with a dedicated, high-signal debugging drawer (`width: min(620px, 100%)`) adhering strictly to `docs/design.md` semantic tokens (zero hardcoded hex colors, Source Sans 3 prose, JetBrains Mono metrics/badges, Escape-to-close, responsive at `1440×900`, `1280×720`, and `390×780`):

- **Sticky Drawer Header:**
  - Title (`Context Inspector`) + compact segmented mode switch (`Last turn` | `Preview next turn`) + quiet icon buttons (`Refresh preview`, `Copy debug JSON`, `Close`).
  - **Zero-empty-state default:** If no turn has been sent in the active block yet, automatically fetch `GET /api/blocks/:id/context-preview` and open on `Preview next turn` instead of showing an empty placeholder.
- **Row 1 — Block & Isolation Telemetry Strip:**
  - Single-row wrapping strip of compact monospace pills (`var(--raised)`, `1px solid var(--line)`):
    - `Role` (`Orchestrator` | `Lesson` | `Practice` | `Recall` | `Mock Quiz`)
    - `Model · Effort` (e.g. `deepseek-v4.1-flash · med`)
    - `Isolation` pill — highlighted subtly when `coldAttempt` or `mock_quiz` is active (`Cold attempt · isolated`) vs. standard (`Standard context`)
    - `Assistance` (`None` vs. `Used — independent disabled`)
    - `Compile barrier` (shown only when `barrierWaitMs > 0`, e.g. `Barrier 180ms`)
- **Row 2 — Stacked Token Budget Bar & Prompt-Cache Health Card:**
  - **Proportional Stacked Bar:** Thin horizontal bar (`height: 8px`, rounded) segmented by semantic tokens (`System`, `Zone A`, `Zone B`, `Recaps`, `Kept History`, `Turn + Images`, `Reserve`) against `limit`, with a compact JetBrains Mono legend beneath showing exact estimated token counts and `% of window`.
  - **Provider Actuals & Cache Health Row:**
    - When viewing `Last turn` with `actualUsage`: displays `Actual input`, `Cache read`, `Output`, `Latency`, and `Cost`.
    - **Zone A Cache Health Pill:** Shows short prefix hash + status:
      - `Prefix STABLE (a1b2c3) · 86% cache hit` (neutral/positive semantic accent)
      - `Prefix CHANGED (a1b2c3 → d4e5f6)` (muted warning token — immediately flags accidental Zone A cache-busting)
      - `Prefix N/A (non-Orchestrator)` on isolated sub-blocks
- **Section 1 — Context Sources & Exclusions (Included vs. Greyed Out):**
  - Header with filter pills (`All` | `In context` | `Outside context`) so the user can either scan the full picture or isolate only what was excluded.
  - Grouped under three compact sub-headers: `Zone A (Static · Cached)`, `Zone B (Dynamic)`, and `Block & Tools`.
  - **Included / Partial channels:** Full-contrast rows showing label, item ratio (`5/8 included`), and `~tokens`. Expanding a `partial` row (e.g. `Session Digests` or `Study Memory`) lists the active items at full contrast, then a subtle `Outside context` divider, followed by the omitted items **greyed out** (`opacity: 0.48`, `1px dashed var(--line)` border, monospace reason pill such as `Outside context · 5-digest cap` or `Expired 2026-12-10`)—all still expandable to inspect their exact text.
  - **Excluded channels:** Rendered **greyed out** (`opacity: 0.48`, dashed border, `0 tok`) with an explicit monospace reason pill (`Excluded · cold-attempt isolation`, `Excluded · mock quiz sitting`, `Excluded · role=solutions`, `Excluded · non-Orchestrator block`).
- **Section 2 — Full Message Transcript (With Live Cutoff Boundary):**
  - Toolbar with a compact text filter (`Filter transcript…`) and a toggle (`Show outside-context turns`, default **ON**).
  - Renders **every** turn in the block in chronological order:
    - **Outside-context turns (`inContext: false`):** Rendered **greyed out** (`opacity: 0.45`, dashed `var(--line)` border, collapsed by default to a 2-line preview with click-to-expand) with a right-aligned monospace reason pill (`Outside context · pair cap` or `Outside context · token budget`) and `~tokens`.
    - **Active Window Cutoff Divider:** Immediately before the first `inContext: true` message, render a crisp full-width divider line with centered JetBrains Mono label: `Active context window starts here · N kept · ~X tok`.
    - **In-context turns (`inContext: true`):** Rendered at full contrast with role badge (`User` / `Assistant` / `Tool result`), ordinal `#`, `~tokens`, and readable `<pre>` body.
- **Section 3 — Turn Tool Trace & Available Tools:**
  - **Executed This Turn (`N`):** Compact timeline of tools actually called during the turn (`search_files · 12ms · 4 hits`, `record_assessment · 3ms · ok`), expandable to inspect arguments/summary.
  - **Available & Disabled Tools:** Collapsible list of active tools (with schema disclosure) followed by any disabled toolsets rendered **greyed out** with reason badges (e.g., `search_files / search_history · disabled in cold attempt`).
- **Section 4 — System Instructions (Zone A / Zone B Inspector):**
  - Collapsible section with a compact toggle (`Zone A / Zone B split` | `Raw prompt`) so the user can visually verify that static cached instructions/briefs/digests sit strictly in Zone A and volatile signals sit strictly in Zone B.

---

## Schema Migration Plan (Target: `user_version = 21`)

Bundle all additive schema changes cleanly into a single transactional migration (`user_version = 21`) in `src/server/study-store.ts`, with full export/import round-trip support in `src/server/evidence.ts` and `src/server/library.ts`:

```sql
-- Track 2.2: Attempt & card difficulty tracking
ALTER TABLE study_cards ADD COLUMN difficulty TEXT
  CHECK(difficulty IS NULL OR difficulty IN ('foundational','standard','exam','variation'));
ALTER TABLE attempts ADD COLUMN difficulty TEXT
  CHECK(difficulty IS NULL OR difficulty IN ('foundational','standard','exam','variation'));

-- Track 2.4 & 6.3: Subsection grouping & textbook sort order on section_targets
ALTER TABLE section_targets ADD COLUMN subsection TEXT;
ALTER TABLE section_targets ADD COLUMN sortOrder INTEGER;

-- Track 3.4: Compiled Course Brief & Professor Exam Profile (always-on Zone A context)
ALTER TABLE courses ADD COLUMN courseBrief TEXT;
ALTER TABLE courses ADD COLUMN examProfile TEXT;

-- Track 3.1, 3.3 & 3.4: Markdown+LaTeX conversion status, progress, PDF outline & typed file roles
-- Note: SQLite requires table rebuild to expand files.role CHECK constraint to:
-- CHECK(role IN ('material','syllabus','textbook','past_exam','homework','solutions'))
-- Preserve existing foreign keys and data during transactional rebuild, adding:
--   sourceTag TEXT CHECK(sourceTag IS NULL OR sourceTag IN ('same_prof','other_prof'))
--   conversionStatus TEXT NOT NULL DEFAULT 'raw' CHECK(conversionStatus IN ('raw','converting','partial','ready','failed'))
--   convertedPages INTEGER NOT NULL DEFAULT 0
--   totalPages INTEGER NOT NULL DEFAULT 0
--   conversionError TEXT
--   outlineJson TEXT
ALTER TABLE pages ADD COLUMN markdown TEXT;

-- Track 4.1: Graded milestones (quizzes, midterms, finals, homework)
CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  courseId TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('quiz','midterm','final','homework')),
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  scopeSectionsJson TEXT NOT NULL DEFAULT '[]',
  scopeTargetIdsJson TEXT NOT NULL DEFAULT '[]',
  weight REAL,
  notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
  createdAt INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS milestones_date ON milestones(archived, date);

-- Track 4.3: Timed Mock Quizzes (lightweight M12)
CREATE TABLE IF NOT EXISTS mock_quizzes (
  id TEXT PRIMARY KEY,
  milestoneId TEXT REFERENCES milestones(id) ON DELETE SET NULL,
  courseId TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  durationSec INTEGER NOT NULL CHECK(durationSec BETWEEN 300 AND 7200),
  status TEXT NOT NULL CHECK(status IN ('sitting','submitted','graded')),
  startedAt INTEGER NOT NULL,
  deadlineAt INTEGER NOT NULL,
  submittedAt INTEGER,
  problemsJson TEXT NOT NULL,
  answersJson TEXT,
  gradingJson TEXT,
  createdAt INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS mock_quizzes_milestone ON mock_quizzes(milestoneId, createdAt DESC);

-- Track 3.2: Rebuild FTS5 indexes with Porter stemming
-- Recreate history_fts (and pages_fts if present) using tokenize='porter unicode61'
-- and invoke rebuildHistory(db) + pages FTS backfill (indexing coalesce(markdown, text))
-- inside the migration transaction.
```

*(Note: `studyMemory` lives as JSON in `settings`, and `session_digests.summaryJson` is JSON, so Track 1.6 and 1.7 require zero SQL column changes—only backward-compatible JSON schema validation.)*

---

## Recommended Implementation Order (Vertical Slices)

Ship in small, independently testable commits:

1. **Slice A — Memory, Continuity, Caching & Quick-Check Relay (Track 1.1–1.4, 1.6–1.8, 5.2, 6.6 Memory/Digest UI):** Child-block highlights in session compiler, 5–7 digests + cache-friendly dossier ordering (Zone A / Zone B), dynamic context scaling, `planningTools` on regular turns, `studyMemory` expiry/multi-save + Archived UI, non-cold sub-block carryover, digest recompile endpoint + button, and full-page `type: 'ask'` custom `prompt` support (`"How is this so far"`) in `relay.ts`.
2. **Slice B — Context Inspector, Search, Rollover & Duration Slider (Track 1.5, 3.2, 4.4, 5.3, 6.5–6.6, 6.8 UI):** Full-visibility Context Inspector drawer (greyed-out evicted turns & excluded sources, token breakdown bar, Zone A cache-prefix stability indicator, turn tool trace, and zero-cost `GET /api/blocks/:id/context-preview`), Porter stemming + BM25 `OR` fallback on `history_fts`/`pages_fts`, study-day rollover banner, legacy paused-session cleanup, and flexible `15m–12h` Session Duration Slider replacing fixed chips.
3. **Slice C — Pedagogy, Course Readiness Drill-Down & Heatmap (Track 2.1–2.5, 6.3–6.5 UI):** Schema v21 `difficulty` + `section_targets.(subsection, sortOrder)`, difficulty-gated `foldSchedules()`, 1-per-session old-material retention slot, Blank-Page Recall rubric/flow, `GET /api/courses/:courseId/readiness`, 3-level Course Readiness Drill-Down + interactive Preparedness Heatmap (`Skill Tiles` | `Type Matrix`), difficulty pills, and `target_links` prerequisite diagnosis.
4. **Slice D — Course Materials Hub, LaTeX MD Ingestion & Syllabus/Exam Grounding (Track 3.1, 3.3–3.4, 5.1, 6.1–6.2 Courses UI):** Typed file roles (`syllabus`, `textbook`, `past_exam`, `homework`, `solutions`), Vision-LLM Markdown+LaTeX conversion with live progress bar/cancel + Side-by-Side Page Inspector, PDF outline tree, propose-then-accept Target Extraction drawer, `compile-brief` + `analyze-exams` into Zone A `courseBrief`/`examProfile`, and operational polish.
5. **Slice E — Milestones, Calendar, Readiness Radar & Timed Mock Quizzes (Track 4.1–4.3, 6.7 Calendar/Quiz UI):** `milestones` + `mock_quizzes` tables, deterministic Priority Ramp in `dossier.ts`, Readiness Radar query + cards, dedicated `Calendar.tsx` page, and strict-isolation Timed Mock Quiz flow grounded in `examProfile`.

---

## Verification & Acceptance Commands

After each slice, run Manta's standard local verification suite (keep the live preview on `http://127.0.0.1:4317`):

```sh
./scripts/study run build     # strict TypeScript + Vite
./scripts/study test          # Vitest unit suite
./scripts/study run test:e2e  # Playwright E2E suite (isolated port 4398; build first)
```

**Mandatory Acceptance Checks Before Marking Complete:**
- [ ] Cold attempts (`coldStart()`) and active Timed Mock Quizzes (`status === 'sitting'`) receive **zero** dossier, session handoffs, `studyMemory`, `subBlockContext`, hints, library search, or `historyTools`.
- [ ] `foundational` passes cannot advance a target past 3d (`intervalIndex = 1`); `standard` caps at 7d (`intervalIndex = 2`); `exam`/`variation` unlocks 14d–60d.
- [ ] `recall` (`check`) blocks can retire `definition`/`theorem` targets only—never `proof` or `procedure` targets.
- [ ] Two consecutive Orchestrator turns in the same session produce an identical Zone A dossier prefix (including `courseBrief` and `examProfile`) for prompt caching.
- [ ] `search_history` and `search_files` match inflected/partial queries (`porter unicode61` + `OR` fallback).
- [ ] Uploaded course images, syllabi, and past exams converted to Markdown+LaTeX are searchable via `search_files`, readable via `read_pages`, and inspectable side-by-side; canceling conversion preserves partial pages; `role = 'solutions'` files remain completely hidden from tutor tools, `compile-brief`, and `analyze-exams`.
- [ ] Course Readiness Drill-Down renders chapters in `sortOrder`, supports `By Subsection` and `By Problem Type`, and both Preparedness Heatmap modes (`Skill Tiles` and `Type Matrix`) navigate/filter accurately on click.
- [ ] Upcoming milestones (including those imported via `compile-brief`) trigger deterministic `quiz_ramp` / `exam_ramp` / `night_before` priority signals, compute accurate Readiness Radar counts (`examReady` vs. `standardOnly` vs. `weak`/`untested`), and render on the Calendar page (Month + Agenda).
- [ ] Timed Mock Quiz `deadlineAt` survives reload, freezes answers at cutoff, uses `examProfile` when generating problems, and commits `revision = 0` `exam`-difficulty M9 observations atomically.
- [ ] Session Duration Slider cleanly supports `15m` through `12h` (`720m`) and scales Deep Briefing session phases accordingly.
- [ ] Full-page Supernote relay `type: 'ask'` with custom `prompt: 'How is this so far'` (and `bbox: null`) auto-submits directly into the active non-exam block without touching the composer, falls back to staging when busy/stale/exam, and preserves M8 cold-attempt `independent` downgrade.
- [ ] Context Inspector drawer renders both in-context and greyed-out outside-context turns/channels with explicit exclusion reasons (`cold-attempt isolation`, `pair_cap`, `token_budget`, `role=solutions`), shows Zone A cache-prefix stability (`STABLE` vs. `CHANGED`), and supports zero-cost `Preview next turn` via `GET /api/blocks/:id/context-preview`.
- [ ] All new UI elements use semantic CSS variables (no component hex colors), render cleanly at `1440×900`, `1280×720`, and `390×780`, and use `ConfirmDialog` instead of native alerts.
- [ ] Full export → fresh DB import round-trips all new tables and columns (`milestones`, `mock_quizzes`, `courses.courseBrief`, `courses.examProfile`, `files.role`, `files.sourceTag`, `difficulty`, `subsection`, `sortOrder`, `conversionStatus`, `convertedPages`, `totalPages`, `outlineJson`, `pages.markdown`, extended `studyMemory`, extended `session_digests`) and restores legacy v20 archives cleanly with defaults.
