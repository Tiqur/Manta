// Quick checks are for production. Kind alone is not a criterion: many
// theorem targets ask the learner to apply, select or prove the result.
export function statementDemand(kind: string, action: string, criterion: string) {
  if (kind !== 'definition' && kind !== 'theorem') return false
  const demand = `${action} ${criterion}`
  return /\b(state|define|recall|recite|reconstruct|formulate|definition|statement|from memory)\b/i.test(demand) &&
    !/\b(apply|application|use|choose|select|recognize|prove|proof|classify|construct|verify|counterexample|identify|distinguish|compute|decide|diagnose|solve)\b/i.test(demand)
}

export function statementPrompt(titles: string[]) {
  return `State ${titles.join('; ')} from memory, including all conditions.`
}
