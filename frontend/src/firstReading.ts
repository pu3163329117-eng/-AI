/** Recovery for the first encounter only. Scores and question progress remain in the training service. */
import { experienceTourApi } from './experienceTour'
import type { TourStep } from './experienceTour'
import { learningPathApi } from './learningPathApi'
import type { Lesson } from './types'

export type FirstReadingRecord =
  | { phase: 'plan' | 'done' }
  | { phase: 'finish'; id?: string }
  | { phase: 'task' | 'training'; id: string }

export const guideStorageKey = (profileId: string) => 'wenyan.first-reading.v1.' + profileId

export function loadGuideRecord(profileId: string): FirstReadingRecord | null {
  const raw = localStorage.getItem(guideStorageKey(profileId))
  if (!raw) return null
  const item = JSON.parse(raw)
  if (item && ['plan', 'done'].includes(item.phase)) return { phase: item.phase }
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

// Mutating calls below only run after the student presses Start or explicitly reconciles a pending start.
// The existing service scopes receipts to profile and operation. Stable keys also cover reloads and two tabs.
export async function launchGuide(profileId: string, lessons: Lesson[], active: () => boolean): Promise<string | null> {
  if (!active()) return null
  const prior = loadGuideRecord(profileId)
  if (prior?.phase === 'training') return prior.id
  if (prior?.phase === 'done' || prior?.phase === 'finish') return null
  let taskId = prior?.phase === 'task' ? prior.id : null
  if (!taskId) {
    let plan = await learningPathApi.recommendations(profileId)
    if (!active()) return null
    if (!plan) {
      storeGuideRecord(profileId, { phase: 'plan' })
      await learningPathApi.generate(profileId, null, 'first-reading-v1-plan', true)
      if (!active()) return null
      // An idempotent receipt can predate a later plan edit. Always select from the current plan.
      plan = await learningPathApi.recommendations(profileId)
      if (!active()) return null
    }
    const task = plan?.tasks.find(item =>
      (item.status === 'READY' || item.status === 'IN_PROGRESS') && lessons.some(lesson => lesson.id === item.lesson_id))
    if (!task) { storeGuideRecord(profileId, null); return null }
    taskId = task.id
    storeGuideRecord(profileId, { phase: 'task', id: taskId })
  }
  const result = await learningPathApi.start(profileId, taskId, 'first-reading-v1-start-' + taskId)
  if (!active()) return null
  if (result.session.profile_id !== profileId || result.task.id !== taskId
    || !lessons.some(lesson => lesson.id === result.task.lesson_id)) throw new Error('入门题回执与当前档案不符')
  storeGuideRecord(profileId, { phase: 'training', id: result.session_id })
  return result.session_id
}
