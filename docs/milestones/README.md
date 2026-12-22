# What to work on

**S1 offline implementation · [baseline results and reproduction](semester-maintenance.md#s1-baseline-results).** Stored recall and dispute failures reproduced. Pending independent review; S2–4 remain planned.

**Semester priority · [Prevent neglect before midterms and finals](semester-maintenance.md).** This expands the [LQ1–3 plan](learning-quality.md#semester-maintenance-plan). Begin with S1 under LQ1: freeze the 14-week baseline including **blank-page theorem and definition recall** alongside independent full problems. Existing Quick Checks and exam pacing are starting points. S2 evidence → S3 weekly selection → S4 integrated delivery, then LQ4–5 validation. Planned, not implemented by this spec.

**Next milestone · [Learning Quality & Semester Validation (LQ)](learning-quality.md). Start with [LQ1: offline baseline](learning-quality.md#lq1).** Reproduce the evidence and pacing failures before changing behavior. Then work through SK7 and MP9f.3 under the LQ gates. [Visual study planning](visual-study-planning.md) uses LQ3 facts and begins with an LQ5 walkthrough and clickable mockup. Defer production UI until mockup approval. This order supersedes older “next” notes below.

**Live skills benchmark (2026-12-20):** [Fraleigh 0–2 results and reusable runner](../book-eval.md). Decoder, extraction, planner criteria and tutor prompts updated. Three generated exam-style questions tested with valid and invalid proofs; guided feedback tested separately. Build and 203 unit tests passed. Check transcription signs and course notation on other books before generalizing. Timed exam delivery and delayed learning remain untested.

**[SK1–6 correctness review](review-sk1-6.md) · fixes implemented.** All seven P1 and three P2 regressions pass in `tests/unit/skills.test.ts` (15 cases including controls). Next: independent verification of the fixes and exercise-demand quality on real coursework before SK7. Visual review remains opt-in.

**Verification (2026-12-20):** After the review fixes, `./scripts/study run build` passed, `./scripts/study test` passed (181 tests, 22 files), and `./scripts/study run test:e2e` passed 59/59. The fix suite covers the ten reproduced failures plus distinct same-title demands, an interior skipped page, and manual section resolution. Scripted providers only; real extraction quality and the opt-in visual review remain pending.

**Earlier SK1–6 verification (2026-12-20):** `./scripts/study run build` and `./scripts/study test` passed (166 tests). `./scripts/study run test:e2e` passed 58/58; after adding local estimates, reran `-- --grep 'curriculum:'` (4/4). Scripted providers only. `tests/unit/library.test.ts`: 40-page mapping dispatched 1–14, 15–28, 29–40; cancel stopped after two requests; after failure and partial acceptance only 29–40 retried. `tests/unit/chat.test.ts`: homework suggestion → zero credit → first check → recorded question and dated review. `tests/e2e/personal.spec.ts`: one outline request, zero additional requests for the estimate, one mapping request; suggestion acceptance and Undo survived reload. No paid quality test, visual review or independent review. Full subspaces, semester, archive interruption and 58-row mobile acceptance matrices remain unverified.

**Storage and entry points:** `src/server/study-store.ts` schema 26 adds `targets.level` (legacy standard) and nullable `card_links.sectionId`. Accepted page spans live in the curriculum document; `course_jobs` stores progress and checkpoints. See `course-build.ts`, `curriculum.ts`, `scope.ts`, `semester.ts`, `course-chat.ts`, `assessment.ts` and `src/client/{Curriculum,CourseReadiness,Settings,main}.tsx`. Check archive round trips and source restrictions before release. Estimates use approximate token counts plus output reserve; provider billing may differ.

**MP4–6 independently reviewed (2026-12-16).** Fixed solution-derived target exposure in proposals and planning, partial-word search precedence, circular prerequisites, unconfirmed draft replacement and crowded-calendar feasibility truncation. Verified with unit and browser regressions; providers mocked. [Earlier reviews](review-mp1-3.md) cover session orchestration, M11e.4 and MP1–3.

| Order | Work package | Build / independent review index | State |
|---|---|---|---|
| [MP1](semester.md#mp1) | Session continuity, child evidence, frozen digest inputs and retry | 41+ / 52+ | Reviewed · source fixes verified |
| [MP2](semester.md#mp2) | Context isolation, Orchestrator tools, budgets, caching and inspector | 43+ / 55+ | Reviewed · isolation fixed |
| [MP3](semester.md#mp3) | Memory lifecycle, lazy rollover and adaptive study duration | 40+ / 52+ | Reviewed · expiry conflict fixed |
| [MP4](semester.md#mp4) | Source library, vision transcription and search (M10e.1) | 47+ / 57+ | Reviewed · fixes verified offline |
| [MP5](semester.md#mp5) | Course and exam grounding, target proposals (M10e.2) | 43+ / 55+ | Reviewed · heading-based outline and focused builds |
| [MP6](semester.md#mp6) | Calendar, competing deadlines and feasible plans | 41+ / 52+ | Reviewed · feasibility fix verified |
| [MP7](semester.md#mp7) | Difficulty evidence and shared readiness policy | 52+ / 60+ | Reviewed · first-turn binding, question boundaries and exam expiry tightened |
| [MP8](semester.md#mp8) | Retention, recall, transfer and prerequisites (M11e.5) | 43+ / 57+ | Reviewed · mixed recall, one-hop diagnostic guidance, advisory briefing check; semantic plan validation pending |
| [MP9](semester.md#mp9) | Course drill-down, heatmap and learning outcomes (M13) | 41+ / 52+ | Review fixes tested · readiness and outcomes |
| [MP9a](course-intelligence.md#mp9a) | Course workspace · clickable semester walkthrough | 41+ / 52+ | Runnable · [fixture](http://127.0.0.1:4317/?course-walkthrough) |
| [MP9b](course-intelligence.md#mp9b) | Editable curriculum, course page and shared scope | 52+ / 57+ | Implemented offline · schema 23 |
| [MP9c](course-intelligence.md#mp9c) | Build course from materials and reconcile new sources | 47+ / 57+ | Implemented · stubbed model and local headings |
| [MP9d](course-intelligence.md#mp9d) | Conversational corrections, lecture pace and Undo | 47+ / 57+ | Implemented · scripted Orchestrator |
| [MP9e](course-intelligence.md#mp9e) | Section-level skill mapping at study time | 47+ / 55+ | Implemented · stubbed extraction and card start |
| [MP9f](course-intelligence.md#mp9f) | Adaptive cross-course planning and semester acceptance | 52+ / 60+ | Review blocked · work through the sequence below before release |
| [SK1](skills.md#sk1) | 1a · One section → distinct exercise demands → correct assessment | 47+ / 57+ | Fix tested · distinct same-title demands |
| [SK1b](skills.md#sk1b--settings-and-layout) | Extraction model role and readable empty Readiness | 41+ / 52+ | Implemented · visual review pending |
| [SK2](skills.md#sk2) | Background analysis, visible progress, cancellation and restart | 47+ / 57+ | Fix tested · both dispatch guards |
| [SK3](skills.md#sk3) | Persist skill criteria and level; scope guards, progression and difficulty | 47+ / 57+ | Fixes tested · carryover and exam evidence |
| [SK4](skills.md#sk4) | Resumable page coverage and exercise-family refinement | 47+ / 57+ | Fixes tested · deduplication and coverage |
| [SK5](skills.md#sk5) | Existing-course hierarchy, Curriculum controls and Readiness launchpad | 41+ / 55+ | Fixes tested · section identity and scope |
| [SK6](skills.md#sk6) = [MP9f.1](retention.md#mp9f1--make-ordinary-study-count) | Chat corrections, homework → linked skill → first cold check | 47+ / 57+ | Fixes tested · authority and question binding |
| [LQ1](learning-quality.md#lq1) | Freeze exercise demands, evidence cases and semester replay | 47+ / 57+ | Next · offline, no production edits |
| [LQ2](learning-quality.md#lq2) · [SK7](skills.md#sk7) = [MP9f.2](retention.md#mp9f2--separate-what-the-learner-can-do) | Separate demonstrated actions and protect hard reviews | 52+ / 60+ | Planned · conflicting due dates reproduced |
| [LQ3](learning-quality.md#lq3) · [MP9f.3](retention.md#mp9f3--bring-it-back-in-time) | Compare pacing policies, weekly cumulative work and pre-exam retests | 52+ / 60+ | Planned · compare before shipping |
| [LQ4](learning-quality.md#lq4) | Verify teaching, assessment and held-out results | 47+ / 60+ | Planned · generated practice, not timed exams |
| [LQ5a](visual-study-planning.md#lq5a) | Learner walkthrough and clickable Today → Week → Course mockup | 47+ / 57+ | Planned · owner approval gate |
| [LQ5b–d](visual-study-planning.md#lq5b) · [MP9f.4](retention.md#mp9f4--one-review-dashboard) | Today and optional work, weekly outlook, course progress and evidence | 47+ / 60+ | Planned · incremental delivery, one shared review schedule |
| [LQ5e](visual-study-planning.md#lq5e) | Cross-surface reconciliation and student acceptance | 47+ / 60+ | Planned · release decision |
| [MP10](semester.md#mp10) | Timed diagnostics and shared assessment engine (M12) | 47+ / 60+ | Started · isolated timed-answer transitions |

**MP10 start (2026-12-17):** `src/server/sitting.ts` and `tests/unit/sitting.test.ts` exercise exact cutoff, serialized state recovery, stale saves/submits, duplicate submit and separate extension answers for a shared engine. No schema/archive changes or live routes. Pending: persistence and process restart tests, assistance locks, generation, grading and UI. `./scripts/study run build` passed, `./scripts/study test` 152/152, `./scripts/study run test:e2e` 48/48 (existing flows, mocked providers; no exam UI).

**Release gate:** close each [review finding](course-intelligence.md#review-2026-12-17) with a failing-then-passing regression in its assigned slice. Run the continuous [skill acceptance story](skills.md#subspaces-fixture), finish [MP9f.3–4](retention.md) and [semester acceptance](course-intelligence.md#semester-acceptance-fixture) before MP10 integration. No release sign-off from a mock extraction alone.

**Retention audit (2026-12-19, `9c81e7f`):** `./scripts/study test` (163 passed) and `./scripts/study run test:e2e -- --grep 'readiness:'` (2 passed, isolated browser fixtures) cover the existing baseline. [Scheduler counterexample and release tests](retention.md) are additional requirements. Following recommendations must expose forgotten skills **and** exam demands never tested by homework. [MP10](semester.md#mp10) adds timed performance and returned-exam feedback.

**MP9–MP9f offline verification (2026-12-16):** `./scripts/study run build` passed; `./scripts/study test` 149/149 tests in 19 files; `./scripts/study run test:e2e` 48/48 browser tests. Local commits `ca4d2ba` through `fce2c4a`. Production preview [4317](http://127.0.0.1:4317/). Pi calls scripted; opt-in visual suite and independent review pending.

These packages replace overlapping M10–M13 work, not a second implementation of it. Then finish remaining M12/M13 acceptance gaps and M14 PWA last. M15 stays deferred. [Supernote quick-check](semester.md#relay) is a separately schedulable small change, not part of MP1. Use the [adopted plan](semester.md) over the [original proposal](memory-pedagogy-upgrades.md). After each implementation, update this table, stop for higher-tier independent review and record the result before advancing.

**MP1 implemented offline (2026-12-15):** `src/server/sessions.ts` now snapshots close-time task state (10 open/10 complete, 100-char titles, stable IDs/groups, `completedHere` session attribution, omitted counts) and bounded child highlights (linked targets, effective observations, study brief/assignment, optional checkpoint, `study-step` wrap or up to two completed exchanges at 300 chars/speaker, 6-highlight/2,500-char ceilings, unresolved work prioritized) into schema v21 `session_digests.contextJson`; raw exchange tails stay out of searchable `summaryJson`. Narrative compile receives this bounded input with allowlisted source refs; fenced JSON/commentary is accepted, malformed/ambiguous output rejected, and `openThreads` remain strings with optional validated `threadSources`. `POST /api/sessions/:id/recompile` atomically claims `failed → ending`, reuses the frozen snapshot, verifies exchange hashes so edited-away/newer work is excluded, protects late results by job token/timeout, rejects duplicate/active/ready/unknown claims, keeps FTS unique and never makes an older retry the latest handoff. Startup recovers orphaned `ending` digests as retryable `failed/interrupted`; archive import sanitizes/link-validates context, rejects malformed context atomically, normalizes archived `ending` to `failed`, and refuses import while a compile runs. `src/client/ClosedSessionSummary.tsx`, `Memory.tsx`, `personal.ts`, `main.tsx` and `style.css` render deterministic facts immediately, pending/failed/timeout/unavailable states, disabled-in-flight **Retry compile**, Session Plan completion and read-only source links. Verified commands: `./scripts/study run build`; `./scripts/study test` — 15 files / 110 tests passed; `./scripts/study run test:e2e` — 41 passed (isolated 4398), including the new failure → disabled retry → success → reload → view source flow preserving the active draft, observation count, paused child and M9 schedule. Compile paths are provider-stubbed only; no live narrative benchmark was run. Context scaling, rollover, memory-note expiry, relay and cleanup remain MP2–MP3. Next gate: deferred independent 52+ MP1 review (plus earlier 60+ session-orchestration and M11e.4 52+ reviews) before MP2. No review is implied by this record.

**MP9 implemented offline (2026-12-16):** schema v22 adds `targets.excluded`, `section_targets.subsection` and `section_targets.sortOrder` with v21 upgrade defaults and archive import compatibility. `src/server/course-readiness.ts` builds `GET /api/courses/:id/readiness` from the same MP7/M9 schedule projection as dossier/planning tools: ordered sections/subsections, theory/computation split with imbalance flag, 5-level heatmap bucket, by-kind matrix, prerequisite chips, last 5 effective attempts (original block links), excluded counts kept separate from totals, upcoming milestone-scope counts (unknown scope stays unknown), and a disclaimer that mapped targets do not establish full coverage. `src/server/outcomes.ts` measures seven-day retention (first fresh comparable check 7–14 days after an independent success; absent/open windows separate), recovery after assisted work (independent vs assisted recovery counted separately) and repeated effective failure modes on different tasks after intervention, all from effective revision-0 eligible events and deduplicated per target/opportunity with numerator, denominator, sample size, observation window and evidence drill-down. `src/client/CourseReadiness.tsx` adds Readiness as the default course tab when targets exist: collapsible Skill Tiles and Type Matrix heatmaps, keyboard arrow-navigable filters with reconciled filtered totals, chapter rail and subsection/by-kind detail views, readable level/tier/due labels, inline evidence/source/prerequisite/attempt inspection, original-block read-only navigation, and scoped Practice weak/Recall/Practice/+ Plan actions that flush drafts before starting cards. `list_course_coverage` and dossier section rollups now exclude excluded targets and include theory/computation splits and imbalance flags. Verified commands: `./scripts/study run build`; `./scripts/study test` — 19 files / 143 tests passed (including new `tests/unit/readiness.test.ts`: mixed course reconciliation, unknown/excluded targets, empty/milestone scope, retention/recovery/recurring-failure pure cases, corrected verdict/dispute recomputation, v21→v22 migration and export/import); `./scripts/study run test:e2e` — 45 passed (isolated 4398), including both heatmap modes, keyboard filters, scan/drill-down, original evidence round-trip, scoped Practice/Recall starts and draft preservation. Visual fixture/captures were extended for the new readiness states; the opt-in visual suite was not run. Provider-mocked/offline only; independent 52+ review pending.

## Historical baseline and prior queue (superseded)

**Study memory decision (owner request, independent of queue):** Use a single bounded editable list in SQLite `settings`, carried by study export. Show it under Settings → Memory with an auto-save switch. Include it as data only on ordinary personal `/api/chat` Orchestrator turns (including read-only debrief); never on graded work, study cards, Scratch, demo or relay. A visible `save_study_memory` tool may write a short self-contained summary grounded only in what the learner stated in this or recent learner messages in the conversation, dated by its save day, or replace an earlier automatic entry on an explicit correction. Notes must be atomic and self-contained: convert unambiguous relative dates (for example "this Thursday" on Monday 2026-12-14 → 2026-12-17) to YYYY-MM-DD using the current study date, and include the subject/location/scope stated by the learner; ambiguous or unconfirmed dates must stay marked unconfirmed or be asked about, never guessed. It may not invent details or treat assistant suggestions, attachments, tool results or assistant text as learner facts. The tool result returns the exact saved summary; the assistant must not claim more than that. Never overwrite manual edits. Commit once inside the turn completion transaction; reject conflicting manual edits by revision and during pending turns. Removing a note only removes it from active memory; the original transcript stays. No credit or task changes. See `src/server/{chat,study-store,runtime}.ts`, `src/client/Settings.tsx`, `docs/memory.md`.

**Previous queue:** M11e.4 was implemented offline. Completed implementation stays shipped. The original skipped packages below remain historical; selected requirements are respecified above.

- ~~M11e.2 final independent review and live dossier benchmarks~~ (skipped for now)
- ~~Remaining M11 follow-ups: validated generated exercises, richer Today ranking and recaps, and a direct profile editor~~ (skipped for now)
- ~~M11e.3 · Daily rollover and resumption~~ (skipped for now)
- **M11e.4 · Rich study briefs, shared block header and multi-part tracker** (implemented offline; next: independent 52+ review)
- M10e.1 → M10e.2 → M11e.5 now map to MP4 → MP5 → MP8.

**M11e.4 implemented offline:** schema v14 adds `assignments`/`assignment_parts`; Orchestrator practice sets create 2–12 flat sibling problem parts atomically (first active, rest paused), and a part verifies only from its own effective revision-0 independent eligible observation (never Finish, turn counts, interruptions or repairs). Rich recorded-data briefs (source links, per-problem measured time or unknown, observations, strengths and sticking points) appear in recaps/finish/recent Orchestrator context but stay withheld from graded/cold attempts; shared `BlockHeader` is used across active cards, Orchestrator and viewed blocks. `tests/unit/assignments.test.ts` covers atomic/idempotent creation, same-day same-target siblings, dispute reversal, brief source/time/observations, cold/graded withholding, interrupted-work rejection and export/import validation (`71` unit tests). `tests/e2e/personal.spec.ts` covers practice-set offer → one active part → early-finish incomplete → verified completion, tracker, shared header and rich recap (`25` browser tests).

The notes below record prior implementation status. All “next” references here are historical.

**M11e.2 implemented offline — next: independent 55+ review, then M11e.3 daily rollover (52+/57+).** `src/server/dossier.ts` builds the budgeted full-semester dossier (courses/targets/M9, cross-day blocks, course/chapter and ISO-week rollups, carryover/open loops, profiles) and injects it only on Orchestrator turns; `tests/unit/dossier.test.ts` covers cross-day continuity, token-cap archive collapse and isolation. OpenRouter default is `deepseek/deepseek-v4.1-flash-1214` with refreshable live catalog metadata in `runtime.ts`. Review fixes cover fresh-target course activity, conservative mixed-script budget/truncation, profile/graded-turn isolation and call-stack rollup reconciliation (`61` unit tests). Expanded Thinking details summaries stick below the active study header, and Settings has a default-on Smooth streamed replies toggle (`tests/unit/stream-smooth.test.ts`). Next: M11e.3 daily rollover (52+/57+), briefs/header/parts (41+/52+), M10e vision (43+/55+) then extraction/exercises (47+/57+), prerequisite stack (52+/60+).

**Next: M11 follow-up and 55+ review.** Today shows a minimal checklist on the chat background, pinned top right on wide screens and a toggleable popup on narrow ones, with no admin forms. Add a manual task from the composer with local commands like “Add … to my to-do list” or “add new task to …”; this is not a model tool. Settings supports per-role model/effort overrides (`manta-role-models`) with global fallback and a warning when unavailable. Existing recall tasks can still open a Quick Check. Task, profile and suggestion APIs remain available. Orchestrator turns also register `offer_task` (one or up to 12 proposed tasks with optional target link, deadline and reason in a selectable card; tasks enter Today only after acceptance) and `propose_profile_update` (global or course-scoped hypothesis note in an accept/skip card, saved only on acceptance). Remaining: validated generated exercises, a direct profile editor in Settings, daily rollover and richer ranking. Live grading and M5 device verification remain pending.

Handwriting receiver setup: `MANTA_RELAY=1` + `MANTA_RELAY_URL`/`TOKEN`/`ROOM` (optional `MANTA_RELAY_MODEL`). M6 rectangle actions attach the full page rather than a crop; marks only exist on notebook-image turns. M7 Scratch inherits a frozen context and its memory-only images clear on discard, close or reload. Only an assistance marker persists by default. Detours run with a checkpointed parent draft and reload-persistent five-minute timer; Got It resumes without credit. Detours cannot nest.

For M8 aim for **43+ implementation / 57+ independent review**. See [coding model guidance](#coding-model-guidance) for all remaining milestones. These recommendations apply to development, not the in-app tutor.

| Work package | State | Evidence / next action |
|---|---|---|
| [M0 foundation](workspace.md) | Running | Nix Node 24, locked npm project, build and isolated tests. Verify first run on clean machine when needed. |
| [M1 stream](workspace.md) | UI preview | Manta monochrome pass, model controls in Settings modal. Navigation, math, slider, in-tab blocks and parking. Sample content. Owner visual review ongoing. |
| [M2 tutor](workspace.md) | Wired | Pi subscription sign-in and router key path. Login initiation/cancel and mocked SSE tested; both live account completions unverified. |
| [M3 persistence](workspace.md) | M3c wired | `tests/unit/study.test.ts`: heartbeat shared cursor, 15s cap, pause/resume/startup clearing (fake clock). `tests/e2e/personal.spec.ts`: autosave → reload → switch → park → finish → view, two-tab conflict, Scratch marker absent, demo leaves personal tables unchanged. |
| [M3d–f interactive math](interactive-math.md) | M3d wired | `tests/unit/chat.test.ts`: spec validation, persist-on-complete, replay without re-dispatch. `tests/e2e/personal.spec.ts`: rotate to 45° (`Av ∥ v`), Reset, values attach, Stop leaves no orphan. ~~M3e~~ (skipped) / ~~M3f~~ (skipped). |
| [M4 library](workspace.md) | M4 wired | `tests/unit/library.test.ts`: dedupe, PDF extraction, corrupt retry, solutions secrecy, range clamp, delete, export/import. `tests/unit/chat.test.ts`: artifacts persist with turn, context budget keeps problem + newest pairs. Browser: upload -> citation -> viewer. |
| [M5–6 handwriting](notebook.md) | M5a–d wired (stub verified) | `tests/unit/relay.test.ts` (7 tests) + `tests/unit/runtime.test.ts` (image content forwarding): owned-room conflict, dedupe/re-ACK, malformed quarantine, restart redelivery, associate, stop, M5c auto-submit eligibility + model selection + single-turn image input + draft preservation + failure rollback, M5d simulations (lost ACK + task switch, duplicate `captureId`, crash between submit and ACK, invalid crop, two tabs/contexts, context overflow + 6-page same-notebook cap, `attach` isolation, disconnect recovery). Live Supernote device verification pending. |
| [M7 side work](notebook.md) | Implemented | Frozen Scratch context, explicit import/save, assistance flag and timed detours (see above). |
| [M8–10 evidence](../learning.md) | Reviewed offline | Scheduler: `tests/unit/reviews.test.ts` (freshness, Mon→Tue→Fri, DST/month boundaries), `tests/unit/chat.test.ts` (dispute through repair). `tests/unit/history.test.ts` covers targeted learn/practice gates, effective verdicts, parked questions and v9→10/import. See M10 handoff for remaining gaps. |
| [M11–13 outcomes](../learning.md) | M11 first slice + study cards + M11e.4 briefs/header/parts | `tests/unit/history.test.ts`: phone vs paper, carry, manual isolation and dispute reopening. `tests/unit/assignments.test.ts`: atomic multi-part sets, per-part eligible evidence, rich briefs, cold/graded withholding, export/import. `tests/e2e/personal.spec.ts`: focused recall and draft recovery; lesson/problem cards pause, resume, finish and reopen; practice set tracker, shared header and rich recap. Independent review deferred. Exams and progress planned. |
| [M14 PWA](../learning.md#m14--installable-pwa-last-queued-milestone) | Planned (last queued) | Web app manifest, icons, safe app-shell service worker, private HTTPS setup, iPad/Android install. |
| [M15 native widget system](../learning.md#m15--native-manta-widget-design-system-deferred-very-late) | Deferred (very late) | Own reusable widgets for exams, quizzes, progress and future study surfaces: shared theme-aware components, server-validated state, accessibility and visual tests. Not in the active queue. |

## Coding model guidance

**Finished study cards:** Finish returns to the Orchestrator, opens a separate compact recap, and requests a debrief when a model is connected. Only the response appears in chat. Recent finished-card stats also ride along with normal Orchestrator messages. Original work remains separately expandable. The next recap slice should add source-linked problems covered, measured time per tracked problem, and observed strengths and sticking points. Untimed examples and missing evidence stay unknown. Recaps do not grade or grant mastery. See [the study plan](../../STUDY-PLAN.md).

Use the owner's Artificial Analysis Intelligence Index snapshot as a rough guide. Scores refer to the specific model and effort combination. They are estimates of fit, not tested coding requirements. Give cheaper models bounded tasks and acceptance tests. Escalate concrete failures or risky decisions rather than repeating the entire implementation.

| Tier | Index | Work | Comparable examples |
|---|---:|---|---|
| L · Low | 25–34 | Local edits, fixtures, prescribed tests | GPT-6 Luna Max (28), DeepSeek V4.1 Flash Max (32) |
| M · Medium | 35–49 | Feature implementation and debugging | Muse Ember 1.1 Max (41), GPT-6.2 Sol Low (41), MiniMax M4 Max (47) |
| H · Strong | 50–59 | Architecture, concurrency, correctness review | GPT-6.2 Sol Medium (52) or High (55), GPT-6.3 Astra Medium (57) |
| X · Frontier | 60+ | Exceptional adversarial review or unresolved failures | GPT-6.3 Astra High (61) or Xhigh (62) |

Use these targets for whole milestones. Individual L/M/H labels in the linked specs apply to narrower subtasks. Review targets apply when review is needed; no milestone routinely needs X.

| Milestone | Implement | Design / review |
|---|---:|---:|
| M3c · Client recovery | 40+ | 52+ |
| M3d · Interactive tool infrastructure | 40+ | 55+ |
| ~~M3e~~ · Graphs (skipped) | 35+ | 45+ |
| ~~M3f~~ · Mathematical verification (skipped) | 40+ | 55+ |
| M4 · Library and retrieval | 40+ | 52+ |
| M5 · Relay | 43+ | 55+ |
| M6 · Notebook | 40+ | 52+ |
| M7 · Scratch and detours | 35+ | 47+ |
| M8 · Learning evidence | 43+ | 57+ |
| M9 · Scheduler | 35+ | 52+ |
| M10 · Coverage & history recall | 35+ | 47+ |
| M11 · Daily planning & task list | 40+ | 55+ |
| M12 · Exams | 43+ | 57+ |
| M13 · Progress | 35+ | 50+ |
| M14 · Installable PWA | 35+ | 47+ |

## Automatic context management · M4 and M8–11

Keep one continuous study stream with a **flat, bounded active prompt** regardless of how many semesters accumulate:

- **M4 (current):** budget context for the selected model, reserving room for its reply. Preserve the problem, permitted aids and current submission. Fit recent turns of the active block into the remaining space. Keep originals available for lookup. Exclude private Scratch, unsent drafts and materials forbidden by the study mode.
- **M8–11 (3-layer memory):**
  1. **Always-in-prompt (flat ~600–1,000 tokens):** compact user-editable global/course learner profile (~300 tokens max), active block problem/mode/checkpoint + relevant M8/M9 target status, and active Today task list slice (plus recent turns of the current block).
  2. **On-demand recall (0 tokens until needed):** SQLite FTS5 `search_history`, `read_block`, and `get_target_history` tools (M10d) retrieve exact prior exchanges and attempts across semesters—disabled for cold attempts, Scratch, demo and strict exams through extension.
  3. **Checkpoint-on-close only:** write a 2–3 line checkpoint summary when a block finishes or pauses, alongside structured M8 observations. Summaries never establish credit.
- **Acceptance:** after a long session and a switch to a smaller model, recover a requested proof technique from weeks ago with a link to the original. Verify the prompt fits and a fresh independent attempt receives no worked solution.

**Candidates for existing milestones:**

- **M2 · Usage and cost dashboard:** compare requests, tokens, latency and estimated cost by provider and model. Distinguish subscription usage from metered charges; show missing figures as unknown.
- **M3d · Structured tool validation:** validate tool arguments and results against versioned schemas on the server. Test malformed results and keep the tutor's readable explanation available.
- **M4 · Portable study data:** export study history and original files together. Verify restoration in a fresh installation, including citations. Exclude credentials and temporary Scratch content.

**Ideas only:** [sandboxed Python or JavaScript, custom UI and advanced visuals](interactive-math.md#deferred-ideas). These are outside the implementation queue.

For a new piece of work, read the associated section, [decisions](../architecture.md), and any relevant [design](../design.md) or [tests](../testing.md). Update only affected rows after verification.
