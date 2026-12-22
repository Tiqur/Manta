# From homework to finals · MP9f release criteria

**Planned, not shipped.** These are the delivery steps for [keeping advanced work in review](course-intelligence.md#keeping-advanced-work-in-review), before MP10 integration. Use the [working agreement](semester.md#working-agreement). A learner who follows the recommended work should discover **before the midterm** both what they forgot and what homework never required. Continue after the midterm for the cumulative final.

## Baseline · 2026-12-19

- M9 computes next checks from effective, linked first attempts. MP7 tracks supported difficulty and exam evidence. MP8 proposes a daily review when given a time budget; an advisory is not a scheduled full problem. MP9 exposes **Courses → Readiness** with a heatmap, Type Matrix, per-skill next check, attempts and learning outcomes. Calendar shows commitments. There is no all-course review agenda.
- A course, upload or conversation can have **no** mapped skills. A card can have no intended targets. Neither case seeds an M9 schedule. The six `targetKinds` describe content; free-text `action` and `countsWhen` can describe different demands but don't enforce separate checks for choosing, justifying and applying the same theorem.
- `reviews.ts` gates successful events on one general due date per target. `readiness.ts` preserves a separate exam expiry only after a delayed exam pass. `retention.ts` can excuse the entire day's slot after an unrelated delayed success. `semester.ts` can describe a due full problem as “Due recall”. A ranked suggestion alone doesn't close these gaps.

## MP9f.1 · Make ordinary study count

This is [SK6](skills.md#sk6). Use the existing accepted skill IDs and SK3 criteria. The linked slice specifies chat authority, in-stream suggestions and acceptance cases; implement both sets of requirements once.

Start with one complete path, including a course with **zero** skills. On normal course-linked study, reuse an accepted skill or propose the smallest useful new one in the existing offer. Resolve ambiguous course/scope once. Allow direct study without mapping and show **Not tracked yet** with a next action. No requirement to process the whole book or maintain flashcards.

1. A guided lesson, reviewed solution or ungraded homework discussion can identify **what to check**, never a pass. For taught, unverified work put a short cold diagnostic in the next study-day candidates (earlier if an exam requires it). Label it **first check**, distinct from overdue reviews. Old unlinked work can seed a proposed diagnostic from an explicitly selected source; never retro-grade chat.
2. Bind the actual visible question, relevant skill IDs, expected action, source and prior cues **before** an assessed response. A generic “Practice: …” card title is not the exercise. Use a fresh linked check if an adaptive exchange cannot establish these facts. Save evidence via the existing assessment path on completion. Explain what was checked, help received, what still needs testing and next date in the existing recap. If grading fails or evidence is ambiguous, say so and keep the check open.
3. **Pass:** no files → normal homework lesson → next session offers an unaided check → independent submission → dated review visible after reload. Repeat with uploaded material, an already solved example, no provider, a skipped mapping, unlinked prior work, a hint and a stopped turn. Check zero duplicate tasks, charges or observations on retry. Opening a course never dispatches a model.

## MP9f.2 · Separate what the learner can do

For definitions and theorems apply the [semester evidence contract](semester-maintenance.md#what-counts-as-remembering), including the fixed-statement prompt case. Distinguish successful retrieval of the same statement from a fresh application or proof. Reproduce both before any change to exposure policy.

This is [SK7](skills.md#sk7). Use the [subspaces fixture](skills.md#subspaces-fixture) alongside the dated regressions below. Never infer a demonstrated level from the section map or declared card intent.

Use existing target IDs as the units of practice. Group related IDs under a stable course concept or problem family for display. Add a typed demand to a skill where it changes the check. Split only when the course or observed mistakes justify separate follow-up. Don't generate a grid of every possible pairing. Preserve legacy targets and history; ambiguous old evidence stays unsplit and cannot certify new skills.

| Example: Mean Value Theorem | What would demonstrate it independently? |
|---|---|
| State it | Produce the full statement, including intervals, quantifiers and conclusion, from memory. |
| Check assumptions | Reject a tempting use on `abs(x)` over `[-1,1]`, locate the failed hypothesis and explain why the conclusion fails. Contrast with a valid case. |
| Choose the method | Recognize the relevant theorem among plausible alternatives, with no chapter or method cue. |
| Apply it | Verify the conditions for the given function and use the conclusion correctly. Naming the theorem in the question leaves choice untested. |
| Prove it | Reconstruct the argument from permitted prior results. A correct application supplies no proof credit. |
| Solve a problem family | Derive a bound from derivative information and finish the entire argument. Score a valid start separately from completion. |

One problem may test several **intended, observed** actions. A hint naming the tool spoils independent selection; it need not erase an earlier independent step. Without reliable step attribution, withhold the unsupported claim. A valid alternative solution can demonstrate the family without demonstrating the intended theorem. Don't mark unobserved siblings failed.

**Separate attempt conditions from skill identity.** Record difficulty, assistance, timed status and exposure independently. Distinguish a repeat, changed numbers in a familiar template, a new formulation needing the same method, and a genuinely different or mixed family. A new family is untested even when its prerequisites are strong. Track independent starts and full solutions on first encounters separately from later retention. Use source/question identity, presentation history, method cues and learner-reported exposure; absent support means unknown. A different text hash or model label alone never proves transfer. Reserve unseen material for MP10. Generated variants are useful practice; retain MP7's source requirements for exam claims.

**Scheduling decision:** extend the one M9 fold (`reviews.ts`, `readiness.ts`, `difficulty.ts`, `assessment.ts`). Evaluate a required full-depth check against its own qualifying history **before** dropping an early general pass. Use the same eligibility, study-day boundary and gap ladder (1, 3, 7, 14, 30, 60 days) for comparable checks. Start protection at the first supported full success. A shorter, easier, cued or repeat exercise cannot postpone it. A failed or helped comparable attempt calls for targeted recovery and a next-day check; require another distinct delayed success after recovery. An untested stretch is not a lapse. Unknown demand stays visible. Preserve M9 task credit and original verdicts; no second grade, scheduler, stored mastery score or automatic credit for related skills. Recompute from effective evidence after disputes.

**Regression reproduced at `9c81e7f`:** feed `retentionEvidence` distinct independent revision-0 problems for one family, exam on Jan 1 and 2, standard on Jan 5. On Jan 6 `coverage` says **0 due, 1 overdue**, general next Jan 12, exam expiry Jan 5. Add a fresh exam success Jan 6: the last recognized exam attempt is still Jan 2. Require instead:

- Jan 5: one actionable family, full check due today even after the standard pass. Jan 6 before submission: one due including one overdue. Jan 6 after a qualifying full pass: last exam Jan 6, full check no longer overdue, actual gap four days. No duplicate general advancement. Dispute that pass: restore the overdue check. Repeat starting with only one exam pass followed by easy work.
- Test independent statement vs assisted selection vs correct named application vs untested proof for one theorem; only selection needs recovery. Repeat with a relabeled exercise, unknown aid, same-day repair, early hard practice, mixed verdicts, archive round-trip and a legacy target. Assert dates and counts across planner, readiness, calendar and task checks.
- **Sibling-skill leak (review 2026-12-19):** Jan 1 solve exam problem X under *application*; Jan 2 solve Y under *problem-family completion*; Jan 3 repeat X under *completion*. All independent. Today's per-target exposure check treats the repeat as fresh and grants delayed completion. Exposure must follow the **question** across target IDs, while grades stay target-specific: completion stays *once*, the full check stays due Jan 3, no delayed credit.

## MP9f.3 · Bring it back in time

Use the [semester maintenance scenarios](semester-maintenance.md) for quick retrieval and full-depth work in the same weekly plan. A successful short check cannot discharge a deferred full problem, and routine solutions cannot erase missing statement recall.

- On requested plans use the same due items as the dashboard. Prioritize cold checks **before** related warmups. Respect pasted work, Discuss first, skips and urgent deadlines. Verify proposed work matches the required action, depth and time, not just an ID in a list or prose saying “review”. An invalid or unaffordable suggestion leaves a named open check. Never silently add a to-do.
- Each study week reserve a cumulative slot for taught material. Rotate older families and under-tested demands across courses. Include both **maintenance** of previously solved work and a **stretch** beyond homework where assessment expectations warrant it. At the first weekly review after routine success, surface a representative harder or unlabeled problem even if there has never been an exam-level pass. Unknown exam demand calls for a labeled diagnostic, not a claim of exam alignment.
- Work back from each confirmed assessment: find room for a first full attempt, feedback/repair and a different delayed retest. If the natural due date is too late, offer earlier rehearsal without extending retention. If capacity is unknown, say so; if too short, show the trade-off and carry the highest-priority omission to the next feasible plan. A daily recall win, declined offer, new session or completed midterm cannot erase a final requirement.
- Run the [semester fixture](course-intelligence.md#semester-acceptance-fixture) including 10 → 60 minutes, and repeat with three weeks of perfect homework **without** an initial hard pass. Fail if no stretch surfaces, if selection is revealed in the brief/header, or if an unrelated delayed pass suppresses the full check. After the midterm, keep cumulative work and drop midterm-only exclusions from the final's scope calculation.

## MP9f.4 · One review dashboard

Deliver through [LQ5 visual study planning](visual-study-planning.md) after the LQ3 pacing gates. The schedule below supplies the brief Today summary, the Week view and course drill-down. Follow the clickable mockup approval gate there.

Extend Courses with **Reviews → All courses** and a course filter; link directly from Readiness and the session briefing. Use the same server projection and existing evidence drill-down. The learner can ignore the dashboard and still get the same recommendations.

- **Schedule:** overdue / today / next 7 days / later, plus first checks and unscheduled gaps. Show actual dates, course, demand, reason, expected minutes or unknown, and any assessment deadline. Distinguish review due dates, recommended work, accepted Session Plan items and fixed calendar commitments. Show all via paging, including deferred work. Don't invent future passes to fill a calendar.
- **Readiness:** switch between concepts, problem families and required actions. Show last practiced vs last independently verified, longest demonstrated gap, current vs required difficulty, previous peak, next check and source. Show fresh starts vs complete solutions with sample sizes. Keep timed outcomes unavailable until MP10. Preserve unmapped sections and unknowns. No average “mastery %” that hides weak selection behind strong recall.
- **Act:** inspect original work, start a matching check or add to plan through existing flows. Use a neutral mixed entry for blind selection; clicking a named method is cued practice. Preserve drafts and the current session. Refresh after grading, dispute, scope changes and study-day rollover.
- **Pass:** with two courses, one shared skill across sections, several demands, a deferred full check and a half-written draft, reconcile unique due skills (overdue is a subset) with the planner and per-course views. Show distinct checks within a skill without double-counting it. Verify empty, partial, overdue, filtered, mobile and keyboard flows per the working agreement.

## Did it help?

Compare week one with week four and pre-midterm on comparable cold sets. Report **full independent solutions / fresh attempts**, independent starts, missing delayed follow-ups and outstanding full checks separately from routine accuracy. Show actual dates and sample sizes. If drill results improve but unfamiliar problems stall, change the next week's mix toward uncued selection, contrasting cases and complete solutions. MP10 adds points by the cutoff and returned-exam feedback. Passing software tests establishes the workflow, not a learning gain.
