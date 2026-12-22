# Working on Manta

Personal app for one applied math student. Success = solving new problems independently after a delay. Keep one study stream, quick help and very little administration. Deliver a working vertical slice before adding infrastructure. The owner wants a running URL early, concrete proof, small commits and no repeated questions about settled decisions.

## Start here

1. Read [README](README.md), `git status -sb`, the [milestone index](docs/milestones/README.md), and [session orchestration & handoff](docs/milestones/session-orchestration.md). Follow the requested task; the index is a route, not permission to build every milestone. Read only the relevant work package and linked contracts.
2. Current user direction takes precedence. For planned behavior use the active milestone and [decisions](docs/architecture.md). For what actually runs check code and tests. `STUDY-PLAN.md` contains the educational rationale. The [Axiom prototype](docs/references/axiom-layout.html) is a layout reference only. Use [Manta's neutral theme](docs/design.md), inspired by LearnHarness. The [original tutor architecture](docs/references/historical-tutor-architecture.md) is historical. Don't copy its scoring, keyword routing, or five-file state model.
3. Use `./scripts/study` (loopback port 4317); commands and isolated tests in [testing](docs/testing.md). **Always keep the live preview on `http://127.0.0.1:4317` unless the owner explicitly names another port for that task. Restart/reuse that server rather than starting previews on ad-hoc ports; only Playwright's isolated `4398` test server is exempt.** Browser code in `src/client`, Fastify and Pi in `src/server`, wire types in `src/shared`. Keep secrets server-side. Never read real auth stores for tests, claim the user's relay room, send paid prompts, modify the neighboring repos, or push commits unless specifically requested.
4. Visual screenshot review exists and is opt-in: `./scripts/study run test:visual` builds, captures desktop and mobile PNGs into git-ignored `screenshots/` with a gallery at `screenshots/index.html`, and covers all main surfaces and themes. Run it only when the owner explicitly asks for the visual test; otherwise skip it. Report defects from review, don't fix unrelated ones.

## Work normally; get fresh eyes for risky decisions

- Own the task. For routine changes, implement and test directly. Never ask the owner to select agent roles.
- Use the main agent's own model/subagent for delegated work, including visual screenshot review. Do not pin a cheaper model (such as Qwen Flash) for subagents unless the owner explicitly names another model for that task.
- Only for a new design that risks losing work, sending private data, double billing or corrupting grades: write the decision in the milestone, then ask one fresh read-only subagent: “Read this section and its referenced code. What concrete case breaks it? Give the failure and a test.” Skip if already reviewed or unavailable. Handle findings yourself. No extra reports or approval rounds.
- Check acceptance cases, update milestone status when it changes, commit task files locally and report real vs simulated results. Preserve user edits.

## Invariants

- Manta carries the semester's organization: the learner should be able to show up and study. Preserve the searchable record; rebuild bounded context for each role. Keep unresolved issues linked to original work rather than summarizing summaries indefinitely.
- Plan from the [living curriculum](docs/milestones/course-intelligence.md). Uploads are evidence for scope; the learner can correct it in chat or on the course page throughout the semester. Map the outline early, detail skills near use, keep gaps visible. Lecture pace, study activity and demonstrated readiness are different. The course page explains the plan; never require dashboard upkeep to study.
- Effective evidence outranks prose. Learner statements, tutor hypotheses and demonstrated performance are distinct. Retention, difficulty and exam readiness answer different questions; derive them from one evidence policy. See the [active roadmap](docs/milestones/README.md) for scope and review gates.
- Finish saves; it never grants mastery. Help matters at the step it supplied. Missing work is unknown. A graph edge alone grants no credit. Only one review algorithm.
- No scratch transcript in durable history unless explicitly saved. A strict exam has no tutoring escape through another surface. Don't send notebook images from a preview action.
- Keep originals and revisions. Save work before model processing; retries must not multiply credit or cost. No background agent for a problem plain code can solve.
