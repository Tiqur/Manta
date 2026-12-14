# What to work on

**Next: M8c corrections and grading regression tests. M5 live device verification still pending.** M7 is implemented: Scratch freezes its permitted context at first use per block, memory-only image uploads (cleared on discard/close/reload), import-last-reply to draft, save-scratch-as-paused-block, conservative assistance-used flag (`blocks.assistanceUsed`, schema v7, shown in the session row), and a 5-minute ochre detour with checkpointed parent draft, reload-persistent timer, Got-it resume (no credit) and escalate-to-prerequisite-block. No detour nesting. M6 page workspace is implemented: `Notebook.tsx` viewer (zoom/pan, annotations on/off, receipt-version switch, dark-page tint), M6b `annotate` tool with validated `marks` artifacts persisted on the turn and drawn as overlays with an accessible mark list, M6c rectangle select → Explain/Check (draft prompt + page attached) / Scratch (prefilled). Remaining M6 limits: rectangle actions attach the full page rather than a cropped image; marks only exist on notebook-image turns. M5a–d are wired and verified against the stub worker: claim-guarded polling of the existing relay, receipt ledger (schema v5) with capture/delivery dedupe, stage-then-ACK, malformed quarantine, manual association, Settings status/disconnect, M5c auto-submit eligibility (fresh first `ask`, unambiguous active block, idle, server-side vision check, exam guard, edited-page queue capped at 6 same-notebook, single-turn image input, failure rollback to staged), and M5d simulations. Explicitly enabled via `MANTA_RELAY=1` + `MANTA_RELAY_URL`/`TOKEN`/`ROOM` (optional `MANTA_RELAY_MODEL`). Live device verification on the owner's Supernote remains.

