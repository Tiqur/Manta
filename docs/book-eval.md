# Evaluating a real textbook

Run from the repo root with Node 24.12+ (`nix develop` if needed). Use a local PDF and inclusive **PDF** page ranges. Start offline:

```sh
node scripts/book-eval.mjs ~/Downloads/Fraleigh_Abstract_Algebra_with_toc.pdf \
  '11-19:0 Sets and Relations' '20-29:1 Introduction and Examples' '29-37:2 Binary Operations'
```

Inspect `input.json` (especially the actual detected outline) and `pixels.json` in the printed private temp directory. The runner uploads the full file locally and supplies hand-checked sections, so score automatic outline detection separately. Overlap is intentional: page 29 contains the last exercise of section 1 and the start of 2. Page 37 also starts section 3; check for leakage. Stock rendering failing is a result. For a **separate diagnostic**, append `--wasm` to inject the installed PDF.js decoder path in this process only. Even a genuine blank page stops this runner; inspect and exclude it before proceeding.

Only with explicit authorization for that book and budget, add `--env-file=.env` **before** the script name and `--paid-usd 2` **after** the ranges (substitute the authorized limit). This sends selected page images and text to OpenRouter. DeepSeek V4.1 Flash 1214, low extraction effort. Each invocation starts fresh. The runner reserves $0.35 per concurrent request at fixed price ceilings and reconciles against returned usage; missing usage keeps the reservation. Allow room for three simultaneous pages. The script retries incomplete vision only while making progress, up to four attempts total. It uses the library's Fastify preparation routes, vision conversion and tutor runtime, with its own extraction callback mirroring `src/server/index.ts` and a 16K generation cap. It does not test browser behavior, acceptance, tutor delivery, grading or retention.

Keep `study.sqlite` (see `transcripts`), `result.json` (`proposal.batch`), `calls.json` and per-attempt quotes private. Delete the temporary folder when finished; it includes the source book. Don't commit transcripts, PDFs, or credentials.

## Review protocol

1. Before seeing output, read the actual exercises, list distinct demands and write fresh transfer probes. Include exercise-only tasks. Use the same rubric for reruns. The Fraleigh baseline below has 34 representative families. Give a point only if the title and independent-success criterion together elicit the move. List partial matches separately. Multiple rows can cover a family; repeated rows don't raise recall.
2. Check formulas, tables, boundary pages and difficult notation against the actual scan. Record interruptions, page reuse, proposal completeness, invented or misplaced citations, overlapping criteria and missing prerequisite links. A completed job isn't a quality score.
3. Student lens: after a routine success, what different question should come next? Professor lens: would full credit require a proof, construction or counterexample when appropriate? Try the probes against the criteria. Report recall by section, with examples of misses and of false credit. A map predicting a probe is weaker evidence than a student actually solving it.
4. Repeat on unrelated books. Compare the same measures, not skill counts. Record revision, model, effort, scope, interventions, cost, and whether evaluation is offline or live.

## Fraleigh rubric

| Section | Exercise numbers and demands |
| --- | --- |
| 0 | 1–10 interpret predicates and distinguish ill-defined sets; 11 enumerate Cartesian product; 12 classify functions/injectivity/surjectivity; 13–15 construct interval bijections; 16–17 enumerate power sets and justify finite count; 18 construct subset/indicator bijection; 19 diagonal non-surjectivity; 20–22 infinite cardinal arithmetic; 23–27 count partitions; 28 prove partition induces equivalence; 29–34 test equivalence and recover classes; 35–36 prove congruence and describe integer residue classes. |
| 1 | 1–9 rectangular arithmetic; 10–15 modulus/polar form; 16–21 all complex nth roots; 22–28 modular addition with domain restrictions; 29–34 modular equations including nonunique solutions; 35–36 extend generator images; 37 rule out impossible generator images; 38–40 derive trig identities via Euler; 41 derive Euler via series. |
| 2 | 1–4 evaluate and test laws from tables; 5 complete symmetric table; 6 force entries via associativity; 7–11 prove/refute formula laws; 12–13 count unrestricted and commutative operations; 14–16 repair quantified definitions; 17–22 classify invalid rules by failure type; 23 structured matrix closure; 25 invent nonnumeric operations; 26 justify rewrites from triple laws; 27–28 prove/refute small-set assertions; 29–35 distinguish composition and pointwise laws; 36–37 prove abstract subset closure from identities. |

Fresh probes: biject subsets of X containing a fixed x with binary functions on X minus x; decide whether a primitive twelfth root can map to 8 modulo 12 under an isomorphism and justify; in an associative operation prove that the elements commuting with one fixed c are closed.

## Fraleigh baseline — a56beba

Local file `Fraleigh_Abstract_Algebra_with_toc.pdf`, SHA-256 `6925db1ee706b41683ac8379d9ada065835ec89aaf4e8e77590f8c0bf846eedf`. Real OpenRouter run via an isolated preparation harness using the server extraction callback; the reusable script above adds a blank-page stop. Also verified the saved runner with a separate live page-19 test.

- Detected outline: only 1/3 usable section ranges. Bookmarks for 1–3 all point to page 20. Manta retains a part spanning pages 20–45 in place of the individual sections. Supplied the ranges above by hand.
- Stock renderer: JBIG2 failed to initialize. All 27 transcripts were marked ready (8–124 characters), yet all three proposals were incomplete with zero skills. Pixel counts for pages 11, 28 and 35 were 0, 0, 0; supplying the PDF.js WASM directory produced 61,044, 44,003 and 49,101 dark pixels. Fix the renderer and prevent empty renderings from becoming reusable transcripts. Invalidate or offer repair for old bad transcripts.
- Decoder diagnostic: preparation stopped after 13 pages and again after 22; re-estimation reused work. Checkpoints matter. Against the scan, page 28 exercises 16–28, page 35 tables 2.26–2.28 (including holes) and page 36 exercise 23's matrix matched. In contrast, **both** independent transcriptions of page 19 exercise 36(b) changed positive integers to negative integers. The one-page run then generated a skill about negative integers. A second pass with the same model is not a reliable safeguard for ambiguous signs.
