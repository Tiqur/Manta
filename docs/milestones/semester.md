# Semester plan · MP1–MP10

**Goal:** carry the semester's organization so the learner can show up and study. Judge the plan by what the learner can solve independently next week, under time on the final and in a different course next semester. See [learning goals](../../STUDY-PLAN.md#learning-goals). Calendar, course and context views explain and correct the plan; studying still happens in the centered stream.

**Decision rule for MP9f and MP10:** if a learner could follow the recommendations for weeks, succeed on every suggested drill and reach the final without attempting the required complex work, the plan has failed. Bring the gap forward while there is time to teach, practice and retest. When time or evidence is insufficient, name the outstanding work and the risk.

The [index](README.md) owns current status, model tiers and review gates. This document owns implementation decisions. The [imported handoff](memory-pedagogy-upgrades.md) supplies detailed track numbers, examples, UI states, API sketches and additional test cases where consistent. Do **not** implement its A–E batches or paste its migration wholesale. These are specifications, not claims about shipped features.

## Working agreement

- Implement the assigned MP only. Work in small local commits, including tests. Record changed files, schema/archive impact, commands and outcomes, simulated vs live results, known gaps and the next gate in the index. Stop after implementation for independent review. A passing suite is not that review.
- Keep one SQLite ledger, one Pi runtime and one deterministic scheduler. A suggestion, elapsed time, completed card, memory entry or graph edge never creates credit. Preserve originals, disputes and effective revisions. Keep tasks (outcomes) distinct from queued cards (ways to learn); one adaptive skill per tutor block. The Orchestrator owns the broad plan.
- Change schema **only when needed**, taking the next free version in that package. Test fresh creation, upgrade with existing data, legacy v20 archive defaults, export → new DB import, invalid data rejection without partial writes and rebuilt indexes. Validate IDs, ownership, sizes and enums; never restore a running provider job from an archive. Keep credentials, hidden reasoning and private Scratch out.
- Every tool must appear in the actual allowed kit and runtime instructions for that turn, with a visible invocation. Use server checks, not just hidden buttons. Use shared domain functions for the API, prompt, preview and UI. Model-authored content and uploaded documents are untrusted data. Provider failure must leave saved work intact. No silent retries with a cost.
- Use [design](../design.md): semantic theme variables, `Prose` for math, `ConfirmDialog`, keyboard access, reduced motion, narrow layout and stable centered chat. Cover loading, empty, failure, retry and reload. Keep Today on the background, never a layout-shifting sidebar. Use the existing Memory page and Context entry. No second navigation system.
- For implementation run focused tests, then `./scripts/study run build`, `./scripts/study test`, `./scripts/study run test:e2e` (isolated 4398). Stub providers; no live accounts, paid prompts or device assumptions. Preview only on 4317. Visual suite only on explicit request; when requested inspect actual renders at 1440×900, 1280×720 and 390×780 across themes, including the full interaction. See [testing](../testing.md).

## MP1

**Session continuity · implementation handoff for the next agent** — tracks 1.1, 1.6, relevant parts of 5.1 and 6.6. Read [session orchestration](session-orchestration.md) and [memory](../memory.md). Start here, without a preliminary independent review. Finish the following three parts and stop. No context scaling, rollover, memory-note changes, relay or bulk cleanup in this package.

**Problem to reproduce:** the learner spends 40 minutes struggling with uniform vs pointwise convergence inside a child card; the parent only says “start” and “finished”. The next plan must be able to recover the unresolved quantifier issue and the unfinished task, even if narrative compilation failed and was retried the next day.

### 1. Close-time record

