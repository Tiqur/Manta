# Visual study planning · LQ5 and MP9f.4

**Planned · 2026-12-20.** This is the detailed handoff for [Learning Quality & Semester Validation](learning-quality.md). Read it alongside [review requirements](retention.md#mp9f4--one-review-dashboard) and [session invariants](session-orchestration.md#2-core-invariants-do-not-break). The owner approved planning this work. The first design deliverable is a clickable mockup for approval. No production layout has been selected.

## Why the student wants this

A student can finish every suggested task and still fall behind. In an exploratory 45-minute daily replay, 28 days of perfect answers touched 21 of 86 Fraleigh skills, all in the first section. The student needs advance warning that later material is being crowded out, even on a day when everything assigned is complete. Conversely, on a good day they should be able to stop guilt-free or spend an extra 15, 30 or 60 minutes intelligently without turning every suggestion into an obligation.

Design around five questions, in order of frequency:

1. **What do I do next, and why?** One clear next action where I already study.
2. **What needs review?** Show what is due, what slipped, and whether today's plan includes it.
3. **Am I falling behind?** Warn early enough to change the week. Explain the cause and give a feasible recovery action.
4. **How prepared am I for this assessment?** Show specific gaps in independent work and delayed performance, even if lecture coverage looks good.
5. **If I have more time, what would help most?** Let me choose extra study without rewriting the successful day.

The primary experience remains the study stream. Put a small summary where it changes a decision; reveal detail on demand. A student who never opens the overview must get the same scheduling decisions. Don't require calendar maintenance, hand-ranking skills, checking off reviews for credit or reading a wall of metrics before studying.

## LQ3 handoff

Include the [semester maintenance](semester-maintenance.md) mixed case: a successful blank-page statement, a different definition needing repair and a longer problem deferred for time. Today, Week, course detail and the briefing must agree on what was demonstrated and what is still open. In the walkthrough check for answer or method leaks from visible labels before the cold attempt. Keep the existing mockup approval gate.

**Owner: pacing agent, 52+ / 60+ review.** Produce a fixture and a short field-to-source map with the replay report. Identify which facts already exist, which are derived and which are unavailable. These are questions the data must answer, not a requirement to create new tables or endpoints.

| Fact | Meaning and guardrail |
|---|---|
| Scope and clock | Study day, current session, course, included section IDs, target and required action, applicable assessment and date. Use Manta's configured study-day boundary (default 05:00 local); preserve the calendar date of an actual deadline. Label the selected period. |
| Accepted work | Current agenda membership/order, underlying to-do IDs and state, current block and valid resume destination. The Study Queue describes *how* to work. A saved task is not automatically on this agenda. One task can span several blocks. |
| Time | Distinguish recorded active study, session budget, estimates/ranges for remaining items, breaks and confirmed future availability. A time box is not measured effort. No daily budget inferred from a session budget. No pretend zero when a measurement is missing. |
| Reviews | Unique due skill IDs with all required checks and dates, overdue subset, first independent checks, and unscheduled gaps. Distinguish a scheduled obligation from an accepted matching activity. A title or linked target alone does not prove the activity matches the due action and depth. |
| Reason and omission | Why this item now, what requirement it addresses, why another did not fit, when to reconsider it and the nearest useful alternative. Keep these facts available even when the model's context only includes a few candidates. |
| Pace and risk | Lecture frontier with date/source, planned checkpoint if known, actual work to date, remaining assessment scope, available minutes, known workload range, missing estimates and required delayed checks. Show what changed the conclusion. Don't derive readiness from minutes or model narration. |
| Optional work | Eligible **additional** actions at a chosen extra time allowance. Reuse the same scheduler, assistance rules, deadline trade-offs and scope. Exclude duplicates, protect blind checks, and state whether this is catch-up, maintenance, stretch or getting ahead. |

Inspect `src/server/{semester,curriculum,reviews,readiness,difficulty,assessment,planning-tools,dossier,today,study-store}.ts` before designing an interface. Follow `courseView`, `fitSemester`, `semesterContext`, `planGuard` and `allSchedules` to the current consumers. Use the authoritative full data, not a truncated prompt, partial current page or a second client-side review formula. Recompute on effective changes; the UI must not decide who earned credit.

**Counting example:** a shared skill appears in sections A and B and needs a routine and a full-depth check. A second skill needs one check. Show “2 skills due · 3 checks · 1 skill overdue” if either check on the first skill is overdue and none on the second. The overdue skill is included in 2. Both sections may point to it; the course total is still 2. If the agenda covers only the routine check, show which other checks remain outside the plan. One combined problem uses one time slot. Only the demonstrated actions change dates.

## LQ5a

### Walkthrough and clickable prototype · 47+ / 57+

1. Run the [LQ5 learner walkthrough](learning-quality.md#lq5) on a disposable fixture. Record the current path, clicks, relevant screenshots and where a student loses context or cannot tell what to do. Check existing components first: `Today.tsx` contains Session Plan; `SessionBriefingWidget.tsx`, `StudyBlocks.tsx`, `Courses.tsx`, `CoursePlan.tsx`, `CourseReadiness.tsx`, `CourseMap.tsx` and `main.tsx` are starting points. Inspect `CourseWalkthrough.tsx` and `CourseMapPreview.tsx` for the existing isolated-preview pattern. Reuse shared controls and [design conventions](../design.md).
2. Prototype **one connected flow** with synthetic state. Place Today alongside the existing plan; Week is the all-course schedule filtered to a week; a course opens its progress and evidence. Include working back/close, time selection, drill-down, previewing an adjustment and cancelling. Preserve the chat draft and scroll position. Show an active problem in the mockup so interference with the header and composer is obvious.
3. Include a small fixture switcher outside the product UI: ordinary day, plan complete with optional study, complete but behind, overloaded week, uncertain scope, no courses, phone. Demonstrate at least one transition from feedback to updated dates and one from a missed day to a revised plan. No provider, personal database, live timer, upload, relay or persistent writes.
4. Serve on the existing `http://127.0.0.1:4317` preview using an isolated route such as `/?study-outlook`. Give the owner the working URL and a short click path. Ask for one decision covering hierarchy, density, what stays visible while working, and the optional-study interaction. **Stop for explicit design approval.** Record the chosen design and adjustments here before LQ5b. If the prototype is rejected, revise it rather than shipping around it.

The examples below specify content and transitions. They are not pixel layouts. Keep ordinary study quieter than the expanded inspector.

## LQ5b

### Today and going further · 47+ / 60+

**At a glance:** preserve the current Session Plan and Study Queue. Show the active or next item, a short reason, plan progress, due/overdue summary and a small link to the most consequential omission. Collapse completed rows without hiding their state. Show today's activity separately from the current agenda when there are several sessions. When the learner is composing, the question, pinned step and composer keep priority; don't add a permanent panel that squeezes them off screen.

Example, first session of the day:

```text
Today · 65 min studied              Session plan · 2 of 4 done
Session budget 90 min               20 min estimated work left + 5 min break
✓ Equivalence relations             25 min recorded
✓ Complex roots                     20 min recorded
→ Binary operations                 20 min recorded · about 10 min left
○ Mixed review                      about 10 min
2 skills due, including 1 overdue · 1 check outside this plan    View week
```

- Distinguish done, active, paused, queued, deferred and suggested in words/icons. “Resume” opens the existing valid block; “Start” uses the existing launch path. Don't open a second copy on repeated taps. Keep completion, elapsed time and evidence independent. A checkmark for a task never stands for mastery.
- If the agenda ends early: **“Session plan complete. You can stop here.”** Show any outstanding deadline risk separately, e.g. “Friday's exam still has 2 untested families.” If the budget expires first, state what remains and offer a shorter replan or an explicit extension. Never auto-finish the block. An empty new session says “No plan yet,” even if earlier work today is recorded.
- **Going further:** after completion, or when explicitly expanded, offer a small choice of extra time (15 / 30 / 60 min, plus existing custom allowance if available). Show one best fit and at most two alternatives with purpose, estimated cost and expected benefit. Example: “15 min · Uncued review due yesterday”, “30 min · First attempt before Friday”, “60 min · Next section plus practice.” A difficult or urgent obligation is not silently relabeled optional. If no full problem fits, offer an honest bounded step or say how much time is needed.
- Opening the choices is read-only. Selecting an allowance previews a fit. Start or add only on explicit action through the existing flow. Extra work must not quietly increase the default daily budget, create recurring debt, reset completed tasks, or postpone a future check merely because it was previewed. If the original agenda is still open, explain what is displaced before changing it. Prefer a valid cold check before a related warmup. Preserve the original accepted work and distinguish the extension from it.
- Follow **Discuss first**, pending-turn and strict assessment restrictions on every entry point. Replan uses existing submission semantics; merely looking at Week cannot send a draft or attachments. Respect in-progress work and archived sessions. A new session has its own agenda; today's totals can span sessions without inheriting their queue.

**Pass:** find the next action without opening Courses; inspect the unplanned check in one action from the summary. Complete the agenda, decline extra work, reload, start another session, then choose a 15-minute extension. Confirm the transcript, prior tasks, timer totals, session membership, current draft and future due dates at each step. Repeat with no activity measurement and a paused block.

## LQ5c

### Weekly outlook and recovery · 47+ / 60+

Open the same schedule from Today, the briefing and Courses → Reviews → All courses. Default to the current week with local dates and a clear today marker. Support previous/next week, return to today, course filter and a complete list grouped by overdue / today / next seven days / later. Include a separate list of first checks and undated gaps. Older overdue work remains visible outside the week grid; don't duplicate it as a newly due event each day.

For each day distinguish **fixed deadlines**, **accepted work**, **due checks** and **suggested opportunities**. A dated exam is not an estimated study duration. One accepted check that satisfies a scheduled requirement appears once with both labels. Display available time alongside known estimated load, plus an explicit count of unpriced items. Show the reason and source in the detail view. Do not predict future passes or generate a ladder of fictitious reviews. Phone view can be a dated vertical list with the same actions.

**Worked pressure case:** Wednesday has 45 available minutes and two distinct necessary blocks with lower estimates of 30 and 35 minutes, including breaks. Show “At least 20 min won't fit Wednesday.” If one block has no estimate, report the known time plus the unknown item. If availability is unknown, don't claim overload or safety. If Tuesday has 35 free minutes and one block is eligible then, offer that move with a preview of both days. Never move a real deadline or grant delayed credit early. If it is a pre-deadline rehearsal, say that the original delayed check may remain due.

**Recovery interaction:** choose the risk → inspect affected demands and why they matter → see the smallest feasible adjustment with what moves, what stays and what still cannot fit → confirm using existing planning controls or cancel. Don't silently create tasks, overwrite a draft, reschedule other courses or assume future availability. If no feasible swap exists, show the highest-priority omission and next opportunity. After a missed week, summarize the backlog and propose a realistic first session; don't copy every missed item onto today.

**Pass:** use the same two-course fixture before and after a plan adjustment, a shorter budget, an exam scope change and a missed day. Verify fixed dates, unique counts and time arithmetic, including breaks exactly once. Navigate to later items beyond the planner prompt limit and return without losing the active course, week or work.

## LQ5d

### Course progression, pace and readiness · 47+ / 60+

Extend the course's existing Readiness surface. Start with the selected course and next confirmed assessment, its date, scope and highest-impact gap. Let the learner switch assessment or inspect the whole course. Midterm exclusions cannot erase cumulative final requirements. Use section rows in course order; expand to families, specific required actions, then the existing evidence detail. Preserve partial and unmapped sections in place.

Example of compact information, counts over distinct mapped required actions within each row:

```text
Abstract Algebra · exam in 18 days          1 section still unmapped
Section                    Practiced    Independent    Delayed success
Sets and relations           10/12          8/12            5/12
Complex numbers                6/9           4/9             1/9
Binary operations             3/13          1/13            0/13
Isomorphisms                  Not mapped · coverage unknown
Lecture through Binary operations · latest practice there · earlier gaps remain
```

- **Practiced:** relevant learner work, including assisted attempts. Merely opening a page, hearing an explanation or finishing a session is insufficient. If lesson exposure is useful, label it separately. **Independent:** eligible success on the particular action. **Delayed success:** qualifying distinct delayed performance. Use LQ2 evidence rules; show the achieved gap and whether a fresh check is now due. Historical success can coexist with a current lapse. Do not call exposure “learned” or equate one success with retained knowledge.
- Use comparable scales, labels, raw counts and an explanation of the denominator. A count over mapped actions is not a percentage of the entire syllabus. Show exclusions and unknown requirements separately. Collapse repeated links for course totals. Keep intended challenge, demonstrated depth, longest retention gap, next review, previous peak, first independent start and full solution separate in detail. Show assessment support and missing support; generated hard practice cannot certify professor-exam performance.
- **Lecture pace:** compare the confirmed lecture frontier with study activity and earlier gaps. Jumping ahead once does not fill prior rows. **Plan pace:** compare actual completed commitments with a dated plan or checkpoint. **Exam risk:** compare remaining required checks, repair and delayed opportunities with time before the assessment. Never compress the three into one traffic light. A student can be ahead of lectures, on today's plan and still at risk on proofs.
- Use “ahead”, “on pace” or “behind” only relative to an identified baseline and date. State the evidence and a next step, e.g. “Behind Thursday's plan: two required proofs still unattempted. Try one now; reserve Friday for a fresh check.” If only lecture position is known, say “Lecture is two sections ahead”; if no baseline, say “Pace unknown.” Missing evidence or unpriced work cannot support an all-clear. No invented countdown without a date, probability of passing or averaged mastery score.
- From each gap, inspect original work and help, or launch an appropriate check. Preserve blind selection with a neutral mixed entry; choosing a named method or revealing it before an attempt is cued practice. Test the subgroup example in [LQ2](learning-quality.md#lq2): a correct closure calculation cannot paint operation diagnosis, independent method choice or a full proof as verified.

**Pass:** a learner can explain why a completed plan coexists with a weak exam area, find the work behind one count and start the right follow-up. A dispute reverses the same evidence everywhere. Include already advanced but overdue, no attempt, assisted only, split demands, uncertain scope, partial mapping, filtered-out course and no exam scheduled.

## LQ5e

### Reconcile the whole flow · 47+ / independent review 60+

Use frozen clocks and synthetic data. Run the same fixture through the planner, Today, Week, course and evidence detail; capture the actual result at each transition. The reviewer must be able to trace a number to specific IDs, dates and submitted work.

| Exercise | Required observation |
|---|---|
| First launch, no plan, no deadline, no recorded time | Useful next step, no “complete”, no fake zero or green status. |
| Two sessions in one day, one paused draft, new session | Current agenda isolated; day totals correct; prior work recoverable. |
| Two courses, shared skill, overdue full check and routine success | Unique counts match; full check remains visible after easier success. |
| Complete today's plan while behind for an exam | Calm stopping point plus concrete risk. Optional decline creates no work or penalty. |
| Extra time 15 → 60 → cancel → accept; double-click and reload | Preview is reversible, one accepted action, no duplicate tasks, credit or paid requests. |
| Deadline moved, capacity reduced, missed week, no viable slot | Honest shortfall, omissions and recovery; no false promise of making up everything. |
| 04:59 → 05:00 local, custom boundary, daylight-saving transition | Review day changes once at configured boundary; actual deadline dates stay correct. |
| Help, fresh delayed pass, dispute, scope edit, stale tab | Counts and next action refresh from effective state. No old result overwrites a newer one. |
| Discuss first, pending answer, active cold check, named vs blind route | No escape around locks, no leaked deciding method, no unrequested send or timer. |

**Visual acceptance:** use existing semantic theme tokens, shared `Prose` for mathematical labels and existing mode badges. Avoid color-only status. Verify keyboard order, focus return, text alternatives to charts, large type, long LaTeX and narrow screens. No clipping of the pinned problem or composer. Every new state needs `tests/visual/fixture.ts` and `tests/visual/screens.spec.ts` coverage. Follow the repository's opt-in rule for running visual review; obtain authorization and review captures in Manta, Dracula, Nord and Gruvbox before visual sign-off. Run relevant unit and isolated Playwright flows per [testing](../testing.md). Record the running build and dogfood the actual interface.

**Closeout:** record the approved prototype, changed paths, tested counts and dates, desktop/mobile click paths, remaining friction, and which checks were simulated versus observed. Compare before/after effort for “start next”, “find an overdue proof”, “spot next week's overload” and “choose 15 extra minutes.” A successful walkthrough needs no manual reconciliation or duplicate entry. Update the roadmap after each slice. Keep one scoped local commit per slice; don't use this handoff as authorization for paid runs or unrelated changes.
