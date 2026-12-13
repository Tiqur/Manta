# Learning contracts and milestones M8–13

These are implementation instructions for later slices. Use the [study plan](../STUDY-PLAN.md) for examples. M8 can be tested on text after M3, without waiting for a tablet or a complete course map. Use synthetic cases first.

## M8 · Credit the work actually done

**M8a M:** add `src/shared/evidence.ts` and a migration in the study DB. Three core records:

```ts
type Target = { id: string; action: string; countsWhen: string }
type Attempt = {
  id: string; blockId: string; promptAsShown: string; intended: string[]
  submittedAt: number; originalRefs: string[]; helpRefs: string[]; revisions: string[][]
}
type Observation = {
  attemptId: string; targetId: string; revision: number; sourceRef: string
  outcome: 'correct'|'partial'|'missed'|'unclear'
  help: 'independent'|'assisted'|'unknown'
  reason: string
}
```

References point to saved messages, hints, page versions or regions on that attempt, not arbitrary generated filenames. Preserve timing, aids, mode, recent exposure, familiarity and assessment provenance when known. Revision 0 is the original submission. Save it before evaluation. Keep unresolved work pending for retry.

**M8b H design, M adapter:** the tutor returns observations alongside feedback, using scoped target IDs. Validate IDs, source references, chronology and actual cues server-side. Reject invented references. Unreadable work is unclear. Never infer independence from missing help data. Group by attempt and target, distinguishing first performance from repairs. One effective assessment per attempt; replacing or disputing a verdict updates derived views without rewriting originals. No separate agent for routine tagging.

**M8c M tests:** an eigenvalue exercise with correct cofactor expansion, later sign hint for factoring, and independent null-space step must not mark every target assisted. A triangular shortcut earns no expansion credit. A valid different proof earns credit only for observed skills. Resubmitting the same assessment doubles nothing. Click a disputed observation → inspect original line → correct it → see affected dates recompute.

## M9 · One scheduler

**M9a M:** pure `src/server/reviews.ts` folds accepted first-performance observations chronologically. No model calls. Proposed initial gaps in local calendar days: `[1,3,7,14,30,60]`. Start at index 0. Use a stable tie breaker for equal timestamps. A target without evidence starts untested, not overdue.

```text
unclear, unknown help, bypassed, or later revision → no schedule change
miss, partial, or assisted → next day independent check; restart interval at 0
first independent success → due in 1 day
independent pass on a fresh eligible task on/after due → next interval, cap at 60
early practice or immediate repetition → log; keep the existing delayed check
```

**M9b M:** check `countsWhen` against what the question gave away. MCQ recognition cannot retire a proof task. A fresh written exam answer can satisfy an equivalent review. Prefer one exercise covering multiple due skills when possible; update only demonstrated ones. Repeated use today must not extend the interval several times. Keep pacing flags independent from correctness.

**Acceptance:** help Monday, repair Monday, independent new problem Tuesday → next check Friday. A Thursday repeat cannot move Friday. Missing Friday changes urgency only. A false grade disputed later must remove its effect. Verify calendar gaps at month and daylight-saving boundaries.

## M10 · Course coverage

- **M10a M:** sections reference shared target IDs through `section_targets`. Seed from assigned pages when needed, preserving source and conventions. Store unresolved synonyms as notes, not new obligations. A tree is for navigation; no mandatory graph build.
- **M10b L UI / M queries:** section drawer groups definitions, theorems, procedures, problem families, proofs and connections. Show untested, assisted, first independent and delayed evidence with due as a separate filter. Deduplicate course counts. Link to original attempts.
- **M10c M:** optional directed links `(from, relation, to, conditions, source)`. A link suggests a diagnostic, never a passed check. Test that knowing prime and maximal definitions does not certify explaining the implication. Cross-course evidence may suggest a prerequisite; only matching in-scope work counts for an exam.

## M11 · Today

- **M11a M:** choose within the declared time and device budget using deadlines, due checks, recurring losses, coverage and a little older work. Opt-in recommendations; a pasted problem wins. Persist reasons at selection, cap carryover, combine reviews and prevent warmup spoilers. Test a 15-minute phone session versus a 90-minute written session, a missed day, and competing exams.
- **M11b M:** let the tutor shape the actual exercise from allowed materials, validate a reference answer and label generated questions. Offer cold starts, blank-page recall, fluency, construction and stress tests. Phone-only answers never certify written work. End with the next check and a clear stopping point.

## M12 · Realistic exams

- **M12a M:** store date, duration, point weights, coverage and permitted references. Reserve unseen questions and label prior exposure. Shortened sets are diagnostics. Offer skip and return. Verify points and scope against explicit sources.
- **M12b H review / M build:** enforce `sitting → frozen → optional unaided extension → review` server-side. Deadline survives reload. Restrict tutor, Scratch, tools, worked history and answer keys until review. At cutoff freeze answers and captured versions. For paper work, mark ambiguous late uploads unverified rather than guessing completion time. Never let later edits replace the timed original.
- **M12c M:** compare independently recovered points, then assisted recovery, identify the first lost step, and feed fresh checks to M9. Test direct API calls during the exam, tab switching, cutoff races, late pages and two distinct scores.

## M13 · Evidence of improvement

**M13a L presentation / M aggregation:** weekly view of comparable unseen points by cutoff, viable first moves, cue dependence and delayed success after help. Show denominators, missing follow-ups, task conditions and original work. Never equate attempted count with retention. **M13b H only if interpretation is contentious:** examine held-out results before changing scheduler assumptions. If the dashboard doesn't change what the learner studies, simplify it.
