# M9 Design Spec · One Scheduler (`src/server/reviews.ts`)

> **Draft proposal (untested in Node 18 sandbox, written before M8 lands).** Verify exact `Observation` / `Attempt` field names against the implemented M8 code before coding.

---

## 1. Core Invariant

`src/server/reviews.ts` is **100% pure, deterministic TypeScript**—zero LLM calls, zero DB writes, zero wall-clock `Date.now()` calls inside the fold (always pass `nowMs`, `timeZone`, and `studyDayStartHour` explicitly for testability).

---

## 2. Local Study-Day Math (`studyDayStartHour`, default `5`)

Late-night studying at `01:30` local time still belongs to the previous calendar study day.

```ts
export type StudyDay = string // 'YYYY-MM-DD'

export function toStudyDay(
  utcMs: number,
  timeZone: string,
  studyDayStartHour = 5,
): StudyDay
```

- Convert `utcMs` into local wall-clock `(year, month, day, hour)` in `timeZone` using `Intl.DateTimeFormat` (do **not** subtract `5 * 3600_000` in UTC ms before formatting, or DST spring-forward/fall-back days can drift by an hour).
- If `localHour < studyDayStartHour`, step the calendar date back by 1 day using pure calendar arithmetic (e.g., `Date.UTC(y, m - 1, d - 1)` formatted as `YYYY-MM-DD`).
- Define `addStudyDays(day: StudyDay, days: number): StudyDay` and `diffStudyDays(a: StudyDay, b: StudyDay): number` on pure `YYYY-MM-DD` dates (`Date.UTC` noon-safe math) so month lengths, leap years, and DST transitions never produce off-by-one gaps.

---

## 3. Schedule State & Fold Algorithm

```ts
export const INTERVALS_DAYS = [1, 3, 7, 14, 30, 60] as const

export type EvidenceTier =
  | 'untested'
  | 'assisted'
  | 'first_independent'
  | 'delayed_independent'

export type TargetReviewState = {
  targetId: string
  tier: EvidenceTier
  intervalIndex: number // 0..5 into INTERVALS_DAYS
  dueDay: StudyDay | null // null when untested
  lastEvidenceDay: StudyDay | null
  lastFailureMode?: FailureMode
  pacingFlag: boolean // tracked independently of correctness
  overdueDays: number // max(0, diffStudyDays(today, dueDay)) if dueDay != null
}
```

### Input Filtering & Stable Ordering
1. Only fold observations from **`effective = 1`** assessments and **`revision === 0`** (first performance; repairs never advance the schedule).
2. Sort chronologically by `(submittedAt ASC, attemptId ASC, observationId ASC)` for deterministic tie-breaking.
3. Ignore observations whose `countsWhen` is **not satisfied** by the attempt's mode/conditions (e.g., MCQ recognition on a `proof` target, or blank-page recall on an unlabeled `recognition` target, or phone-only on a written-proof target).

### Per-Observation Transition Rules
Given current state for `targetId` and observation `obs` on `obsDay = toStudyDay(attempt.submittedAt, tz, startHour)`:

- **Pacing flag (independent):** if `obs.failureMode === 'pacing'`, set `pacingFlag = true`; if independent & `correct` without `pacing`, clear `pacingFlag = false`.
- **No-op cases:** `obs.outcome === 'unclear'` OR `obs.help === 'unknown'` → log only, **no schedule change**.
- **Miss / partial / assisted:** `obs.outcome === 'missed' || obs.outcome === 'partial' || obs.help === 'assisted'`:
  - `intervalIndex = 0`
  - `dueDay = addStudyDays(obsDay, 1)` (next-day independent check)
  - `lastFailureMode = obs.failureMode`
  - Preserve prior independent history. Show “Needs recheck” until the next eligible independent pass; never label an unaided miss as help received.
- **Independent pass (`obs.outcome === 'correct' && obs.help === 'independent'`):**
  - If `dueDay === null` (first independent success):
    - `tier = 'first_independent'`
    - `intervalIndex = 0`
    - `dueDay = addStudyDays(obsDay, INTERVALS_DAYS[0])` (`+1` day)
  - Else if `diffStudyDays(obsDay, dueDay) >= 0` (fresh eligible task on or after due day):
    - `tier = 'delayed_independent'`
    - `intervalIndex = Math.min(intervalIndex + 1, INTERVALS_DAYS.length - 1)`
    - `dueDay = addStudyDays(obsDay, INTERVALS_DAYS[intervalIndex])`
  - Else (early practice or same-day repeat before `dueDay`):
    - Log only; **keep existing `dueDay` and `intervalIndex` unchanged** (prevents grinding 5 problems on Monday from jumping to a 30-day gap).

---

## 4. Required Unit Test Fixtures (`tests/unit/reviews.test.ts`)

1. **Standard progression (from `docs/learning.md`):**
   - Assisted Monday + repair Monday → due Tuesday (`intervalIndex = 0`).
   - Independent new problem Tuesday → next due Friday (`+3`, `intervalIndex = 1`).
   - Early repeat Thursday → still due Friday (no jump).
   - Missing Friday → `overdueDays` increases on Saturday/Sunday; `intervalIndex` does not mutate until tested.
2. **Dispute recomputation:**
   - Re-folding after a Monday/Tuesday observation is superseded (`effective = 0`) cleanly removes its effect on `dueDay` and `tier`.
3. **5 AM rollover & DST/month boundaries:**
   - Attempt at `2026-03-08 01:30 America/Los_Angeles` (DST spring-forward night, before 5 AM) maps to `2026-03-07`.
   - Attempt at `2026-03-08 05:05 America/Los_Angeles` maps to `2026-03-08`.
   - Month-end (`2026-01-30 + 3 days = 2026-02-02`) and leap-year checks.
4. **Target-type / `countsWhen` gating:**
   - Blank-page theorem recall pass updates the `theorem` recall target, **not** the sibling unlabeled application target.
   - `unclear` and `unknown` help produce zero schedule change.
5. **Untested targets:**
   - Target with zero observations has `tier: 'untested'`, `dueDay: null`, `overdueDays: 0` (never overdue).
