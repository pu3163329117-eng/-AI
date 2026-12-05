/** Task tiers are practice targets, never certified ability levels or promotions. */
export type TrainingTierId = 'T1' | 'T2' | 'T3' | 'T4' | 'T5'
export type StartableTrainingTier = 'T1' | 'T2' | 'T3'
export type TrainingTier = {
  id: TrainingTierId; title: string; objective: string
  status: 'TRIAL_AVAILABLE' | 'INSUFFICIENT_MATERIAL' | 'PLANNED'; can_start: boolean
  eligible_pair_count: number; distinct_work_count: number; required_work_count: 6
  formal_ready: false; message: string
}
export type TrainingTiers = { schema_version: 'training-tiers-v1'; tiers: TrainingTier[] }
export const trainingTierTitles: Record<TrainingTierId, string> = {
  T1: '定位入境', T2: '连句判义', T3: '通段回验', T4: '跨篇辨迁', T5: '综合研读',
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown, limit: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= limit
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
const fields = ['id', 'title', 'objective', 'status', 'can_start', 'eligible_pair_count', 'distinct_work_count', 'required_work_count', 'formal_ready', 'message']
export function validTrainingTiers(value: unknown): value is TrainingTiers {
  if (!object(value) || Object.keys(value).some(key => !['schema_version', 'tiers'].includes(key))
    || value.schema_version !== 'training-tiers-v1' || !Array.isArray(value.tiers) || value.tiers.length !== 5) return false
  return value.tiers.every((tier, index) => {
    if (!object(tier) || Object.keys(tier).some(key => !fields.includes(key)) || tier.id !== `T${index + 1}`
      || !text(tier.title, 80) || !text(tier.objective, 600) || !text(tier.message, 800)
      || typeof tier.can_start !== 'boolean' || tier.required_work_count !== 6 || tier.formal_ready !== false
      || !count(tier.eligible_pair_count) || !count(tier.distinct_work_count)) return false
    if (index >= 3) return tier.status === 'PLANNED' && tier.can_start === false && tier.eligible_pair_count === 0 && tier.distinct_work_count === 0
    if (tier.status === 'TRIAL_AVAILABLE') return tier.can_start === true && tier.eligible_pair_count >= 3 && tier.distinct_work_count >= 6
    return tier.status === 'INSUFFICIENT_MATERIAL' && tier.can_start === false
  })
}
