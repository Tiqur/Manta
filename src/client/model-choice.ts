import {
  modelRoles,
  providers,
  type Catalog,
  type Choice,
  type Effort,
  type ModelRole,
  type Provider,
  type RoleOverrides,
} from '../shared/chat.ts'

export const modelRoleLabels: Record<ModelRole, string> = {
  orchestrator: 'Orchestrator',
  planner: 'Planner (Deep Briefing)',
  curriculum: 'Course & Skill Extraction',
  lesson: 'Lessons',
  practice: 'Problems & Quick Checks',
  scratch: 'Scratch',
  detour: 'Detour',
}

const efforts: Effort[] = ['low', 'medium', 'high']
const isProvider = (value: unknown): value is Provider =>
  typeof value === 'string' && (providers as readonly string[]).includes(value)
const isEffort = (value: unknown): value is Effort =>
  typeof value === 'string' && (efforts as string[]).includes(value)

export function parseRoleOverrides(raw: string | null): RoleOverrides {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: RoleOverrides = {}
    for (const role of modelRoles) {
      const value = (parsed as Record<string, unknown>)[role]
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const choice = value as Record<string, unknown>
      if (
        isProvider(choice.provider) &&
        isEffort(choice.effort) &&
        typeof choice.model === 'string' &&
        choice.model.length > 0 &&
        choice.model.length <= 300
      )
        out[role] = { provider: choice.provider, model: choice.model, effort: choice.effort }
    }
    return out
  } catch {
    return {}
  }
}

export function isChoiceAvailable(choice: Choice, catalog?: Catalog): boolean {
  if (!catalog) return false
  const provider = catalog[choice.provider]
  return !!provider && provider.connected && provider.models.includes(choice.model)
}

export function resolveRoleChoice(
  role: ModelRole,
  fallback: Choice,
  overrides: RoleOverrides,
  catalog?: Catalog,
): { choice: Choice; usingOverride: boolean; fallbackFromOverride: boolean } {
  const override = overrides[role]
  if (override && isChoiceAvailable(override, catalog))
    return { choice: override, usingOverride: true, fallbackFromOverride: false }
  if (role === 'planner') {
    const orchestrator = overrides.orchestrator
    const inherits = !!orchestrator && isChoiceAvailable(orchestrator, catalog)
    return {
      choice: { ...(inherits ? orchestrator : fallback), effort: 'high' },
      usingOverride: inherits,
      fallbackFromOverride: !!override,
    }
  }
  return {
    choice: fallback,
    usingOverride: false,
    fallbackFromOverride: !!override,
  }
}
