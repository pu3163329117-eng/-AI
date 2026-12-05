import { requestJson, RequestError } from './http'
import { validTrainingTiers, type TrainingTiers } from './trainingTiers'

const apiRoot = import.meta.env.VITE_API_ROOT ?? ''
export const trainingTiersApi = {
  async read(profileId: string, signal?: AbortSignal): Promise<TrainingTiers> {
    const value = await requestJson<unknown>(`${apiRoot}/api/v1/profiles/${profileId}/training-tiers`, { signal })
    if (!validTrainingTiers(value)) throw new RequestError('INVALID_RESPONSE', 200)
    return value
  },
}
