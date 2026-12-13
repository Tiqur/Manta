# What to work on

**Next: M5, Supernote relay receiver.** M4 is wired: library uploads, FTS5 search, PDF/text/image viewer, verified `search_files`/`read_pages` with persisted citation artifacts, per-model context budgeting, and Settings export/import (offline-tested; live model tool-calling unverified). ~~M3e~~/~~M3f~~ remain skipped. Earlier: the tutor's `visualize` tool emits a versioned eigen spec, validated server-side, streamed live and persisted only with the completed turn. Dragging/Reset/Ask-about-values cost no model calls; Stop discards the visual. Live tool-calling depends on the selected model's support and is unverified; offline fixtures cover the full path.

For M3c aim for **40+ implementation / 52+ independent review**. See [coding model guidance](#coding-model-guidance) for all remaining milestones. These recommendations apply to development, not the in-app tutor.

| Work package | State | Evidence / next action |
|---|---|---|
| [M0 foundation](workspace.md) | Running | Nix Node 24, locked npm project, build and isolated tests. Verify first run on clean machine when needed. |
| [M1 stream](workspace.md) | UI preview | Manta monochrome pass, model controls in Settings modal. Navigation, math, slider, in-tab blocks and parking. Sample content. Owner visual review ongoing. |
| [M2 tutor](workspace.md) | Wired | Pi subscription sign-in and router key path. Login initiation/cancel and mocked SSE tested; both live account completions unverified. |
| [M3 persistence](workspace.md) | M3c wired | `tests/unit/study.test.ts`: heartbeat shared cursor, 15s cap, pause/resume/startup clearing (fake clock). `tests/e2e/personal.spec.ts`: autosave → reload → switch → park → finish → view, two-tab conflict, Scratch marker absent, demo leaves personal tables unchanged. |
| [M3d–f interactive math](interactive-math.md) | M3d wired | `tests/unit/chat.test.ts`: spec validation, persist-on-complete, replay without re-dispatch. `tests/e2e/personal.spec.ts`: rotate to 45° (`Av ∥ v`), Reset, values attach, Stop leaves no orphan. ~~M3e~~/~~M3f~~ skipped. |
| [M4 library](workspace.md) | M4 wired | `tests/unit/library.test.ts`: dedupe, PDF extraction, corrupt retry, solutions secrecy, range clamp, delete, export/import. `tests/unit/chat.test.ts`: artifacts persist with turn, context budget keeps problem + newest pairs. Browser: upload -> citation -> viewer. |
| [M5–6 handwriting](notebook.md) | Planned | Local image preview exists. Relay, model image inputs and overlays pending. |
| [M7 side work](notebook.md) | Preview only | Scratch inherits recent turns, minimizes, discards or imports. Snapshot isolation, saved selection and detours pending. |
| [M8–10 evidence](../learning.md) | Planned | Observations → one review policy → course coverage. |
| [M11–13 outcomes](../learning.md) | Planned | Daily choice → exams → progress. |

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
| M10 · Coverage | 35+ | 47+ |
| M11 · Daily planning | 40+ | 55+ |
| M12 · Exams | 43+ | 57+ |
| M13 · Progress | 35+ | 50+ |

## Automatic context management · M4 and M8–11

Keep one continuous study stream. Today the server includes the active problem, up to seven completed pairs and the current submission. Replace the fixed window progressively:

- **M4:** budget context for the selected model, reserving room for its reply. Preserve the problem, permitted aids and current submission. Fit recent turns, source-linked summaries and relevant earlier discussions into the remaining space. Keep originals available for lookup. Exclude private Scratch, unsent drafts and materials forbidden by the study mode.
- **M8–11:** use recorded attempts, due checks and unfinished checkpoints to select relevant history for tutoring and planning. Summaries never establish credit.
- **Acceptance:** after a long session and a switch to a smaller model, recover a requested proof technique from weeks ago with a link to the original. Verify the prompt fits and a fresh independent attempt receives no worked solution.

**Candidates for existing milestones:**

- **M2 · Usage and cost dashboard:** compare requests, tokens, latency and estimated cost by provider and model. Distinguish subscription usage from metered charges; show missing figures as unknown.
- **M3d · Structured tool validation:** validate tool arguments and results against versioned schemas on the server. Test malformed results and keep the tutor's readable explanation available.
- **M4 · Portable study data:** export study history and original files together. Verify restoration in a fresh installation, including citations. Exclude credentials and temporary Scratch content.

**Ideas only:** [sandboxed Python or JavaScript, custom UI and advanced visuals](interactive-math.md#deferred-ideas). These are outside the implementation queue.

For a new piece of work, read the associated section, [decisions](../architecture.md), and any relevant [design](../design.md) or [tests](../testing.md). Update only affected rows after verification.
