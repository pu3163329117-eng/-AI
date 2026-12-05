import { RecommendationQueue } from './RecommendationQueue'
import { errorMessage } from '../http'
import type { DailyMission, LearnerProfile, Lesson, ReviewSession } from '../types'
import type { ExitRisk } from '../usePageRoute'
import './readingHomePage.css'
import { InkScene } from '../motion/InkScene'
import { RepellingTitle } from '../motion/RepellingTitle'
import { TrainingRoundEntry, type HomeRoundState } from './TrainingRoundEntry'
import { useCallback, useRef, useState, type ReactNode } from 'react'

export type ReadingHomePageProps = {
  renderFirstReading?: (home: ReactNode, existing: boolean, waiting: boolean) => ReactNode
  activeSession: ReviewSession | null; historyLoading: boolean; historyError: string | null; onRetryHistory: () => void
  profile: LearnerProfile; lessons: Lesson[]; loading: boolean; catalogError: string | null
  onRetry: () => void; onStart: (lessonId: string) => void; onAssessment: () => void; onPractice: () => void
  onStartSession: (sessionId: string) => void; onRiskChange: (risk: ExitRisk) => void
  isStarting: boolean; error: string | null; mission: DailyMission | null; missionLoading: boolean; missionError: string | null
  inkMotion?: { enabled: boolean }
}

