import { validateResponse } from './contracts'
import { RequestError, requestJson } from './http'
import type { TrainingSession } from './types'

const path = '/api/v1/training/sessions'
export async function startFirstReading(profileId: string) {
  const response = await requestJson<{session_id: string; session: TrainingSession}>(
    (import.meta.env.VITE_API_ROOT ?? '') + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile_id: profileId, entry: 'FIRST_READING' }),
    })
  if (!validateResponse(path, response, 'POST') || response.session.profile_id !== profileId) {
    throw new RequestError('INVALID_RESPONSE', 200)
  }
  return response.session_id
}
