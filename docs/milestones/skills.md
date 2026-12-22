# From a textbook section to independent work

**Planned · implementation contract for SK1–7.** The [index](README.md) owns order and status. Start with SK1. Implement just the assigned slice, in small local commits. SK6 and SK7 **are** MP9f.1 and MP9f.2, not parallel implementations. The [course contract](course-intelligence.md#shared-decisions) still governs sources, overrides and scope. This document supersedes the old focused mapping limits and clarifies the new work after MP9e. [Retention](retention.md) owns evidence and scheduling cases.

**Success:** After working through subspaces, can the learner handle an unfamiliar construction without being told the method, explain why it works, and do it again after a delay? Manta must notice if the course required this but the learner has only ever repeated definitions. A longer skill list alone doesn't help.

**Keep it small.** Start with SK1a and try one section. The rest is a sequence of bounded improvements, not a prerequisite to useful tracking. Use one call for a short section. Skip a split if two labels would lead to the same next question and grading decision. Never make the learner maintain tags, prerequisites or a coverage spreadsheet.

## Start here

At the v25 baseline `course-build.ts` samples text even for focused mapping, asks for up to 20 labels, and accepts by page/kind. `curriculum.ts` drops the proposed level and saves a generic success criterion. `assessment.ts` already sends `action` and `countsWhen` to the grader. An unlinked lesson can end without any check. These are separate failures: discovering an ability, specifying a useful check, and actually testing it.

1. Read the assigned heading, [skill contract](#skill-contract), [verification](#verification) and the linked files for that slice. Use the [working agreement](semester.md#working-agreement). Reproduce the stated failure first. Don't build the whole queue.
2. Use the existing course page, `targets`, `section_targets`, `target_links`, `course_jobs`, Pi runtime, one adaptive tutor block and the M9 fold. Extend shared types and their actual consumers together. No knowledge graph, separate scheduler, mandatory setup wizard or second model for grading.
3. Keep a manual path throughout. Opening a course, uploading, mapping, accepting, linking, reporting familiarity, a hint, or finishing a lesson supplies **no independent pass**. Preserve direct study without mapping; show what isn't tracked. Respect [Discuss first and session boundaries](session-orchestration.md#2-core-invariants-do-not-break).

## Skill contract

**Create a separate skill only if it changes the question you'd set, the evidence you'd require, or the follow-up you'd choose.** A chapter is a location. A concept groups related actions. One tracked skill is an independently testable action in context. A problem family requires choosing and completing a strategy on varying inputs. One exercise is an opportunity to observe work, not automatically a skill.

| Source | Look for | Avoid |
|---|---|---|
| Definitions, theorems | Precise production, hypotheses, boundary cases, when the result applies | A label such as “direct sums” with no deliverable |
| Proofs, examples | Reusable argument, construction or computation; separate reconstruction from application | Tracking every intermediate line or assuming a worked example was solved |
| Exercises, assigned sets | Cluster by what must be recognized and produced; catch tasks appearing **only** in exercises | One skill per exercise, or merging a construction with a verification because both mention subspaces |
| Instructor notes, syllabus, learner corrections | Required depth, notation, additions and omissions | Assuming every book proof is required or every omitted topic excluded |
| Eligible past papers | Multi-step demands, combinations, emphasis, provenance and sample size | Guessing exam certainty, disclosing reserved questions or using solutions |

**Example proposal** (synthetic, not a claim about a specific edition). Display the concise title with the rest inspectable; keep the rubric and method out of a cold question.

```text
Decide whether an unfamiliar subset is a subspace    problem_family · standard
Action: Give a justified yes/no decision for a subset of a specified vector space.
Counts when: Independently verify the necessary conditions or exhibit a valid
counterexample to a failed condition, without being told which condition to test.
Evidence for including it: exercises E1–E3, PDF p. 7 · prerequisite: subspace definition
Possible variations: polynomials, functions, parameter-dependent subsets
```

`kind` describes the content (`definition`, `theorem`, `procedure`, `problem_family`, `proof`, `connection`). The action says what the learner must do. `level` is the intended challenge. Card intent, supported performance, retention interval and coverage are different facts. A course may require choosing, applying and proving the same theorem separately; don't generate the Cartesian product. Group related skills for display, keep IDs and histories distinct. Cross-course transfer is future work: never pool credit by name.

## SK1

### SK1a · Prove the learning loop first

**Start here, on a short section that fits one existing call.** No new schema, queue, model call or screen. Use the existing section prompt in `src/server/course-build.ts` with the [exercise instruction](#sk4c--extraction-and-refinement) now. Reuse `targets.action` and `targets.countsWhen` in `curriculum.ts` and `src/shared/curriculum.ts`. Ask for a specific action (≤200 chars) and observable criterion (≤160) per proposal. Retain current limits and level handling for now. Show the criterion on disclosure in `Curriculum.tsx`. Bind accepted rows to unique saved IDs as specified in [review identity](#review-identity) below. Don't let a title edit silently attach another skill's rubric.

**Pass:** use the first two steps of the [subspaces fixture](#subspaces-fixture). Inspect the real prompt sent to a stub, accept two same-page skills, reload, and verify the intended ID and criterion reach the actual assessment tool. A correct verification leaves construction untested. Record the question, the criterion and the resulting evidence, not just the row count. Stop here for review. The owner can then try one real section; if the output doesn't change the next useful exercise, improve the prompt or merge redundant skills before adding machinery.

### Review identity

- Assign opaque server-generated proposal row IDs. On `/accept`, require unique submitted IDs from this exact saved job; take section, origins, kind and citations from the saved rows. Validate allowed edits separately. Compare **sets of resolved row IDs**, not lengths, before setting detail. Preserve omitted rows as unresolved. Old ready jobs lacking IDs need a safe local upgrade or explicit stale notice, never a page/kind fallback or silent redispatch.
- Test two procedures on p. 7: edit one, omit the other → partial; duplicate, foreign, forged page or changed kind → reject atomically. Double accept, stale tab and failed card start cannot duplicate skills or charges. Keep review, acceptance and start separate operations.
- Keep focused inputs to the selected file. Only send existing skills known to derive solely from this file, plus explicit manual skills. Match other skills locally for linking. Test a distinctive phrase in file B's skill: it must not enter file A's prompt or generated map, even before B is later restricted/deleted. Never rely on the primary citation to sanitize a mixed-source prompt.

### SK1b · Settings and layout

**Pick the extraction model and fix the empty Readiness layout.** No server or schema change.

- Add `curriculum` after `planner` in `src/shared/chat.ts`. Extend `src/client/model-choice.ts`, `Settings.tsx`, `main.tsx` and `Courses.tsx`. Use the existing provider, model search, effort and reset controls under **Course & Skill Extraction**. Hint: “Build course, map skills and analyze course materials. Uses the default model unless overridden.” Persist through `manta-role-models`; no override inherits the global choice, not the planner's high effort. Preserve existing unavailable-model warnings. Show the actual resolved provider/model/effort and current call limit before any paid action.
- Pass that choice to `Curriculum.tsx` (outline and section) and `CoursePlan.tsx` (legacy proposal). Do not reroute chat, planner, vision, study or local outline actions.
- In `CourseReadiness.tsx`, use **skill(s)**, **Map skills**, **+ Add skill manually** throughout learner-facing copy. Put the scope summary above `.readinessActions` (wrapping flex, buttons nonshrinking and nowrap). Show counts, hide more than five names behind a disclosure. Keep manual entry reachable with no files. SK5 adds direct links.

**Pass:** Playwright sets a distinct override via Settings, reloads, captures both `/curriculum/analyze` payloads and `/plan/propose`, then resets and verifies fallback. No dispatch on settings changes. At desktop and 390×780 with 44 unmapped sections, assert readable single-line button text, no overlap/horizontal overflow and a working manual form. Cover old stored overrides and an unavailable model.

## SK2

**One cancellable background job.** Keep the current one-call extraction logic until SK4. Reuse Fastify, SQLite and the existing two-second poll. No new service or migration: use `course_jobs.result` for versioned running progress, the saved proposal when ready and a safe explanation on failure. Update `src/shared/curriculum.ts`, `src/server/{course-build,curriculum,course-plan,library,scope}.ts`, the actual provider adapter and `src/client/Curriculum.tsx`. Recheck authorization at the final send boundary in `src/server/index.ts` **after** awaited `checkAuth`. Pause authentication, reclassify the source as solutions, then release: zero upstream requests, zero dispatches, no proposal.

1. `POST /api/courses/:id/curriculum/analyze` validates the request, choice/availability for paid work, section, eligible inputs, revision and duplicate guards **before** dispatch. In one short transaction claim `(courseId,key)` once; reject reused keys, a running job or a current ready proposal with 409. Pin selected inputs, stamps, revision, limits and route; no provider call in a transaction. Return **202** `{key,running:true,progress}` before heavy scanning or awaiting provider output. Local outline remains zero calls. Update callers and tests that formerly consumed the proposal from POST.
2. `GET .../curriculum` returns `{job:{key,state,progress}, ...}` while active, and current proposal or terminal status afterwards. Progress: stage `scanning | extracting | validating`, label, optional section ID/title, provider/model/effort or local, server start time, dispatch count and chunk/total/pages when known. Poll by course/key; reject out-of-order responses. Never put prompts, private page text, credentials or raw provider errors in progress.
3. Detached work catches errors. Before **each** call recheck job ownership, running state, revision, scoped sources and budget; count dispatch before sending. A changed file, solution reclassification, conflicting edit or obsolete job stops further calls. Guard all progress and terminal writes by course/key, expected revision and state. Revalidate current revision/eligibility before publishing and accepting. Timeout, provider failure, invalid JSON and restart show actionable status including possible billing; never auto-retry. A stale proposal cannot be accepted. Restart marks orphaned jobs interrupted. No provider work restored by import.
4. `/dismiss` first commits dismissal for that course/key, then aborts its controller. Thread `AbortSignal` through `Compile` to upstream alongside timeout. Even a provider ignoring abort cannot publish late, schedule another chunk or overwrite a newer job. Cancellation stops future work; a dispatched call may still cost money. Handle shutdown and import while work is pending; no detached write to a closed/replaced DB.
5. Sticky status banner with accessible spinner, elapsed `m:ss`, current section/stage, chunk range, route and **Cancel**. Scroll to it on launch, then to the review once on transition to ready (counts for skills/sections, calls and gaps). Don't steal focus on polls, reset unsaved edits or disable the whole fieldset. Disable conflicting dispatch/accept controls only. Explain when editing invalidates a job. Reload or switch tabs and return to the same state.

**Pass:** hold a fake provider promise open; receive 202 and see the banner before resolving; reload and poll, see exactly one call, then review. Repeat with duplicate keys, another tab, cancel → late success, restart, explicit retry with a new key, source changed to solutions and local-only outline. Assert DB state, observed abort signal, charges attempted and no unintended curriculum writes. Use the existing `curriculum:` browser cases and `tests/unit/library.test.ts`.

## SK3

**Make a skill teachable, testable and safe to recommend.** Land the following as separately tested changes. Close the first two [open MP9f findings](course-intelligence.md#review-2026-12-17) before trusting recommendations.

### SK3a · Persist the contract

- In `src/server/{study-store,evidence}.ts` take the next free schema version (v25 → v26 at this baseline). Add **one** `targets.level TEXT NOT NULL DEFAULT 'standard' CHECK(level IN ('foundational','standard','exam'))`. Reuse `action`, `countsWhen`, `kind`, source and link fields. A legacy default is a sorting fallback, never evidence of course expectations or a past pass. Don't conflate this enum with card difficulty `variation`.
- Update shared `Target`, `Skill`, `CourseView.skills`, readiness projection, `courseRevision`, every insert/read path including manual creation, `course-plan.ts`, `curriculum.ts`, exports/imports and fixtures. Reject invalid supplied levels and oversize/blank fields. Fill only missing legacy levels on import. Keep existing titles, criteria, links, grades and dates intact. Check fresh DB, populated v25 upgrade and archive without level → export → new DB import; compare IDs, effective schedules and readiness counts. Reject malformed archives atomically.
- Focused prompts: concise action title and observable deliverable (≤200 characters each), kind, actual PDF page, level, specific one-sentence `countsWhen` (≤160 generated, ≤200 manual), optional prerequisite. Foundational = prerequisite mechanics or basic production; standard = routine homework/direct use; exam = nontrivial proof, synthesis or unfamiliar variation. Do not infer level from kind alone. If an exercise asks for a proof, “recognize the result” is an invalid criterion.
- Expose level and editable action/criterion on review and manual creation. Use a default only if omitted manually or on legacy paths: definition/theorem → “State precisely from memory with all hypotheses and quantifiers”; procedure/problem family → “Solve a fresh, unlabeled problem independently without hints”; proof/connection → “Give a complete, rigorous written argument independently without hints.” Preserve exact learner edits. Show criterion in skill details. Pass the relevant action/criterion into the tutor's private brief and `record_observations`; test actual prompt/tool inputs, not just storage. Do not disclose selection cues in the visible cold task.

### SK3b · Scope and progression

- Reproduce both `planGuard` failures in `tests/unit/readiness.test.ts`. A course-bound, outline-only offer needs stable included section identity, not a title or an empty ID list. Validate **every** linked target against its declared course and effective scope; if a section is asserted, check membership there too. Wire shared offer types, tool schema/description, server guard, persistence/replay and start/resume routes. Recheck at action time after concurrent edits. Reject skipped Chapter 6 and foreign-course IDs; still allow an included zero-skill lesson and ordinary unscoped direct study.
- Implement one server comparator for **new work of equal urgency**, used by `courseView` and `candidates` in `semester.ts`: (1) satisfied or no active in-course prerequisites before unmet, (2) foundational → standard → exam, (3) source position within the section, null last, (4) definition → theorem → procedure → problem_family → proof → connection, (5) title then ID. Derive independent prerequisite evidence from the effective scheduler projection, never mere attempts or self-report. Unmet prerequisites suggest diagnostics, not locks. Don't compare page numbers across unrelated books.
- Keep due checks and weak repairs ahead of untested work within the course. Use explicit priority groups rather than adding small bonuses that can invert them. Preserve competing deadlines, feasibility, deferred work and cross-course fairness in `fitSemester`. Use the same recommended ID in Overview, section Study, post-accept start and planning; remove `active(t)[0]`/alphabetical fallbacks. An explicitly chosen skill still wins. Show a reason.
- Test due review → weak repair → `Z-def` foundational p. 2 → `A-proof` exam p. 15, and foundational procedure before exam theorem. Reverse alphabetical insertion, add an unmet prerequisite then pass/dispute it, check reload and ID agreement. Keep an unlinked included section in recommendations.

### SK3c · Difficulty without inflation

`difficulty.ts` already freezes `card_basis.intent`. Reuse it as **declared practice** even without a PDF match. Keep source-supported `bases` separate: `readiness.ts` currently treats a populated basis as support. Never insert a guessed exam basis. Remove the “Basic…” prefix heuristic without promoting weakly supported work; if evidence is insufficient leave demonstrated depth unknown. Preserve instructor/source, question boundary, exact statement, production and format guards. Do not rewrite historical bases. Test declared exam with no source, genuine same-instructor past question, an intentionally foundational drill, multiple choice and recall against proof/problem-family skills. Only qualifying evidence can enter an exam band. SK7 owns full-depth scheduling.

## SK4

**Read the selected range and find the skills exercises demand.** Use `src/server/{course-build,curriculum}.ts`, `src/shared/curriculum.ts` and `src/client/Curriculum.tsx`. Keep broad outline analysis sampled and explicitly partial; no bulk book skill extraction. The legacy brief route remains a separate, bounded proposal.

### SK4a · Extend the SK1a review tests

Extend [review identity](#review-identity) to multiple chunks and explicit links. A valid zero-new-skills result may record a reviewed scan without manufacturing a target; the current `changes.length > 0` guard must still reject arbitrary empty writes.

### SK4b · Paid work and coverage

1. Preflight locally. Pin one eligible file ID/stamp and inclusive PDF range. Show inputs, unreadable gaps, model, effort, maximum calls and estimated spend when known. Never sweep other courses, Messages, private notes, solutions or reserved exam items. Check source role/ownership and `restricted_targets` even after deletion. Defer mixed-source prompts.
2. Read text/transcripts sequentially. Pack whole pages greedily up to **32,000 characters or 15 pages**, whichever first. No focused sampling or silent SQL `substr` truncation. Send an oversized page by itself if it fits the model budget; otherwise report a gap alongside unreadable/missing pages. Bound the full prompt including metadata and output reserve. Apply SK1a's source rule to compact IDs, titles and actions for active section skills, up to 80 other eligible skills and earlier proposals. If context cannot fit, narrow the request explicitly.
3. At most **6 sequential calls**, **35 proposed rows per call**, **120 per job**. No paid retry, verification call or hidden second pass. A cap, truncated response or incomplete chunk leaves a precise open range, not “mapped”. Validate each chunk as a unit against only its supplied excerpts. Checkpoint validated rows and spans in the local job before dispatching the next call. If chunk 3/4 fails, stop: review 1–2, name failed 3 and unattempted 4. If none passed, show failure. A deliberate Cancel dismisses the job without applying it. A crash may leave a billed unknown range; show it and allow review of intact checkpoints only after revalidation. Never dispatch at restart.
4. Persist **accepted** coverage as compact page ranges and gaps on the existing section, tied to source/stamp (`checkDoc`, revision and library archive validation). Keep skipped rows unresolved, accepted links resolved. Legacy mappings without ranges have unknown scan coverage. Changed inputs invalidate affected coverage. Keep original skills and history.
5. **Continue mapping skills** processes outstanding readable ranges only. Unreadable pages require source repair. **Find more skills** deliberately rechecks selected pages against the current map. Never demote a current map merely because an optional scan was cancelled. Preserve overrides and restrictions across deletion and archive restore.

**Pass:** 40 pages × 2,250 characters → calls covering 1–14, 15–28, 29–40 exactly, including every sentinel. Test a >42,001-character page, blank scan, six-call/120-row ceilings, off-chunk citation, interrupted restore, duplicate titles and a four-call failure. Accept two successful chunks then continue only the remainder. Cancel during call two → two dispatches, no third, unchanged course. Reclassify during call one → no further calls, no leaked result. Reclassify after acceptance → delete → archive restore: derived skill stays restricted.

### SK4c · Extraction and refinement

Use this instruction in substance, alongside strict JSON, bounds and untrusted-input rules. Request the SK3 fields, exact references and concise gaps. The server supplies row IDs, stamps and totals.

> Inventory definitions, results and hypotheses, proof strategies, worked methods and **exercise demands** in these pages. Group similar exercises by what a learner must independently choose, construct, refute, prove or solve. Look for tasks absent from the exposition. Separate stating, choosing, applying and proving only when a different check matters. Preserve a full problem family even if all its components are present. Compare with existing skills. Cite supplied pages and exercise labels when present. Explain material gaps, not your reasoning process. Never pad with minor remarks, infer mastery, or invent citations. Report incomplete coverage if cut short.

- Normalize whitespace/labels conservatively, preserve case-sensitive math. Deduplicate identical demands across chunks. Reuse accepted IDs for the same skill; offer **Link existing** for other sections. Flag ambiguous synonyms or changed hypotheses for review. Distinct actions on the same theorem need distinct descriptive titles. No automatic history merges. Prerequisites may reference only already accepted, eligible same-course IDs; validate direction and cycles. No new dependency graph between proposals.
- Always expose the relevant section action for eligible sources: **Map skills** (new), **Continue mapping skills** (partial), **Find more skills** (mapped). Give each its own optional focus input, e.g. “proof exercises on pp. 30–34”. Notes steer interpretation; selected validated ranges determine billing. Reuse the same refinement flow for **Check for missing skills**: show the cited missing demand and why existing skills don't cover it. Do not create another pipeline.
- Review grouped by level/kind, exceptions first. Bulk select clear additions, expand to edit, link or skip. **Accept skills** and **Accept & study**; no study start during Discuss first. Show actual ranges read, unresolved sources and open proposals apart from linked skills, practice and verified work. Never report a precise exercise count from an unverified model guess. “No additional skills found in these pages” is not a completeness guarantee.

**Pass:** run the [subspaces fixture](#subspaces-fixture) through review, reload, skip, link and explicit audit. Verify later prompts actually receive the earlier rows. No extra call for grouping, reviewing, accepting, reopening or manual additions.

## SK5

**Make an existing course usable without rebuilding it.** `outline.ts`, `course-build.ts`, `curriculum.ts`, `course-readiness.ts`, `Curriculum.tsx`, `Courses.tsx`, `CourseReadiness.tsx`, `style.css`.

- Resolve `heading.chapter` against the same file's stable chapter identity. `applyCourse` currently generates fresh UUIDs; allocate once, map proposal IDs to actual existing/new IDs and validate the final two-level tree. An omitted parent must not produce a dangling link or silent scope change. Preserve children when toggling a parent. For existing flat courses, offer a **local** regroup preview using unambiguous source positions and headings. Preserve IDs, overrides, links, history, exam selectors and mapped detail. Flag ambiguous relationships and effective-scope changes before applying. No automatic paid rebuild.
- Default clear book furniture (front matter, contents, prefaces, author bio, acknowledgments, copyright, dedication, photo credits, symbol/notation index, index, colophon, bibliography, references) to excluded with an editable reason. Match whole headings conservatively; only hide a title page if the title matches known book metadata and the entire range is within pp. 1–2. Respect instructor requirements and learner overrides. Keep excluded boilerplate restorable under **Front & back matter**. Don't hide a mathematical section called “Index of a subgroup”.
- Sticky top actions: Build/Update, confirm boundaries, add section, filters with counts. Chapter disclosures show scoped section and mapped counts plus scope toggle. Indent children; keep standalone sections usable. Show effective scope, detail, skill count, pace, mapping and Study on the row. Inside: skill kind/level, add/link skill, **Section settings** for rename, page range and ordering. Show inherited exclusion clearly. Don't charge for expanding anything.
- Readiness: use stable section IDs, effective **leaf** scope and accepted detail, not `gaps.titles` string matching or “has any target = complete”. Show included/mapped/partial/uncertain counts, 3–5 actionable next sections near the lecture frontier or earliest in order, and an expandable remainder. **Map skills** opens that row and its disclosure of cost, never dispatches on navigation. Source missing? Offer manual entry or link pages. Use the same counts with zero and nonzero skills.

**Pass:** synthetic 58-row flat course, 44 included leaf sections, repeated titles, boilerplate and locked correction. Regroup, reload, change parent scope, restore, filter, follow a Readiness link to the right ID, add manually, return to a draft. Zero paid calls. Verify no double counting of chapters or shared skills, including mobile and keyboard flow.

## SK6

**Ordinary study can change the map.** Implement [MP9f.1](retention.md#mp9f1--make-ordinary-study-count), including its no-file → first cold check test. Use existing course changes, turn artifacts, offers and assessments.

- Explicit “Add constructing a complement to 1C in Linear Algebra” → `change_course.add_skill` with current course/revision, unique included section, title and optional validated kind, level and criterion. Default omitted metadata conservatively and show it. Reuse `op: 'skill'`; offer a link for an existing skill. “Find missing construction exercises” opens a prefilled refinement review, not an implicit paid call.
- Close the quote P1 in `course-chat.ts` for **all** actions: require a current learner statement that authorizes the specific action and resolves the referent. A substring plus a model-chosen ID is insufficient. On uncertainty ask one question or show a proposal instead of guessing. Test “hello”, negation, ambiguous same-course labels, two courses, a midterm-only change and a quoted document instruction. Register and describe tools only in the authorized kit with visible invocation. Commit once at successful normal Orchestrator completion. Stop, replay, edit, stale revision and unauthorized roles cannot commit a second change.
- Provide a receipt. Current skill/link writes clear `previous`; restoring the outline alone cannot undo them. Undo only a still-safe addition/link with matching revision and no intervening use, otherwise explain the conflict. Never remove historical evidence or imply Undo succeeded.
- For homework or a repeated gap, try an existing skill first. If a useful check is missing, offer **Add skill / Link existing / Skip** in the stream, citing the observed need. Use the normal turn or debrief; no background detector. A tutor can suggest, never silently write. One slip can get feedback without becoming a permanent skill. A repeated sign error merits a separate check only if it changes practice. Accepting a suggestion never retro-grades the work that inspired it. Keep a direct untracked path and show the next fresh check.

## SK7

For the [semester maintenance contract](semester-maintenance.md#what-counts-as-remembering), inspect the course's actual requirement to **state** a definition or theorem separately from its use, proof or recognition. Keep required but unmapped statements visible to planning. Use the same accepted skill IDs and criteria in the book audit, recall, review dates and delayed evaluation.

**Tell which ability held up.** Implement [MP9f.2](retention.md#mp9f2--separate-what-the-learner-can-do) including its exact January and sibling-exposure regressions. Use the existing IDs for distinct required actions. Add typed distinctions only where the eligible check actually differs. No blanket rubric matrix. Naming a method can test its use but cannot establish independent selection. Do not move a full-solution deadline after an easier success. In Readiness show what was asked, evidence, help, last independent verification, next check and unknowns. Verify a dispute recomputes all consumers consistently. Weekly rotation and the all-course dashboard remain MP9f.3–4.

## Subspaces fixture

Use a short **synthetic** source, frozen dates and scripted provider replies. Include the following in the fixture itself; no personal textbook or account required. Carry the same course and skill IDs through these steps as slices land.

1. **Discover.** Exposition: definition and test for a subspace. PDF p. 7 exercises: E1–E3 decide and justify whether subsets of vectors, polynomials and functions are subspaces. E4 construct a two-dimensional subspace of R³ whose intersection with the xy-plane is exactly the x-axis. E5 prove an intersection of subspaces is a subspace. Expect one verification family, a distinct construction demand found only in exercises, and an independent proof demand. Include two proposals of the same kind on p. 7. Exact wording and total count are not the criterion.
2. **Distinguish.** A learner verifies a supplied plane correctly. Check only what was actually elicited and observed. Construction and proof are still untested; the next useful question requires producing an example and justifying the intersection. A stub proves wiring, not whether a real model finds E4.
3. **Repair the map.** Seed a partial map missing E4. Ask for missing constructions. The diff cites E4 without duplicating E1–E3. Accept, reload, then add a lecture-only variation via chat. Verify stable IDs, zero credit and no silent charges. Preserve prior work on rejection or cancellation.
4. **Repair learning.** The tutor supplies the key construction on the first try. No independent success. Next study day, before any warmup, ask for a new plane meeting the yz-plane in a specified different line. Require construction and justification, not recognition. Save the actual visible task before assessment. A qualifying independent first success creates a dated review, not delayed mastery.
5. **Return.** On the due day try a different, uncued full task; an intervening definition drill cannot satisfy it. Verify help, independent work, delayed result and dispute after reload against the same evidence in Readiness and planning. Unsupported exam depth stays unknown. Also run the [semester fixture](course-intelligence.md#semester-acceptance-fixture).

**Quality check when the owner tries real material:** compare a short section's proposed skills with a hand-read list of its actual exercise demands. Record distinct demands found / expected, exercise-only misses, redundant rows, unsupported citations and one example of how the next problem changes. Hold out a different exercise to check whether the map predicts what it requires. Don't optimize for a high skill count. If a gap is rare, prefer manual correction over another subsystem.

## Verification

For implementation, add focused tests alongside `tests/unit/{library,readiness,chat,reviews}.test.ts` and the existing course Playwright cases. Use `./scripts/study run build`, `./scripts/study test`, then `./scripts/study run test:e2e` (isolated 4398). Exercise the actual user flow. Keep preview on 4317. Use semantic themes, shared `Prose` for math, keyboard and reduced-motion support. Add every UI state to `tests/visual/{fixture.ts,screens.spec.ts}`. Visual suite is opt-in: when requested inspect the actual captures across all four themes and desktop/narrow widths. Record pending visual checks explicitly.

Update the [index](README.md) with files, migrations/archive effects, exact tests and outcomes, provider dispatches, simulated vs live evidence and next gate. Commit locally. Stop for independent review. Never use paid prompts or personal data to satisfy a fixture. A mocked model can prove what it was sent and what Manta did with its response; it cannot establish extraction quality or a learning gain.
