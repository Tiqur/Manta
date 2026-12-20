# SK1–6 review of `47544af`

**Remediation:** All ten failures below have passing regressions. The original findings describe `47544af`. The shortest failing example was a page containing both verification and construction. The provider returned both, but Manta discarded construction because the titles matched. Separately, a definition question on the same past-paper page could supply exam evidence for construction.

## Reproduce

```sh
./scripts/study exec -- vitest run --root . tests/unit/skills.test.ts --reporter=verbose
./scripts/study run test:e2e -- --grep 'curriculum: 44'
```

The [review tests](../../tests/unit/skills.test.ts) now run in the normal suite. **10 failed, 3 passed** on the reviewed code. All 13 and two additional edge cases now pass, including a skipped interior page and identical section labels. The tests use disposable Fastify/SQLite instances, synthetic text split into pages, and scripted provider responses. The grading probes deliberately submit an overgenerous observation to test what Manta will accept. These are reproducible failure paths, not estimates of real model error rates.

## Changes under test

- **1–3:** Verify the Brief snapshot again after authentication. Require source-question and demand agreement for supported difficulty; conservative matching may leave valid paraphrases unknown. Keep Readiness objectives in guided lessons. Withhold assessment for legacy `Practice:` problem labels and for recall-only prompts linked to production skills. No historical grades or difficulty snapshots were rewritten.
- **4–5:** Compare the proposed kind, title, action and criterion, preserving mathematical case. For a conflicting title, display the original label and an editable suggestion rather than linking the old history. Automatic scope corrections require the action and its exact object in a single direct statement; ambiguous requests need clarification.
- **6–7:** Recover and revalidate links when offering and starting a guided continuation. Manual entry supports explicit section IDs; legacy labels must resolve uniquely or be new. Reject stale, excluded or ambiguous selections atomically.
- **8–10:** Subtract skipped pages from both previous and newly scanned spans. Omitted parents leave included children uncertain. Curriculum and Readiness share the same source freshness check.

## P1 — fix before building on the results

1. **SK2 · A newly restricted source can still be sent by the legacy Brief action.** `src/server/course-plan.ts:317–328,357–358` calls `compile(b, prompt)` without the final authorization callback used by `course-build.ts:444–447`. `index.ts:35–41` awaits authentication first. Pause there, change the book to solutions and resume: the simulated send received the exercise text once via `/plan/propose`, zero times via `/curriculum/analyze`. Rejecting a result after sending is too late. Recheck snapshot revision and eligible inputs at the last send boundary on both routes. Tests: `classification while authenticating plan` and `… curriculum`.

2. **SK3c · Recall can become exam evidence for construction.** `src/server/difficulty.ts:40–71` accepts any exact question on the target's page. For a problem family or proof, any question outside a short recognition regex qualifies as production. In a same-instructor paper Q1 asks for a definition; Q2 asks for a construction. Link Q1 to the construction target and grade independently: `schedule.readiness.current.level` becomes `exam`. Require evidence matching the skill's actual demand and question boundary; when uncertain, withhold supported depth. Preserve genuine same-instructor full-question credit. Test: `a past-paper recall question…`.

3. **SK6 · Readiness can create independent credit with no actual question.** `src/client/CourseReadiness.tsx:571–582` opens an assessed problem whose statement is `Practice: ${label}`. `src/server/evidence.ts:494–529` binds that label as `promptAsShown`. Submitting a response to “Practice: Construct a plane” produced `independent` and a next-day due date despite no specified intersection. Start a guided block for an objective or bind a fresh, fully specified task before assessment. Verify both single-skill and Practice weak actions. Test: `generic Readiness practice…`.

4. **SK1a/SK4c · Title equality silently deletes an exercise demand.** `src/server/course-build.ts:159–160,227–239` filters and preselects existing links by title alone. Two same-page problem families named “Subspaces” with distinct criteria yielded verification and proof only (2/3), then mapped. Keep distinct demands reviewable; flag conflicting titles for disambiguation rather than dropping one or transferring history. Reconcile the case-insensitive title rejection at `src/server/curriculum.ts:452–457` with math-sensitive comparison. Test: `distinct actions shared title`.

5. **SK6 · Quoting the full message still authorizes the wrong change.** `src/server/course-chat.ts:80–117,134–138` accepts `exclude` for “We won't skip Subspaces.”, “I want to skip the example in Subspaces.” and “My notes read 'skip Subspaces'.” Each staged an exclusion receipt. The probe stops at staging; successful normal completion commits the staged change. Require clear authorization of that action on the whole section, otherwise ask or propose. Adding another negation to the regex alone won't solve the example or quotation cases. Test: `negative course instruction`.

6. **SK3b · Cross-session resume bypasses exclusion.** `src/server/carryover.ts:4–12,25–29` checks session and card state but not the source's course link. `study-store.ts:546–548,582–596,638–642` disallows resupplying the links on resume and never inherits them. With a paused lesson under a finished parent, exclude its section. A direct offer is rejected but the continuation returns 200 and has no `card_links` row. Revalidate original links at offer and start, preserve scope for later continuations, and keep the continuation unassessed. Test: `scope change and carryover`.

7. **SK5 · Readiness manual entry bypasses a real section's scope.** `src/client/CourseReadiness.tsx:697–713` sends the typed label; `src/server/evidence.ts:652–656` saves it as the section key. `curriculum.ts:46–62` synthesizes another included “Subspaces” alongside the UUID-backed section. Excluding the real one leaves the new skill recommended. Use the stable selector for existing sections, resolve duplicate labels explicitly and retain a deliberate new-section path. Test: `manual section ID resolution`.

## P2 — coverage and hierarchy

8. **SK4b · Continue can be a dead end.** Map pages 1–7, rescan, skip a new p. 7 demand and accept. The section is partial but the previous 1–7 span survives `src/server/curriculum.ts:507–520`. `course-build.ts:94–100` then filters out every page and reports “No readable pages.” Reopen the skipped page in accepted coverage, splitting old spans as needed. Cancel must preserve the old map. Test: `continue after skipping…`.

9. **SK5 · Skipping a parent changes scope silently.** From a local heading proposal, mark the child included and omit its uncertain chapter. `src/server/course-build.ts:518–525` removes the parent ID and promotes the child to an included root. Require an explicit decision when effective scope would change, or keep unresolved children uncertain. Test: `omitting an uncertain chapter…`.

10. **SK4b/SK5 · Stale coverage looks complete in Readiness.** Change a mapped source's role from textbook to homework. `src/server/curriculum.ts:214–218` detects the changed stamp, whereas `course-readiness.ts:285–295` reports 1/1 mapped and no action. Derive counts and next steps from the same current-source check. Preserve skills and evidence. Test: `changed source is not counted as mapped`.

## Controls and remaining verification

- Build, 166 unit tests and all 58 pre-existing browser tests passed. The new SK1b browser case passed separately: distinct model/effort after reload for outline, focused mapping and legacy brief; reset to global model; 44 incomplete sections; manual form opens, single-line button and no drawer overflow at 1440 and 390 px. It intercepts paid request payloads.
- The three passing review cases cover post-auth cancellation on the focused route, a seven-page archive round trip with three distinct skills, and correct verification leaving both construction and proof untested. The latter checked the actual assessment tool description and recommended ID.
- Further checks before release: the complete semester and interrupted archive fixtures, 58-row regroup with locked corrections, live extraction quality against hand-labeled exercises, and the opt-in visual suite. No live provider, personal course material or screenshot review was used here.