1. Trace `compileDeterministicSession`, `startAsyncCompile`, the close/start transaction and FTS indexing in `src/server/sessions.ts`; `SessionDigestSummary` in `src/shared/chat.ts`; `buildStudyBrief` in `src/server/assignments.ts`; task state and the existing digest archive path in `src/server/evidence.ts`. Reuse the current `session_digests`, `summaryJson`, `tasks.groupTitle` and archive support. Do not recreate them.
2. Extend the summary with optional, version-compatible task and child records. Snapshot Session Plan completion at close, before any next-session changes. Use authoritative task eligibility and the closing study day, including carryovers actually in the plan. Distinguish day-level state from work attributable to this session; never attribute another session's completions to this one. Keep stable task IDs, group and clipped titles (100 chars; 10 open and 10 complete, with omitted counts). Missing legacy fields mean unknown, not zero completed.
3. Build compact child highlights from `study_cards.parentId`, block status/checkpoint, linked targets, effective observations, measured brief and last completed `study-step` wrap. Prefer paused, unfinished, missed or assisted work. If no wrap, allow at most two completed exchanges for a struggling/paused card, clipped to 300 chars per speaker. Keep a total 2,500-character highlight budget with stable tie-breaking and source IDs. Reserve space for the most important unresolved issue before routine successes. Avoid loading full histories or calling a model under the write lock.
4. Preserve the close-time selection for retry: bounded structured facts plus source references (block, turn ID/ordinal and target where applicable). Resolve only the selected completed versions, never newer turns or edited-away text. If a referenced exchange changed or disappeared, omit it and mark the source unavailable. Never put raw exchange tails in searchable summary JSON. Keep drafts, images, Scratch, incomplete turns, hidden reasoning, answer keys and active assessment work out. Do not copy a transcript into study memory.

### 2. Narrative and recovery

1. Keep deterministic close synchronous and usable offline. Pass the bounded child input and task snapshot to the existing asynchronous `NarrativeCompileInput` alongside bounded parent exchanges. Label hypotheses; instruct the compiler to identify unresolved issues, next action and source references without granting mastery. Validate returned references against the supplied set; do not invent links. Preserve existing string fields for old clients/archives; add optional structured references. The deterministic facts remain accessible if prose fails.
2. Accept valid bounded JSON, including a fenced response or surrounding commentary. Reject malformed/ambiguous output safely. Preserve the existing timeout and distinguish deliberate deterministic-only completion from a failed requested compile. Show quiet feedback on timeout; the planner must continue from saved facts. No extra model call for cleanup.
3. Add `POST /api/sessions/:id/recompile` with the existing validated provider/model/effort choice. Only a failed closed digest can be claimed; atomically transition `failed → ending`, launch once, then `ready` or `failed`. Reject duplicate, active, unknown and already-ready requests without dispatch. Reuse the original snapshot; legacy retries use only available historical inputs. Never rerun session close, mutate tasks, move the active block or restart unrelated planning barriers.
4. Guard writes by job identity so late results after timeout, restart, replacement or import cannot overwrite a newer digest. Recover orphaned jobs as retryable without automatic billing. Update title, narrative, references and FTS consistently. A retry of an older session must not make it the latest session. Preserve the existing Stop behavior and avoid duplicate calls from two tabs.

### 3. UI and acceptance

In `src/client/Memory.tsx`, the closed-session surface in `main.tsx` and existing briefing feedback, show deterministic content immediately. Display pending/failed states, a disabled-while-running **Retry compile** on failure and links from unresolved items to original work. Navigation must not resume a closed block or modify its evidence. No new full-page workflow.

| Fixture | Required observation |
|---|---|
| Parent with one turn; paused child, finished wrap, many routine siblings | Injected compiler stub sees the sticking point, valid source, correct task snapshot and bounded inputs. No excluded material. |
| Close across 05:00, change tasks, resume a child, then retry | Same historical tasks and selected sources; no newer work. Edited-away text stays out. |
| Offline, fenced JSON, invalid output, timeout, late success, restart | Saved summary always readable; no stuck barrier, stale overwrite or implicit extra spend. |
| Two concurrent retries, retry after success, nonexistent session | Exactly one provider dispatch for one valid claim; no duplicate FTS hits or title corruption. |
| Legacy and new digest export/import | Optional fields handle missing data; valid links survive; unsafe references rejected or omitted. |
| Browser: close → failure → retry → reload → open source | Correct status and working link, active draft preserved, no change to observation count or M9 schedule. |

