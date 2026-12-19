# Session Orchestration, Lifecycle & Session Plan

This document specifies the design, rationale, invariants, and implementation status for Manta's proactive Orchestrator, single-active-session lifecycle, session compilation pipeline, searchable session memory, sidebar overhaul, and nested **Session Plan** UI.

It is written so any human or agent picking up Manta understands *why* each decision exists and which invariants must not be broken.

---

## 1. Problem Statement & Motivation

Before this change, Manta had strong evidence/memory plumbing (`dossier.ts`, M8 observations, M9 scheduler, `history_fts`, `study_cards`), yet the actual study experience felt **reactive** and **cluttered**:

1. **Passive Orchestrator ("I'm guiding it instead of it guiding me"):**
   - Sessions didn't start until the learner typed the first nonempty draft (`src/client/personal.ts`).
   - The Orchestrator system prompt (`src/server/runtime.ts`) told the model to *"Follow the latest explicit learner request"* and *"discuss planning only when asked"*, so even though it received a 6,000-token dossier on every turn, it waited to be told what to do.
   - `GET /api/today` computed ranked suggestions, but neither `Today.tsx` nor the Orchestrator used them.
   - On block `Finish`, the Orchestrator improvised one step at a time without a durable session agenda.
2. **Zombie Sessions (`Paused sessions (38)`):**
   - Clicking `+ New session` merely paused the previous `"Study session"` block and created another untitled `"Study session"`. Because learners rarely remember to manually click "End", dozens of paused sessions piled up.
3. **Undifferentiated Sidebar & History:**
   - Every item in `HISTORY` rendered with the exact same bright accent dot (`.dot.d0`) as the active session, eliminating visual hierarchy.
   - `HISTORY` flattened individual child study blocks (`Limits practice set (Part 1 of 3)...`) into a single list detached from the session that ran them.
4. **Disconnected Today vs. Study Queue:**
   - The right-hand panel split "Today" (flat checkboxes) and "Study queue" (cards), with no grouping/nesting, no inline rationale/details on click, and minimal visual status differentiation.

---

## 2. Core Invariants (Do Not Break)

Hybrid planning (Dec 17): Plan/Replan explicitly sends the current Orchestrator draft and selected chat uploads through one existing planning submission. Keep notebook staging separate. Clear inputs only on acceptance. PDF references use local text extraction, not vision or paid transcription; never import into a study course.

Session reset (schema v24): the live Study Queue shows only cards belonging to the current session. Past sessions are searchable, read-only navigation, not a sidebar tree. Plan/Replan can ignore prior work, adapt it into a new linked card, or continue a paused guided lesson with its saved draft, pinned step, and a bounded recent exchange tail. The full prior transcript remains available from the source link. A continuation is a new unassessed block, not a move or copy of assessment history; for practice or checks propose fresh work instead. Acceptance never rewrites the source, and the same source cannot have two non-archived continuations.

Session agendas (v25): a plan references persistent to-dos by ID, with session-local membership and order. A new session never inherits that membership. Remove from plan only unschedules; completion and edits still apply to the underlying to-do. Unscheduled open to-dos remain available to the learner and planner; a planner proposal can link one without copying it. Closing freezes only that session’s plan, including plan-only sessions; older digests remain labeled Today at close. The one-time upgrade preserves the checklist already visible in the live session without rewriting old digests.

An accepted proposal can classify a reused to-do if its mode is unset, but never overwrites an existing mode. Older proposals without a mode ask the learner to pick one before adding. Plan titles remain neutral; the mode badge and the row’s short left border carry the color.

**Discuss first** persists a planning phase by session ID in settings. The Orchestrator can consult materials and history; no study offers, task mutations, assessment capture, Scratch, automatic relay submission, active study timer or starting/resuming work. Discussion turns skip the compile barrier. **Build plan & begin** runs the briefing and switches phases at successful completion, not dispatch. **Start without a plan** preserves the draft and switches immediately. The normal welcome-screen planning action still runs a single briefing. Active study only shows Replan in Session Plan. Live sidebar blocks are one level below their session.

Future agents modifying sessions, planning, or history MUST preserve these invariants:

1. **Single Active Orchestrator Session:**
   - In normal UX (`POST /api/sessions/start`), at most **one** Orchestrator session is active at a time. Starting a new session explicitly closes any prior open Orchestrator session(s) (`active` or `paused` learn blocks not in `study_cards` or `card_links`).
   - Empty sessions (0 completed turns and 0 child study cards) are closed/discarded silently without running an LLM compile.
   - Note: `POST /api/blocks` remains backward-compatible for low-level tests and study cards.
2. **Deterministic-First Compilation (Never Lose Data on LLM Failure):**
   - Closing a non-empty session **synchronously** writes a deterministic digest to `session_digests` inside the same SQLite transaction that closes the session block (recording child blocks, active time, M8 observations, failure modes, unresolved parked questions, and unfinished tasks).
   - The LLM narrative compile (`title`, `narrative`, `openThreads`, `nextCue`) runs **asynchronously** after the close transaction commits. If the user is offline, unauthenticated, or the provider errors/times out, the session is still cleanly closed and its deterministic digest is intact and searchable.
   - **Never claim mastery in a digest:** Session digests summarize *recorded work and friction*, never certifying mastery. M8/M9 remain the sole authority for mastery and scheduling.
3. **Optimistic Close + Planning Barrier (Async Write, Barrier on Read):**
   - Ending a session transitions the old session immediately to `ending` (pulsing indicator in sidebar) and opens the new `active` session right away—the learner is never blocked by a modal spinner.
   - When the learner triggers **Plan my session** in the new session, `POST /api/chat` awaits any in-flight compile promise via `sessions.awaitCompiling(timeoutMs)` (default 18s) before building the dossier and invoking the Orchestrator.
   - If the learner pastes a specific problem directly into the composer instead of clicking **Plan my session**, it skips the barrier and responds immediately.
4. **Closed Sessions Are Read-Only:**
   - Once an Orchestrator session is `finished` (closed), opening it from History shows its transcript, compiled digest banner, and child blocks in read-only mode (no live composer).
5. **Searchable Session Memory Without Context Bloat:**
   - Every compiled session digest is indexed into `history_fts` (`kind='session'`).
   - Always-on Orchestrator context includes **only** the single most recent closed session's handoff (bounded ~200 tokens) plus deterministic **Priority Signals** at the top of `dossier.ts`.
   - All older sessions stay at 0 always-on tokens and are retrievable on demand via `search_history` (for the Orchestrator) and via the searchable **Past Sessions** list on the `Memory` page (for the learner).
6. **Session Plan (formerly Today) Preserves Evidence Integrity:**
   - Renaming `Today` to **Session Plan** and adding 1-level nesting (`groupTitle`) and click-to-expand details never changes M8/M9 rules: manual completion never grants mastery credit, and target-linked tasks still complete only via qualifying independent revision-0 observations.

---

## 3. Session State Machine & Flow

### Session States

| State | DB Representation | Sidebar Visual | Behavior |
|---|---|---|---|
| **Active** | `blocks.status = 'active'` (no `session_digests` row) | Glowing accent dot (`.dot-active`), highlighted row | Live Orchestrator workspace; composer enabled; can launch study cards. |
| **Ending (Compiling)** | `blocks.status = 'finished'`, `session_digests.state = 'ending'` | Pulsing accent/gold dot (`.dot-ending`), `compiling…` label | Read-only. Deterministic digest already committed; LLM narrative compile running in background. |
| **Closed (Ready / Failed)** | `blocks.status = 'finished'`, `session_digests.state IN ('ready','failed')` | Dimmed muted outline dot (`.dot-closed`), dimmed text | Read-only archive. Shows compiled title + digest banner when opened. Indexed in `history_fts` and visible in `Memory`. |

### End-to-End Flow: Starting a New Session & Deep Planning

1. **Learner clicks `+ New session`:**
   - If the active Orchestrator session has turns or child study cards, the UI shows its own modal confirmation dialog (not a native browser alert): *"End the current session and start a new one?"* (mentioning that any paused study blocks remain resumable).
   - If the active session is empty (0 turns, 0 cards), it skips confirmation.
