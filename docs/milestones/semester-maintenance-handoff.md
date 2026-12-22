# Semester maintenance — paused after the S2 checkpoint

**Start here when the owner asks to resume.** This checkpoint saves work in progress; it is not a release, a review sign-off or permission to start the next slice. The owner paused after S2 coding, before the evidence gate, S3 policy work and S4 integration. Do not restart S1 from scratch or move straight to tuning the planner.

## Why this work matters

When assignments pile up, the learner keeps up with the urgent course and quietly stops practicing the others. Familiar-looking notes and routine drills can hide the loss until the weeks before a midterm or final, when the learner has to relearn instead of practicing unfamiliar problems. The goal is long-term semester strategy, not prettier daily plans or better-looking skill counts. Keep current work moving while repeatedly checking both **blank-page production of required definitions and theorems** (including hypotheses, domains and quantifiers) and **complete independent solutions of unfamiliar problems**. Neither substitutes for the other. A gap calls for a diagnostic, not a guessed grade.

Use the existing Plan/Replan flow, accepted course material, lecture frontier, exam dates/weights/scope and one evidence policy. No second planner, required flashcard deck, extra review algorithm, or dashboard maintenance. See the [learning goals](../../STUDY-PLAN.md#learning-goals), [semester maintenance contract and worked cases](semester-maintenance.md), [LQ gates](learning-quality.md#semester-maintenance-plan) and [session orchestration](session-orchestration.md). The approved direction is to make normal study carry this work automatically when planning is requested.

## What you're inheriting

| Slice | Exact state |
|---|---|
| Prior Plan changes (`73e91dd`) | Existing exam-aware scope/weight/deadline and workload ordering, section balance, short introductions. Do not mistake this for a tested 14-week strategy. The existing exam-scope browser case is an integration control. |
| S1 (`565db19`) | Frozen offline 14-week replay, eight scenarios, plus the earlier 27 pacing comparisons. Two stored bugs reproduced. [Baseline numbers and limits](semester-maintenance.md#s1-baseline-results) are historical. Independent baseline review remains open. |
| S2 (this checkpoint) | Partial implementation and tests saved; not signed off. No production restart or deployment as part of the pause. |
| S3 / S4 | Not started. The one-line replay change is an S2 comparison input, not a scheduling policy. |

S1's always-correct synthetic learner attempted 3/29 Algebra and 4/30 Analysis requirements with identical recall prompts. Relabeling those prompts without changing answers yielded 22/29 and 16/30. The label variation is a diagnostic, not a fix or evidence of actual learning. S1 also showed that disputing a Jan 6 pass could retrospectively turn a Jan 7 rehearsal into delayed credit. The correct branches are Jan 9 after a qualifying repeated Jan 6 retrieval, and Jan 6 still overdue after disputing that pass (Jan 7 stays a rehearsal).

### S2 implementation map

- `src/server/evidence.ts` freezes a per-target condition in `attempts.conditions` at first submission (`captureWork`) before provider dispatch. `study-store.ts` adds the nullable column; legacy rows stay null. The export has `conditionsVersion: 1`. No original verdict is rewritten. `assessment.ts` remains the separate assessment audit.
- `src/server/reviews.ts` applies frozen early/statement/unsupported conditions when folding effective evidence, preserves a protected full-work date against a routine pass and checks written prompt reuse across targets. `readiness.ts` tracks the exam due date from the first qualifying exam pass. In review, check that a recall advance cannot become novel written/transfer evidence or close a proof obligation, and that protection doesn't inadvertently lose valid evidence elsewhere.
- `src/shared/statement.ts`, `src/server/today.ts`, `src/client/Today.tsx` and `src/client/CourseReadiness.tsx` are the current Quick Check/Recall routing. The demand and prompt checks are conservative **heuristics**, not a reviewed semantic audit. Check theorem-as-application and definition-as-counterexample, equivalent wording, mixed batches, titles containing answers, cue exposure, course/version changes and task-free checks before treating this as complete. Preserve valid recall opportunities; an ambiguous mapping is not a reason to grade it as forgotten.
- `tests/unit/evidence.test.ts` now asserts the desired dated results and covers a dispute while Jan 7 grading is pending, then archive restore. `tests/unit/reviews.test.ts` covers routine work not advancing protected full work and prompt reuse across targets. `tests/e2e/personal.spec.ts` checks the actual shown recall question. `scripts/semester-replay.mjs` supplies synthetic S2 conditions to the fold; it does not exercise submission, audit or planner prompts.

One narrow read-only review of the **storage decision**, not implementation sign-off, found that grade-time capture is too late if another attempt can be disputed during grading. The checkpoint moved capture to submission and added the pending-grade branch. It also warned that stripping one S2 attempt's eligibility from a versioned export must not let it masquerade as legacy; exercise atomic rejection or conservative non-credit. In particular, test missing versus explicit `null`, genuinely legacy archives versus stripped new data, preservation of other projected data on rejected import, and the date after restore (Jan 7 must not move it). Do not assume the export marker alone proves this invariant.

## Resume in this order

1. **Finish the S1/S2 evidence gate before S3.** Independently check what the baseline really simulates and run the frozen baseline from `565db19` separately from the checkpoint if comparing history. Compare with corrected fold on identical budgets/response traces. Close the S2 acceptance matrix in [the detailed spec](semester-maintenance.md#s2--trust-the-evidence--build-52--review-60): archive completeness/legacy, pending disputes, 05:00 study-day boundary, no same-day/repair/retry advances, prompt identity and demand/format, mixed attribution, help/unknown, and consistent task, Today, calendar, readiness, dossier and outcomes results. Verify no global prompt reuse false positives on legitimately distinct questions. Get independent review when assigned and resolve findings before advancing; green checkpoint tests do not replace that gate.
2. **S3: compare policies, don't assume one wins.** Use the corrected fold as the common baseline; keep planner changes separate. First test a protected weekly cumulative full-problem opportunity, then fitting compact retrieval (including 10/15-minute days), then last-feasible-long-slot selection only if needed. Keep current coursework and both courses visible after missed weeks. Keep exam scope and future capacity honest. Compare per course, per week, at T−14 and at each cutoff; include oldest neglect, delayed statement and full-problem evidence separately, displaced work, minutes, and worst-course regressions. Don't ship a policy that just moves neglect to another course or marks easy work as hard evidence. The scorecard and feasible/overload controls are in the spec.
3. **S4: prove the actual flow.** Trace scope, target ID, criterion, due date, time estimate and actual shown prompt through Plan/Discuss first/Replan, coverage tool, offer guard, Today/Course Readiness, Study, assessment and Finish, then the next Plan. Verify reload, skip, exclusions and changed exams, short days, missed week and a dispute. Use scripted providers and disposable storage first. Keep preview on `http://127.0.0.1:4317` when asked to run it; Playwright uses isolated `4398`. No paid/live calls, opt-in visual run, or adjacent-repo edits without the owner's go-ahead. Leave LQ4 real learning claims and LQ5 mockup/UI approval separate.

Owner's development model guidance (Artificial Analysis Intelligence Index, approximate): remaining S2 implementation 47–52 for verification/straightforward closure, stronger model for new evidence design; S1 review 57+, S2 review 60+; S3 implementation 57+ / review 60+; S4 implementation 50–52 / review 60+. Start with the smallest failing evidence case rather than delegating every slice.

## Reproduction commands

```sh
./scripts/study run build
./scripts/study test
./scripts/study test -- -t 'S2 stored|mixed cold recall|exam readiness requires'
./scripts/study run test:e2e -- --grep 'recall|exam scope changes'
./scripts/study exec -- node scripts/pacing-eval.mjs
./scripts/study exec -- node scripts/pacing-eval.mjs --semester
./scripts/study exec -- node scripts/pacing-eval.mjs --semester --json
```

## Checkpoint verification

- Build passed; 207/207 unit tests passed; 3/3 targeted Playwright tests passed (Today draft → private recall, Course Readiness → scoped blank-page check, changed exam scope → Plan/Replan).
- All eight offline semester scenarios ran. For the always-correct profile, fixed and relabeled prompts both yielded 22/29 Algebra and 16/30 Analysis attempts. In the same run the solver with partial recall attempted only 3/29 and 2/30 with no completed full problems, and the slipping profile attempted only 2 requirements in each course. Those cases still deserve investigation; matching the label control is not proof of a good semester strategy.
- No full browser suite, new independent implementation review, paid model calls or actual learner-outcome validation in this checkpoint.
