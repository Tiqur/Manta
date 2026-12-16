# Study memory: what survives a long conversation?

The Orchestrator is a role, not a continuously running model. Every turn builds a new Pi agent. SQLite keeps the record; the model sees a selection. Changing model or pausing a block does not erase the record. The prompt is bounded in several places, but disk usage, workspace loading, course lists and the cost of recomputing schedules can still grow. Tool responses, images and provider framing make total token usage variable.

## Current contract

[MP2–MP3](milestones/semester.md#mp2) add a read-only context preview, automatic expiry on an explicit first inactive study day, a separate 100-note archive and source links. Up to three saves are staged together per reply. Dates in prose alone never expire a note.

- Normal planning: up to **6 or 14** completed exchanges in this block, within **3,000 or 8,000 estimated tokens** (larger allowance above 32K). Even a relevant exchange can age out. An omission pointer gives the last omitted ordinal for `read_block`. The current request is separate. See `src/server/chat.ts` and `study-store.ts`.
- The Orchestrator receives a rebuilt study dossier capped at the MP2 window-dependent limit (up to 24K, including memory) in estimated tokens. Under pressure, on budgets of at least 2,400, prefer up to five Today tasks (open first), three carryovers, two profile notes and three recent blocks over exhaustive target detail. These are best-effort priorities, not guaranteed slots. This supersedes the earlier targets-first trimming description in `learning.md`. Course notes, recent card briefs and conversation are separate from the cap.
- A lesson tutor starts with the problem and brief, not the parent's conversation. It gets up to 24 completed exchanges in its own block. Eligible turns can look up earlier work. Cold grading withholds prior conversation, hidden briefs, dossier, library and history tools. Scratch and demo do not enter this history. Finish can return a brief, up to 24 tutor steps and four exchanges to the parent; up to ten recent finished cards can accompany subsequent ordinary messages. Neither a recap nor a learner's opinion earns credit. Target-linked assessed attempts drive reviews.
- **Study memory** is one bounded editable list (20 notes, 300 chars each, 3,000 chars total) in `settings.studyMemory`, carried by export/import. On ordinary personal Orchestrator turns, the model may call `save_study_memory` with a concise, atomic summary grounded in explicit learner statements from this or earlier learner messages in the conversation. Notes include the statement's subject/location/scope and convert unambiguous relative dates to YYYY-MM-DD using the current study date and weekday (e.g. “this Thursday” on Monday 2026-12-14 → 2026-12-17); ambiguous or unconfirmed dates stay marked unconfirmed or are asked about, never guessed. Each note stores its save day (shown as “Saved …”), separate from any calendar date written in the note. Stop, interruption, replay, manual edits and concurrent writes cannot commit or overwrite a note. Notes are data, never grades or tasks.
- The history index covers completed turn text, block title/problem, parked questions and effective observation reasons. Search is lexical. A turn hit supplies `blockId` and `ordinal`; use `from=to=ordinal` for that exchange. Reads clip each speaker to 2,000 characters. Search does not recover arbitrary attachment contents. A statement in chat does not automatically create a task, calendar entry, preference or grade. Superseded dates can still match searches.

## Reproduce

```sh
./scripts/study test -- -t 'year of tangents|large target ledger|session change distinguishes' --silent=false --reporter=verbose
./scripts/study exec -- node --env-file=.env scripts/memory-replay.mjs --deepseek
./scripts/study exec -- node --env-file=.env scripts/memory-replay.mjs --deepseek --handoff
```

The first command exercises real storage and prompt selection with a stubbed provider. In the one-skill fixture the dossier stayed at 293 estimated tokens at 100, 1,000 and 10,000 exchanges. A 500-skill/32K-window case retained the task and profile that previously fell out. Across a new main block seven spoken facts were absent from the initial prompt and all seven were recoverable with known keywords. This tests access, not spontaneous recall.

Paid opt-in replay uses OpenRouter `deepseek/deepseek-v4.1-flash-1214` at low effort, synthetic data in temporary SQLite and the real `/api/chat` route via Fastify injection. The baseline removes dossier, course context and planning tools. Each variant runs six probes (task, date, preference, exact codeword, next card, stale date) with and without distractions. Four calls maximum per probe; no further calls once recorded cost reaches $0.25. Pattern matches are diagnostics, not a general model score.

2026-12-15 synthetic replay (low, six probes × clean/noisy):

| Variant | Pass | Estimated input | Provider cached / uncached | Median first visible text | Provider cost |
|---|---:|---:|---:|---:|---:|
| Context removed | 3/12 | 164,003 | 113,024 / 47,709 | 2,944 ms | $0.005389 |
| Current context | 12/12 | 115,177 | 82,560 / 29,955 | 1,064 ms | $0.003290 |

Totals include tool follow-ups (34 vs 22 calls). The baseline is an ablation, not a replay of a previous release.

## Deferred ideas — not implemented

Keep original exchanges searchable. Separately capture study facts with source turn, scope, date stated, applicable dates, status and supersession. Distinguish what the learner said, what a tutor inferred and what an assessment demonstrated. Only the evidence scheduler determines mastery.

| Tier | Examples | Prompt treatment |
| --- | --- | --- |
| Commitment | Exam date and coverage, learner pins | Persist until corrected or resolved. Schedule reminders by relevance and urgency. |
| Active plan | Tomorrow's goal, next week's topic, unfinished checkpoint | Surface on the relevant day/course; carry forward unresolved items. |
| Learning pattern | A self-reported weakness or repeated observed error | Cite sources and distinguish self-report from evidence. Reduce prominence as fresh work contradicts it. |
| Archive | Past plans, completed work, unrelated chat | Available on demand. No ongoing prompt cost for the raw text. |

A Memory page should show current and superseded items, source, reason for tier, when it will resurface, and whether it was sent on the latest turn. Allow correction, pinning and forgetting. A correction replaces only the affected field (moving an exam preserves its scope). Resolve relative dates as of the source message. An inferred pattern never overrides a stated fact or changes grades.

Implemented instead: the bounded summary list above with a Memory page, context stats and completion-time commits. Not implemented here: tiers, decay, automatic reminders, or a periodic model pass. Use ordinary code for calendar activation, expiry, deduplication and scheduling if those are added. Only if measured recall still falls short, evaluate a budgeted periodic model pass over new or ambiguous records with source links. Never rewrite originals or repeatedly rescan the whole archive. Compare with the no-pass baseline on missed facts, contradicted dates, irrelevant inclusions, false mastery and token cost.
