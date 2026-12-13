# What to work on

**Now: review the preview and fix visible problems first.** Next engineering slice: M3a, durable text workspace. The reviewer already examined M3; its five recovery decisions are incorporated. The rest is a menu of bounded tasks, not a checklist the owner must complete.

Suggested coding effort: **L** inexpensive for precise local edits, **M** normal implementation, **H** strong reasoning for tricky decisions and correctness review. These are estimates, not automatic model switches or settings for the in-app tutor. Give a cheaper model a specific subtask and its tests. Escalate with a concrete failing example rather than redoing the whole feature.

| Work package | State | Evidence / next action |
|---|---|---|
| [M0 foundation](workspace.md) | Running | Nix Node 24, locked npm project, build and isolated tests. Verify first run on clean machine when needed. |
| [M1 stream](workspace.md) | UI preview | Manta monochrome pass, model controls in Settings modal. Navigation, math, slider, in-tab blocks and parking. Sample content. Owner visual review ongoing. |
| [M2 tutor](workspace.md) | Wired | Pi subscription sign-in and router key path. Login initiation/cancel and mocked SSE tested; both live account completions unverified. |
| [M3 persistence](workspace.md) | Designed | Replace tab-only state with a saved workspace. Handoff covers first use, hints, atomic parking, stop races and heartbeat. |
| [M4 library](workspace.md) | Planned | Managed files, citations and first real tools. |
| [M5–6 handwriting](notebook.md) | Planned | Local image preview exists. Relay, model image inputs and overlays pending. |
| [M7 side work](notebook.md) | Preview only | Scratch inherits recent turns, minimizes, discards or imports. Snapshot isolation, saved selection and detours pending. |
| [M8–10 evidence](../learning.md) | Planned | Observations → one review policy → course coverage. |
| [M11–13 outcomes](../learning.md) | Planned | Daily choice → exams → progress. |

For a new piece of work, read the associated section, [decisions](../architecture.md), and any relevant [design](../design.md) or [tests](../testing.md). Update only affected rows after verification.
