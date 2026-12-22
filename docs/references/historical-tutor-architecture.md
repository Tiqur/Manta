# Axiom: Unified-Stream Math Study Multi-Agent System — Architecture, Flow & Design Rationale

## 1. Problem Statement & Core Philosophy

Standard LLM chat interfaces break down for math self-study alongside a course for four reasons:

1. **Context rot:** Long single-thread chats accumulate solved steps, dead ends, and tangents until reasoning degrades.
2. **Chronological chat graveyards:** Sidebars sorted by date ("Tuesday's chat") hide unfinished work and cause duplicate threads.
3. **No finish line:** Open-ended chats drift indefinitely—a 20-minute topic quietly turns into a 90-minute rabbit hole.
4. **Prerequisite recursion:** In math, going too deep is usually triggered by forgetting a prerequisite mid-problem (e.g., blanking on determinants while computing eigenvalues). Investigating it in-thread pollutes the active problem's context.

### Three Foundational Design Principles

1. **Separate state from conversation:** The main **Orchestrator** never relies on raw chat history to remember what you know, what is unfinished, or what is due for review. Long-term state lives in small, structured memory files; messy tutoring lives inside isolated, time-boxed **Subagent Sessions** that write only distilled summaries back to memory.
2. **One continuous stream, inline collapsible subagents:** You always stay in **one single main chat** (warm-charcoal monochrome dark mode, Claude-inspired). When you enter a subagent, it opens **inline inside the main stream** as a focused bordered rail block; when you finish or pause it, the entire subagent session **collapses into a compact 2-line summary card** right in the timeline and hands you straight back to the Orchestrator.
3. **Conversational-first, minimal chrome:** No dashboards full of random buttons. You tell the Orchestrator what you need—or let it decide when to route you into a subagent, run a warmup, render an inline plot, park a tangent, or trigger a review detour.

---

## 2. UI & UX Model: Inline Focused Sessions

### Why Inline Collapsible Subagent Blocks Beat Separate Chat Pages

* **Visualizes context isolation directly:** When a subagent is open, a subtle terracotta left rail (`2px`) visually marks the boundary of its isolated context. When it closes, you literally watch the 20-message derivation collapse into a 2-line summary card (`✓ Eigenvalues & Eigenvectors · 18m · 3/3 · synced to memory`)—showing that the raw transcript was archived and only the summary entered the Orchestrator's state.
* **Zero context-switching whiplash:** You have one page, one centered reading column (\~740px), and one bottom input box. A quiet 1-line context indicator just above the composer shows whether your next message goes to **Orchestrator**, an open **Subagent**, or a nested **Review Detour**.
* **Sidebar as a Living To-Do Index:** The left sidebar lists subagents grouped by status (*In Progress*, *Review Due*, *To Do*, *Mastered*) rather than date. Clicking any sidebar item smoothly pauses any open session and opens the chosen subagent right at the bottom of your main stream.

### Visual Direction (Warm Monochrome Dark Mode)

* Warm charcoal surfaces (`#21201e` main canvas, `#191816` sidebar, `#2b2a27` composer) instead of harsh pure black or cold blue-tinted "AI" gradients.
* Restrained color strictly for semantic emphasis: terracotta (`#d97757`) for active focus/subagent rail, soft ochre (`#cfa058`) for *Review Due* / *Detour rail*, and muted sage (`#73a982`) for *Mastered* / synced completions.

---

## 3. How the Orchestrator Actually Works (Zero Context Rot)

### Event-Driven + On-Demand (Not an Hourly Cron)

Running the Orchestrator on an hourly timer wastes tokens when you aren't studying and adds lag right after you finish a session. Instead:

* **On-demand (interactive):** It is the single persistent teacher you talk to by default.
* **Event-driven sync:** Whenever a subagent closes, pauses, or pops a detour, it commits a structured update (`commit_session_update`) to the shared memory files immediately.
* **Once-daily deterministic refresh (zero LLM calls):** On first open each day, plain code checks today's date against `sr_queue.json` and exam dates to flag what is due.

### Decoupling UI Scrollback from LLM Context

