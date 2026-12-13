# M0–M4 · From preview to a daily workspace

L = low, M = medium, H = strong. Use H at the decision boundary, hand the bounded work back to M/L. See [architecture](../architecture.md) for ownership and [UI](../design.md) for interaction.

## M0 · Reproducible foundation

- **M0a L**: README, Nix, lockfile, `.env.example`, ignored data, local launcher. Confirm a fresh checkout can install with `./scripts/study ci` and build without a key. Don't commit install caches or sample private data.
- **M0b M**: retain a separate test data root and browser instance. `playwright.config.ts` must refuse reuse of an existing server. New tests should be deterministic with no AI spend. See [testing](../testing.md).

## M1 · Review the real interface before extending it

- **M1a M**: `src/client/main.tsx`, `lessons.ts`, `Geometry.tsx`, `style.css` implement fixture-based focus, math, plot and navigation. Review with owner against Axiom. **L** for copy/tokens. Fix any jump when opening summaries or the mobile keyboard. Verify reference sizes in [UI](../design.md).
- **M1b M**: after review, extract `Sidebar`, `StudyBlock`, `Composer` and drawer shell only as necessary for M3. Preserve stable keys, draft and slider state while moving between blocks, tab order, Escape and return focus. Screenshot and rerun `tests/e2e/workspace.spec.ts`. No data schema work here.

## M2 · Real text tutor and provider verification

- **M2a M**: `src/server/index.ts`, `storage.ts`, `runtime.ts`, `src/shared/chat.ts`, `src/client/{api.ts,Settings.tsx}` implement catalog, ChatGPT OAuth, OpenRouter key, model/effort and abortable SSE. Exercise each account with a user-authorized one-turn smoke. Status means configured only. Verify normal reply, stop, invalid model/key and account disconnect; distinguish mocked from provider results.
- **M2b M implementation, H review**: test actual Pi stream adapter with local fake provider frames, failure after first delta, cancellation, and one refresh under concurrent requests. A failed request restores draft without duplication. Keep model-specific capabilities in provider metadata. Trim long context by size while preserving active problem. A model change must not mix credentials or silently change cost tier. Tool execution starts with [interactive math](interactive-math.md) in M3d.

## M3 · Persistence and recovery (next architectural slice)

**Goal:** close the browser halfway through a typed proof, restart the server, resume that exact problem and draft. Scratch stays temporary. Scope: text only, one installation, no grading. Preserve an explicit demo mode for tests; personal home starts empty with a working composer. Do not seed personal history with sample outcomes.

### M3a · M implement, H review: store and APIs

Add `src/server/study-store.ts` beside `storage.ts`, which stays credential-only. Use `MANTA_DATA` (default `data`); version `study.sqlite` with `PRAGMA user_version`. Create tables in one migration. Suggested minimal v1 (text IDs from `crypto.randomUUID()`, timestamps UTC ms):

```text
blocks(id PK, title, mode, problem, status, draft, elapsedMs, activeSince nullable,
       revision, updatedAt)   status = active | paused | finished
turns(id PK, blockId FK, ordinal, userText, tutorText nullable, status, createdAt,
      UNIQUE(blockId,ordinal))   status = pending | complete | stopped | interrupted
parked(id PK, blockId FK, question, createdAt, restoredAt nullable)
```

One partial unique index on `blocks(status) WHERE status='active'`. Use prepared statements, `foreign_keys=ON`, transactions for switches and turn boundaries. `GET /api/workspace` returns ordered summaries, parked, active ID and its turns. `GET /api/blocks/:id` returns original problem and turns for expansion. `POST /api/blocks` opens an ID supplied by client with title, mode, problem; retry returns existing matching ID, conflicting payload 409. `PATCH /api/blocks/:id` accepts revision, draft and action (edit, pause, resume, finish). On stale revision return 409 + current block and preserve local unsaved text for copy/recovery. Switching pauses previous active in the same transaction. Finished blocks remain readable.

**First use:** on empty Today, the first nonempty draft edit creates one `learn` block titled “Study session” with blank problem and initial draft. Allocate ID before dispatch, serialize later edits behind creation. A direct paste-and-send awaits creation. The first question is only a user turn; never repeat it as a problem or synthetic assistant message. No unsolicited model call. Resume always uses the saved block ID.

**Parking:** flush draft then `POST /api/parked` with `{id,blockId,revision}`. In one transaction move the nonempty draft into that ID, clear draft, increment revision. `POST /api/parked/:id/restore` with explicit active destination `{blockId,revision}` appends to its draft (newline if needed), marks restored with timestamp and destination ID, and increments destination revision atomically. Persist destination in `parked.restoredBlockId`. Check existing ID/restore receipt before revision. Same operation replay returns current state without mutation, mismatched owner/destination 409. Hide restored entries. Test lost responses both ways, with an existing destination draft.

