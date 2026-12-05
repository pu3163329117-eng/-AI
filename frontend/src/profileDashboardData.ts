import { useEffect, useState } from 'react'
import { validateResponse } from './contracts'
import { errorMessage, RequestError, requestJson } from './http'
import { learningPathApi } from './learningPathApi'
import type { LearnerAbility } from './learningPath'
import { pendingRoundCreate, trainingRoundsApi } from './trainingRoundsApi'
import type { TrainingRound } from './trainingRounds'
import type { Achievements, DailyMission, LearningSummary, Mistake, ReviewSession } from './types'

export type Resource<T> = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; value: T }
export type DueReview = Mistake & { dueOn: string; sessionId: string; canPractice: boolean }
export type DashboardSession = ReviewSession & {progressLabel: string}
export type DashboardStudy = {
  summary: LearningSummary; due: DueReview[]; mistakeCount: number; unfinishedCount: number;
  unfinished: DashboardSession | null; recent: DashboardSession[]; learningDays: number;
  confirmedQuestions: number; confirmedMeanings: number; firstCorrect: number; firstAnswered: number;
  weeks: { start: string; completed: number }[]
}
export type ProfileDashboardData = {
  mission: Resource<DailyMission>; study: Resource<DashboardStudy>; round: Resource<TrainingRound | null>;
  ability: Resource<LearnerAbility>; achievements: Resource<Achievements>; roundRecoveryRequired: boolean; retry: () => void
}

const root = import.meta.env.VITE_API_ROOT ?? ''
const pathFor = (id: string, suffix: string) => '/api/v1/profiles/' + encodeURIComponent(id) + '/' + suffix
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const day = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
function invalid(): never { throw new RequestError('INVALID_RESPONSE', 200) }

async function checkedRead<T>(id: string, suffix: string, signal: AbortSignal): Promise<T> {
  const path = pathFor(id, suffix)
  const data = await requestJson<T>(root + path, { signal })
  if (!validateResponse(path, data)) invalid()
  return data
}

export function parseDashboardStudy(value: unknown, profileId: string): DashboardStudy {
  if (!object(value) || !object(value.dashboard) || !validateResponse(pathFor(profileId,'learning-summary'),value)) invalid()
  const data = value.dashboard
  if (data.profileId !== profileId || !Array.isArray(data.due) || !validateResponse(pathFor(profileId,'mistakes'),{mistakes:data.due})
    || !data.due.every(item => object(item) && day(item.dueOn) && typeof item.canPractice === 'boolean' && typeof item.sessionId === 'string' && item.sessionId.length > 0)
    || !count(data.unfinishedCount) || !count(data.mistakeCount) || !count(data.confirmedQuestions) || !count(data.confirmedMeanings)
    || !count(data.learningDays) || !count(data.firstAnswered) || !count(data.firstCorrect) || data.firstCorrect > data.firstAnswered
    || !Array.isArray(data.recent) || data.recent.length > 5
    || !data.recent.every(item => object(item) && typeof item.progressLabel === 'string')
    || !validateResponse(pathFor(profileId,'sessions'),{sessions:data.recent})
    || !validateResponse(pathFor(profileId,'sessions'),{sessions:data.unfinished === null ? [] : [data.unfinished]})
    || (data.unfinishedCount === 0) !== (data.unfinished === null)
    || (object(data.unfinished) && (data.unfinished.completed !== false || typeof data.unfinished.progressLabel !== 'string'))
    || !Array.isArray(data.weeks) || data.weeks.length !== 8
    || !data.weeks.every(week => object(week) && day(week.start) && count(week.completed))) invalid()
  return { ...data, summary: value.summary } as DashboardStudy
}

async function readStudy(id: string, signal: AbortSignal) {
  return parseDashboardStudy(await requestJson<unknown>(root + pathFor(id,'learning-summary?dashboard=true'), {signal}), id)
}
async function readMission(id: string, signal: AbortSignal) {
  return (await checkedRead<{mission: DailyMission}>(id, 'daily-mission', signal)).mission
}
async function readRound(id: string, signal: AbortSignal) {
  const value = await trainingRoundsApi.current(id, signal)
  if (value && value.profile_id !== id) invalid()
  return value
}
const readAchievements = (id: string, signal: AbortSignal) => checkedRead<Achievements>(id, 'achievements', signal)

function useResource<T>(profileId: string, attempt: number, read: (id: string, signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{owner: string; attempt: number; resource: Resource<T>} | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    function resolve(resource: Resource<T>) {
      if (!controller.signal.aborted) setResult({owner:profileId, attempt, resource})
    }
    read(profileId, controller.signal).then(value => resolve({state:'ready',value}))
      .catch(error => resolve({state:'error',message:errorMessage(error)}))
    return () => controller.abort()
  }, [profileId, attempt, read])
  return result?.owner === profileId && result.attempt === attempt ? result.resource : {state:'loading'} as const
}

export function useProfileDashboard(profileId: string): ProfileDashboardData {
  const [attempt, setAttempt] = useState(0)
  // The daily mission and review calendar both change at midnight in China.
  useEffect(() => {
    const dayMs = 86400000
    const delay = dayMs - ((Date.now() + 8 * 3600000) % dayMs)
    const timer = window.setTimeout(() => setAttempt(n => n + 1), delay)
    return () => window.clearTimeout(timer)
  }, [attempt])
  let roundRecoveryRequired = false
  try { roundRecoveryRequired = !!pendingRoundCreate(profileId) }
  catch { roundRecoveryRequired = true }
  return {
    mission: useResource(profileId, attempt, readMission), study: useResource(profileId, attempt, readStudy),
    round: useResource(profileId, attempt, readRound), ability: useResource(profileId, attempt, learningPathApi.ability),
    achievements: useResource(profileId, attempt, readAchievements), roundRecoveryRequired, retry: () => setAttempt(n => n + 1),
  }
}
