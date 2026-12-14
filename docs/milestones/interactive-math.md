# M3d–f · Interactive math

After M3c, let the tutor choose when a picture, experiment or calculation helps more than prose. Use the selected model and Pi's existing tool calls. Keep the [study stream](../design.md) usable with text alone. Each milestone should ship one usable example before generalizing.

## M3d · Tutor-generated visual in a saved reply

**M:** Turn the hardcoded `Geometry.tsx` demo into the first `visualize` tool example. Ask “What makes a vector an eigenvector?” The tutor supplies a 2×2 matrix, initial direction and a question. Render **v** and **Av** inline. Let the learner rotate **v** and find a direction where the arrows line up before revealing the answer.

- Pi emits a versioned data specification. Validate dimensions, finite values, ranges and size on the server. Render known components only. Invalid or unsupported visuals leave a readable explanation.
- Keep the original specification with the completed turn in display order. Keep the learner's current controls separate so Reset restores the original. Follow-up questions can explicitly attach the selected values. Dragging, resetting and reopening cost no model calls.
- **Check:** use an offline tool fixture. Rotate to 45° for `[[2,1],[1,2]]` and verify `Av = 3v`. Reload and reset. Replay the turn without duplicating the visual. Stop mid-response and verify no orphaned visual appears. Scratch stays temporary; strict exams disable tutor tools.

## ~~M3e~~ · Interactive graphs (skipped for now)

**M:** Add a `plot` tool for functions, points, lines and named slider parameters. Start with [JSXGraph](https://jsxgraph.org/); compare [Mafs](https://mafs.dev/) only if the first example exposes a gap. Ship one renderer. Use a bounded math expression grammar and evaluate locally. Never execute a model string as JavaScript.

**Check:** plot `f(x) = x²`, fix `x = 1`, and move a second point to `1 + h`. Update the secant and slope together. At `h = 0`, distinguish the undefined quotient from its limit. Verify `1/x` has no line across zero. Include keyboard controls, a readable value summary, reset and a phone-width layout.

## ~~M3f~~ · Editable equations and calculation checks (skipped for now)

**M:** Add an optional [MathLive](https://mathlive.io/) equation field that inserts editable LaTeX into the existing draft. Keep plain text and KaTeX display. Use [Compute Engine](https://cortexjs.io/compute-engine/) for bounded `compute` and `verify_expression` calls. Show the expression, assumptions, exact or approximate result and any uncertainty in a compact disclosure.

**Check:** preserve a mixed prose/equation draft across reload. Verify a polynomial expansion. Don't accept `√(x²) = x` for all real `x`, or lose the exclusion at `x = 1` when simplifying `(x²−1)/(x−1)`. Return “unknown” when the engine cannot establish a result. Numerical agreement alone is not proof. A tool result grants no learning credit.

## Deferred ideas

These are possibilities, not implementation tasks or prerequisites for M4. Revisit only when a real study problem needs them.

- **Numerical code runner (low priority, preferred experiment).** Let the tutor write and run a short program, inspect the output and explain it in the same reply. For example, simulate 10,000 seeded coin flips, return running averages and plot them with M3e. Prefer sandboxed Python via [Pyodide](https://pyodide.org/) with NumPy; consider SymPy for harder symbolic work. Isolated JavaScript is enough if Python is too heavy. Pick one. Show expandable code, seed, output and errors. Keep it disposable, with Stop, time/output limits and no network, credentials or host files. A worker keeps the UI responsive but isn't itself an isolation boundary. Reopen saved results without rerunning code.
- **Specialized visuals.** Three.js / React Three Fiber for rotatable surfaces and planes, D3 for custom transitions, Plotly for statistical plots, Manim for authored animations. Add only for a demonstrated gap in the existing renderer.

## M3d follow-up · Replace `visualize` with Open Generative UI

[OpenIntelligentUI](https://github.com/CopilotKit/OpenIntelligentUI) is a reference app, not a drop-in replacement for Manta's chat. Its `generateSandboxedUi` tool renders model-generated HTML, CSS, and JavaScript using Websandbox. Adopt the isolated renderer behind a Pi tool; keep Manta's providers, study stream, and turn storage. Do not add the Jev router, CopilotKit chat stack, Python service, extra provider calls, or external assets as dependencies of the first slice.

**Isolation is a release gate.** Treat generated content as untrusted executable code that may contain private excerpts from the turn. It must not access the host DOM, state, credentials, browser storage, attachments, or network (including self-navigation), even if a course document instructs it to. Do not assume an opaque-origin iframe alone meets this requirement. Start with no host bridge. Bound input size and output lifetime, and keep the chat usable if a widget fails or hangs. Do not register the renderer tool on Scratch, demo, or restricted assessment turns. If upstream isolation cannot meet these requirements in the supported browsers, keep the existing data-only tool until there is a verified alternative.

**Replacement contract:** Once isolation passes, register `generateSandboxedUi` instead of `visualize` for new eligible turns. Save the versioned artifact only with the completed turn. Existing saved eigenvector widgets must still reopen. Stop leaves no orphan artifact. Reload must not call a provider. The first acceptance fixture is an offline spinning Earth with play/pause and a scrubber, followed by a saved-math-widget compatibility check. Verify containment with network/browser instrumentation, not just the presence of sandbox attributes.

**Current status: opt-in preview.** After the owner accepted the isolation limitation, Manta replaced the tool for eligible turns with a native port of the OpenIntelligentUI pattern, not the upstream app or Websandbox package. Artifacts are inert until the learner clicks Run. The iframe has an opaque origin, no host bridge, and a CSP that blocks normal outbound resource loads (unlike upstream's CDN allowlist). This does not establish complete containment of self-navigation or runaway code. Do not auto-run these widgets. The browser fixture checks local controls and saved-artifact reload without a provider call; it is not a full containment audit.
