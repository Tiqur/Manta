# Evaluating a real textbook

Run from the repo root with Node 24.12+ (`nix develop` if needed). Use a local PDF and inclusive **PDF** page ranges. Start offline:

```sh
node scripts/book-eval.mjs ~/Downloads/Fraleigh_Abstract_Algebra_with_toc.pdf \
  '11-19:0 Sets and Relations' '20-29:1 Introduction and Examples' '29-37:2 Binary Operations'
```

Inspect `input.json` (especially the actual detected outline) and `pixels.json` in the printed private temp directory. The runner uploads the full file locally and supplies hand-checked sections, so score automatic outline detection separately. Overlap is intentional: page 29 contains the last exercise of section 1 and the start of 2. Page 37 also starts section 3; check for leakage. PDF.js decoder assets are now configured in the app. Even a genuine blank page stops this runner; inspect and exclude it before proceeding.

Only with explicit authorization for that book and budget, add `--env-file=.env` **before** the script name and `--paid-usd 2` **after** the ranges (substitute the authorized limit). This sends selected page images and text to OpenRouter. DeepSeek V4.1 Flash 1214, low extraction effort. Each invocation starts fresh. The runner reserves $0.35 per concurrent request at fixed price ceilings and reconciles against returned usage; missing usage keeps the reservation. Allow room for three simultaneous pages. The script retries incomplete vision only while making progress, up to four attempts total. It uses the library's Fastify preparation routes, vision conversion and tutor runtime, with its own extraction callback mirroring `src/server/index.ts` and a 16K generation cap. It does not test browser behavior, acceptance, tutor delivery, grading or retention.

Keep `study.sqlite` (see `transcripts`), `result.json` (`proposal.batch`), `calls.json` and per-attempt quotes private. Delete the temporary folder when finished; it includes the source book. Don't commit transcripts, PDFs, or credentials.

## Live question and grading probes

With separate authorization for generated questions and synthetic grading, inspect `result.json` and select zero-based `batch:skill` pairs (indices change each run). Example:

```sh
node --env-file=.env scripts/book-eval.mjs --probes /path/to/result.json 0:29 1:20 2:19 --paid-usd 0.40
```

Each probe seeds one skill in a temporary course, gives the planner a minimal dossier and real coverage tools, records the offered card, sends an unsupported argument to a matching standalone problem and separately starts a linked lesson with a flawed follow-up. Inspect `probes.json`: verify the link and difficulty, solve the actual question, check the response and `observations`, then inspect the guided step and repair. For positive controls repeat with `--answers /path/to/answers.json`, a JSON object keyed by those same selectors with `{ "question": "exact generated topic", "text": "independently written proof" }` per key. Each invocation has a fresh budget. These probes exercise the tutor runtime and Fastify block/chat paths with synthetic work, not a full timed exam or browser session.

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

### Scored diagnostic

After the second resume, all 27 pages were ready. Six analysis calls produced 88 suggestions. Combined provider-reported cost including the failed stock path, retries and single-page smoke test: $0.03213. No acceptance or student test. Manual strict recall: **31/34**. This measures exercise moves, not correctness of every row.

| Section | Suggestions | Complete flag | Families | Review |
| --- | ---: | --- | ---: | --- |
| 0 | 35 | yes | 12/12 | Includes indicator bijection, diagonal argument and partition counting with justification. The full run actually says Z+ despite the transcript error. |
| 1 | 25 | no | 8/9 | Counted rectangular arithmetic across multiple rows. Withheld roots: asks for solutions in a real angle interval instead of complex roots with arguments in that interval. Reports missing 16–21, 39, 41 despite later excerpts containing them. |
| 2 | 28 | yes | 11/13 | No requirement to justify how associativity forces missing entries. Ex.15 is already valid with permuted variable names, but criterion asks for correction. Two rows teach section 3 from page 37. |

The map distinguishes verifying a supplied relation from constructing a bijection, and completing a symmetric table from using associativity. It includes the moves behind all three fresh probes (bijection in both directions, order obstruction, associative rearrangement), but the criteria are tied to the source examples. For example the order criterion specifically demands order 6 and image 4; the fresh test needs order 12 versus order 3 for 8 modulo 12. Keep those numbers in evidence, require a general order comparison in the skill. Check with actual new problems before using these results to infer readiness.

## Live follow-up — Fraleigh, December 2026

- With decoder assets configured, 27/27 pages transcribed in one run. Three complete proposals (39/26/21). The page 19 sign error recurred despite a stronger transcription prompt. The first revision fixed the complex-root criterion and removed adjacent section 3 skills, but missed distinct matrix and function demands. After a further exercise-audit instruction, reran section 2 alone: 30 skills, including both demands, explicit justification for forced entries, and acceptance of renamed variables. One vision retry. No full 34-family rescore after that adjustment.
- Before: one cold question supplied the very map to be constructed, another changed the meaning of U and allowed a shortcut by cardinality. After: three independently solved generated problems tested subset/indicator bijections with a fixed subset, isomorphisms of eighteenth roots of unity, and functions commuting with every real self-map. All three unsupported arguments were marked missed. All three correct proofs were recorded correct and independent, including a collision argument instead of a prescribed order computation.
- A guided feedback turn incorrectly denied that a counterexample disproves a universal. After explicit quantifier guidance the focused retest correctly distinguished confirming and refuting instances. The guided tutor still used modular units for U instead of roots of unity in the isolated course. This is a different valid exercise, but not faithful course notation. The probes do not include the original textbook in the temporary course. Test with full source context before assuming real-course fidelity.
