import { useEffect, useRef, useState } from 'react'
import { GuidedTrainingPage, type GuidedTrainingProps } from './GuidedTrainingPage'
import { trainingRoundsApi } from '../trainingRoundsApi'
import { roundError, roundSessionQuestion, type TrainingRound } from '../trainingRounds'
import './trainingRounds.css'
import { QuestionReview } from './QuestionReview'

type Props = GuidedTrainingProps & { profileId: string; onOpenSession: (sessionId: string) => void }
export function RoundTrainingPage(props: Props) { return <RoundTraining key={props.sessionId} {...props} /> }
function RoundTraining(props: Props) {
  const { sessionId, session, profileId, onOpenSession } = props
  const [round, setRound] = useState<TrainingRound | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const navigated = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError('')
    trainingRoundsApi.forSession(sessionId, controller.signal).then(value => {
      if (controller.signal.aborted) return
      if (value && (value.profile_id !== profileId || !value.sessions.some(s => s.session_id === sessionId))) throw new Error('INVALID_RESPONSE')
      setRound(value); setLoading(false)
    }).catch(reason => { if (!controller.signal.aborted) { setError(roundError(reason)); setLoading(false) } })
    return () => controller.abort()
  }, [sessionId, profileId, session.state_version, attempt])
  useEffect(() => {
    // Only after a confirmed completion and read-back. Never write on mount.
    if (!session.completed || !round || loading || error || props.busy || props.recoveryNeeded || navigated.current
      || round.status !== 'IN_PROGRESS' || !round.current_session_id || round.current_session_id === sessionId) return
    const thisItem = round.sessions.find(s => s.session_id === sessionId)
    if (!thisItem?.completed) return
    navigated.current = true
    onOpenSession(round.current_session_id)
  }, [round, session.completed, loading, error, props.busy, props.recoveryNeeded, onOpenSession, sessionId])
  const question = round ? roundSessionQuestion(round, sessionId, session.stage) : null
  const index = round?.sessions.findIndex(item => item.session_id === sessionId) ?? -1
  const prior = round && index > 0 ? round.sessions[index - 1] : undefined
  const hasConfirmedQuestion = session.completed || session.stage === 'TRANSFER' || session.transfer_ready
  const reviewId = hasConfirmedQuestion ? sessionId : prior?.completed ? prior.session_id : null
  const summary: GuidedTrainingProps['renderSummary'] = value => {
    if (loading) return <section aria-live="polite"><h1 id="summary-title">本组已保存。</h1><p>正在读取下一题…</p></section>
    if (error) return <section role="alert"><h1 id="summary-title">进度已保留。</h1><p>{error}</p><button className="button button-primary" onClick={() => setAttempt(n => n + 1)}>重新读取下一题</button></section>
    if (!round) return props.renderSummary(value)
    if (round.status === 'IN_PROGRESS') return <section><h1 id="summary-title">本组已完成，继续下一组。</h1><p>已保存 {round.completed_questions} / 6 题。</p><button className="button button-primary" disabled={props.busy} onClick={() => { if (round.current_session_id) onOpenSession(round.current_session_id) }}>继续第 {round.current_question} 题 →</button></section>
    return <section className="training-round-summary"><p className="eyebrow">六篇六题 · 本轮完成</p><h1 id="summary-title" tabIndex={-1}>六次判断，读过六篇。</h1><p>本轮六题已保存。共完成三组两题练习，积分已按原规则逐组结算，这里不重复加分。</p>
      <details><summary>回看本轮六篇文章</summary><ol>{round.articles.map(article => <li key={article.canonical_work_id}>{article.source}</li>)}</ol></details>
      <p>本轮属于内测练习，不能据此认定正式能力等级。</p><button type="button" className="button button-primary" onClick={props.onReturnHome}>返回今日训练</button>
    </section>
  }
  return <>
    <div className="training-round-progress" aria-live="polite">
      {round?.training_tier && <span>{round.training_tier} 词义试练 · 非正式定级 · </span>}
      {loading && !round ? '正在读取六题进度…' : round && question ? `本轮第 ${question} / 6 题 · 六篇不同文章 · 已完成 ${round.completed_questions} 题` : error ? '轮次进度暂不可用，原题和已保存记录保留' : '单篇双题练习 · 历史入口保留'}
      {round && <progress value={round.completed_questions} max={6} aria-label={`本轮已完成${round.completed_questions}道，共六道题`} />}
      {error && <button type="button" className="text-button" disabled={props.busy} onClick={() => setAttempt(n => n + 1)}>重新读取轮次</button>}
    </div>
    {reviewId && <QuestionReview key={reviewId} sessionId={reviewId} revision={reviewId === sessionId ? String(session.stage) + ':' + String(session.completed) + ':' + String(session.summary_ready) : 'previous'} />}
    <GuidedTrainingPage {...props} progressLabel={round && question ? `第 ${question} / 6 题` : undefined}
      isFinalQuestion={!error && (round ? question === 6 : !loading && session.stage === 'TRANSFER')} renderSummary={summary} />
  </>
}