/** Visual composition only. Lesson selection and all writes remain owned by App. */
export function ReadingHomePage({ activeSession, historyLoading, historyError, onRetryHistory, profile, lessons, loading, catalogError, onRetry, onStart, onAssessment, onPractice, onStartSession, onRiskChange, isStarting, error, mission, missionLoading, missionError, inkMotion, renderFirstReading }: ReadingHomePageProps) {
  const risks = useRef<{ round: ExitRisk; recommendation: ExitRisk }>({ round: null, recommendation: null })
  const [riskValues, setRiskValues] = useState(risks.current)
  const updateRisk = useCallback((kind: 'round' | 'recommendation', risk: ExitRisk) => {
    if (risks.current[kind] === risk) return
    risks.current[kind] = risk
    setRiskValues({ ...risks.current })
    const values = Object.values(risks.current)
    onRiskChange(values.includes('working') ? 'working' : values.includes('uncertain') ? 'uncertain' : values.includes('dirty') ? 'dirty' : null)
  }, [onRiskChange])
  const roundRisk = useCallback((risk: ExitRisk) => updateRisk('round', risk), [updateRisk])
  const recommendationRisk = useCallback((risk: ExitRisk) => updateRisk('recommendation', risk), [updateRisk])
  const [selectedLessonId, selectLesson] = useState<string | null>(null)
  const [roundState, setRoundState] = useState<HomeRoundState>({ status: 'loading', active: null })
  const more = useRef<HTMLDetailsElement>(null)
  const todayLesson = lessons.find(lesson => lesson.id === selectedLessonId) ?? mission?.recommended_lesson ?? lessons[0]
  const round = roundState.active
  const resumeId = round?.current_session_id ?? activeSession?.session_id
  const needsRoundCheck = roundState.status === 'check'
  const waiting = roundState.status === 'loading' || (!round && historyLoading)
  const needsHistory = !round && !!historyError
  const busy = isStarting || !!riskValues.recommendation || !!riskValues.round
  function openMore() {
    if (!more.current) return
    more.current.open = true
    more.current.querySelector('summary')?.focus()
  }
  function startToday() {
    if (waiting || isStarting) return
    if (needsRoundCheck || riskValues.recommendation) { openMore(); return }
    if (needsHistory) { onRetryHistory(); return }
    if (busy) return
    if (resumeId) onStartSession(resumeId)
    else if (todayLesson && !loading && !catalogError) onStart(todayLesson.id)
  }
  const currentIndex = lessons.findIndex(lesson => lesson.id === todayLesson?.id)
  const otherLesson = lessons.slice(currentIndex + 1).concat(lessons.slice(0, currentIndex + 1))
    .find(lesson => lesson.source !== todayLesson?.source)
  const title = needsRoundCheck ? '核对已保存的训练' : needsHistory ? '读取学习进度' : resumeId ? (round ? '继续六篇训练' : activeSession?.source || '继续上次的文章') : todayLesson?.title
  const label = waiting ? '正在读取进度…' : needsRoundCheck || riskValues.recommendation ? '查看待确认的练习' : needsHistory ? '重新读取进度' : resumeId ? '继续学习' : '开始今天的练习'
  const stageLabel = profile.school_stage === 'JUNIOR' ? '初中' : '高中'
  const home = <main className="reading-home" aria-labelledby="home-title">
    <header className="reading-home-welcome"><p className="eyebrow">今日书房 · {stageLabel}分级</p><p>先判断词义，再从原文找依据。</p></header>
    <section className={`reading-home-today${inkMotion ? ' has-ink-scene' : ''}`} aria-label="今日阅读与任务">
      {inkMotion && <InkScene enabled={inkMotion.enabled} sceneKey="home" />}
      <div className="reading-home-current">
        <p className="eyebrow">今日任务</p>
        {(loading || catalogError || !title) && !resumeId && !needsRoundCheck && !needsHistory ? <>
          <h1 id="home-title">{loading ? '正在读取文章' : catalogError ? '文章暂时无法读取' : '暂无可练文章'}</h1>
          {loading ? <CatalogLoading /> : catalogError ? <CatalogError error={catalogError} onRetry={onRetry} /> : <CatalogEmpty stageLabel={stageLabel} />}
        </> : <>
          {inkMotion ? <RepellingTitle id="home-title" text={title || '读取学习进度'} enabled={inkMotion.enabled} /> : <h1 id="home-title">{title || '读取学习进度'}</h1>}
          <p className="reading-home-summary">{needsRoundCheck ? '先展开更多练习，核对原来的训练请求。'
            : needsHistory ? '暂时无法读取未完成训练，请重新读取。'
            : round ? `已完成 ${round.completed_questions} / 6 题 · 继续第 ${round.current_question} 题`
            : resumeId ? '回到上次已保存的位置，继续作答。'
            : `约 ${todayLesson?.estimated_minutes} 分钟 · 2 题 · 原文判断 + 跨篇迁移。`}</p>
          {!resumeId && !needsRoundCheck && !needsHistory && todayLesson && <p className="reading-home-meta">{todayLesson.source} · {todayLesson.difficulty}</p>}
          <div className="today-task-actions">
            <button className="button button-primary" type="button" disabled={waiting || isStarting || riskValues.round === 'working' || riskValues.recommendation === 'working'} onClick={startToday}>{label} <span aria-hidden="true">→</span></button>
            {!resumeId && !needsRoundCheck && !needsHistory && !waiting && otherLesson &&
              <button className="text-button" type="button" disabled={busy} onClick={() => selectLesson(otherLesson.id)}>换一篇</button>}
          </div>
        </>}
        {error && <p className="request-error" role="alert">无法开始训练：{error}</p>}

      </div>

      <aside className="reading-home-mission" aria-label="今日任务进度">
        {missionLoading ? <><p className="eyebrow">今日任务</p><strong>正在整理进度…</strong><p role="status">读取今天的训练记录。</p></> : missionError ? <><p className="eyebrow">今日任务</p><strong>进度暂不可用</strong><p>本次训练仍可正常开始。</p></> : mission ? <>
          <p className="eyebrow">今日任务 · {mission.mission_date.slice(5).replace('-', ' 月 ')} 日</p>
          <p className="reading-home-progress"><b>{mission.completed_sessions_today}</b><span> / {mission.target_completed_sessions} 次</span></p>
          <strong>{mission.completed ? '今天的任务已完成。' : '完成一节完整训练。'}</strong>
          {mission.target_completed_sessions > 0 && <progress value={Math.min(mission.completed_sessions_today, mission.target_completed_sessions)} max={mission.target_completed_sessions} aria-label={`今日已完成 ${mission.completed_sessions_today} / ${mission.target_completed_sessions} 次训练`} />}
          <p>{mission.completed ? '可以到复习页查看错题。' : '完成原文判断和跨篇迁移后计入进度。'}</p>
        </> : <><p className="eyebrow">今日任务</p><strong>完成一节完整训练。</strong><p>完成原文判断和跨篇迁移后计入进度。</p></>}
      </aside>
    </section>

    <details className="today-more" ref={more}>
      <summary>更多练习</summary>
      <TrainingRoundEntry profileId={profile.id} busy={isStarting || !!riskValues.recommendation} onOpen={onStartSession} onRiskChange={roundRisk} onHomeState={setRoundState} />
    <section className="reading-home-assessment" aria-labelledby="assessment-entry-title">
      <div><p className="eyebrow">能力试测 · 体验参考</p><h2 id="assessment-entry-title">先看看你的阅读起点。</h2><p>字词、句式、语境、篇章四维试测，可保存和继续。题目待审核，结果仅供体验，不改变当前课程分级。</p></div>
      <button type="button" className="button button-secondary" onClick={onAssessment}>进入能力试测 <span aria-hidden="true">→</span></button>
    </section>

    <RecommendationQueue profileId={profile.id} onAssessment={onAssessment} onPractice={onPractice} onStartSession={onStartSession} onRiskChange={recommendationRisk} externalBusy={isStarting || !!riskValues.round} />

    <section className="reading-home-catalog" aria-labelledby="catalog-title">
      <header><div><p className="eyebrow">原文与迁移 · 每组 2 题</p><h2 id="catalog-title">{stageLabel}文章短练习</h2></div>{!loading && !catalogError && lessons.length > 0 && <span>{lessons.length} 个可选练习</span>}</header>
      {loading ? <CatalogLoading compact /> : catalogError ? <CatalogError error={catalogError} onRetry={onRetry} compact /> : lessons.length === 0 ? <CatalogEmpty stageLabel={stageLabel} compact /> : <div className="reading-home-courses">
        {lessons.map((lesson, index) => <LessonCard key={lesson.id} lesson={lesson} index={index} current={lesson.id === todayLesson?.id} onStart={onStart} busy={isStarting || !!riskValues.round || !!riskValues.recommendation} />)}
      </div>}
    </section>
    </details>
  </main>
  const existing = !!(resumeId || needsRoundCheck || needsHistory || catalogError || riskValues.recommendation || profile.completed_levels > 0)
  return renderFirstReading ? renderFirstReading(home, existing, waiting || loading) : home
}

