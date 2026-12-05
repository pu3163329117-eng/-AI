/** Recovery for the first encounter only. Scores and question progress remain in the training service. */
import { experienceTourApi } from './experienceTour'
import type { TourStep } from './experienceTour'
import { learningPathApi } from './learningPathApi'
import { startFirstReading } from './firstReadingApi'
import type { Lesson } from './types'

export type FirstReadingRecord =
  | { phase: 'plan' | 'start' | 'done' }
  | { phase: 'finish'; id?: string }
  | { phase: 'task' | 'training'; id: string }

export const guideStorageKey = (profileId: string) => 'wenyan.first-reading.v1.' + profileId

export function loadGuideRecord(profileId: string): FirstReadingRecord | null {
  const raw = localStorage.getItem(guideStorageKey(profileId))
  if (!raw) return null
  const item = JSON.parse(raw)
  if (item && ['plan', 'start', 'done'].includes(item.phase)) return { phase: item.phase }
  if (item?.phase === 'finish' && (item.id === undefined || (typeof item.id === 'string' && item.id.trim()))) {
    return { phase: 'finish', id: item.id }
  }
  if (item && ['task', 'training'].includes(item.phase) && typeof item.id === 'string' && item.id.trim()) {
    return { phase: item.phase, id: item.id }
  }
  throw new Error('导览恢复记录无法读取')
}

export function storeGuideRecord(profileId: string, record: FirstReadingRecord | null) {
  if (record) localStorage.setItem(guideStorageKey(profileId), JSON.stringify(record))
  else localStorage.removeItem(guideStorageKey(profileId))
}

export async function completeGuide(profileId: string, account: boolean, active: () => boolean, sessionId?: string) {
  if (!active()) return false
  const previous = loadGuideRecord(profileId)
  const id = sessionId ?? (previous?.phase === 'finish' ? previous.id : undefined)
  storeGuideRecord(profileId, { phase: 'finish', id })
  if (account) {
    // Each retry starts by reading the account. Never replay a write with an unknown outcome blindly.
    let state = await experienceTourApi.get()
    while (active() && !state.completed) {
      const complete = state.step === 3
      const step = Math.min(state.step + 1, 3) as TourStep
      state = await experienceTourApi.save(step, complete)
      if (state.step < step || (complete && !state.completed)) throw new Error('导览进度尚未确认')
    }
  }
  if (!active()) return false
  storeGuideRecord(profileId, { phase: 'done' })
  return true
}

// A legacy start whose response was lost must be reconciled on its original task.
// New first readings use the same published, stage-scoped catalogue as ordinary practice.
export async function launchGuide(profileId: string, lessons: Lesson[], active: () => boolean): Promise<string | null> {
  if (!active()) return null
  const prior = loadGuideRecord(profileId)
  if (prior?.phase === 'training') return prior.id
  if (prior?.phase === 'done' || prior?.phase === 'finish') return null
  if (prior?.phase === 'task') {
    try {
      const result = await learningPathApi.start(profileId, prior.id, 'first-reading-v1-start-' + prior.id)
      if (!active()) return null
      if (result.session.profile_id !== profileId || result.task.id !== prior.id
        || !lessons.some(lesson => lesson.id === result.task.lesson_id)) throw new Error('入门题回执与当前档案不符')
      storeGuideRecord(profileId, { phase: 'training', id: result.session_id })
      return result.session_id
    } catch (error) {
      if (!active()) return null
      if (!(error instanceof Error) || error.message !== 'RECOMMENDATION_TASK_NOT_FOUND') throw error
    }
  }
  storeGuideRecord(profileId, { phase: 'start' })
  try {
    const id = await startFirstReading(profileId)
    if (!active()) return null
    storeGuideRecord(profileId, { phase: 'training', id })
    return id
  } catch (error) {
    if (active() && error instanceof Error && error.message === 'NEXT_LESSON_NOT_FOUND') {
      storeGuideRecord(profileId, null)
      return null
    }
    throw error
  }
}