Add coverage in `tests/unit/sessions.test.ts`, relevant archive tests and `tests/e2e/personal.spec.ts`. Report the simulated compile separately from any still-unverified live path. **Stop after MP1 implementation.**

## MP2

Implementation decision: derive access from persisted block and attempt state for browser, relay and preview, never from a requested role. Cold turns exclude all earlier exchanges, briefs and retrieval. Preview reports metadata only and never reads drafts. MP3 uses the existing winning-turn transaction for staged memory and offers rollover via the existing explicit session controls only.

**Context isolation, tools and diagnostics** — tracks 1.2–1.4, 1.8, 5.3, 6.8. Owners: `chat.ts`, `runtime.ts`, `dossier.ts`, `study-store.ts`, `planning-tools.ts`, `relay.ts` and shared context types.

1. Centralize the role/attempt policy before adding context. On ordinary personal Orchestrator turns expose read-only `get_recent_sessions` and `list_course_coverage`; reserve `planStep` and Deep Briefing for explicit planning. On guided lessons/practice only, add up to 200 tokens of linked effective failure modes and labeled course/global hypotheses. Do not include raw answer-bearing reasons or parent chat.
2. Close the present gap: `chat.ts` gates history but still supplies `searchFiles` and `readPages`. Withhold library, planning, prior work, notes, handoffs, profiles and hints on cold assessment turns, across browser and relay. Keep the current problem, permitted prompt, submission and required grading capability. Explicit help must exit independent conditions before tutoring. Scratch/demo have no kit. Never leak excluded content through preview or tool descriptions.
3. Build stable context first (course/exam briefs when available, compact ledger, historical rollups, up to six recent closed digests with source links, hypotheses); then changing priorities, study queue, Today, unresolved items, date and active notes. Stable serialization and deterministic ordering. Trim by importance, not position: current work and output reserve first, then live priorities and newest handoff before historical detail. Keep omitted-exchange lookup. Allow up to ten current-session finished cards within the existing recap cap.
4. Use these **ceilings**, never padding. Dossier ≤32K: min(6K, 15%); through 128K: min(14K, 15%); above 128K: min(24K, max(14K, 10%)). Planning history ≤32K: six pairs/3K; larger: fourteen/8K. Respect the total model budget including tool schemas, images, instructions and reply reserve. Do not truncate the problem to fit a historical ledger.
5. Extend Context with last actual request vs `GET /api/blocks/:id/context-preview`. Use the same pure builder with explicit model/role and label assumptions about unsent input. No DB writes, provider calls, automatic retrieval or draft upload. Show section estimates, omitted counts and reasons, tools, visible trace, safe source links and whether the stable prefix changed. Distinguish that local comparison from provider-reported cached tokens; unsupported figures are unknown. No hidden reasoning, secrets, image bytes or forbidden snippets.

**Pass:** test the actual registered kits and rendered prompts for each role, including graded learn, relay and mock exam. At 32K/128K/200K/1M with a large ledger, assert budget, retained tasks, latest handoff and omission pointer. Compare identical-prefix fixtures and deliberate invalidation. Preview matches actual selection given identical inputs. Extend `scripts/memory-replay.mjs` with baseline vs candidate probes for exact recall, current task, stale fact rejection and correct next action. Report successes/total, estimated input, actual cached/uncached tokens, first-token latency and cost where available, with same model/effort and fixtures. Stubbed measurements are not live cache benchmarks.

## MP3

**Memory lifecycle and study-day planning** — tracks 1.5, 1.7, 4.4, 6.5–6.6. Extend `shared/memory.ts`, `server/memory.ts`, workspace snapshot, Memory, Today and briefing widget.

