# M5–M7 · Notebook and side work

Prerequisites: M3 ID ownership and M4 original-file storage. Use the [design](../design.md). Tier labels are for implementation, independent review where stated.

## M5 · Receive directly from the existing Manta relay

Keep `../supernote-gpt-relay-suite/` separate. Read its `AGENTS.md`, `README.md`, `cloudflare-relay/src/index.ts`, `supernote-plugin/src/capture.ts`, and the receipt/crop routines in `userscript/supernote-gpt-relay.user.js`. `tests/relay-recovery.test.cjs` illustrates lease recovery. The worker is an ephemeral buffer. HTTP 202 means accepted at relay, not attached or graded. No ChatGPT DOM automation is needed.

- **M5a M:** write synthetic fixtures for `ask` (lasso), `attach` (single staged page), `page` (edited context). Fields include `deliveryId`, `attempt`, `queuedMs`, `captureId` when present, `noteName`, `pageKey`, `pageNum`, `pagePngBase64`, optional `bbox` and `prompt`. Copy coordinate interpretation from actual crop code; don't assume annotation and lasso units match. Quarantine malformed images. Always preserve the immutable full page. `page` has no required `captureId`.
- **M5b H design/review, M implementation:** one backend receiver in `src/server/relay.ts`, explicitly enabled. Server owns the token. Match authenticated `/claim`, `/listen?…&ack=1`, `/ack`, `/release` request parameters to worker. Never steal an existing userscript's room on startup. On ownership conflict show a clear disconnect/switch action. Test via stub before live pairing.

```text
receive → validate → stage bytes under opaque immutable file ID
        → commit receipt(room, deliveryId UNIQUE within room, captureId,
                         fileId, targetBlock, targetProblem, state)
        → ACK → dispatch only if eligible, once per capture
```

On repeated delivery re-ACK the saved receipt. Check `captureId` too for duplicate ask with new delivery ID. Queue state survives restart. ACK loss must not generate another model charge. If a provider call may already have started, wait for explicit recovery. Failed local save means no ACK. Reconcile orphaned staged files. Expose Received, Staged, Submitted, Failed distinctly.

- **M5c M:** auto-submit only a fresh first `ask` with one unambiguous continuously active matching problem and available vision model. If the task changed while waiting, stale (>15s), retried, busy, exam, ambiguous or dry run: stage for manual association. `attach` never submits or consumes the edited-page queue. `page` replaces queued context for that notebook/page only. Limit other edited pages to six for the matching ask; never cross notebooks. Don't silently send a draft, parked content or scratch context. Skip tutoring entirely during an exam.
- **M5d M:** simulate lost ACK + task switch, duplicate send, invalid crop, two tabs, context overflow and disconnect. Verify one preserved original, correct problem ownership, at most one dispatch, zero for `attach`. Real verification later: user-designated test room and scratch notebook, one fresh lasso and one Attach Page. Report plugin, worker, app and model outcomes separately.

### Two-way decision

For now “I'm done” finishes the block. Offer **Check my page** to bind the next explicit Manta send to that problem. If a matching page is already staged, use it directly on that action. Prefer this to silent remote capture: a tutor tool cannot wake a suspended plugin or know which note is open. Today's reply paths are for capture-correlated marks, not arbitrary remote requests. Previous writing-triggered saves interrupted pen input.

**Optional later H feasibility spike** only if the extra tap is a real problem: opt-in, short-lived, single-use request with problem ID, notebook/page expectation, request ID and expiry. Requires worker and plugin support, a reachable foreground listener, a visible cancel action and verified nonblocking export on a scratch note. Expire on mismatch, resume after sleep or task change. No continuous screenshots. Native mark writeback is separately gated by SDK coordinates, refresh and preserving original ink.

## M6 · Page workspace

- **M6a M:** `src/client/Notebook.tsx` shows immutable pages, focus crop, zoom/pan, original/feedback toggle and version switch. Associate new images with a revision of the attempt, never overwrite. Keep an attachment preview separate from Submit.
- **M6b H contract, M implementation:** model returns `marks: {pageId,kind:'correction'|'hint'|'key',box:[left,top,right,bottom],text}[]` alongside feedback. Accept only matching page revision, finite fractions with `0≤left<right≤1` and likewise vertical. Coordinates refer to full image, top left. Overlay on drawn image bounds excluding letterbox (`x=offsetX+left*drawnWidth`). Apply same zoom transform as ink. Reject invalid marks independently, retain prose. Ask about ambiguous ink. Reveal one blocking issue in practice. Click mark ↔ highlight feedback. Verify after resize, zoom, revision change and late old response.
- **M6c M:** select a rectangle → Explain / Check / Scratch. Carry original page ID + box, not pasted coordinates. Compare initial work with corrections; preserve assistance attribution. Test narrow viewport, accessible alternative mark list and unchanged original bytes.
- **Attached captures on next send (M5 follow-up):** staged receipts received while a single non-exam block is active pre-associate with that block (including when auto-submit is skipped as busy/attach/stale, and existing unassociated staged pages reconcile on restart), and ride the next typed send once as thumbnail-only attachments above the composer (hover X removes; click an unattached thumbnail to attach it to the active block; `Pages: on/off` per send) — then detach. Sent turns include their page attachments (`Turn.attachments`) from `relay_receipts`, so the user message shows the sent page thumbnails, and the staged tray clears optimistically when the server accepts the send. The `annotate` tool is registered only on turns with attached Supernote page ids; actual `marks` artifacts open a dismissible bottom-right annotated page popover (never while simply waiting for the tutor; skeleton shimmer only while loading the page image). Multiple annotated pages in one turn aggregate into a carousel with page count, prev/next buttons and ArrowLeft/ArrowRight navigation; marks support hover highlight, click select and draft reference, and clicking the page opens the full Notebook viewer. The userscript's attached prompt (annotation instructions etc.) is **not** stored or injected: `runtime.ts` adds built-in capture guidance whenever images are present, and M6b extends that same built-in block with the structured-marks format. Never silently include Scratch/drafts; exam sittings disable attachment entirely.

## M7 · Scratch and prerequisite recovery

- **M7a M:** extend preview Scratch to freeze a copy of the permitted context at open, preserving parent changes independently. Temporary uploads live in memory. Minimize retains them; discard, close-without-save and reload clear them. Import selected text or explicitly save as its own block. Keep only a conservative assistance-used flag for an active attempt after a substantive scratch request. Explain this before sending. Assert scratch marker absent from storage, logs, summaries and next main prompt unless imported.
- **M7b M:** add one ochre detour with parent checkpoint, 5-minute ceiling inside the existing session budget. “Got it” resumes, never grants credit. Escalation queues a separate prerequisite and links back to the unfinished step. No deeper nesting. Check timer and draft on reload, escalation and return. Curiosity goes to Parked, not an automatic weakness.