2. **`POST /api/sessions/start` executes atomically:**
   - Flushes/idles any active timer.
   - Closes all open Orchestrator sessions (`active` or `paused` learn blocks without `study_cards`/`card_links`).
   - For each non-empty closed session: computes the deterministic rollup (`compileDeterministicSession`), inserts `session_digests` (`state = 'ending'` if a connected model choice is provided, else `'ready'`), and indexes the digest into `history_fts`.
   - Creates the new `active` Orchestrator session (`blocks` row) and immediately returns `{ workspace, endedSessionIds, compilingIds }`.
3. **Background LLM Narrative Compile (semi-deterministic handoff):**
   - Scoped strictly to the closing session's deterministic rollup + its completed turns + parked questions (never the full semester dossier, keeping it fast and cheap).
   - Produces strict JSON:
     - `title` (3–6 words, replaces generic `"Study session"` in `blocks.title` and `session_digests.title`)
     - `narrative` (1–3 sentences of recorded work and progress, zero fake mastery claims)
     - `openThreads` (1–3 concrete friction points, misconceptions, or unfinished threads)
     - `nextCue` (1-sentence concrete handoff for the next Orchestrator)
   - Updates `session_digests` (`state = 'ready'`), updates `blocks.title`, and refreshes the `history_fts` entry. On error/timeout, marks `state = 'failed'` while preserving the deterministic digest.
4. **Learner clicks `Plan my session` in the new session:**
   - Optional 1-click chips let the learner set time (`25m` / `45m` / `90m`) and energy (`Fresh` / `Tired`).
   - Client submits `POST /api/chat` with `planSession: { minutes, energy }`.
   - Server awaits `sessions.awaitCompiling(18000)` (if a prior session is still compiling), then builds the fresh dossier (which now includes the **Priority Signals** header and the newly compiled **Last Session Handoff**).
   - Orchestrator runs in **Deep Briefing** mode (resolved through the optional `planner` model role, which inherits Orchestrator at high reasoning effort): a 4-phase read-only investigation using `list_course_coverage`, `get_recent_sessions`, `get_target_history`, `search_history`, `read_block`, `search_files`, and `read_pages`, then a three-section briefing and a 2–4 step Session Plan via `offer_task`, followed by `offer_study_card` for Step 1.
   - The dedicated **Deep Session Briefing Widget** streams barrier and tool `planStep` SSE events live, then collapses into a persisted `plan-trace` summary bar with the structured briefing and offer cards. The 8-artifact cap was raised to 16, and investigative tool traces are stored once in `plan-trace` instead of evicting offers, thinking, or usage.

---

## 4. Schema (v20) & API Contracts

### SQLite Migration (`user_version = 20`)

```sql
CREATE TABLE IF NOT EXISTS session_digests(
  sessionId TEXT PRIMARY KEY REFERENCES blocks(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('ending','ready','failed')),
  day TEXT NOT NULL,
  title TEXT NOT NULL,
  summaryJson TEXT NOT NULL,
  narrative TEXT,
  openThreads TEXT,
  nextCue TEXT,
  createdAt INTEGER NOT NULL,
  compiledAt INTEGER
) STRICT;

ALTER TABLE tasks ADD COLUMN groupTitle TEXT;
-- v20: Session Plan manual ordering
ALTER TABLE tasks ADD COLUMN position INTEGER;
```

v18 and v19 cover chat uploads plus the session orchestration tables (`session_digests`, `tasks.groupTitle`); v20 adds `tasks.position` for explicit Session Plan ordering. Legacy task rows keep `position = NULL` and retain the prior deadline/rowid order until the learner reorders them.

- `history_fts` stores session digests with `kind = 'session'`, `blockId = sessionId`, `refId = sessionId`, `body = title + narrative + openThreads + nextCue + deterministic highlights`.

### API Endpoints

- **`POST /api/sessions/start`**
  - Body: `{ id?: string, provider?: Provider, model?: string, effort?: Effort }`
  - Ends open Orchestrator sessions, runs deterministic compile, launches async LLM compile when connected credentials + model are provided, creates new active session, returns `{ workspace, endedSessionIds, compilingIds }`.
- **`GET /api/sessions/digests?q=...`**
  - Returns compiled session digests ordered newest-first, optionally filtered by FTS/LIKE query `q`, plus `compilingIds`. Used by the `Memory` page and sidebar status polling.