- Keep one editable list. Optional source block/turn/ordinal, explicit `expiresOn` (first inactive study day), archive and restore. Dates in prose alone do not expire a note. Never guess ambiguous dates. Active limits remain 20 notes, 300 chars each, 3,000 total. Bound archive storage separately and visibly; never silently delete manual edits. No ranking, decay or reevaluation agent.
- Stage up to three atomic learner-grounded notes in one reply. Validate against staged state, then commit once with the turn and revision check. Stop, failed turn, stale edit or replay cannot leave partial writes. Source links respect edits. Restore checks capacity and expiry. MP6 owns accepted dates; an old note must not compete with a corrected milestone.
- Derive stale day from meaningful activity using configured study-day boundary, not page views. Offer lazy rollover once appropriate; keep draft, attachments, active child and pending turn intact. No forced switch. Legacy paused cleanup remains optional and explicitly confirmed.
- Replace fixed duration choices with an accessible 15–720 minute slider, quick presets and exact value. For long days allocate phases including breaks. Commit only the near-term detail; use actual time, fatigue and outcomes to adapt the next phase at natural transitions. Do not create a dozen cards or bill a new planning call on every heartbeat.

**Pass:** boundary/DST, multiple sessions, note expiry/restore, legacy import, three saves plus conflicting manual edit, Stop/replay, multi-tab rollover with draft, 15/45/120/480/720 minute prompts and keyboard/mobile controls. A slow first phase reduces subsequent scope without exceeding remaining time.

## MP4

Implementation evidence: `src/server/{library,sources,transcribe,history}.ts`, Courses → Materials → a file’s Vision transcription controls, and the Document viewer. `tests/unit/library.test.ts` covers concurrent deduplication, cancellation/settlement, whole-document and range estimates for a 16-page PDF, actual rasterization against a mocked HTTP response, one-use confirmation, failed/retried pages, restart, corrections, solution exclusion and import. Live image acceptance and price filtering remain unverified; independent 57+ review pending.

Updated conversion decision (owner override): a visible default-on paid auto-accept toggle in Materials authorizes the upload handler to request and redeem one quote for all pages of a newly created material PDF/image. Persist locally. Never auto-start on duplicates, existing files, messages, solutions, retry, import, render or restart. Toggle off or manual use requires review of price, time and routing ceiling. Keep single-use expiring file/model/page quotes, cancellation, price limits, one running job and no automatic retries. Busy or unavailable routes leave files for manual review.

**Source library and math retrieval** — tracks 3.1–3.2, file roles from 3.4, 6.1. Extend library, history index and Courses drawer together.

- Preserve opaque originals and cheap extracted text. Add page-level Markdown/LaTeX, source page, model/version, status, errors and manual correction. Original page wins when transcription disagrees. Inspect side by side, fix a sign or exponent, retry selected pages and update the index. Reprocessing must not overwrite a manual correction silently.
- Add validated roles `material`, `textbook`, `syllabus`, `past_exam`, `homework`, `solutions` and optional same/other professor provenance. Exclude solutions from retrieval and derived context, including after reclassification. Invalidate affected derived material. Never treat a PDF as instructions.
- Remember the last confirmed vision model locally. A connected model alone does not authorize sending files. Confirm all unfinished pages or a selected range; leave raw when there is no confirmation or the chosen route fails. Expose progress, cancellation, partial success and retry without resending completed pages. No paid restart after crash.
- Use FTS5/BM25 with exact phrase first, then controlled stemming/OR and escaped token-prefix fallback. Porter is not substring search. Preserve symbols, identifiers, mixed scripts and page citations. Rebuild indexes transactionally and keep the non-FTS path functional.

**Pass:** mocked scanned worksheet, mixed PDF and 16-page textbook; no opt-in means zero dispatch. Cancel/restart, malformed math, corrected page reindex, duplicate upload, budget exhaustion, role change, solution exclusion, corrupt file and archive round-trip. Compare exact, inflected, prefix and symbolic queries against fixed expected pages.

## MP5

