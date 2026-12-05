import { useEffect, useId, useState } from 'react'
import { trainingTiersApi } from '../trainingTiersApi'
import { trainingTierTitles, type TrainingTierId, type TrainingTiers } from '../trainingTiers'
import './trainingTierPicker.css'

type Props = {
  profileId: string; value: TrainingTierId | null; disabled: boolean
  onChange: (tier: TrainingTierId | null) => void
  onAvailabilityChange: (tier: TrainingTierId | null, canStart: boolean) => void
}
/** A compact, explicitly selected task target; it never changes a learner level. */
export function TrainingTierPicker({ profileId, value, disabled, onChange, onAvailabilityChange }: Props) {
  const [catalog, setCatalog] = useState<TrainingTiers | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const detailId = useId()
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setFailed(false); setCatalog(null)
    trainingTiersApi.read(profileId, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setCatalog(result); setLoading(false)
    }).catch(() => { if (!controller.signal.aborted) { setFailed(true); setLoading(false) } })
    return () => controller.abort()
  }, [profileId, attempt])
  const selected = catalog?.tiers.find(tier => tier.id === value)
  const canStart = value === null || !loading && !failed && selected?.can_start === true
  useEffect(() => { onAvailabilityChange(value, canStart) }, [value, canStart, onAvailabilityChange])
  return <div className="training-tier-picker">
    <fieldset disabled={disabled} aria-describedby={detailId}>
      <legend>选择训练目标 <small>试行阶梯，不是能力等级</small></legend>
      <div className="training-tier-options">
        <label className={value === null ? 'is-selected' : ''}><input type="radio" name={detailId} value="mixed" checked={value === null} onChange={() => onChange(null)} /><span>综合六题</span></label>
        {(['T1', 'T2', 'T3', 'T4', 'T5'] as const).map(id => <label key={id} className={value === id ? 'is-selected' : ''}>
          <input type="radio" name={detailId} value={id} checked={value === id} onChange={() => onChange(id)} />
          <span><b>{id}</b> {trainingTierTitles[id]}<small>{catalog?.tiers.find(tier => tier.id === id)?.status === 'TRIAL_AVAILABLE' ? '词义试练' : id === 'T4' || id === 'T5' ? '筹备中' : loading ? '读取中' : failed ? '待读取' : '材料待补'}</small></span>
        </label>)}
      </div>
    </fieldset>
    <div id={detailId} className="training-tier-detail" aria-live="polite">
      {value === null ? <p>沿用现有综合训练；每轮六题来自六个不同作品。</p> : loading ? <p>正在核对 {value} 的本学段可用材料…</p> : failed ? <p>阶梯材料暂时无法读取，未切换你的训练目标；可重新读取或明确选择综合六题。</p> : selected ? <>
        <p><strong>{value} · {selected.title}</strong>：{selected.objective}</p>
        <p>{selected.message}</p>
        {selected.status !== 'PLANNED' && <small>本学段候选配对 {selected.eligible_pair_count} 组 · 涉及 {selected.distinct_work_count} 个作品；开轮仍需服务端核对六篇不重复。不是已审库存。</small>}
        {!selected.can_start && <button type="button" className="text-button" disabled={disabled} onClick={() => onChange(null)}>返回综合六题</button>}
      </> : <p>该阶材料尚不可用，请重新读取。</p>}
      {failed && <button type="button" className="text-button" disabled={disabled || loading} onClick={() => setAttempt(n => n + 1)}>重新读取训练阶梯</button>}
    </div>
    <small className="training-tier-boundary">T1—T3 首轮只接词义判断试练；T4、T5 筹备中。未审校及新题型边界不变，不自动晋级，也不改正式等级。</small>
  </div>
}