function CatalogLoading({ compact = false }: { compact?: boolean }) {
  return <div className={`reading-catalog-state${compact ? ' is-compact' : ''}`} aria-live="polite"><b>正在读取分级关卡…</b><p>正在为当前学习阶段整理可训练的文章。</p></div>
}
function CatalogError({ error, onRetry, compact = false }: { error: string; onRetry: () => void; compact?: boolean }) {
  return <div className={`reading-catalog-state${compact ? ' is-compact' : ''}`} role="alert"><b>暂时无法读取关卡目录。</b><p>{errorMessage(error)}</p><button type="button" className="text-button" onClick={onRetry}>重新读取 →</button></div>
}
function CatalogEmpty({ stageLabel, compact = false }: { stageLabel: string; compact?: boolean }) {
  return <div className={`reading-catalog-state${compact ? ' is-compact' : ''}`}><b>{stageLabel}分级暂未开放关卡。</b><p>关卡由教研内容发布后显示在这里，请稍后再来。</p></div>
}
function LessonCard({ lesson, index, current, onStart, busy }: { lesson: Lesson; index: number; current: boolean; onStart: (lessonId: string) => void; busy: boolean }) {
  return <article className="reading-home-course"><header><span>{String(index + 1).padStart(2, '0')}</span><small>{current ? '本次阅读' : lesson.difficulty}</small></header><h3>{lesson.title}</h3><p>{lesson.summary}</p>
    <footer><small>{lesson.source} · 约 {lesson.estimated_minutes} 分钟</small><button type="button" className="text-button" onClick={() => onStart(lesson.id)} disabled={busy}>{index === 0 ? '开始' : '选择'} →</button></footer>
  </article>
}