Courses → Brief derives approximate page ranges from explicit chapter and numbered headings across all non-solution pages (`src/server/outline.ts`). Focus restricts new document excerpts to that range, including for older materials. Build samples section starts then spread pages (~42k text characters total), plus course notes, existing target titles and current accepted analysis. Document type is inferred. Scans need transcription before heading detection; manual vision can select a detected range, billed one page at a time. Tutor search returns section bounds for five-page reads. Review before saving. Changed sources suspend stale analysis. Course PDFs have a 256 MB upload limit; the JSON archive remains bounded (400 MB including base64). Messages are separate from course materials.

**Course grounding** — tracks 3.3–3.4, 6.2. Add outline navigation and chapter/subsection ordering from explicit sources. Preserve unsectioned material. Propose target kind, title, section, source file/page and prerequisite links; validate all references within course, deduplicate and let the learner edit/select before committing.

- `compile-brief` proposes syllabus scope, sequence, notation and weights (≤2,000 characters) plus candidate dates for MP6. `analyze-exams` proposes exam format, proof expectations, recurring combinations and traps (≤2,500 characters). Keep citations and sample count; distinguish same-professor evidence, other-professor analogies and uncertainty. One exam is an example, not a rule.
- Let the learner inspect, edit, accept, clear and regenerate without overwriting manual changes. Track source revisions and flag stale conclusions. Inject compact accepted context via MP2, not raw files. Use it for generating new problems; keep inferred style and prior solutions away from cold grading. Expose source-linked course/profile hypotheses for correction.

**Pass:** broken outline, duplicate target, wrong course/page, solution-only sources, conflicting dates, one vs multiple professors, stale source, manual edit race, provider failure and archive restore. No targets or dates created on proposal alone. An accepted brief fits the dossier without displacing Today.

## MP6

Courses → Calendar groups assessments by local month. Save confirms the dates and optionally archives selected dated study notes. The ramp below is a baseline; adjust priority using delayed independent performance, missed/assisted attempts, shared scope and due reviews. Keep older material in rotation. Homework is optional; its absence has no penalty. `src/server/agenda.ts` estimates one pass using comparable completed cards and explicitly leaves unknown costs unpriced.

**Deadlines and feasible planning** — tracks 4.1, 4.4, calendar parts of 6.7. Add course milestones for quizzes, midterms, finals and homework. Store local calendar date, kind, title, optional weight, explicit scope, notes, archive state and source. Unknown scope is distinct from explicitly cumulative. Validate section/target union in the same course; exclude excluded targets. Review proposed syllabus dates before insertion. Link or supersede duplicate notes with confirmation. Never infer a confirmed exam from chat.

| Calendar days remaining | Midterm/final strategy |
|---|---|
| 15+ | Regular learning and retention |
| 8–14 | Map scope, find coverage gaps |
| 4–7 | Close high-value gaps, increase difficulty |
| 2–3 | Timed mixed practice and targeted repair |
| 0–1 | Consolidation and brief recall; avoid new material by default |

Quizzes ramp at 2–4 days then consolidate at 0–1. Homework creates deadline pressure, not an exam simulation. Past dates leave the ramp. Use calendar dates for countdowns; keep M9 study days separate. Evaluate all upcoming assessments together using urgency, known weight, overlap, missing coverage and available time. Stable tie-breaks; explain the trade-off. Do not penalize unknown weights as zero.

**Feasibility:** compare known available minutes against a range estimated from comparable measured work plus breaks. If only today's time is known, report today's fit and leave future capacity unknown. For 12 hours available vs ~25 required, name the shortfall, prioritize a feasible high-value subset and show deferred topics. Do not invent precision or silently drop commitments. Surface month/agenda and edit controls; plug in MP7 readiness and MP10 actions only when functional.

**Pass:** cover every boundary including 2–4 days before finals, DST, competing courses, shared targets, unknown vs cumulative scope, duplicate syllabus import, edited dates, archived events and infeasible plans. A dated milestone changes proposed priorities, never credit or an accepted task by itself.

