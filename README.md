# Manta

Manta is a personal tutor for an applied mathematics degree. Its goal is to organize the semester so you can spend your study time learning to solve unfamiliar problems independently.

After help today, can you make that move on a different problem next week? Can you finish the full problem under exam conditions months later? Can you spot when to use the same idea in a new course next year?

See the [learning goals](STUDY-PLAN.md#learning-goals), [implementation status](docs/milestones/README.md) and [planned skill discovery and progression](docs/milestones/skills.md).

## Run locally

```sh
./scripts/study
```

Open [127.0.0.1:4317](http://127.0.0.1:4317). The launcher uses Node 24.12+ or enters the pinned Nix shell when Node is absent, installs the locked dependencies on first use, builds the UI, and serves it on loopback. Restart after editing; this is a built preview. `./scripts/study start` serves an existing build. If dependencies change, run `./scripts/study ci` first.

Today opens your active session. Personal chat is saved in `data/study.sqlite`. **Drafts autosave while you type** (the first nonempty edit starts a session). Reload restores the last saved draft; if another tab saves first, yours stays on screen with copy/reload options. Use New session, the sidebar, Park question and Finish to move between sessions. Hint preserves the draft without sending it to the tutor. Stop keeps the question; Retry makes a new request. Ctrl/Cmd+J opens temporary Scratch. Notebook previews stay local. The Courses drawer uploads course PDFs, text and images; the tutor can search those pages and cite them, and Settings can export or import all study data.

Open [the demo](http://127.0.0.1:4317/?demo) for sample lessons, the vector slider, switching, Finish and Park question. Demo history lives only in this tab. Provider settings are shared.

## Connect the tutor

- **ChatGPT**: Settings → Sign in with ChatGPT. Complete Pi's OpenAI Codex subscription login in the browser on the server machine; leave localhost port 1455 free. If login expires, retry. Access depends on plan/model availability.
- **OpenRouter**: Settings → Save key, or set `OPENROUTER_API_KEY` in `.env` (see `.env.example`). Select OpenRouter, a model and effort. Use one key source at a time. An environment key is removed by unsetting it and restarting.

Check the model before sending. Connected requests (including Hint and Scratch) send the relevant text to the selected provider and can consume quota. The local server keeps Pi credentials in `data/auth.sqlite` (private permissions, plain local storage); never share that file. Disconnect removes app-stored credentials. Provider configuration alone doesn't verify account access. Do not expose this single-user server to the network.

Completed personal tutor replies show output speed and reported or estimated cost, with token details on hover or keyboard focus. The composer shows the tracked block cost and last context usage. **Context** in the workspace header shows the latest model-call transcript for the active block in this tab, without image bytes or hidden provider reasoning. User-message icons appear on hover or keyboard focus. Editing happens in the message bubble; Resend adds a new turn and keeps the original. Retrying a regular Orchestrator reply also adds a new text-only turn.

## Development

```sh
./scripts/study run build     # strict TypeScript + Vite
./scripts/study test          # Vitest
./scripts/study run test:e2e  # Playwright, isolated server on 4398; build first
./scripts/study run test:visual  # opt-in: only when asked; writes screenshots/ (git-ignored)
```

For Playwright set `MANTA_BROWSER` to a Chromium-family executable, or use Brave in `~/.nix-profile/bin` or Playwright's installed Chromium. See [testing](docs/testing.md), [the roadmap](docs/milestones/README.md) and [agent handoff](AGENTS.md).
