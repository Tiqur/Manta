# Decisions, ownership and limits

## Why this product exists

The learner can follow advanced explanations but may lose time choosing a first move, parsing a symbol, or completing proof obligations. These are hypotheses to test. Start with purpose and types, use small examples/nonexamples and one question at a time. Preserve time for breadth. Prefer a fresh delayed check to a congratulatory mastery label. Read `STUDY-PLAN.md` sections 3–4 for pedagogy and 10–11 for help policy.

## Current executable boundary

`src/client/main.tsx` owns the tab's sample blocks, composer and transient scratch. `lessons.ts` is synthetic, `Geometry.tsx` is a local visualization. `Settings.tsx` and `api.ts` use same-origin `/api/*` with `x-manta: 1`. `src/shared/chat.ts` bounds messages and provider IDs. Server `index.ts` owns Fastify routes, loopback login and SSE; `storage.ts` is **credentials only**. `runtime.ts` creates a Pi Agent per turn, with a bounded text history from the browser. The model sees text, not the plot, local image, timer, or a learner database. Never use that client transcript as authoritative evidence.

The stream reads `data: {"text":"..."}` chunks and one `{done:true}` or `{error:string}`. Stop closes the request and aborts Pi; incomplete text isn't a final grade. Server auth uses Pi provider factories, catalog and credential refresh. No model is guaranteed by name. Never silently switch providers, spend twice on retry, or expose credential values, private reasoning or raw upstream errors to tool activity. Show useful tool actions, citations and concise conclusions.

## Destination, in implementation order

1. One Fastify process, one local user. Use `node:sqlite` for `data/study.sqlite` and managed files for originals. Keep auth separate from study exports. Enable foreign keys, transactional versioned migrations and a restore test before migrations touch real records. Store instants in UTC and schedule by explicit local study date. One writer works here; don't add a queue service.
2. Treat the unified stream as **presentation**. A durable block has a goal, mode, checkpoint and budget. Its ordered messages and source references stay inspectable. Rebuild prompts from the relevant state: always preserve the problem, permitted aids and current draft/attempt before recent turns. Summaries are derived. Planning sees due targets and unfinished checkpoints, not every transcript. A detour sees its obstacle and return point. Don't put worked examples immediately ahead of cold tests.
3. Pi provides tool execution when tools are registered. Use role-specific context and an allowlist in the same runtime. File reading starts with `search_files(courseId,query)` and `read_pages(fileId,from,to)` over the managed library. Web search is opt-in, separate from assigned sources. Keep raw documents untrusted and return page references. No shell, arbitrary paths, or model-authored SQL. Only narrow application services commit mutations. Reject state changes from scratch and assistance in exams on the server.
4. Keep the sidebar, progress views, and dates derived from the same attempts. A full knowledge graph, custom forgetting model, vector search, additional agents or standalone test harness require a demonstrated gap first. See [learning](learning.md).

The two useful references from LearnHarness are `../learnharness/docs/learning-loop-proposal.md` (proposals, not requirements) and `../learnharness/src/agent/learner-interpreter.ts` (distinguishing intended from demonstrated skills). Avoid importing the fork or its auth/data files.
