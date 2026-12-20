import { test, expect } from 'vitest'
import {
  isChoiceAvailable,
  modelRoleLabels,
  parseRoleOverrides,
  resolveRoleChoice,
} from '../../src/client/model-choice.ts'
import { parseAddTaskCommand } from '../../src/client/local-command.ts'
import type { Catalog, Choice } from '../../src/shared/chat.ts'

const base: Choice = { provider: 'openai-codex', model: 'base-model', effort: 'medium' }
const lesson: Choice = { provider: 'openrouter', model: 'lesson-model', effort: 'high' }
const catalog: Catalog = {
  'openai-codex': { connected: true, models: ['base-model'], environment: false },
  openrouter: { connected: true, models: ['lesson-model'], environment: false },
}

test('role overrides parse valid entries and ignore malformed ones', () => {
  expect(parseRoleOverrides(null)).toEqual({})
  expect(parseRoleOverrides('not json')).toEqual({})
  expect(parseRoleOverrides(JSON.stringify({
    lesson,
    practice: { provider: 'bogus', model: 'x', effort: 'low' },
    scratch: { provider: 'openrouter', model: '', effort: 'low' },
    detour: { provider: 'openrouter', model: 'lesson-model', effort: 'extreme' },
  }))).toEqual({ lesson })
  expect(parseRoleOverrides(JSON.stringify({ unknownRole: lesson }))).toEqual({})
})

test('per-role selection resolves valid overrides and falls back on unavailable ones', () => {
  expect(modelRoleLabels).toEqual({
    orchestrator: 'Orchestrator',
    planner: 'Planner (Deep Briefing)',
    curriculum: 'Course & Skill Extraction',
    lesson: 'Lessons',
    practice: 'Problems & Quick Checks',
    scratch: 'Scratch',
    detour: 'Detour',
  })
  expect(isChoiceAvailable(lesson, catalog)).toBe(true)
  expect(resolveRoleChoice('lesson', base, { lesson }, catalog)).toEqual({
    choice: lesson,
    usingOverride: true,
    fallbackFromOverride: false,
  })
  expect(resolveRoleChoice('lesson', base, {}, catalog)).toEqual({
    choice: base,
    usingOverride: false,
    fallbackFromOverride: false,
  })
  const disconnected: Catalog = {
    ...catalog,
    openrouter: { ...catalog.openrouter, connected: false },
  }
  expect(resolveRoleChoice('lesson', base, { lesson }, disconnected)).toEqual({
    choice: base,
    usingOverride: false,
    fallbackFromOverride: true,
  })
  expect(resolveRoleChoice('lesson', base, { lesson }, {
    ...catalog,
    openrouter: { ...catalog.openrouter, models: ['other-model'] },
  })).toEqual({
    choice: base,
    usingOverride: false,
    fallbackFromOverride: true,
  })
  // Planner inherits Orchestrator at high effort unless explicitly overridden.
  expect(resolveRoleChoice('planner', base, {}, catalog)).toEqual({
    choice: { ...base, effort: 'high' },
    usingOverride: false,
    fallbackFromOverride: false,
  })
  const orchestrator: Choice = { provider: 'openai-codex', model: 'base-model', effort: 'low' }
  expect(resolveRoleChoice('planner', base, { orchestrator }, catalog)).toEqual({
    choice: { ...orchestrator, effort: 'high' },
    usingOverride: true,
    fallbackFromOverride: false,
  })
  expect(resolveRoleChoice('planner', base, { planner: lesson, orchestrator }, catalog)).toEqual({
    choice: lesson,
    usingOverride: true,
    fallbackFromOverride: false,
  })
  expect(resolveRoleChoice('planner', base, { planner: lesson }, disconnected)).toEqual({
    choice: { ...base, effort: 'high' },
    usingOverride: false,
    fallbackFromOverride: true,
  })
})

test('local task commands accept legacy and natural phrasing without model calls', () => {
  expect(parseAddTaskCommand('Add review limits to my to-do list')).toBe('review limits')
  expect(parseAddTaskCommand('add new task to do laundry')).toBe('do laundry')
  expect(parseAddTaskCommand('add new task to do laundry.')).toBe('do laundry')
  expect(parseAddTaskCommand('add a task: review limits')).toBe('review limits')
  expect(parseAddTaskCommand('add to-do review limits')).toBe('review limits')
  expect(parseAddTaskCommand('add x to y')).toBeNull()
  expect(parseAddTaskCommand('add new task to')).toBeNull()
})