What you can scroll up and see in the UI is **not** what is sent to the Orchestrator model. On every Orchestrator turn, the backend builds a fresh, fixed-budget prompt (\~2k–3k tokens):

1. **Pinned State Layer (always fresh):** `user_profile.md` + compact `mastery_state.json` + due `sr_queue.json` + last 3–5 `session_summaries` (5 lines each, never raw subagent transcripts).
2. **Rolling Conversational Window (strictly capped at last \~8–12 turns):** Older Orchestrator turns stay visible in your UI scrollback, but are dropped from the API prompt. Before old turns roll off, a lightweight compactor extracts any durable fact (e.g., *"Midterm moved to Thursday"*) into `user_profile.md` or `mastery_state.json`.

### Auto-Routing Guardrail

The Orchestrator handles **meta-work** in-thread (time-boxing, syllabus updates, short 1-turn SR warmups, exam planning). The moment you ask a multi-step math question or paste a problem, the Orchestrator does **not** solve it in-thread—it automatically opens the matching subagent inline in the stream and hands your question straight into it.

---

## 4. End-to-End User Flow & Reasoning

**Talk to Orchestrator → Quick SR Warmup → Drop into Inline Subagent → Detour or Park Friction → Collapse & Sync Back to Orchestrator**

1. **Session Entry (Orchestrator):** You state your available time (*"I have 45 min"*) or ask what to do. The Orchestrator reads compact memory files and proposes a time-boxed plan.
2. **Daily Warmup (Dynamic Spaced Repetition):** Say *"start warmup"*. The Orchestrator runs 2–3 fresh, targeted problems inline—drawn from due cards and recent detours, aimed at logged `weak_spots`. Deterministic SM-2/FSRS code updates `sr_queue.json` after each answer.
3. **Inline Subagent Session:** Ask a topic question or click a sidebar subagent. A focused terracotta-rail block opens inline with scoped context (only that topic's state, weak spots, exit criteria, and a real wall-clock timer injected as `[Elapsed: X/Y min]`). Around 80% time, the subagent naturally shifts to wrap-up. Asking *"visualize this"* renders an interactive math plot inline inside the message.
4. **Handling Friction:**
   * **Curiosity Tangent:** Mentioning a side-question triggers a 1-line answer and silently saves the deeper question to `tangent_parking_lot.md`.
   * **Forgotten Prerequisite (Depth-1 Detour Call Stack):** Saying *"I forgot determinants"* freezes the parent subagent's timer and opens a **nested ochre-rail Detour block** (`Depth 1/1`, 5-min budget) scoped strictly to unblocking the parent step.
     * *Quick refresher worked ("got it"):* Detour collapses into a 1-line muted pill, parent timer resumes, and the prerequisite is **auto-bumped to Tomorrow** in `sr_queue.json`.
     * *Real foundational gap ("I really don't know this"):* Depth-1 guardrail prevents infinite recursion—closes detour, pauses parent, and opens/adds the prerequisite as its own top-level subagent in the sidebar and stream.
5. **Collapse & Sync:** Saying *"I'm done"* (or clicking *Finish & sync*) collapses the entire subagent block into a compact summary card in the timeline, archives the raw transcript, updates `mastery_state.json` & `sr_queue.json`, and returns your composer seamlessly to the Orchestrator.

---

## 5. System & Agent Architecture

| Component | Role | Context Injected | Outputs / Side Effects |
| :--- | :--- | :--- | :--- |
| **Orchestrator Agent** | Persistent teacher & router. Plans sessions, runs inline SR warmups, auto-routes deep math into subagents. | `user_profile.md`, compact `mastery_state.json`, due `sr_queue.json`, last 3–5 summaries, rolling 8–12 turns. | Updates sidebar topics, runs warmup, opens inline subagent blocks. |
| **Topic Subagent** | Isolated Socratic tutor inside an inline stream block. | `user_profile.md` + **single topic JSON slice** + `[Elapsed: X/Y min]` + current session turns only. | Socratic hints, inline math visuals, exit-criteria updates, tangent parking, final summary write-back. |
| **Review Detour (Depth 1)** | Nested short-lived unblock tutor inside a paused subagent. | Target prerequisite + parent's 1-line paused step + `[Detour: X/5 min]` + detour turns only. | Minimal refresher; collapses + bumps SR queue, or escalates to top-level sidebar subagent. |
| **Deterministic Engine** | Ground-truth state, timing, scheduling, and math tools. | Wall-clock time, session commits, warmup outcomes, detour events. | SM-2/FSRS interval math, timer injection, call-stack pause/resume, DAG dependency links, canvas plots. |

---

## 6. Context Management & Memory File Schema

All long-term memory lives in five small, human-readable files (the single source of truth shared by Orchestrator and Subagents to prevent split-brain):

1. **`user_profile.md`**: Course, exam dates, Socratic preferences, recurring friction patterns.
2. **`mastery_state.json`**: Every sidebar subagent's `id`, `title`, `chapter`, `status`, `time_budget_min`, `prerequisites`, `criteria` checklist, `weak_spots`, and `checkpoint`.
3. **`sr_queue.json`**: Deterministic SM-2/FSRS records (`card_id`, `due`, `interval_days`, `ease`, `reason`, `weak_spot`).
4. **`session_summaries.md`**: Append-only 3–5 line summaries written when any subagent collapses.
5. **`tangent_parking_lot.md`**: Curiosity buffer of parked side-questions with source topic tags.

---

## 7. Architectural Decision Record (ADR): Reasoning for Every Decision

| Decision | Chosen Approach | Rejected Alternative | Reasoning |
| :--- | :--- | :--- | :--- |
| **Subagent UX** | **Inline collapsible blocks** inside one continuous Orchestrator stream | Disconnected chat pages or multi-tab dashboards | Keeps one unified mental model and single input box; watching a session collapse into a summary card makes context isolation tangible. |
| **Orchestrator Scheduling** | **On-demand + event-driven write-back + daily deterministic refresh** | Hourly background LLM cron job | Avoids wasted tokens when idle and ensures instant awareness the second a subagent closes. |
| **Preventing Context Rot** | **Decoupled UI scrollback + fresh \~2.5k-token prompt assembly + rolling 8–12 turn cap** | Sending full rolling chat history to the model | Context size stays flat indefinitely even after months of daily study, while UI scrollback remains intact. |
| **Preventing Split Brain** | **Shared memory files as single source of truth** (`commit_session_update`) | Passing raw chat histories between agents | Orchestrator reads fresh state on the next turn without ever ingesting noisy subagent transcripts. |
| **Auto-Routing** | **Orchestrator routes deep math automatically into inline subagents** | Relying on user to manually avoid polluting Orchestrator | Lets the user always talk to the Orchestrator by default without accidentally turning it into a bloated math thread. |
| **Anti-Drift / Time** | **Wall-clock timer injection + exit criteria + Tangent Parking Lot** | Dedicated **Observer Agent** watching all subagents | Eliminates observer context-bloat and latency while keeping sessions focused and supportive. |
| **Forgotten Prerequisites** | **Nested Depth-1 Review Detour** (pop back + SR bump, or escalate to sidebar) | In-thread detours or unlimited nested sub-subagents | Prevents both context pollution and infinite math prerequisite recursion. |
| **Spaced Repetition** | **Dynamic problem-based SR tied directly to sidebar subagents** | Separate static Anki flashcard deck | Math requires active solving and weak-spot targeting; zero manual flashcard maintenance. |

---

## 8. Phased Build Roadmap (When Ready to Build)

1. **Phase 1 — Unified Stream MVP:** Single-page dark UI + file-backed JSON/Markdown store + rolling-window Orchestrator + inline collapsible Topic Subagents with wall-clock timer injection and exit criteria.
2. **Phase 2 — Retention & Depth:** Nested Depth-1 Review Detour call stack (pause/collapse/escalate), deterministic SM-2/FSRS scheduler, inline Daily Warmup, and Tangent Parking Lot.
3. **Phase 3 — Math Tooling & Class Sync:** Full KaTeX/LaTeX rendering, tool-called inline plots/geometry visualizers, syllabus/PDF upload to populate the sidebar, and Exam Mode interval compression.