For M8 aim for **43+ implementation / 57+ independent review**. See [coding model guidance](#coding-model-guidance) for all remaining milestones. These recommendations apply to development, not the in-app tutor.

| Work package | State | Evidence / next action |
|---|---|---|
| [M0 foundation](workspace.md) | Running | Nix Node 24, locked npm project, build and isolated tests. Verify first run on clean machine when needed. |
| [M1 stream](workspace.md) | UI preview | Manta monochrome pass, model controls in Settings modal. Navigation, math, slider, in-tab blocks and parking. Sample content. Owner visual review ongoing. |
| [M2 tutor](workspace.md) | Wired | Pi subscription sign-in and router key path. Login initiation/cancel and mocked SSE tested; both live account completions unverified. |
| [M3 persistence](workspace.md) | M3c wired | `tests/unit/study.test.ts`: heartbeat shared cursor, 15s cap, pause/resume/startup clearing (fake clock). `tests/e2e/personal.spec.ts`: autosave → reload → switch → park → finish → view, two-tab conflict, Scratch marker absent, demo leaves personal tables unchanged. |
| [M3d–f interactive math](interactive-math.md) | M3d wired | `tests/unit/chat.test.ts`: spec validation, persist-on-complete, replay without re-dispatch. `tests/e2e/personal.spec.ts`: rotate to 45° (`Av ∥ v`), Reset, values attach, Stop leaves no orphan. ~~M3e~~/~~M3f~~ skipped. |
| [M4 library](workspace.md) | M4 wired | `tests/unit/library.test.ts`: dedupe, PDF extraction, corrupt retry, solutions secrecy, range clamp, delete, export/import. `tests/unit/chat.test.ts`: artifacts persist with turn, context budget keeps problem + newest pairs. Browser: upload -> citation -> viewer. |
| [M5–6 handwriting](notebook.md) | M5a–d wired (stub verified) | `tests/unit/relay.test.ts` (7 tests) + `tests/unit/runtime.test.ts` (image content forwarding): owned-room conflict, dedupe/re-ACK, malformed quarantine, restart redelivery, associate, stop, M5c auto-submit eligibility + model selection + single-turn image input + draft preservation + failure rollback, M5d simulations (lost ACK + task switch, duplicate `captureId`, crash between submit and ACK, invalid crop, two tabs/contexts, context overflow + 6-page same-notebook cap, `attach` isolation, disconnect recovery). Live Supernote device verification pending. |
| [M7 side work](notebook.md) | Implemented | Frozen Scratch context, explicit import/save, assistance flag and timed detours (see above). |
| [M8–10 evidence](../learning.md) | M8b targeted assessment wired | `tests/unit/evidence.test.ts`: v7 upgrade, interrupted attempt, repair chronology and archive round trip. `tests/unit/chat.test.ts`: mocked scoped grading, forged source rejection, Stop, replay and stopped hint. Composer lists existing API-created targets. Live model grading unverified. Next: corrections → one review policy (5 AM study day) → per-course theorem/def coverage + FTS5 history recall. |
| [M11–13 outcomes](../learning.md) | Planned | Collaborative Today + right-hand task list + compact learner profile → exams → progress. |
| [M14 PWA](../learning.md#m14--installable-pwa-last-milestone) | Planned (last) | Web app manifest, icons, safe app-shell service worker, private HTTPS setup, iPad/Android install. |

## Coding model guidance

Use the owner's Artificial Analysis Intelligence Index snapshot as a rough guide. Scores refer to the specific model and effort combination. They are estimates of fit, not tested coding requirements. Give cheaper models bounded tasks and acceptance tests. Escalate concrete failures or risky decisions rather than repeating the entire implementation.

| Tier | Index | Work | Comparable examples |
|---|---:|---|---|
| L · Low | 25–34 | Local edits, fixtures, prescribed tests | GPT-6 Luna Max (28), DeepSeek V4.1 Flash Max (32) |
| M · Medium | 35–49 | Feature implementation and debugging | Muse Ember 1.1 Max (41), GPT-6.2 Sol Low (41), MiniMax M4 Max (47) |
| H · Strong | 50–59 | Architecture, concurrency, correctness review | GPT-6.2 Sol Medium (52) or High (55), GPT-6.3 Astra Medium (57) |
| X · Frontier | 60+ | Exceptional adversarial review or unresolved failures | GPT-6.3 Astra High (61) or Xhigh (62) |

Use these targets for whole milestones. Individual L/M/H labels in the linked specs apply to narrower subtasks. Review targets apply when review is needed; no milestone routinely needs X.

| Milestone | Implement | Design / review |
|---|---:|---:|
| M3c · Client recovery | 40+ | 52+ |
| M3d · Interactive tool infrastructure | 40+ | 55+ |
| ~~M3e~~ · Graphs (skipped) | 35+ | 45+ |
| ~~M3f~~ · Mathematical verification (skipped) | 40+ | 55+ |
| M4 · Library and retrieval | 40+ | 52+ |
| M5 · Relay | 43+ | 55+ |
| M6 · Notebook | 40+ | 52+ |
| M7 · Scratch and detours | 35+ | 47+ |
| M8 · Learning evidence | 43+ | 57+ |
| M9 · Scheduler | 35+ | 52+ |
| M10 · Coverage & history recall | 35+ | 47+ |
| M11 · Daily planning & task list | 40+ | 55+ |
| M12 · Exams | 43+ | 57+ |
| M13 · Progress | 35+ | 50+ |
| M14 · Installable PWA | 35+ | 47+ |

## Automatic context management · M4 and M8–11

Keep one continuous study stream with a **flat, bounded active prompt** regardless of how many semesters accumulate:

- **M4 (current):** budget context for the selected model, reserving room for its reply. Preserve the problem, permitted aids and current submission. Fit recent turns of the active block into the remaining space. Keep originals available for lookup. Exclude private Scratch, unsent drafts and materials forbidden by the study mode.
- **M8–11 (3-layer memory):**
  1. **Always-in-prompt (flat ~600–1,000 tokens):** compact user-editable global/course learner profile (~300 tokens max), active block problem/mode/checkpoint + relevant M8/M9 target status, and active Today task list slice (plus recent turns of the current block).
  2. **On-demand recall (0 tokens until needed):** SQLite FTS5 `search_history`, `read_block`, and `get_target_history` tools (M10d) retrieve exact prior exchanges and attempts across semesters—disabled for cold attempts, Scratch, demo and strict exams through extension.
  3. **Checkpoint-on-close only:** write a 2–3 line checkpoint summary when a block finishes or pauses, alongside structured M8 observations. Summaries never establish credit.
- **Acceptance:** after a long session and a switch to a smaller model, recover a requested proof technique from weeks ago with a link to the original. Verify the prompt fits and a fresh independent attempt receives no worked solution.

**Candidates for existing milestones:**

- **M2 · Usage and cost dashboard:** compare requests, tokens, latency and estimated cost by provider and model. Distinguish subscription usage from metered charges; show missing figures as unknown.
- **M3d · Structured tool validation:** validate tool arguments and results against versioned schemas on the server. Test malformed results and keep the tutor's readable explanation available.
- **M4 · Portable study data:** export study history and original files together. Verify restoration in a fresh installation, including citations. Exclude credentials and temporary Scratch content.

**Ideas only:** [sandboxed Python or JavaScript, custom UI and advanced visuals](interactive-math.md#deferred-ideas). These are outside the implementation queue.

For a new piece of work, read the associated section, [decisions](../architecture.md), and any relevant [design](../design.md) or [tests](../testing.md). Update only affected rows after verification.
