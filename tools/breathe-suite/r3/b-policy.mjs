/** R3 B 准入策略纯函数：只判一个目标候选，不检索、不改 A。 */
export const SCORE_RATIO_MIN = 0.35
export function decideB({ ratio, fitsBudget }) {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return { status: 'ratio_unavailable' }
  if (ratio < SCORE_RATIO_MIN) return { status: 'uncovered_low_relevance', ratio }
  if (!fitsBudget) return { status: 'uncovered_budget_constraint', ratio }
  return { status: 'admitted', ratio }
}
