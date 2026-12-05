import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { experienceTourApi } from '../experienceTour'
import { completeGuide, launchGuide, loadGuideRecord, storeGuideRecord } from '../firstReading'
import { FirstReadingGuide } from './FirstReadingGuide'
import type { Lesson, TrainingSession } from '../types'

type Props = {
  profileId: string
  account: boolean
  existing: boolean
  waiting: boolean
  lessons: Lesson[]
  onOpen: (sessionId: string) => void
  children: ReactNode
}

type Screen = 'loading' | 'guide' | 'home' | 'read-error' | 'start-error' | 'finish-error'

/** Keep the real home mounted under the guide: its unfinished-session and round guards stay authoritative. */
export function FirstReadingGate({ profileId, account, existing, waiting, lessons, onOpen, children }: Props) {
  const [screen, setScreen] = useState<Screen>('loading')
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const alive = useRef(false)
  const lock = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    const controller = new AbortController()
    setScreen('loading'); setError(null)
    async function read() {
      const local = loadGuideRecord(profileId)
      const done = account ? (await experienceTourApi.get(controller.signal)).completed : local?.phase === 'done'
      if (controller.signal.aborted) return
      if (account && !done && local?.phase === 'done') storeGuideRecord(profileId, null)
      if (done || local?.phase === 'training') setScreen('home')
      else if (local?.phase === 'finish') setScreen('finish-error')
      else if (local?.phase === 'plan' || local?.phase === 'task') setScreen('start-error')
      else setScreen('guide')
    }
    void read().catch(() => {
      if (!controller.signal.aborted) { setScreen('read-error'); setError('暂时无法读取导览进度，请重新核对。') }
    })
    return () => controller.abort()
  }, [profileId, account, attempt])

  async function act(finish: boolean) {
    if (lock.current || !alive.current) return
    lock.current = true; setBusy(true); setError(null)
    const active = () => alive.current
    try {
      if (finish) {
        if (await completeGuide(profileId, account, active) && active()) setScreen('home')
      } else {
        const id = await launchGuide(profileId, lessons, active)
        if (!active()) return
        if (id) onOpen(id)
        else { setUnavailable(true); setScreen('guide') }
      }
    } catch (failure) {
      if (!active()) return
      if (!finish && failure instanceof Error && ['RECOMMENDATION_TASK_UNAVAILABLE', 'RECOMMENDATION_TASK_NOT_FOUND', 'RECOMMENDATION_DISABLED'].includes(failure.message)) {
        storeGuideRecord(profileId, null); setUnavailable(true); setScreen('guide')
        setError('入门题已更新，当前任务暂不可开始。可以跳过引导，去今日学习。')
      } else {
        setScreen(finish ? 'finish-error' : 'start-error')
        setError(finish ? '导览进度尚未确认，请重新核对。' : '入门题暂未确认。请核对刚才的操作，以找回同一次练习。')
      }
    } finally { lock.current = false; if (active()) setBusy(false) }
  }

  // An existing route, practice or uncertain home operation always retains its original entry.
  const recover = screen === 'start-error' || screen === 'finish-error'
  const home = screen === 'home' || (existing && !recover && !busy)
  return <>{!home && (screen === 'loading' || waiting ? <main className="loading-page" role="status">正在读取学习进度…</main> :
    <FirstReadingGuide busy={busy} unavailable={unavailable || lessons.length === 0} error={error}
      onStart={() => void act(false)} onSkip={() => void act(true)}
      onRecheck={screen === 'read-error' ? () => setAttempt(value => value + 1)
        : recover ? () => void act(screen === 'finish-error') : undefined} />)}
    <div hidden={!home}>{children}</div></>
}

/** Only a server-confirmed first question in the guide's own session may finish this tutorial automatically. */
export function FirstReadingReceipt({ profileId, account, sessionId, session }: {
  profileId: string; account: boolean; sessionId: string; session: TrainingSession
}) {
  const [error, setError] = useState(false)
  const [checking, setChecking] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const confirmed = session.profile_id === profileId && (session.stage === 'TRANSFER' || session.completed)
  useEffect(() => {
    if (!confirmed) return
    let live = true
    async function finish() {
      const saved = loadGuideRecord(profileId)
      if (saved?.phase === 'finish' && saved.id === sessionId && attempt === 0) {
        if (live) setError(true)
        return
      }
      if (!saved || !('id' in saved) || saved.id !== sessionId || (saved.phase !== 'training' && saved.phase !== 'finish')) return
      if (await completeGuide(profileId, account, () => live, sessionId) && live) setError(false)
    }
    void Promise.resolve().then(() => { if (live) return finish() })
      .catch(() => { if (live) setError(true) })
      .finally(() => { if (live) setChecking(false) })
    return () => { live = false }
  }, [confirmed, profileId, sessionId, account, attempt])
  return error ? <aside aria-label="导览进度"><p role="status">本题已保存，导览进度仍需核对。</p>
    <button type="button" className="text-button" disabled={checking} onClick={() => { setChecking(true); setAttempt(value => value + 1) }}>
      {checking ? '正在核对…' : '重新核对导览进度'}</button></aside> : null
}