## MP7

Implementation decision: `study-store.ts` freezes a separate card intent and per-target evidence basis when a standalone card is created. Use the saved task statement and linked course page, never an offer's difficulty label alone. Only a complete matching exercise from a same-professor past exam supports exam difficulty; other matched course exercises support standard work, explicitly basic exercises foundational. Require a full-statement request for definition/theorem production; recognition is insufficient. Missing links or ambiguous provenance remain unknown. `reviews.ts` projects only eligible M9 decisions on real first attempts, tracking historical and current evidence separately. Unknown misses conservatively clear support. A delayed pass needs a fresh due exercise at the relevant level; due today and overdue are distinct. Archived snapshots must not attach to already existing legacy work. Readiness reports demonstrated coverage for mapped targets only.

**One evidence interpretation, three different answers** — replaces the hard interval caps in track 2.2 and the lifetime-maximum rule in 4.2. Extend `shared/evidence.ts`, `server/evidence.ts`, `reviews.ts`, assessment and card creation, then consume one projection in planning tools, dossier and readiness endpoints.

| Question | Evidence |
|---|---|
| How long has it held? | Existing M9 schedule, due date, fresh delayed successes and actual elapsed days. A future interval is not elapsed retention. |
| What level was demonstrated? | Highest historical qualifying level, currently supported level, last independent exam-level pass and last delayed exam-level pass, each with a source. |
| What still needs testing? | Scope-specific gaps: unknown, weak/assisted, lower-level only, exam-level once, delayed exam-level demonstrated. Show due/overdue separately. |

1. Record intended `foundational`, `standard`, `exam` or `variation` on a card. Freeze actual task identity, target links, difficulty and provenance at presentation/attempt time. A card label is intent, not proof that every adaptive exercise met it. Record unknown when unsupported. A novel variation is not necessarily exam-level; require a defensible course rubric or source match. Never promote from duration or model self-label alone. Preserve legacy schedules; no invented standard passes or retroactive relabeling.
2. Derive the projection from the same effective, eligible events as M9. Keep `foldSchedules` authoritative for interval/credit; use shared eligibility logic, not a parallel grade interpreter. `delayed` is currently derived in planning tools, not a stored M9 status. Ignore repairs, bypasses, ambiguous help and disputed evidence for positive claims. Do not certify progress from early repeats. Disputes recompute all affected projections.
3. A later miss/assisted performance at a level invalidates current support at that level and above until fresh qualifying recovery. Historical peak remains visible. Easy successes cannot restore a failed exam-level claim. Require a fresh qualifying independent pass at the required level followed by a different independent due check at that level on a later study day for delayed support. Require standard full-statement production for definition/theorem recall; recognition alone does not demonstrate production. Never use recall to certify proof or procedure.
4. Return mutually exclusive bands plus orthogonal due, stale, unknown-difficulty and missing-scope indicators. Only count currently supported delayed evidence toward the conservative readiness numerator; flag overdue evidence separately and exclude overdue from the current numerator. Always show denominator, evidence date and gaps. This is demonstrated coverage, not predicted exam marks. Calendar, Courses and Orchestrator must agree exactly.

**Pass:** unchanged v20 schedules; foundational success at 30 days vs exam success yesterday; difficult pass → miss → easy successes → fresh hard recovery → delayed hard check. Exercise disputes at every step, repeated task, unknown aid, same-day practice, multi-target mixed difficulty and incomplete scope. Assert consistent counts across all consumers and unchanged credit semantics.

## MP8

Decision: `assessment.ts` constrains cold statement recall to at most three linked definitions/theorems. Require a per-target audit of domain, hypotheses, quantifiers, conclusion and requested edge case before a correct verdict. Missing checks cannot earn credit. Prerequisites are one-hop diagnostic leads in `dossier.ts`; teaching happens after grading, within the existing block. `chat.ts` checks briefing omissions and appends a visible advisory without creating tasks.

