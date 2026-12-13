# What to work on

**Next: M3c, client recovery and acceptance.** Today loads active turns and saves drafts at submission. Add first-edit creation, autosave, switching, parking, conflict recovery and elapsed time. The reviewer already examined M3; its five recovery decisions are incorporated.

Suggested coding effort: **L** inexpensive for precise local edits, **M** normal implementation, **H** strong reasoning for tricky decisions and correctness review. These are estimates, not automatic model switches or settings for the in-app tutor. Give a cheaper model a specific subtask and its tests. Escalate with a concrete failing example rather than redoing the whole feature.

| Work package | State | Evidence / next action |
|---|---|---|
| [M0 foundation](workspace.md) | Running | Nix Node 24, locked npm project, build and isolated tests. Verify first run on clean machine when needed. |
| [M1 stream](workspace.md) | UI preview | Manta monochrome pass, model controls in Settings modal. Navigation, math, slider, in-tab blocks and parking. Sample content. Owner visual review ongoing. |
| [M2 tutor](workspace.md) | Wired | Pi subscription sign-in and router key path. Login initiation/cancel and mocked SSE tested; both live account completions unverified. |
| [M3 persistence](workspace.md) | M3b wired | `tests/unit/chat.test.ts`: replay, terminal races, disconnect and reopened pending row. `tests/e2e/personal.spec.ts`: Stop → reload → Retry → Hint with offline tutor. Full crash acceptance in M3c. |
| [M3d–f interactive math](interactive-math.md) | Planned after M3c | Tutor-generated graphs, editable math and deterministic checks. |
| [M4 library](workspace.md) | Planned | Managed files, citations and course retrieval tools. |
| [M5–6 handwriting](notebook.md) | Planned | Local image preview exists. Relay, model image inputs and overlays pending. |
| [M7 side work](notebook.md) | Preview only | Scratch inherits recent turns, minimizes, discards or imports. Snapshot isolation, saved selection and detours pending. |
| [M8–10 evidence](../learning.md) | Planned | Observations → one review policy → course coverage. |
| [M11–13 outcomes](../learning.md) | Planned | Daily choice → exams → progress. |

**Candidates for existing milestones:**

- **M2 · Usage and cost dashboard:** compare requests, tokens, latency and estimated cost by provider and model. Distinguish subscription usage from metered charges; show missing figures as unknown.
- **M3d · Structured tool validation:** validate tool arguments and results against versioned schemas on the server. Test malformed results and keep the tutor's readable explanation available.
- **M4 · Portable study data:** export study history and original files together. Verify restoration in a fresh installation, including citations. Exclude credentials and temporary Scratch content.

**Ideas only:** [sandboxed Python or JavaScript, custom UI and advanced visuals](interactive-math.md#deferred-ideas). These are outside the implementation queue.

For a new piece of work, read the associated section, [decisions](../architecture.md), and any relevant [design](../design.md) or [tests](../testing.md). Update only affected rows after verification.