- **`POST /api/chat` (`planSession` extension)**
  - Accepts optional `planSession?: { minutes?: number; energy?: 'fresh' | 'tired' }`.
  - Awaits any in-flight session compile barrier before building the dossier and running the proactive briefing prompt.
  - Streams `{ planStep: PlanStepEvent }` SSE frames for barrier and tool starts/completions, and persists a bounded `plan-trace` artifact (32 steps max) alongside the offers, thinking, and usage artifacts.
- **`planner` model role**: `resolveRoleChoice('planner', ...)` uses an explicit override when available, otherwise inherits Orchestrator/global at `high` effort. Settings → Models exposes **Planner (Deep Briefing)**.
- **`POST /api/today` (`groupTitle`, `edit`, `reorder` extensions)**
  - `action: 'add'` accepts optional `groupTitle?: string` (1-level nesting label).
  - `action: 'edit'` accepts `id` plus optional `title`, `groupTitle` (null/blank clears), and `deadline` (`YYYY-MM-DD` or null/blank clears). Editing never grants mastery or alters study evidence.
  - `action: 'reorder'` accepts `ids` containing every non-dismissed task id exactly once in the desired Session Plan order and persists `tasks.position`.

---

## 5. Implementation Status & Handoff

### Implemented & Verified
- [x] **Schema v17 (`study-store.ts`):** `session_digests` table, `tasks.groupTitle` column, FTS indexing for `kind='session'`, and workspace snapshot enrichment (`sessionStates`, `sessionChildren`).
- [x] **Session Lifecycle & Compiler (`src/server/sessions.ts`):** Deterministic rollup compiler, single-active-session `POST /api/sessions/start`, async LLM structured narrative compiler (`title`, `narrative`, `openThreads`, `nextCue`), `awaitCompiling` barrier with timeout fallback, and `GET /api/sessions/digests` search endpoint.
- [x] **Dossier Priority Signals & Last-Session Handoff (`src/server/dossier.ts`):** Deterministic `## Priority signals` header (top overdue targets, 7-day dominant failure modes, paused blocks, parked count) and bounded `Last session handoff` section.
- [x] **Proactive Orchestrator & Deep Briefing (`src/server/chat.ts`, `src/server/runtime.ts`, `src/shared/chat.ts`):** `planSession` barrier + deep-briefing prompt, proactive default Orchestrator posture (preserving pasted-problem override), and `groupTitle` support in `offer_task` / `task-links.ts`.
- [x] **Session Plan UI (`src/client/Today.tsx`, `src/client/style.css`):** Renamed to **Session Plan**, 1-level `groupTitle` nesting, click-to-expand inline details (`reason`, deadline, quick check), and theme-aware semantic status colors.
- [x] **Sidebar, Empty-Session Briefing Card & Read-Only Closed View (`src/client/main.tsx`, `src/client/personal.ts`, `src/client/style.css`):** Semantic dots (`active` glowing, `ending` pulsing, `closed` dimmed), History grouped by closed sessions with collapsible child blocks, end-session confirmation on `+ New session`, **Plan my session** hero card with time/energy chips, and read-only closed session digest banner.
- [x] **Memory Page Searchable Sessions (`src/client/Memory.tsx`):** Searchable **Past sessions** archive showing compiled digests, open threads, and next cues.
- [x] **Inline Session Plan Editing & Ordering (`src/server/today.ts`, `src/client/Today.tsx`, `study-store.ts` v20):** Title/group/deadline editing inline, group clearing, deadline clearing, and move-up/move-down reordering persisted across reloads with validated `/api/today` `edit` and `reorder` actions.
- [x] **Export/Import Coverage (`src/server/evidence.ts`, `src/server/library.ts`):** Full export/import round-trips `session_digests`, `tasks.groupTitle`, and `tasks.position`; legacy archives without these fields restore with null defaults; imported session digests are re-indexed into `history_fts`.
- [x] **Compile Barrier Status Indicator (`src/client/personal.ts`, `src/client/main.tsx`):** While `POST /api/chat` waits on the previous session's narrative compile, the streaming indicator shows *"Wrapping up previous session…"* before switching to *"Thinking"*.
- [x] **Bring into Current Session (`src/client/main.tsx`, `src/client/style.css`):** Closed read-only session digests offer one-click buttons to carry the next cue or any open thread into the active session composer without overwriting existing draft text.
- [x] **Browser & Visual Verification (`tests/e2e/personal.spec.ts`, `tests/visual/`):** Playwright e2e and opt-in visual tests cover the briefing hero, Plan my session response, compile barrier/ending sidebar state, closed read-only digest view, Memory past-session search, grouped Session Plan, inline edit form, and mobile layout. Narrative compile uses a deterministic mocked compiler in tests (no paid provider prompts were sent).
- [x] **Unit Tests (`tests/unit/sessions.test.ts`, `tests/unit/planner.test.ts`, `tests/unit/model-choice.test.ts`):** Covers deterministic compile, single-active-session closing, empty session discard, async LLM compile + barrier + timeout fallback, FTS searchability, dossier priority signals + handoff, `groupTitle` nesting, export/import round-trip + legacy defaults, inline editing validation, task reordering, agentic 10+ tool loop with ordered SSE/plan-trace preservation, barrier planStep events, tool isolation across surfaces, Stop safety, planner role resolution, and real Pi runtime tool lifecycle hooks.
- [x] **Legacy Paused Sessions:** `POST /api/sessions/start` already closes all open/paused Orchestrator sessions automatically; legacy paused non-session blocks remain grouped under collapsible *Paused sessions* in the sidebar.
- [x] **Agentic Deep Session Planner & Live Briefing Widget (`src/server/planning-tools.ts`, `src/server/{chat,runtime}.ts`, `src/client/SessionBriefingWidget.tsx`, `src/client/{personal,api,main}.tsx`):** Planner model role (inherits Orchestrator at high effort), read-only `list_course_coverage` and `get_recent_sessions` tools, human-readable tool labels/details, live `planStep` SSE streaming, raised artifact cap (16) with guaranteed `plan-trace`/offer/thinking/usage persistence, dedicated live-to-settled collapsible widget integrated with offer cards, and theme-native semantic CSS.
- [x] **In-App Confirmation Dialogs (`src/client/ConfirmDialog.tsx`):** Replaced all `window.confirm` alerts (new session, message edit/retry draft replace, task removal, study-queue removal) with an accessible `role="alertdialog"` modal using semantic theme variables.
- [x] **Session Plan Row Layout Fix (`src/client/style.css`, `Today.tsx`):** Task titles keep the full width on every panel width, with deadline/actions wrapped on a compact secondary row; tests cover the layout and dialogs.
- [x] **Barrier Stop Race, Trace Counts & Mixed-Section Coverage Fixes:** `awaitCompiling(timeoutMs, signal)` races the turn's abort signal (and clears its timer) so Stop during the compile barrier ends the planning turn immediately instead of waiting out the 25s timeout; the settled trace summary reports returned session counts parsed from step details (falling back to "session history checked") and counts file searches/reads as "file lookups" rather than PDFs; `list_course_coverage` rolls multi-section targets under `Mixed sections` exactly like `dossier.ts` instead of `MIN(section)`. Covered by `tests/unit/{sessions,planner,briefing-trace}.test.ts`.

### Remaining / Follow-Up Work for Future Agents
1. **Live Provider Narrative Compile Verification:** The narrative compiler path is exercised with mocked `compileNarrative`/runs in unit, e2e, and visual suites. A live OpenRouter/Codex compile against real study data remains unverified because those are paid account prompts and were not sent automatically.
2. **Optional Paused-Session Cleanup Action:** If legacy paused blocks still clutter old databases, add an explicit one-click cleanup control; automatic closure already happens on the next `POST /api/sessions/start`.
3. **Independent review deferred.** MP1 implementation is complete offline; its 52+ review and the pending 60+ session-orchestration review stay deferred before MP2. Cover `476ee0e` (lifecycle/digests/Session Plan), `d8111f4` (export/import, inline editing, barrier status, handoff), `feb214d` (agentic planner, briefing widget, confirm dialogs), subsequent barrier/Stop, trace-count and multi-section fixes, and MP1 close-time snapshots/retry. Check duplicated credit or billing, privacy across surfaces, stuck barriers, eviction of offers and planner isolation. Reproduce findings with failing tests before fixes.