**Retention and adaptive teaching** — tracks 2.1, 2.3, 2.5, 6.4–6.5. Use `target_links` as diagnostic leads, never inferred failure or credit. If diagonalizability repeatedly fails, check eigenspace dimension first; return to the original task after the focused detour. Bound traversal, handle cycles and preserve drafts.

- Select old material deterministically using the handoff's overdue/weakness/staleness weights as initial ranking, boosting only relevant milestone scope. Exclude practiced-today items and deduplicate. Reserve review primarily per **study day**, not per session. Recompute after actual work, not just a proposed slot. Validate generated plans for a review activity or explicit reason (no candidates, already covered, learner override, urgent triage). Never silently add a task. A pasted problem takes priority.
- Starting guidance: 15 min → 2–3 min review; 30 → 5; 60 → 10–15; 120 → 20–30; 240 → 35–50. Distribute on longer days. Group related targets only when a single coherent problem can test them independently.
- Distinguish learning (scaffold), retrieval (blank page), transfer (unfamiliar formulation) and assessment (unaided). Separate statement recall, proof reconstruction, discrimination and application. Keep the cold prompt pinned with no opening tutor call. For up to three related definitions/theorems assess domain, hypotheses, quantifier order, conclusion and requested edge case per target. Missing conditions cannot pass. Counterexample follow-up teaches after grading and cannot rewrite the first grade.

**Pass:** three sessions in one day do not force three duplicate slots. Test overdue ordering, no candidates, very short days, explicit skip and urgent exam scope. A mixed recall batch gives separate verdicts, never proof credit. A failed prerequisite probe changes teaching without marking connected skills failed.

## MP9

**Preparedness and whether studying works** — tracks 2.4, 4.2, 6.3 and radar in 6.7. Build course → chapter → subsection/target and by-kind views using MP7. Show theory vs computation imbalance with explicit kind mapping, Skill Tiles and Type Matrix. Use readable labels, keyboard filters and due indicators independent of color. Reconcile totals with milestone scope, expose original evidence and launch scoped practice or recall. Empty/unknown is not failure. Never imply complete course coverage from a partly populated target list.

Measure outcomes from comparable opportunities, not chat volume. Show numerator, denominator, missing follow-ups, observation window and drill-down. Deduplicate by target and qualifying opportunity; display sample size before drawing conclusions.

- Seven-day retention: among eligible independent successes with a fresh comparable check 7–14 days later, fraction passing that first check independently. Report absent checks separately.
- Recovery: after assisted work, fraction independently successful on the next fresh comparable delayed check. Distinguish assisted recovery from independent recovery.
- Recurring failure modes: repeated effective failures on different tasks after intervention. Show evidence, not an inferred diagnosis.
- After MP10, compare **pre-sitting** readiness bands to timed outcomes on matched unseen targets. Never reconstruct the prediction from post-quiz state. Show insufficient data rather than a fake probability. No automatic scheduler tuning.

**Pass:** filtered totals reconcile on a fixed mixed course with unknown and excluded targets, no follow-up, corrected verdict and empty chapter. Test both heatmap modes and navigation back to active study without losing drafts. A dashboard action must change what the learner can study next.

## MP9a–f · Course intelligence & semester planning

The [implementation handoff](course-intelligence.md) is part of this plan. MP9 measures evidence on mapped targets. It cannot tell whether the right content was mapped. Before timed diagnostics, establish an editable course outline that includes untouched sections and topics learned outside the files. Let the learner correct it naturally as lectures progress. Use that same scope to explain the next feasible study action across courses.

Sequence: **a** clickable flow and owner approval → **b** manual workspace and shared scope → **c** initial build and incremental materials → **d** chat updates → **e** detailed skills near use → **f** adaptive planning. These decisions supersede the drawer, standalone Brief, per-target acceptance and sample-only setup UX of MP4–5. Retain their source, cost and confirmation safeguards, MP6 calendar semantics, MP7–9 evidence and review rules. No second planner or readiness score.

