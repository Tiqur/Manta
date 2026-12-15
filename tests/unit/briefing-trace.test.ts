import { describe, expect, it } from 'vitest'
import { traceSummary } from '../../src/client/SessionBriefingWidget.tsx'
import type { PlanBriefing, PlanStepEvent } from '../../src/shared/chat.ts'

function step(toolName: string, detail?: string, index = 0): PlanStepEvent {
  return {
    id: `step-${index}`,
    kind: 'tool',
    toolName,
    label: toolName,
    ...(detail ? { detail } : {}),
    status: 'done',
    startedAt: index,
    endedAt: index + 1,
  }
}

function briefing(steps: PlanStepEvent[]): PlanBriefing {
  return { durationMs: 42_000, steps }
}

describe('SessionBriefingWidget traceSummary', () => {
  it('reports returned session counts and file lookups, not tool invocations as items', () => {
    const summary = traceSummary(
      briefing([
        step('get_target_history', '2 attempts', 0),
        step('get_recent_sessions', '5 sessions', 1),
        step('search_files', '4 hits', 2),
        step('search_files', '0 hits', 3),
        step('read_pages', 'pp. 1–2', 4),
      ]),
    )
    expect(summary).toBe(
      'Analyzed 1 target, 5 past sessions & 3 file lookups in 42s · 5 steps',
    )
  })

  it('falls back to a non-count label when no returned-count detail was recorded', () => {
    const summary = traceSummary(
      briefing([
        step('get_recent_sessions', undefined, 0),
        step('search_files', '3 hits', 1),
      ]),
    )
    expect(summary).toBe('Analyzed session history checked & 1 file lookup in 42s · 2 steps')
  })

  it('keeps the step-count lead when no counted tools ran', () => {
    const summary = traceSummary(briefing([step('search_history', '2 hits', 0)]))
    expect(summary).toBe('Investigated 1 step in 42s · 1 step')
  })
})
