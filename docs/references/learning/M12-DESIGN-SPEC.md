# M12 Design Spec · Realistic Exams

> **Draft proposal (untested in Node 18 sandbox, written before M8–M11 land).** Verify against live block/turn/relay routes before implementing.

---

## 1. Server-Side State Machine

```text
draft ──(start)──▶ sitting ──(cutoff or submit)──▶ frozen ──(optional)──▶ extension ──(end)──▶ review
                                                       └──────────(skip extension)──────────▶ review
```

- **State lives in SQLite, never only in the browser.** Reloading a tab or opening a second tab reads `endsAt` from the server; cutoff is enforced server-side against `clock()`.

```sql
CREATE TABLE IF NOT EXISTS exams (
  id TEXT PRIMARY KEY,
  courseId TEXT REFERENCES courses(id),
  title TEXT NOT NULL,
  durationSec INTEGER NOT NULL,
  permittedRefs TEXT NOT NULL, -- JSON description of allowed aids
  state TEXT NOT NULL CHECK(state IN ('draft','sitting','frozen','extension','review')),
  startedAt INTEGER,
  endsAt INTEGER,              -- server UTC ms deadline
  frozenAt INTEGER,
  extensionEndsAt INTEGER,
  createdAt INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS exam_items (
  id TEXT PRIMARY KEY,
  examId TEXT NOT NULL REFERENCES exams(id),
  ordinal INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  points REAL NOT NULL,
  targetIds TEXT NOT NULL,     -- JSON array
  priorExposure TEXT NOT NULL CHECK(priorExposure IN ('unseen','seen','variant')),
  timedAnswer TEXT,            -- frozen at cutoff; NEVER overwritten by extension/review
  timedReceiptIds TEXT,        -- JSON array of Supernote receipts captured before cutoff
  extensionAnswer TEXT,        -- separate second-pass work
  extensionReceiptIds TEXT,
  timedScore REAL,
  extensionRecovered REAL,
  firstLostStep TEXT
) STRICT;
```

---

## 2. Hard Server-Side Lockouts (During `sitting`, `frozen`, `extension`)

Enforce on the server (never trust UI hiding alone):
- Reject `/api/demo`, `/api/chat` (tutor help/hints), `/api/scratch`, `/api/courses/:id/map` (M10b theorem/def list), and any `search_files` (solutions or disallowed refs) / `search_history` / `read_block` calls with `403` while an exam is active (`state IN ('sitting','frozen','extension')`).
- Supernote relay (`src/server/relay.ts`): `ask` auto-submit is already exam-guarded; during `sitting`, `page` captures attach to `timedReceiptIds` only if `receivedAt < endsAt`. Any page arriving at or after `endsAt` (with a small explicit grace/flag) is marked `late_unverified` rather than silently credited to the timed score.

---

## 3. Cutoff Race & Two Distinct Scores

- **Cutoff race:** If a submit/autosave arrives with `clock() >= endsAt` while `state === 'sitting'`, the server transitions `state` to `'frozen'` first and rejects mutations to `timedAnswer` (routing any late draft to a separate unverified field so timed work is never overwritten).
- **Two scores preserved:** `timedScore` (strictly before cutoff) vs. `extensionRecovered` (unaided second pass before seeing feedback). Never merge them into one number.
- **Feed forward:** Completing `review` commits M8 `Observation`s (tagged with exam provenance and `failureMode`), updates M9 `reviews.ts`, and offers to push the top lost targets to tomorrow's M11 right-hand task list.

---

## 4. Required Acceptance Tests

1. Direct API calls to `/api/chat`, `/api/scratch`, `/api/courses/:id/map`, and `search_history` return `403` during `sitting`.
2. Reloading browser or opening a second tab preserves remaining time from server `endsAt`.
3. Submitting after `endsAt` freezes the exam and cannot overwrite `timedAnswer`.
4. Late Supernote page upload after cutoff is flagged unverified, never merged into timed work.
5. Extension work updates `extensionAnswer` / `extensionRecovered` without mutating `timedAnswer` / `timedScore`.