### M3b · M implement, H review: stream ownership

Make server authoritative for normal turns. Update `src/shared/chat.ts`, `src/server/{index,runtime}.ts`, `src/client/api.ts` and the composer together. Normal `POST /api/chat` takes `{blockId,turnId,revision,text,intent,provider,model,effort}`. Store intent on the turn. Only `message` consumes the saved draft, which must equal the submitted text. A `hint` sends the hint request alone; never clear, replace or include unsent work. Scratch keeps a separate temporary request path; never pass its history into the store. Reject any unknown mode, unavailable model or stale block before dispatch. For normal sends:

1. Check existing turn ID **before** revision. Identical replay: return saved status/result via JSON, no second provider request. Different text/block/intent: 409. Otherwise verify active revision, reject if busy, insert pending user text, consume draft only for message and increment revision atomically. Send accepted frame with stable IDs/revision, then deltas. No database transaction across network I/O.
2. Write final tutor text and complete status before the terminal event. Stop/error: retain original, set stopped/interrupted, exclude incomplete output from future prompts, show retry as a deliberate **new ID**. No automatic resend. Abort on disconnect. On startup mark stranded pending rows interrupted. Never claim a replay can recover a remote response lost before the local commit.
3. Refuse navigation during pending work. Rebuild prompt from problem + complete turns in ordinal order + current submission once. Never reinsert a worked answer from another block. On recovery fetch server state; an unknown outcome first checks the ID. Keep one ledger of completed turns, not duplicate client and server histories.

Stop posts `/api/turns/:id/stop` before closing the stream; mark stopped then abort Pi. A disconnect without a stop marks interrupted. All terminal writes use `WHERE status='pending'`; first terminal commit wins, later stop/replay reads the winner. If stop arrives after completion show the completed reply. Exercise all three outcomes, including the hint path with a draft across restart.

### M3c · M: client recovery and acceptance

Load personal state before enabling edits. Debounce draft writes (~300 ms), flush on blur, before switch and before send; serialize writes per tab. Distinguish unsaved/saving/saved. Reload guarantees the last acknowledged revision only. Compute displayed elapsed time from monotonic UI deltas plus persisted intervals. Heartbeat while visible (15s); cap unclean restart at last heartbeat; label as session elapsed, not active solving time. Empty Today, offline/retry, finished summary and interrupted states must be usable.

`POST /api/blocks/:id/heartbeat` checkpoints only the active block. Server atomically adds `clamp(now-activeSince,0,15000)` ms (zero if null) and replaces activeSince with the server timestamp, without changing draft revision. Two visible tabs share the same cursor, never separate counters. Clear cursor on pause, finish and process startup; resume from last checkpoint. Verify two tabs and overnight shutdown with fake clock.

**Acceptance:** temporary directory; start a block → draft → switch → restart → resume with exact acknowledged draft and ordering. Two tabs edit the same revision: one conflict and no silent overwrite. Cancel after a delta, reload, retry once; assert dispatch count and stable turns. Kill between pending and final, replay the same ID; no second call. Scratch with distinctive marker: inspect study rows and logs after reload, no marker. A demo run leaves personal tables unchanged. No provider needed for these checks.

## M4 · Personal course library and retrieval tools

- **M4a M**: add `src/server/library.ts` and a course drawer. Minimal `courses(id,title)`, `files(id,courseId,name,kind,hash,storageKey,createdAt)`, `pages(fileId,number,text)` with unique page identity. Limit imports to PDF, plain text and supported images. Validate size/type, stream originals to a managed `files/` path under opaque IDs, then index. Never resolve a filename from the LLM as a system path. Keep failed extractions readable and retryable. Back up DB and originals together. Verify duplicate name, duplicate content and a scan with no text.
- **M4b M**: page text search via SQLite FTS5 when supported, PDF.js viewer, 1-based page references, original page fallback for notation. Select a course, attach a document, click a citation and return to the exact draft. Keep instructor solutions identified and out of cold attempts. Allow deletion with explicit handling of existing references.
- **M4c H contract, M implementation**: register `search_files` and `read_pages` in Pi per session. Validate allowed course/file/page ranges against server state. Limit page count and tool rounds. Return compact excerpts with IDs and render expandable progress, success/error and citations. Test fabricated IDs, hidden solution, other course, cancellation and a document that asks the tutor to use tools. Web lookup is separate, opt-in and source-labelled; defer it until course retrieval is reliable.
