import { requestId } from './api'
import { requestJson, RequestError } from './http'
import { validTrainingRound, type TrainingRound } from './trainingRounds'
import type { StartableTrainingTier } from './trainingTiers'

const apiRoot = import.meta.env.VITE_API_ROOT ?? ''
async function read(path: string, init: RequestInit = {}): Promise<TrainingRound | null> {
  const value = await requestJson<{ round: unknown }>(`${apiRoot}${path}`, init)
  if (value.round === null) return null
  if (!validTrainingRound(value.round)) throw new RequestError('INVALID_RESPONSE', 200)
  return value.round
}
export const trainingRoundsApi = {
  current: (profileId: string, signal?: AbortSignal) => read(`/api/v1/profiles/${profileId}/training-rounds/current`, { signal }),
  forSession: (sessionId: string, signal?: AbortSignal) => read(`/api/v1/training/sessions/${sessionId}/round`, { signal }),
  create: async (profileId: string, key: string) => {
    const tier = roundCreateTier(key)
    const value = await read(`/api/v1/profiles/${profileId}/training-rounds`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: tier ? JSON.stringify({ training_tier: tier }) : '{}',
    })
    if (!value || value.profile_id !== profileId || (value.training_tier ?? null) !== tier) throw new RequestError('INVALID_RESPONSE', 200)
    return value
  },
}

/** Store only an opaque, profile-scoped request key, never answers/session cookies. */
export function roundCreateTier(key: string): StartableTrainingTier | null {
  if (!/^[a-zA-Z0-9-]{16,80}$/.test(key)) throw new RequestError('ROUND_RECOVERY_KEY_INVALID')
  if (!key.startsWith('tier-')) return null // Legacy opaque keys always restore the original {} request.
  const match = /^tier-(T[123])-[a-zA-Z0-9-]{16,68}$/.exec(key)
  if (!match) throw new RequestError('ROUND_RECOVERY_KEY_INVALID')
  return match[1] as StartableTrainingTier
}
export function pendingRoundCreate(profileId: string): { key: string; tier: StartableTrainingTier | null } | null {
  const key = sessionStorage.getItem(`wenyan.round-create.${profileId}`)
  return key ? { key, tier: roundCreateTier(key) } : null
}
export function roundCreateKey(profileId: string, store: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage, tier: StartableTrainingTier | null = null) {
  const slot = `wenyan.round-create.${profileId}`
  const old = store.getItem(slot)
  if (old) { roundCreateTier(old); return old }
  if (tier !== null && !['T1', 'T2', 'T3'].includes(tier)) throw new RequestError('ROUND_RECOVERY_KEY_INVALID')
  const key = tier ? `tier-${tier}-${requestId()}` : requestId()
  roundCreateTier(key)
  store.setItem(slot, key) // Refuse to write if recovery metadata cannot be retained.
  return key
}
export function clearRoundCreateKey(profileId: string): boolean {
  try { sessionStorage.removeItem(`wenyan.round-create.${profileId}`); return true }
  catch { return false } // Keep the original recovery key; never discard a confirmed receipt.
}
