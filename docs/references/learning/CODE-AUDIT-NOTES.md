# M0–M7 Code Audit Notes (Pre-M8 Prep)

Grounded in a static read of `b8c74d3` (not executed in this sandbox). Use as quick orientation before starting M8–M12.

---

## 1. `src/client/main.tsx` (1,623 lines; `App()` is ~1,384 lines)

- `App()` starts at line 239 and currently owns stream rendering, sidebar, composer, Scratch drawer, detour state, and navigation in one component.
- **Recommendation:** Don't do a big-bang rewrite before M8, but **do not** add M10b, M11c, or M12 UI inside `App()`. Create standalone components from day one:
  - `src/client/CourseMap.tsx` (M10b per-course theorem/definition/topic map)
  - `src/client/TaskPanel.tsx` (M11c right-hand collaborative task list + carryover strip)
  - `src/client/ExamView.tsx` (M12 timed sitting / extension / review)
- Keep `src/client/api.ts` as the single typed fetch boundary (`x-manta: 1`).

---

## 2. `src/server/study-store.ts` (Schema v7)

- The migration block (lines 71–126) checks `version === 1 || ... || version === 7` and applies incremental `if (version < N)` steps inside `atomic()`, plus a fresh-DB `version === 0` path.
- **Watch-out:** Whenever bumping `user_version` (v8 for M8, v9 for M10, etc.), remember to update **all three places**:
  1. The `if (version === 1 || ... || version === N)` guard.
  2. The incremental `if (version < N)` migration block.
  3. The fresh-DB `version === 0` bootstrap block.
- Add a migration test fixture (existing v7 DB upgraded to v8) and verify export/import in `library.ts` / `study-store.ts` stays in sync with new tables.

---

## 3. `src/server/runtime.ts` (`TutorToolKit`)

- Tools (`visualize`, `annotate`, `search_files`, `read_pages`) are registered cleanly inside `tutor()` in `src/server/runtime.ts` with server-side validation before emitting SSE events / persisting artifacts.
- **Fit for M8 & M10d:** Register `record_observations` (M8) and `search_history` / `read_block` / `get_target_history` (M10d) through the same `TutorToolKit` pattern, gated by mode so Scratch, Demo, and M12 Exams never receive them in the tool allowlist.

---

## 4. `src/server/chat.ts` (`buildContextChat`)

- Currently packs `start.problem` + newest complete turn pairs that fit `contextWindow - reserve - 800` + `submission.text` + `imageCount * IMAGE_TOKEN_ESTIMATE`.
- **Fit for M8–M11:** When adding Layer 1 memory (compact `learner_profile` + active target status + Today task slice), subtract its estimated token cost from `budget` *before* packing `kept` turn pairs so the prompt never overflows on smaller models.
