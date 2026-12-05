import { useCallback, useEffect, useRef, useState } from 'react'
import { trainingRoundsApi, roundCreateKey, clearRoundCreateKey, pendingRoundCreate, roundCreateTier } from '../trainingRoundsApi'
import { roundError, type TrainingRound } from '../trainingRounds'
import { TrainingTierPicker } from './TrainingTierPicker'
import { trainingTierTitles, type TrainingTierId, type StartableTrainingTier } from '../trainingTiers'
import { uncertainWrite } from '../http'
import type { ExitRisk } from '../usePageRoute'
import './trainingRounds.css'

export type HomeRoundState = { status: 'loading' | 'ready' | 'check'; active: TrainingRound | null }
type Props = { onHomeState?: (value: HomeRoundState) => void; profileId: string; busy: boolean; onOpen: (sessionId: string) => void; onRiskChange: (risk: ExitRisk) => void }
export function TrainingRoundEntry(props: Props) { return <RoundEntry key={props.profileId} {...props} /> }
function RoundEntry({ profileId, busy, onOpen, onRiskChange, onHomeState }: Props) {
  const [round, setRound] = useState<TrainingRound | null>(null)
  const [loading, setLoading] = useState(true)
  const [writing, setWriting] = useState(false)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const [notice, setNotice] = useState('')
  const [tier, setTier] = useState<TrainingTierId | null>(null)
  const [availability, setAvailability] = useState<{ tier: TrainingTierId | null; canStart: boolean }>({ tier: null, canStart: true })
  const [pending, setPending] = useState(false)
  const [recoveryInvalid, setRecoveryInvalid] = useState(false)
  const lock = useRef(false)
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { onRiskChange(writing ? 'working' : uncertain ? 'uncertain' : null) }, [writing, uncertain, onRiskChange])
  useEffect(() => () => onRiskChange(null), [onRiskChange])
  useEffect(() => {
    try {
      const original = pendingRoundCreate(profileId)
      if (original) { setTier(original.tier); setPending(true); setUncertain(true) }
    } catch (reason) {
      // Invalid retained keys cannot be discarded or reinterpreted as a new request.
      if (reason instanceof Error && reason.message === 'ROUND_RECOVERY_KEY_INVALID') {
        setRecoveryInvalid(true); setPending(true); setError(roundError(reason))
      }
      // Unavailable storage still fails closed before any network write.
    }
  }, [profileId])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError('')
    trainingRoundsApi.current(profileId, controller.signal).then(value => {
      if (controller.signal.aborted) return
      if (value && value.profile_id !== profileId) throw new Error('INVALID_RESPONSE')
      setRound(value); setLoading(false)
      // A read is not proof that an unknown POST failed. Its original key stays.
    }).catch(reason => { if (!controller.signal.aborted) { setLoading(false); setError(roundError(reason)) } })
    return () => controller.abort()
  }, [profileId, readAttempt])
  const updateAvailability = useCallback((selected: TrainingTierId | null, canStart: boolean) => {
    setAvailability(previous => previous.tier === selected && previous.canStart === canStart ? previous : { tier: selected, canStart })
  }, [])
  const active = round?.status === 'IN_PROGRESS'
  useEffect(() => {
    const status = loading ? 'loading' : error || pending || uncertain || recoveryInvalid ? 'check' : 'ready'
    onHomeState?.({ status, active: active ? round : null })
  }, [onHomeState, loading, error, pending, uncertain, recoveryInvalid, active, round])
  const targetReady = tier === null || availability.tier === tier && availability.canStart
  function selectTier(selected: TrainingTierId | null) {
    if (busy || writing || loading || pending || active || recoveryInvalid || lock.current) return
    setTier(selected); setAvailability({ tier: selected, canStart: selected === null }); setError(''); setNotice('')
  }
  async function start() {
    if (busy || loading || lock.current || recoveryInvalid || error && !uncertain || !active && !uncertain && !targetReady) return
    if (round?.status === 'IN_PROGRESS' && round.current_session_id && !uncertain) { onOpen(round.current_session_id); return }
    lock.current = true; setWriting(true); setError(''); setNotice('')
    try {
      const key = roundCreateKey(profileId, undefined, tier as StartableTrainingTier | null)
      const originalTier = roundCreateTier(key)
      setTier(originalTier); setPending(true)
      const value = await trainingRoundsApi.create(profileId, key)
      if (!alive.current) return
      setRound(value); setUncertain(false)
      if (clearRoundCreateKey(profileId)) setPending(false)
      else setNotice('训练已确认保存。恢复标识暂时无法清除，目标保持锁定；下次进入时可用原请求核对，不会重复创建。')
      setWriting(false); onRiskChange(null) // Confirmed receipt releases this operation before guarded navigation.
      if (value.current_session_id) onOpen(value.current_session_id)
      else setNotice('刚才那轮已经完成，记录已找回。再次点击即可开始新一轮。')
    } catch (reason) {
      if (!alive.current) return
      const conflict = reason instanceof Error && ['ROUND_OTHER_TIER_ACTIVE', 'ROUND_IDEMPOTENCY_CONFLICT'].includes(reason.message)
      const invalidRecovery = reason instanceof Error && reason.message === 'ROUND_RECOVERY_KEY_INVALID'
      const unknown = uncertainWrite(reason) || conflict
      setUncertain(unknown)
      setError(conflict ? roundError(reason) : unknown ? '创建结果尚未确认。已保留原请求，核对时使用同一标识，不会重复创建或发积分。' : roundError(reason))
      if (invalidRecovery) { setRecoveryInvalid(true); setPending(true) }
      else if (!unknown && clearRoundCreateKey(profileId)) setPending(false)
      if (conflict) { setNotice(roundError(reason)); setReadAttempt(n => n + 1) } // Only a GET; never retry with a different target.
    } finally { lock.current = false; if (alive.current) setWriting(false) }
  }
  const blocked = busy || writing || loading
  return <section className="training-round-entry" aria-label="六篇六题训练" aria-busy={loading || writing}>
    <p className="eyebrow">一轮六题 · 六篇不同文章</p>
    <p>每次只做一道。保存并核验后继续；推断理由选填，原文和字词注释随时可查。</p>
    <TrainingTierPicker profileId={profileId} value={active && !pending ? round.training_tier ?? null : tier} disabled={blocked || pending || !!active || recoveryInvalid} onChange={selectTier} onAvailabilityChange={updateAvailability} />
    {active && <p>原轮目标：{round.training_tier ? `${round.training_tier} · ${trainingTierTitles[round.training_tier]}` : '综合六题'}。已完成 {round.completed_questions} / 6 题，继续第 {round.current_question} 题；不会替换原轮。</p>}
    {pending && <p role="status">原请求目标：{tier ? `${tier} · ${trainingTierTitles[tier]}` : '综合六题'}；核对完成前不能改选。</p>}
    {recoveryInvalid && <p role="alert">原请求恢复标识无法识别，已停止新建。请保留当前页面并联系内测负责人。</p>}
    {active && uncertain && round.current_session_id && <button type="button" className="button button-secondary" disabled={blocked} onClick={() => {
      setUncertain(false); onRiskChange(null)
      if (round.current_session_id) onOpen(round.current_session_id)
    }}>继续已读回的原轮（保留原请求标识）</button>}
    <button type="button" className="button button-primary" disabled={blocked || recoveryInvalid || !!error && !uncertain || !active && !uncertain && !targetReady} onClick={() => void start()}>
      {loading ? '正在读取本轮进度…' : writing ? '正在确认本轮训练…' : uncertain ? '核对原请求并继续' : active ? '继续六题训练' : tier ? `开始 ${tier} 六题试练` : '开始六题训练'} <span aria-hidden="true">→</span>
    </button>
    {error && <div role="alert"><p>{error}</p><button type="button" className="text-button" disabled={blocked} onClick={() => setReadAttempt(n => n + 1)}>重新读取进度</button></div>}
    {notice && <p role="status">{notice}</p>}
    <small>题目与释义仍在教研核对，属于内测练习，不作正式能力定级。积分沿用每组两题完成后的规则。</small>
  </section>
}
