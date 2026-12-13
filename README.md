# AstraStudy

Personal math tutor, designed around one question: after help today, can I make that move on my own in a different problem next week?

## Run locally

```sh
./scripts/study
```

Open [127.0.0.1:4317](http://127.0.0.1:4317). The launcher uses Node 24.12+ or enters the pinned Nix shell when Node is absent, installs the locked dependencies on first use, builds the UI, and serves it on loopback. Restart after editing; this is a built preview. `./scripts/study start` serves an existing build. If dependencies change, run `./scripts/study ci` first.

Try the vector slider, Hint, Finish, a sidebar switch, or Park question. The notebook button previews a local image. Ctrl/Cmd+J opens Scratch; minimize to keep it, discard to drop it, or bring the discussion into the current block. **Exercises and study history are a preview.** Drafts, scratch turns, parked questions and chat are in tab memory until reload. The provider choice persists in this browser. Notebook images stay local. A sidebar label is sample data, not a grade.

## Connect the tutor

- **ChatGPT**: Settings → Sign in with ChatGPT. Complete Pi's OpenAI Codex subscription login in the browser on the server machine; leave localhost port 1455 free. If login expires, retry. Access depends on plan/model availability.
- **OpenRouter**: Settings → Save key, or set `OPENROUTER_API_KEY` in `.env` (see `.env.example`). Select OpenRouter, a model and effort. Use one key source at a time. An environment key is removed by unsetting it and restarting.

Check the model before sending. Connected requests (including Hint and Scratch) send the relevant text to the selected provider and can consume quota. The local server keeps Pi credentials in `data/auth.sqlite` (private permissions, plain local storage); never share that file. Disconnect removes app-stored credentials. Provider configuration alone doesn't verify account access. Do not expose this single-user server to the network.

## Development

```sh
./scripts/study run build     # strict TypeScript + Vite
./scripts/study test          # Vitest
./scripts/study run test:e2e  # Playwright, isolated server on 4398; build first
```

For Playwright set `ASTRA_BROWSER` to a Chromium-family executable, or use Brave in `~/.nix-profile/bin` or Playwright's installed Chromium. See [testing](docs/testing.md), [the roadmap](docs/milestones/README.md) and [agent handoff](AGENTS.md). No Google plugin required.