The [skill discovery and progression sequence](skills.md) extends MP9e into [MP9f delivery](retention.md) before MP10 integration. SK6–7 are MP9f.1–2. Verify both directions: ordinary homework must lead to dated checks, and a learner who passes every routine check must still encounter the harder work. The same due items drive planning and the all-course schedule.

## MP10

**Timed diagnostics and realistic exams** — tracks 4.3, 6.7 and [M12](../learning.md#m12--realistic-exams). One server-enforced sitting engine for 15-minute quizzes and full exams. Map the proposal's submitted state to frozen timed answers; keep optional unaided extension and assisted review separate. Never build a second mock-only grading ledger.

1. Generate 2–4 fresh unlabeled problems for a short diagnostic using accepted scope and exam style. Use the MP9f scope projection; disclose unmapped or uncertain sections and label subset diagnostics accordingly. Validate source exposure, target mapping, solvability, time and supported difficulty before starting. Preserve a pre-sitting MP7 snapshot and scope revision. No answer key, hidden target hints or profile sent to the sitting client. Begin time only when the set is ready.
2. Persist server start/deadline and answer versions. Enforce cutoff at every read/write and on restart. Block tutoring, history, Scratch, library, solution access, relay auto-submit and other assistance paths server-side while sitting, including other tabs. Stage late paper separately as unverified. Never let late saves replace frozen work.
3. Grade frozen originals through the shared evidence path, idempotently and atomically. No hardcoded `independent` or `exam` from timing alone. Distinguish missing, incomplete and observed pacing failure. Retry failed grading without duplicating credit. Preserve evidence through disputes. Show timed vs extension vs assisted recovery, source-linked first lost step and next checks. Connect MP9 calibration.

4. Connect [MP9f weekly review](course-intelligence.md#keeping-advanced-work-in-review) to cumulative timed sets. Include older, multi-step work at the supported exam demand. If a short quiz only samples components, keep the complete problem outstanding for a longer sitting. Compare timed results with the pre-sitting snapshot and route recurring lost points into targeted practice and a delayed full retest.
5. For a returned graded exam the learner supplies, link lost marks to the original work and instructor feedback. Separate recorded marks from estimated explanations. Compare matched skills against an actual pre-exam snapshot if available; otherwise show the comparison as unknown. Use discrepancies to adjust the next plan. A returned paper is familiar material; importing it grants no automatic credit or schedule changes.

**Pass:** reload, process restart, exact-cutoff save race, duplicate submit, direct API bypass attempts, late attachment, interrupted grading, dispute, export/import and expired sitting restoration. Test short and full formats with the same fixtures. No hints before freeze and no schedule changes from merely sitting.

**Finals acceptance:** pass isolated component questions but lose marks choosing and combining methods on a timed full problem. Verify the next plan targets synthesis and retests it unseen. Repeat with a returned graded paper, with and without a pre-exam snapshot. Neither easy scores nor replaying the returned paper can close the gap.

## Relay

**Separately assignable Supernote quick-check** — track 5.2, 35+ build / 52+ review. Full-page `ask` accepts absent/null bbox and an optional prompt bounded to 280 whitespace-collapsed characters with the default prompt preserved; busy, stale, retried, exam and no-vision guards stay intact. **Implemented offline:** `src/server/relay.ts` prompt support with `tests/unit/relay.test.ts`, plus the external plugin's **Quick Check** button sending `"How is this so far"` from the current page without lasso or composer focus. Independent 52+ review and real-device verification remain; do not treat offline tests as device evidence. Never let mid-work help count as independent.

## Outside this queue

Defer bulk legacy cleanup unless needed, automated scheduler retuning, predictive grades and richer memory ranking. Do not add streak heatmaps, manual missed-paper logging, a rescue shortcut, a past-exam reservation lock or a background memory agent. Keep live provider and device verification explicitly separate from offline acceptance. The original dossier size proposals and ranking weights are hypotheses to measure, not proof of quality.
