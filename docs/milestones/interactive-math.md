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
- **Custom Manta OpenUI library (later milestone).** Replace OpenUI's built-in `openuiLibrary` with a compact library tailored to Manta—`Panel`, `Row`, `Prose` (native KaTeX), `Callout`, `Table`, `Bars`, `Slider`, `TextInput`, `NumberInput`, `Select`, `Button`, and pure math helpers. It would cut the per-turn prompt from ~37k to ~12k characters and match all four Manta themes natively, at the cost of owning component maintenance. Deferred until the built-in-library preview has shown which components the tutor actually uses.

## M3d follow-up · Replace `visualize` with OpenUI

[OpenIntelligentUI](https://github.com/CopilotKit/OpenIntelligentUI) was the original reference for replacing `visualize`; its `generateSandboxedUi` tool rendered raw HTML/CSS/JS through Websandbox. OpenUI ([thesysdev/openui](https://github.com/thesysdev/openui)) is now the implementation: its OpenUI Lang is declarative, so no model-authored HTML/JS runs in the browser.

- **Server**: `present_openui` replaces `generateSandboxedUi` for eligible turns. It takes `{ ui: string }`, validates the program with `@openuidev/lang-core` against the shared `openuiLibrary` schema, and emits a versioned `{ version: 1, kind: 'openui', ui }` visual. The generated OpenUI prompt is appended to the system prompt only when generated UI is enabled; Scratch/demo and restricted assessment/cold turns still receive no tool.
- **Client**: `Renderer` from `@openuidev/react-lang` draws the saved program with OpenUI's `openuiLibrary` components, themed through `ThemeProvider` tokens mapped to Manta's semantic CSS variables. `MarkDownRenderer` keeps OpenUI's schema/signature but renders through Manta's `Prose` so `$...$` and `$$...$$` use the app's KaTeX setup. Button actions: `@ToAssistant` puts text in the composer draft; `@OpenUrl` opens HTTP(S) links in a new tab.
- **Persistence and lifecycle**: saved with the completed turn in the existing `turns.visuals` column; reload renders saved visuals without a provider call; Stop leaves no orphan visual; existing saved `kind: 'eigen'` visuals still reopen.
- **Current status: preview.** The e2e fixture checks a slider, state-dependent readout, reset button, follow-up action, and reload without a model call. A custom Manta OpenUI component library is deferred to a later milestone (see Deferred ideas).
