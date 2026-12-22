# Learning Quality & Semester Validation

**Next milestone · planned, 2026-12-20. First assignment: LQ1 only.**

Can a student show up with 45 minutes, make progress toward the next exam, and come back a week later to solve an unfamiliar problem without the tutor doing the decisive reasoning? Can Manta say exactly what is still untested?

**Schedule coherent work. Credit specific demonstrated actions.** One problem can make a separate drill unnecessary **only for a demand it actually tested**, at the required depth and time. A skill being useful, mentioned, linked or practiced in passing is not a reason to move its review. Conversely, a learner should not have to repeat a valid independent proof just because it appeared inside a larger problem.

This is the execution order for [SK7](skills.md#sk7) and [MP9f.2–3](retention.md#mp9f2--separate-what-the-learner-can-do). Their evidence, exposure, scheduling and archive contracts remain binding. Keep one scheduler and one interpretation of evidence. No new mastery score, background grader, taxonomy migration, separate study stream or timed-exam implementation. Start with existing IDs, `action`, `countsWhen`, task links and effective observations. Treat initial results as hypotheses until reproduced.

## The distinction to protect

Suppose a student is proving that the even integers form a subgroup of the integers under addition. The line “if a = 2m and b = 2n, then a + b = 2(m+n), hence a + b is even” is a good closure argument. It does **not** show that the student can define a binary operation, distinguish a non-function from a non-closed rule, or complete a subgroup proof. Asking for a definition every time would also be poor teaching.

| What the learner did | Evidence, assuming an eligible cold attempt and the corresponding intended target | What to do next |
|---|---|---|
| Wrote `2+4=6`, then “therefore closed” | One instance, not universal closure. If offered as the proof, assess that gap. No inference about knowledge of the definition. | Ask what would cover arbitrary inputs. After help, use a fresh check. |
| Gave the general argument above, stopped | Closure can pass if independently targeted. Whole proof incomplete. Untested siblings untouched. | Check the missing subgroup conditions; don't reteach the algebra automatically. |
| Used a valid one-step subgroup criterion instead | Assess the proof shown. No automatic credit or failure for an unused route. | If the separate operation question matters, retain it for another occasion. |
| Correctly followed “write both inputs as twice an integer” | Evidence of supported work; no independent setup credit. | Remove the cue on a different problem after a delay. |
| Recalled `S × S → S` on request | May demonstrate statement recall. Does not yet show diagnosis or construction. | Give a borderline rule without naming the failure. |
| Independently distinguished subtraction on positive integers from the rule “choose any positive integer larger than both inputs”, with reasons | First is single-valued but not closed; second has many possible outputs. Can demonstrate diagnosis, even without reciting the definition verbatim. | Preserve that evidence. Construction or proof requires its own demonstration if required. |

Use these as paired regressions, not a list of compulsory micro-skills. Change **one** factor at a time: supplied vs constructed, named vs chosen, example vs proof, cued vs uncued, familiar vs unseen. A terse correct argument counts. Don't grade verbosity or infer a private mental state. When two explanations of success remain plausible, choose a short discriminating follow-up, not a confidence guess.

**Decision rule for agents:** identify the intended action before the attempt → check the exact learner-visible question and cues → locate the learner's own supporting work → apply the criterion to the actual variant → pass only eligible evidence to the existing fold. A title, prerequisite edge, topic mention, elapsed time, tutor explanation, completed task or Finish cannot substitute for a step. Untargeted incidental work can inform what to ask next, never retroactively earn a grade. Unasked or bypassed is different from attempted and wrong. No penalty for a defective prompt. If the learner gave an acceptable alternative, do not force the answer key's method.

## Semester maintenance plan

**Paused at partial S2 · [handoff and next actions](semester-maintenance-handoff.md).** Success means arriving at midterms and finals able to reconstruct essential definitions and theorems from memory and solve unfamiliar full problems from earlier weeks, with time left to correct gaps. This is the semester case for LQ1–3 and [MP9f.3](retention.md#mp9f3--bring-it-back-in-time). Use existing Plan/Replan and the evidence fold. S1 is frozen; finish the S1/S2 evidence gate before S3.

**Required companion: [Semester maintenance · remembering the mathematics](semester-maintenance.md).** Read it before any slice below. Include the statement inventory and paired recall/application cases in S1, protect evidence in S2, budget both kinds of work in S3, and follow them through the same actual offers and projections in S4. Report definition and theorem production separately alongside the full-problem measures below. The companion defines the common cases for LQ4 teaching probes and LQ5 walkthroughs too.

1. **S1 · Reproduce neglect (LQ1, 47+ / 57+ review).** Extend `scripts/pacing-eval.mjs` from `73e91dd`. Freeze a 14-week fixture: two courses, weekly lectures, overlapping homework, midterms in weeks 6 and 7, cumulative finals in weeks 13 and 14. Include a fortnight dominated by one course, a missed week, a moved exam and a no-dates control. Freeze required full problem families separately from mapped skills. Replay the same availability and responses by family and exposure. Track actual starts, help, unfinished work, breaks and completions separately from offers. Publish baseline by week and course, first missed feasible opportunity and reason, and one feasible witness timetable vs one impossible load. No production changes in this slice.
2. **S2 · Identify what needs attention (LQ2, 52+ / 60+).** Derive from effective attempts: taught but never independently tried at the required depth, previously solved and due, attempted with help or missed, and delayed independent success. A long absence calls for a diagnostic; it doesn't prove forgetting. Keep unmapped scope visible. Regression: three weeks of perfect eigenvalue drills cannot clear a full coupled-system check. Repeat with no prior full solution, then with a disputed grade. Resolve evidence failures under LQ2 before shipping selection changes.
3. **S3 · Test a rolling week (LQ3a, 52+ / 60+).** Compare current selection with one change: protect a weekly opportunity for a fresh full problem from older taught material, rotating across courses by due status, last comparable attempt and exam scope. Count a qualifying problem already planned once. Look ahead to deadlines for room to attempt, repair and retest on another day. Protect time for new lectures as well. Only try additional balancing if the simple policy fails. Recompute on each requested plan; use known future time only. If capacity is unknown, report the next needed session length and required pace. If overloaded, name the displaced problem, why, and when to reconsider it. Never move a due date to make a plan fit.
4. **S4 · Deliver and verify (LQ3b, 52+ / 60+).** Carry the winning selection through `semester.ts`, the dossier, coverage tool, briefing and actual linked offers. In a scripted browser session: 10 minutes → defer full problem → reload → 60 minutes → fresh problem before hints, with no method leak in title or brief → help → targeted repair → different delayed check. A clean independent solution skips reteaching. Verify skip, Finish, missed week, urgent override, midterm rollover and changed final scope. No automatic task edits or extra learner upkeep.

**Decision gate.** Compare each course against baseline at 14 days before each exam and at the cutoff. Report required families with a complete independent solution on a different delayed problem / all required, never tested at depth, unresolved after help, longest gap between full attempts, new coursework displaced, overdue checks and minutes spent repairing old work in the last fortnight. Separate opportunities from outcomes. Feasible controls must preserve every required initial and delayed opportunity, with zero budget overruns or false credits. In overload, every omitted protected check must remain visible. Reject gains bought by silently sacrificing another course. Validate real retention later with held-out unfamiliar problems under comparable conditions; simulation can establish scheduling behavior only.

## LQ1

**Partial pacing replay · 2026-12-21 · bb923d0.** `./scripts/study exec -- node scripts/pacing-eval.mjs` runs 27 offline combinations. Fixed synthetic IDs in section order, no RNG, local noon Jan 5. Every fitted item immediately gets a distinct written attempt. `end` counts distinct targets by section; `delayed` counts targets with at least two fold advances, `late` is maximum days overdue at day end, `empty` excludes absences. `firstDiff` compares selected IDs with stock. The daily stock runs reproduced all four rows below. All changes in selection started day 1; the 15-minute and section-only controls never diverged.

| 45 min/day | Stock | Rotate new ties | Rotate all ties |
|---|---|---|---|
| 56 days, perfect | 37/0/0 | 12/12/12 | 13/12/12 |
| 28 days, cumulative, perfect | 21/0/0 | 7/7/7 | 7/7/7 |
| Every third attempt missed | 15/0/0 | 5/4/4 | 5/5/5 |
| Two fixed skills always missed | 12/0/0 | 4/4/4 | 4/4/4 |
| Days 8–14 absent, misses fixed by position and exposure | 12/0/0 | 4/4/4 | 4/4/4 |
| Section 2 exam only | 0/0/21 | 0/0/21 | 0/0/21 |

New-only rotation lost two delayed successes and added one day of lateness in the every-third stress test. Consistent rotation recovered both; in the absence test it improved delayed counts 11→12 and lateness 8→7. No variant fits a cold 20-minute item into 15 minutes. This is a tie-order experiment on interchangeable proofs, not a production recommendation. Prerequisites, family coverage, stored evidence, actual plan acceptance and realistic teaching time remain unvalidated.

### Freeze the baseline · build 47+ / independent review 57+

**Hand this slice to the next agent.** Deliver a small deterministic offline replay, synthetic fixtures, characterization tests and a short results table. No production edits or provider requests. Use `scripts/` and `tests/unit/` conventions. Record the exact command, seed, revision, expected counts and first divergent day. No private book, database, provider output or credentials in git. A clean checkout must suffice.

1. Recheck the [SK1–6 review](review-sk1-6.md) controls and [subspaces fixture](skills.md#subspaces-fixture). Trace one real local path using scripted responses: proposal → acceptance → scoped target → recommendation → offered/started block → actual question → work → effective observation or abstention → due date → next plan. Assert IDs and criterion text, not only row counts. Include the subgroup cases above. Record any existing failure as a minimal reproducer, not a new expected product behavior.
2. Build a public synthetic analogue of three sections with 39/26/21 targets, fixed ordering, explicit dependencies, representative core demands in each section, and a separate small hand-solvable course. Include multiple skills per family, a shared target, an excluded section and one missing exercise demand as separate controls. Count unique in-scope targets once. Use separate ground truth for required exercise families, fixed **before** comparing policies. A missing target must still count as a coverage gap.
3. Replay `courseView` → `candidates`/`fitSemester` → synthetic actions → `foldSchedules` with a fixed local noon starting 2027-01-05. Use distinct questions and attempt IDs, revision 0 and written format for the simple baseline. Recompute each day. Compare at least one run through real stored attempts and `allSchedules`/Readiness; explain differences from the pure fold. A fitted candidate is not an accepted plan. Trace `semesterContext`, dossier truncation, `list_course_coverage`, plan guard and actual cards separately on selected days. Do not copy policy logic into the harness.
4. Reproduce the exploratory numbers below or explain differences. First run with every fitted item treated as immediately answered, no measured durations or teaching time. Then use realistic lesson, attempt, repair and break costs; include an unfinished day, skipped work, a missed week and a course starting mid-term. Freeze learner responses by skill and exposure number for fair A/B runs; also preserve the original every-third-attempt stress case. Time counts once even when multiple observations qualify.

**Observed on `cd64a90`**, isolated accepted Fraleigh map, 86/86 recommendations. These were scheduler inputs, not promises about the Orchestrator or real learning. With fresh correct answers every day:

| Minutes/day | Distinct attempted by day 28 | Day 56 | Day 56 by section |
|---:|---:|---:|---|
| 15 | 0 | 0 | 0 / 0 / 0 |
| 45 | 21 | 37 | 37 / 0 / 0 |
| 90 | 39 | 68 | 39 / 26 / 3 |
| 120 | 57 | 86 | 39 / 26 / 21 |

At 45 min/day with a cumulative exam on Feb 2, weight 50, day 28 reached 21 with perfect answers, 15 with every third missed, 12 with the first two persistently missed. All were in section 0. Restricting the exam to section 2 reached all 21 there. Investigate equal priority ties, ordering, default 20-minute boxes, recurring checks, and what the planner actually sees. The original proposal was stochastic; do not tune to exact counts in a different fixture.

**Capacity sanity check:** 28 × 45 = 1,260 min; 86 × 20 = 1,720 min even before breaks and retests. This is a conflict under those time boxes, not a measured lower bound on learning. Separate genuine lack of time from avoidable starvation. Include a feasible control where every required family can be attempted and retested; supply a witness timetable. Include one provably infeasible control. Report both.

**Stop gate:** independent reviewer can replay a false-credit trap, a valid multi-demand answer and an uncovered later section, and can identify exactly where each result came from. Publish baseline and open defects. Don't fix them in the harness commit.

## LQ2

### Trust the evidence · SK7 / MP9f.2 · 52+ / 60+

**2a — audit demands and the handoff.** Use [book evaluation](../book-eval.md) and the frozen synthetic rubric. For each exercise family identify what independent work would distinguish genuine success from a shortcut. Group variants when the next useful check is the same. Split only where one can succeed and still need a different next question. Keep distinct criteria even if titles coincide. Compare accepted versus proposed content, source pages, notation, and scope on shared pages. Check missing, duplicated, unsupported and over-specific skills. Audit requirements using syllabus, lecture pace, homework and past exams where available. Textbook presence alone doesn't make every row equally urgent. Missing scope stays unknown; do not auto-exclude it.

**2b — guard assessment and reviews.** Trace `access.ts`, `chat.ts`, `runtime.ts`, `assessment.ts`, `study-store.ts`, `difficulty.ts`, `reviews.ts`, `readiness.ts` and task eligibility. Inspect existing guards before adding any field. Keep structural checks in code and mathematical judgment in the existing turn. Test both compliant and overclaiming scripted providers. A valid tool payload alone cannot prove the reasoning is sound; report semantic limitations separately. One main goal per block. Allow another intended demand only when the question really elicits it and its evidence can be judged separately. No graph propagation. With ambiguous attribution withhold the unsupported claim. No routine extra calls or mandatory learner tagging.

**Mandatory regressions:** the table above, MVT and exact January dates and sibling-exposure cases in [MP9f.2](retention.md#mp9f2--separate-what-the-learner-can-do), same-day repair, multiple choice vs written proof, standard vs harder due check, interrupted/duplicate send, dispute, legacy ambiguous record, archive restore. Repeat with target A valid and B absent, wrong, helped, then independently demonstrated. Check observations, task completion, due dates, calendar, dossier and Readiness after each transition. A prior independent step survives only if reliably attributable. Reusing a question under another target cannot manufacture delayed success. Guided practice stays ungraded. Generated difficulty is not verified exam evidence.

**Stop gate:** zero unsupported independent credits, false sibling failures or silently postponed protected reviews in deterministic cases; positive controls still earn the right credit. No schema work without a concrete failing case and reviewed migration/rollback plan. Preserve original evidence. Finish 2a and 2b as separate reviewable changes.

## LQ3

**Partial implementation · 2026-12-21 · exam-aware Plan/Replan.** `semester.ts` now ranks the union of active scoped deadlines per skill, with bounded urgency, weight, workload and shared-exam priority. Equal priorities rotate by within-section position, including reviews. `courseView`, the planning dossier and `list_course_coverage` use the same recommendations. The cross-course pace estimate counts preparation once by the earliest relevant exam; per-exam estimates overlap. They use time boxes or measured ranges plus breaks and a follow-up check for new or failed work. Total semester hours are optional, not a daily schedule. An early rehearsal can be proposed when the ordinary due date would miss an exam; this doesn't change the fold.

Run `./scripts/study exec -- node scripts/pacing-eval.mjs`: `section` recreates the previous tie order under today's priorities, `new` rotates unseen ties only, `current` exercises production. At 45 minutes `current` matches the LQ1 rotate-all column, including 21/21 on the selected section. Raising early rehearsal to the same rank as unseen work lost one of those 21; keeping it lower recovered that opportunity. At 15 minutes with no fitting full item, eligible introductions are counted separately (56 offers, zero simulated passes; no lesson completion simulated). Browser regression: edit saved exam scope between Plan and Replan; linked lesson changes with it under a scripted provider. Full LQ gates remain open, including real learning, hard-check protection and realistic time traces.

### Pace the semester · MP9f.3 · 52+ / 60+

**3a — compare offline before changing selection.** Keep due-date calculation fixed. Compare current selection, a minimal tie-break among equally urgent eligible demands, then only if needed a deadline-aware balance between maintenance, repair and new material. Use the same response traces, time estimates and exposure rules. No hidden bonus credit, dropping targets, moving deadlines or assuming every combined question tests every skill. Prefer the smallest change that passes. Record the losing cases as well as wins.

**3b — ship the winning policy through the existing planner.** `semester.ts` allocates time; the evidence fold decides what is due. Look back from each assessment for a first attempt, correction and distinct delayed check. Respect explicit course scope, prerequisites, lecture frontier, urgent work and learner overrides. A weak prerequisite merits a diagnostic or focused repair; it must not indefinitely block unrelated material. Protect hard checks before related hints. Rotate through required untested families while room remains. Do not jump ahead of genuinely necessary foundations for a prettier distribution. Never count an untested stretch as a lapse.

- A short session should offer a meaningful fitting check or a bounded piece of a lesson when available. Never label a partial solution complete. If nothing fits, name the constraint and next feasible work. Don't shorten a full exam proof on paper to fit 15 minutes.
- Make omissions explicit. If capacity is tight, show the most consequential uncovered requirement, why it was deferred and when to reconsider it. Missing estimates mean uncertain fit. Preserve deferred work through skip, Finish, new session, replan and missed days. An urgent exception changes selection, not due dates.
- Run 10/15/45/90/120-minute sessions, 28/56 days, cumulative vs scoped exam, uneven lecture pace, two competing courses, no deadline, perfect homework without a hard pass, repeated help and the [semester fixture](course-intelligence.md#semester-acceptance-fixture). Include due work in one course competing with new material in another. Check the actual accepted plan against its time budget, including breaks and carryover, not just the candidate list.

**Report per run:** required families mapped / required, attempted / required, independent / required, distinct delayed successes / required; by-section first attempt day; untouched required items; overdue count, worst lateness and missed hard checks; minutes on new work, repair and review; unusable sessions and budget overruns. Show raw counts and denominators. Measure starts and full solutions separately. Simulated scores do not establish learning gains.

**Handoff to LQ5:** use the [planning facts and worked examples](visual-study-planning.md#lq3-handoff) to freeze representative outputs and identify missing inputs. Show how to explain the next action, an omission, an overloaded week and useful optional work using the same planner. Keep unknowns explicit. LQ3 owns semantics and replay; LQ5 owns presentation.

**Stop gate:** in the feasible control every required family gets its planned cold opportunity and a distinct delayed opportunity by the deadline. In the overloaded control disclose the shortfall and identify omissions; reach eligible later core material before the exam when a swap is feasible. No empty short session when a suitable task fits, no overruns, no evidence-policy regressions. Compare against baseline on every scenario; explicitly review any worsened lateness or lost required opportunity before adoption. A higher raw skill count alone cannot win.

## LQ4

### Vet the teaching and the questions · 47+ / 60+

Extend the existing `scripts/book-eval.mjs` probes only where needed. Follow one real course with its sources available, in addition to the isolated single-skill control. Compare what the model was given against what was actually displayed, including headers, brief, prior warmups, target titles, tool results and hints. A leaked method invalidates a selection check even if the body is neutral.

1. Before generation, freeze a hand-read exercise inventory and reserve **different** problems for evaluation. Include an elementary computation, concept discrimination, construction, proof, counterexample and mixed transfer wherever the course requires them. Independently solve each generated prompt. Look for alternate routes, wrong quantifiers, impossible givens, missing context, notation drift, answer leakage and grading against a reference example instead of the question.
2. Run guided success, plausible misconception → smallest useful cue → learner repair → uncued variant, and next-day cold retest. Also test an already competent student who should skip scaffolding. Include a convincing wrong proof, right answer with invalid reasoning, legitimate terse alternative, and an ambiguous submission. Check feedback mathematics and whether the next question changes. Test a confirming instance versus a disproof by one counterexample.
3. Recheck Fraleigh positive vs negative domain, roots of unity vs modular units, definition renaming and forced table entries. Then hold out unrelated material from analysis, linear algebra and a computational course. Do not tune prompts to a particular book's answers. Keep source/transcription errors separate from extraction, teaching and grading errors. A repeat of the same model is not independent verification.

**Quality targets, not current claims:** ≥95% distinct required exercise families, every confirmed core exam demand accounted for, ≥98% valid generated questions, <1% false passes on invalid work, <2% false rejections on valid work. Report numerators, denominators, scope, sample selection and uncertainty by course. Three successes are a smoke test. Never certify a rate from tiny samples. Any confirmed false credit, incorrect math taught as fact or missing core demand gets an explicit failing fixture and disposition before sign-off. Without authorized live runs label live quality unverified. Standalone exam-style questions do not validate a timed sitting.

## LQ5

### Student walkthrough and release decision · 47+ / 60+

Dogfood the existing flow before proposing UI changes. In an isolated browser fixture: import → verify ranges → accept → plan 45 min → start → ask for help → Finish → next day check → miss → replan 15 min → return after a week → inspect readiness and challenge a grade. Repeat with a looming cumulative exam and an impossible budget. Inspect the actual Today list, queue, pinned question, feedback, course and calendar. Can the student tell **what to do, why now, what still needs proof and what will not fit** without maintaining the map? Count manual corrections, clicks before first work, unexplained repeats, contradictory dates and lost drafts. Record concrete friction before changing UI. Keep any fixes in separately scoped slices with browser regressions and visual fixtures per project rules.

**Execution order:** follow [Visual study planning · LQ5a–e](visual-study-planning.md). Start with the walkthrough above. Prototype the connected Today, weekly outlook and course views using synthetic data; obtain owner approval before production UI. The approved slices deliver [MP9f.4](retention.md#mp9f4--one-review-dashboard) through the same views. Do not build a parallel dashboard.

**Release note:** one before/after table, one full learner trace with exact dates, unresolved failures, cost and limitations. Separate deterministic correctness, scripted behavior, live model quality and actual delayed student outcomes. Only real delayed independent performance supports a learning claim. Revisit MP10 after this review.

## Agent handoff and cost discipline

- Start with the first unfinished slice in the index. Read the linked contracts and relevant code. Keep one local commit per coherent change; update status with reproduction commands, exact results and next gate. Do not implement future slices in the same assignment.
- Builder owns reproduction and scoped fixes. A separate reviewer at the listed index or higher tries to break the result with fresh examples and checks the raw evidence; the builder cannot self-certify the gate. Before any new grade-affecting design, document the decision and obtain the read-only failure-case review required by `AGENTS.md`. Stop on an unresolved evidence conflict.
- Use `./scripts/study test`, `./scripts/study run build` and relevant isolated Playwright tests per [testing](../testing.md). Keep smoke and long replays separate. Use a temporary database and scripted providers by default. No personal data, new paid runs or reuse of previous spending approvals. For explicitly authorized samples record model, effort, cap and actual cost. Keep book text and private traces out of git.
- If budget runs low, finish the current reproducible case and leave the command, observed vs expected result, and next action. Never replace a missing result with a projection.
