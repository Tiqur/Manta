# Learning contracts and milestones M8–14

**Planning update:** [MP6–MP10](milestones/semester.md#mp6) extend these contracts. Keep one M9 scheduler. A review interval measures retention, not the level of problem solved. Derive readiness separately, with explicit gaps and source-linked evidence. Use the same assessment lifecycle for short diagnostics and full exams; no new past-exam reservation lock. The [active index](milestones/README.md) controls sequence and scope.

This roadmap takes precedence over the handoff drafts below. They are untested implementation references based on `b8c74d3`; check migrations, tool signatures and permissions against current code before use.

- [M8 evidence](references/learning/M8-DESIGN-SPEC.md) and [code audit](references/learning/CODE-AUDIT-NOTES.md). A block-wide Scratch flag cannot date help. Keep an ordered marker without private content; preserve earlier independent work and mark later ambiguous steps unknown.
- [M9 scheduling](references/learning/M9-DESIGN-SPEC.md), [M10–11 courses and planning](references/learning/M10-M11-DESIGN-SPEC.md), [M12 exams](references/learning/M12-DESIGN-SPEC.md).

These are implementation instructions for later slices. Use the [study plan](../STUDY-PLAN.md) for examples. M8 can be tested on text after M3, without waiting for a tablet or a complete course map. Use synthetic cases first.

## M8 · Credit the work actually done

**M8a M:** add `src/shared/evidence.ts` and a migration in the study DB. Three core records:

```ts
type Target = { id: string; action: string; countsWhen: string }
type Attempt = {
  id: string
  blockId: string
  promptAsShown: string
  intended: string[]
  submittedAt: number
  originalRefs: string[]
  helpRefs: string[]
  revisions: string[][]
}
type FailureMode = 'recall' | 'recognition' | 'execution' | 'proof_gap' | 'variation' | 'pacing'
type Observation = {
  attemptId: string
  targetId: string
  revision: number
  sourceRef: string
  outcome: 'correct' | 'partial' | 'missed' | 'unclear'
  help: 'independent' | 'assisted' | 'unknown'
  failureMode?: FailureMode
  reason: string
}
```

References point to saved messages, hints, page versions or regions on that attempt, not arbitrary generated filenames. Preserve timing, aids, mode, recent exposure, familiarity and assessment provenance when known. Revision 0 is the original submission. Save it before evaluation. Keep unresolved work pending for retry. Use `failureMode` when an attempt is missed, partial, or assisted to distinguish _forgot statement/hypothesis_ (`recall`) from _couldn't identify the method_ (`recognition`), _algebra/step slip_ (`execution`), _missing logical step_ (`proof_gap`), _failed modified assumption_ (`variation`), or _correct but too slow_ (`pacing`) so M11 picks the right drill format.

**M8b H design, M adapter:** the tutor returns observations alongside feedback, using scoped target IDs. Validate IDs, source references, chronology and actual cues server-side. Reject invented references. Unreadable work is unclear. Never infer independence from missing help data. Stage validated observations in memory. Commit them only in the same transaction that wins turn completion. Stop, interruption or replay must never grant extra credit. Use target-specific help records ordered against submitted steps; ambiguous scope means unknown help. Group by attempt and target, distinguishing first performance from repairs. One effective assessment per attempt; replacing or disputing a verdict updates derived views without rewriting originals. No separate agent for routine tagging.

M8c correction contract (src/server/evidence.ts): replace one current observation by ID within its attempt, preserving original evidence time, help, source and other observations in an atomic replacement assessment. Reject stale IDs and pending repairs. Dispute via unclear; only effective outcomes count in M9.
**M8c verified offline:** correct or dispute a grade in the stream; see the prior verdict after reload. Stale edits, duplicate edits and edits during a pending repair cannot change evidence. Unscoped earlier tutor replies—including ordinary replies, not just Hint—keep later independence uncertain. Earlier observations are preserved. Step-level attribution after an unscoped cue and real-model mathematical judgment still need review; recomputing affected dates belongs to M9.

M8b implementation contract: grade only explicitly targeted submissions. Bind tool input to the current saved turn/revision, intended target IDs and attached sources. Stage one batch; only the winning complete transition writes an assessment. A repair copies earlier observations into the new effective assessment without changing their original sources. Prior unscoped help prevents independent credit; no retroactive changes after Scratch. Test Stop after staging and replay. See `src/server/{evidence,study-store,chat,runtime}.ts`.

## M9 · One scheduler

**M9a M:** pure `src/server/reviews.ts` folds accepted first-performance observations chronologically. No model calls. Proposed initial gaps in local calendar days: `[1,3,7,14,30,60]`. Start at index 0. Use a stable tie breaker for equal timestamps. A target without evidence starts untested, not overdue. Compute local study dates using a configurable `studyDayStartHour` (default `5` AM local) so late-night study past midnight stays on the same study day.

```text
unclear, unknown help, bypassed, or later revision → no schedule change
miss, partial, or assisted → next day independent check; restart interval at 0
first independent success → due in 1 day
independent pass on a fresh eligible task on/after due → next interval, cap at 60
early practice or immediate repetition → log; keep the existing delayed check
```

**M9b M:** check `countsWhen` against what the question gave away. MCQ recognition cannot retire a proof task, and passing blank-page definition/theorem recall cannot retire an unlabeled application or recognition target. A fresh written exam answer can satisfy an equivalent review. Prefer one exercise covering multiple due skills when possible; update only demonstrated ones. Repeated use today must not extend the interval several times. Keep pacing flags independent from correctness.

**Acceptance:** help Monday, repair Monday, independent new problem Tuesday → next check Friday. A Thursday repeat cannot move Friday. Missing Friday changes urgency only. A false grade disputed later must remove its effect. Verify calendar gaps at month, 5 AM study-day rollover, and daylight-saving boundaries.

**M9 implemented (offline):** `src/server/reviews.ts` is a pure fold over effective first-performance observations (`GET /api/targets/:id/schedule`, coverage below); disputes remove their effect because folding only sees the effective assessment. Gaps `[1,3,7,14,30,60]`, stable tie-break, 5 AM study day configurable in Settings (`studyDayStartHour`, server settings table). The countsWhen format guard (`retires`) is in the fold and unit-tested; every current attempt is written work, so MCQ/recall formats (M11b/M12) must pass their format through when they land. Tests: `tests/unit/reviews.test.ts` (acceptance scenario, month/DST boundaries, same-day repeat cap, dispute removal).

## M10 · Course coverage & history recall

- **M10a M:** sections reference shared target IDs through `section_targets`. Seed lazily from studied sections or assigned pages when needed (plus quick manual add during a session), preserving source and conventions. Store unresolved synonyms as notes, not new obligations. A tree is for navigation; no mandatory graph build.
- **M10b L UI / M queries:** per-course overview page/panel sliceable **by chapter/section** or **by type** (definitions, theorems, procedures, problem families, proofs, and connections). Show untested, assisted, first independent, and delayed evidence, a separate `Due` filter, and the last `failureMode` when missed. Deduplicate course counts. Link each item to its canonical course PDF source page and original attempts, with quick actions (_Add to Today_, _Quick Check_ for definitions/theorems). Lock/hide during M12 strict exams.
- **M10c M:** optional directed links `(from, relation, to, conditions, source)`. A link suggests a diagnostic, never a passed check. Test that knowing prime and maximal definitions does not certify explaining the implication. Cross-course evidence may suggest a prerequisite; only matching in-scope work counts for an exam.
- **M10d M (History retrieval):** mirror `search_files`/`read_pages` with SQLite FTS5 tools—`search_history(query, courseId?, limit?)`, `read_block(blockId, turnRange?)`, and `get_target_history(targetId)`—over past blocks, checkpoints, parked questions, and M8 observations so the tutor and planner can recall prior work across semesters without bloating active context. Disable history tools for cold attempts, Scratch, demo and strict exams through unaided extension. Keep worked examples out of cold-start context, including checkpoints and task titles.

**M10 implemented (offline):** schema v9 adds `section_targets`, `target_links`, server `settings`, and a trigger-maintained FTS5 `history_fts` over blocks/turns/observations (rebuilt on import). Coverage API + Courses panel slice by section or type with a Due filter, last failureMode and source/attempt links; quick actions (Add to Today, Quick Check) arrive with M11. Links never affect coverage status (tested). History tools (`src/server/history.ts`) register on normal turns only and are withheld from a cold practice attempt (practice block with no completed tutor turn); Scratch/demo already get no tool kit, and strict-exam withholding lands with M12. Tests: `tests/unit/history.test.ts`, coverage browser test in `tests/e2e/personal.spec.ts`.

**M9–M10 review handoff:** v10 rebuilds history for completed turns, parked questions, block titles/problems and effective observations. Revision-zero attempts in learn as well as practice suppress history tools. Never index autosaved drafts as checkpoints. Checkpoint summaries, manual target creation in the UI, and Today/Quick Check actions remain open. The scheduler uses the whitespace-normalized saved problem per target to reject repeats; an empty problem (ordinary composer) cannot advance an existing interval. This is a conservative proxy, not semantic freshness. M11 must persist the actual exercise identity, format and eligibility before using structured checks for automatic completion. No MCQ/recall producer exists yet; the current grading prompt asks the tutor to skip work that bypasses countsWhen.

## M11 · Today, collaborative task list & learner profile

Today checkboxes toggle manual tasks, and Remove hides a task without deleting its study history. The Orchestrator's `offer_task_change` proposes the same actions for confirmation. Target-linked completion still comes from qualifying evidence only.

**M11e.1 decision:** Validate course, targets and optional Today task both at offer and Start. Save targets on the card; retain `focus` as task ownership. A targeted problem/check has one original attempt, later messages are repairs. Lessons do not auto-grade. Today must match scheduler credit by both attempt and target, never just attempt (see `study-store.ts`, `reviews.ts`, `today.ts`, `assessment.ts`).
**Model per role (M11 follow-up):** Settings keeps one global Tutor choice and optional provider/model/effort overrides for `orchestrator`, `lesson`, `practice` (Problems & Quick Checks, including same-turn grading), `scratch` and `detour`, stored in `manta-role-models`. `resolveRoleChoice` validates the override against connected catalog models and falls back to the global choice when unavailable; turns still persist their actual provider/model. The local composer also accepts task commands such as “add new task to do laundry” without a model call, and checkboxes use the neutral custom control styling.

**Task and profile proposals (M11 follow-up):** Orchestrator turns register `offer_task`, which proposes 1–12 Today tasks with optional reasons, target links and `YYYY-MM-DD` deadlines in an inline card. Nothing is saved until the learner accepts a single task or selects and adds tasks from a plan; unknown target ids are rejected server-side. The learner chooses what enters Today, and existing tasks still cannot be edited or completed through this tool. The dossier lists current Today tasks for read-only awareness. Orchestrator turns also register `propose_profile_update` for a global or course-scoped learner-profile hypothesis (at most 150 UTF-8 bytes, valid course scope enforced server-side) with an accept/skip card; nothing is saved until the learner clicks Update profile, and notes stay phrased as testable hypotheses. The access prompt now distinguishes data already supplied in the dossier/profile/course note from records that require a tool call.

**M11e.2 decision (full-semester dossier):** `src/server/dossier.ts` builds a deterministic SQLite dossier per Orchestrator turn: Layer A courses/sections/all in-scope targets with M9 schedule status, due dates, attempts, last failure/day and active time; Layer B cross-day recent finished/paused blocks plus whole-semester course/chapter and ISO-week time/accuracy rollups (time is explicitly not mastery); Layer C today/carryover tasks using derived scheduler completion, paused older blocks, upcoming deadlines, unresolved parked questions and active learner profiles. Budget is `min(6000, floor(contextWindow * 0.15))` tokens; when exceeded, archived/older courses collapse to one-line totals and every active target stays expanded before optional material or active targets are omitted. `buildContextChat` subtracts the dossier estimate from history budget. Injection is gated by `isOrchestratorBlock` (learn block with no study card/card link/attempt): evidence cards, cold practice/checks, Scratch and demo never receive it. `offer_study_card` is likewise Orchestrator-only; active card transcripts hide stale card offers so a lesson cannot render a nested disabled lesson offer. M11e.2 does not add daily-session rollover (M11e.3) or task dismiss/day-scoping APIs; dossier queries task state directly. Fresh targets keep a historical course active under budget pressure; mixed-script token estimates are conservative and truncation keeps complete lines/well-formed Unicode; multi-section targets and mixed-section blocks roll up under an explicit `Mixed sections` bucket so section totals reconcile with course totals; profile notes stay Orchestrator-only and a single graded turn withholds dossier/offers only for that turn. Default OpenRouter selection is `deepseek/deepseek-v4.1-flash-1214`; because Pi's bundled catalog lags that release, `runtime.ts` synthesizes the model even without a bundled base entry and wires Pi's refresh hook so OpenRouter's key-specific `/models/user` limits and prices replace defaults.

**Study cards:** Starting a lesson, problem, or Today Quick Check anchors a card at the current turn ordinal in the main chat. Each card represents a separate flat block. The browser saves the visible draft first and the server checks the parent revision before switching. Pause/Finish returns to the parent chat in one transaction without merging transcripts; paused cards can be resumed, and saved cards can be opened for inspection. Existing unlinked blocks stay accessible in History. See `src/server/study-store.ts`, `src/client/personal.ts` and `src/client/Today.tsx`.

**Current handoff (supersedes sibling sets below):** The Orchestrator keeps the broad plan and delegates one achievable skill and stopping check per lesson. `offer_study_card` separates the learner-visible `topic` (concise skill/problem shown in the card and study block header; never definitions, worked steps, answers or stopping checks) from the optional `brief` (objective, scope/count, constraints, stopping check phrased as a task without its answer). The brief is stored on `blocks.cardBrief` (schema v15), rendered in collapsed `<details>` dropdowns on the offer and active block header so the learner sees the problem first, and passed to the block tutor in its context. The lesson tutor uses `set_study_step` to pin a check, practice question or wrap-up within one transcript. The learner can request a count or work adaptively. Only Finish sends the debrief, including up to 24 recent tutor steps and four recent exchanges. Steps are not graded attempts. Existing sibling sets remain readable and resumable; standalone cold questions retain their own evidence path.

**Current study workspace:** Study cards are listed under Today's todo list in a persisted Study queue derived from `workspace.studyQueue` (active card first, then queued/paused, with completed blocks collapsed). Opening a queued or completed block uses the existing centered study column: the Orchestrator plan collapses to an expandable "View plan" strip, the active study block has a prominent tinted header with title, current prompt, timer, Pause and Finish, and the single permanent composer changes tint and recipient to `● Tutor · Study block` without moving. Existing draft autosave, pause/finish checkpointing and parent revision checks remain the only switching contract; no new recovery path was added.

**M11e.4 decision (rich briefs, shared header, multi-part tracker):** Multi-part practice assignments are Orchestrator-offered study-card sets (2–12 cold sibling problem cards sharing one parent and anchor, created atomically after the same draft flush/revision check as a single card). `assignments` and `assignment_parts` reference existing flat blocks/card links; the first part is active and the rest paused until resumed one at a time, so closing early saves work and leaves paused or finished-but-unverified parts. A part is verified only by that part's own distinct effective revision-0 eligible independent correct observation (written format, countsWhen/retires respected, completed revision-0 turn; never an interrupted attempt, repair, manual completion, turn count or tutor self-report), so two sibling parts sharing a target can both verify the same day while one part can never verify another; Finish alone never verifies. Disputing a grade can remove verification and completion dynamically; unresolved/unfinished parts stay incomplete rather than mastered. Rich study briefs are deterministic recorded-data summaries on `GET /api/blocks/:id` and in the finish/recent context: per covered problem, source-linked target file/page plus original block, measured active time or unknown when untimed, effective observations, recorded strengths (independent correct) and sticking points (missed/partial/assisted or failure mode); unclear/unknown stays unknown and no mastery is inferred. A non-finished part's brief covers only its own block. Briefs are withheld on graded/cold attempts, bounded, and archived assignments/parts are exported/imported with ownership validation. Shared block header is one client component used by active cards, active Orchestrator blocks and viewed blocks, showing role/kind, title, status/timer and assignment part position. Existing single-card Finish flow, draft recovery and flat stream layout stay intact.

Decision: persist accepted tasks and bind each focused practice block to one task and response format. Derive completion from effective independent correct original work in linked blocks only; manual completion never writes grades. Reuse M9 for intervals. Flush drafts before starting, reject stale active revisions, never switch on rollover. Only ordinary learn turns may receive profile hypotheses; no private task text in cold prompts. See study-store.ts, reviews.ts, chat.ts.

Keep lesson, problem, quick check and exam blocks flat. Link sibling blocks by section rather than nesting a cold problem under a worked lesson. Only the M7 detour nests one level. Return checkpoints, validated evidence and task/review changes to Today instead of copying transcripts.

- **M11a M:** keep two main modes (**Planner / Today** and **Focused Study Block**) plus M7 Scratch/Detour inside one Pi runtime—no multi-agent runtime. Deterministic server code ranks candidate work within the declared time, device budget, and optional conversational energy/brain state (_fresh_ vs _fried_) using deadlines, due checks, recurring losses (`failureMode`), coverage, and a little older work. Opt-in recommendations; a pasted problem wins. Persist reasons at selection, combine reviews, and prevent warmup spoilers. Test a 15-minute phone session versus a 90-minute written session, low-energy planning, a missed day, and competing exams.
- **M11b M:** let the tutor shape the actual exercise from allowed materials, validate a reference answer, and label generated questions. Offer cold starts, blank-page recall (rubric hidden, distinguishing incorrect / omitted / not requested), fluency, construction, stress tests, and 5-minute **Quick Checks** for definition/theorem recall and recognition. Phone-only and Quick Check answers never certify written proofs. End with the next check and a clear stopping point.
  The main-chat tutor can offer a typed lesson/problem start card; clicking it uses the same draft-safe start as the manual buttons. The offer does not validate an exercise or a reference answer.

  Connected lesson starts now open with an in-block teaching turn (first idea, worked example, check for understanding); later messages stay in that lesson. A cold problem opens with the prompt only, with no opening tutor call. Neither automatic lesson openings nor Finish produce attempt evidence. After finishing a practice-set part, the Orchestrator stream keeps the part list and saved recaps collapsed and offers Continue to the next unfinished part beside the debrief, without scrolling back to the original set.
- **M11c M (Right-hand collaborative task list & rollover):** persistent, collapsible right-hand task panel with no hard item cap (grouped/collapsible by course or chapter, with a collapsed _Due / Suggested_ drawer underneath). Each task is either criteria-backed (linked to a block/target with `countsWhen`) or a manual/admin item (e.g., cheat sheet update). Planner collaborates via propose-then-accept (e.g., offering a follow-up check after an assisted attempt) rather than silently piling up tasks; server code auto-completes criteria-backed tasks only when validated M8 evidence satisfies `countsWhen`. Manual completion never grants credit. On opening a new study day (configurable `studyDayStartHour`, default `5` AM local), lazy rollover leaves active work, drafts and in-flight turns alone. It surfaces unfinished tasks in a _"Carry over from yesterday?"_ strip (plus an optional 30-second end-of-day wrap-up).
- **M11d L/M (Compact learner profile):** tiny, user-editable global + per-course learner profile (hard-capped ~300 tokens total) injected into the prompt and treated as testable hypotheses rather than fixed truth. Tutor proposes a profile update only after repeated observations, never silently rewriting it every turn.

## M12 · Realistic exams

- **M12a M:** store date, duration, point weights, coverage and permitted references. Reserve unseen questions and label prior exposure. Shortened sets are diagnostics. Offer skip and return. Verify points and scope against explicit sources.
- **M12b H review / M build:** enforce `sitting → frozen → optional unaided extension → review` server-side. Deadline survives reload. Restrict tutor, Scratch, tools (including `search_history`/`read_block`), worked history, M10b course theorem/definition views, and answer keys until review. At cutoff freeze answers and captured versions. For paper work, mark ambiguous late uploads unverified rather than guessing completion time. Never let later edits replace the timed original.
- **M12c M:** compare independently recovered points, then assisted recovery, identify the first lost step, and feed fresh checks to M9 and tomorrow's right-hand task list. Test direct API calls during the exam, tab switching, cutoff races, late pages and two distinct scores.

## M13 · Evidence of improvement

**M13a L presentation / M aggregation:** weekly view of comparable unseen points by cutoff, viable first moves, cue dependence and delayed success after help. Show denominators, missing follow-ups, task conditions and original work. Never equate attempted count with retention. **M13b H only if interpretation is contentious:** examine held-out results before changing scheduler assumptions. If the dashboard doesn't change what the learner studies, simplify it.

## M14 · Installable PWA (last queued milestone)

**M14a L/M:** package Manta as an installable Progressive Web App so one centrally updated web app works cleanly on iPad, Android, and desktop without native builds or App Store distribution:

- Add web app manifest (`name`, `short_name`, `start_url`, `display: "standalone"`, theme/background colors, 192px/512px icons, iOS touch icon/meta tags).
- Add a minimal service worker for static app-shell assets only—never cache stale `/api/*`, auth, SSE streams, or exam-cutoff responses. Handle app updates cleanly without losing unsent drafts.
- Document and verify a private HTTPS serving/tunneling path (e.g., Tailscale HTTPS or private reverse proxy, required by iOS Safari for service workers and standalone install; keep single-user server unexposed to the public internet).
- **Acceptance:** install on iPad and Android in standalone mode, verify session persistence, draft autosave across app switches, clean update reload, and auth stability.

## M15 · Native Manta widget design system (deferred, very late)

**Status:** deferred idea; not in the implementation queue. Revisit after M14 and only when several real screens need shared reusable widgets.

Design and build Manta's own widget system for exams, quizzes, progress views and similar study surfaces: shared layout, typography, spacing, controls, question/answer states, timers, progress indicators and data-display components used consistently instead of one-off UI. Tie every widget to the existing semantic theme variables so Manta, Dracula, Nord and Gruvbox work without component hex colors. Keep behavior server-authoritative and version saved specs, accessible with keyboard/focus, responsive on mobile, and covered by visual/browser tests. Prefer native deterministic components over embedding arbitrary generated HTML.
