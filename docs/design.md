# Interface contract

The original Axiom HTML at repo root is the visual reference. Compare rendered pages side by side. Preserve a single warm, restrained reading surface. The tutor's name, technical state or project metadata should not dominate a math problem. The runnable preview in `src/client` is the starting point for owner feedback.

## Layout and motion

- Fill `100dvh`. Desktop: 264px sidebar, 56px header, 740px centered reading and composer columns including 24px gutters. Header and composer remain visible while the transcript scrolls. Sidebar scrolls independently. Never expand chat text to fill an ultrawide display.
- Canvas `#21201e`, sidebar `#191816`, composer `#2b2a27`, primary `#ecebe8`, secondary `#aaa8a2`, subtle borders `#363431`. Terracotta `#d97757` for focus/send, ochre `#cfa058` for review, sage `#84b595` for positive evidence. Use text/icons as well as color. No gradients or dashboard tile grid.
- Inter for navigation/controls (12–14px); Newsreader for tutor prose (~19px/1.54) and welcome heading; JetBrains Mono for time and metadata. KaTeX aligned with prose, block equations centered with local overflow. Check wrapped fractions, matrices, long proofs, selection and copy. User messages compact, tutor prose unboxed.
- Use the 2px left rail for a focused block, 20px inset. On finish collapse to title/time + independent/assisted/next check when available. Never imply evidence from elapsed time. Restore scroll anchor when expanding an earlier block. Pin to latest only when already near bottom or after intentional send; otherwise offer a jump button. Keep animations around 180–200 ms, no layout bounce, honor reduced motion.
- ≤800px: sidebar becomes an overlay, backdrop dismisses. ≤520px: 16px gutters, compact time, controls wrap, independent horizontal math scroll. Constrain overlay height to visible viewport above keyboard. Test 1440×900, 1280×720 and 390×780. Preserve focus rings, descriptive labels and keyboard routes. Modal drawers contain focus; Escape closes topmost surface and restores the invoker.

## Workspace flows

**Today:** show one recommendation with budget, reason and Start/Resume. Pasting a question starts immediately. A sidebar switch checkpoints the old task and opens the new one at stream bottom; opening History for inspection shouldn't reopen an exercise as completed again. Neutral titles protect cold starts. Never show a suggested approach on an independent question.

**Composer:** active context immediately above, growing text field, selection/attachment tools and visible provider/model. Enter sends, Shift+Enter inserts a line, IME composition doesn't submit. While streaming show Stop; on error restore work. Keep the cursor and draft when toggling a side panel. Display tool activity as a compact disclosure with click-through references, not internal prompts or hidden reasoning. Empty, unavailable model, interrupted and disconnected states must have an action.

**Handwriting:** on a wide display dock the page to the right and resize the reading area; hide optional sidebar before squeezing prose below ~480px. Below that use full-screen toggle with a thumbnail to return. Floating mode is secondary. Match numbered prose and page marks bidirectionally; original ink always available. See [M5–7](milestones/notebook.md).

**Scratch:** secondary surface beside the relevant line; open by selection or Ctrl/Cmd+J, minimize, discard or import explicit text. A detour instead takes over the same composer temporarily and returns to the exact parent line. No recursive stack. Neither surface may reveal help in a strict sitting.
