import { useId, useState, type CSSProperties, type ReactNode } from 'react'
import type { LearnerProfile } from '../types'
import type { Page } from '../navigation'
import { useProfileDashboard, type DashboardStudy, type ProfileDashboardData } from '../profileDashboardData'
import { LearnerWorkspace, type WorkspaceTab } from './LearnerWorkspace'
import './learnerDashboard.css'

type DashboardData = ProfileDashboardData
type DashboardProps = {
  profile: LearnerProfile
  links: ReactNode
  onOpenSession: (id: string) => void
  onStartLesson: (id: string) => void
  onOpenReview: (tab: 'mistakes' | 'sessions') => void
  onNavigate: (page: Page) => void
  onReplayTour: () => void
  onProfileUpdated?: (profile: LearnerProfile) => void
  onLogout?: () => void
  busy?: boolean
  startError?: string | null
}
type ViewProps = DashboardProps & { data: DashboardData }

function recordTime(value: string | null) {
  if (!value) return ''
  const normalized = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value) ? value + 'Z' : value
  const date = new Date(normalized)
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' })
    : ''
}

function ReadState({ state, retry, label }: { state: 'loading' | 'error'; retry: () => void; label: string }) {
  return state === 'loading' ? <p role="status">正在读取{label}…</p> :
    <div className="learner-dashboard__read-error"><p role="status">{label}暂时无法读取。</p><button className="ledger-link" type="button" onClick={retry}>重试读取{label}</button></div>
}

function Today({ data, busy, onStartLesson, onOpenSession, onNavigate, startError }: ViewProps) {
  const mission = data.mission.state === 'ready' ? data.mission.value : null
  const round = data.round.state === 'ready' && data.round.value?.status === 'IN_PROGRESS' ? data.round.value : null
  const study = data.study.state === 'ready' ? data.study.value : null
  const last = study?.unfinished
  const recommended = mission?.recommended_lesson
  const waiting = data.round.state === 'loading' || data.study.state === 'loading'
  const needsRead = data.round.state === 'error' || data.study.state === 'error'
  let title: string, label: string, caption: string, action: () => void
  if (data.roundRecoveryRequired) {
    title = '先核对上次的训练'; caption = '回到今日页，核对六题训练的保存结果。'; label = '去核对进度'; action = () => onNavigate('home')
  } else if (waiting || needsRead) {
    title = waiting ? '正在读取上次进度' : '上次进度暂时无法读取'; caption = '读取后可以回到已保存的位置。'
    label = waiting ? '正在读取…' : '重试读取进度'; action = data.retry
  } else if (round?.current_session_id) {
    const id = round.current_session_id
    title = round.articles[(round.current_question ?? 1) - 1]?.source || '继续一轮六题'
    caption = `一轮 6 题 · 已完成 ${round.completed_questions} 题，接下来是第 ${round.current_question} 题。`
    label = '继续学习'; action = () => onOpenSession(id)
  } else if (last) {
    title = last.source; caption = last.progressLabel + ' · 进度已保存。'; label = '继续学习'; action = () => onOpenSession(last.session_id)
  } else if (recommended) {
    title = recommended.title; caption = `${recommended.source} · 约 ${recommended.estimated_minutes} 分钟 · 原文与迁移共 2 题`
    label = mission?.completed ? '再练一组' : '开始今天的练习'; action = () => onStartLesson(recommended.id)
  } else if (!mission) {
    title = data.mission.state === 'loading' ? '正在读取今日任务' : '今日任务暂时无法读取'; caption = '读取任务后即可开始练习。'
    label = data.mission.state === 'loading' ? '正在读取…' : '重试今日任务'; action = data.retry
  } else {
    title = mission.completed ? '今日目标已完成' : '挑一篇文章，开始练习'
    caption = '到选文页查看当前学段的可练篇目。'; label = '去选文'; action = () => onNavigate('practice')
  }
  const target = mission?.target_completed_sessions
  const left = mission ? Math.max(0, mission.target_completed_sessions - mission.completed_sessions_today) : 0
  return <section className="learner-dashboard__today" aria-labelledby="dashboard-today">
    <div className="learner-dashboard__today-copy"><p className="ledger-label" id="dashboard-today">今日任务</p>
      <h2>{title}</h2><p>{caption}</p>
      <div className="learner-dashboard__actions"><button className="button button-primary" type="button"
        disabled={busy || (waiting && !data.roundRecoveryRequired) || label === '正在读取…'} onClick={action}>
        {busy ? '正在进入…' : label} <span aria-hidden="true">→</span></button>
        {!waiting && !needsRead && !data.roundRecoveryRequired && !round && !last && recommended &&
          <button className="ledger-link" type="button" disabled={busy} onClick={() => onNavigate('practice')}>换一篇</button>}</div>
      {startError && <p className="ledger-error" role="alert">{startError}</p>}
    </div>
    {mission && target && target > 0 ? <div className="learner-dashboard__goal" aria-label={`今日完成 ${mission.completed_sessions_today} 次，目标 ${target} 次`}>
      <span className="learner-dashboard__ring" style={{'--progress': `${Math.min(1, mission.completed_sessions_today / target) * 100}%`} as CSSProperties}>
        <strong>{mission.completed_sessions_today}</strong><span>/ {target} 次</span></span>
      <span>{left ? `还差 ${left} 次完整训练` : '今日目标已完成'}</span>
    </div> : (last || round) && data.mission.state !== 'ready' && <ReadState state={data.mission.state} retry={data.retry} label="今日目标" />}
  </section>
}

function DueActions({ study, busy, onOpenSession, onStartLesson }: Pick<ViewProps, 'busy' | 'onOpenSession' | 'onStartLesson'> & { study: DashboardStudy }) {
  if (!study.due.length) return <p>今天没有到期的复习。</p>
  return <ul className="ledger-due-list">{study.due.map(item => <li key={JSON.stringify([item.lesson_id, item.sessionId, item.variable, item.source, item.passage])}>
    <div><b>{item.variable}</b><span>{item.source} · {item.dueOn} 到期</span>
      {item.passage && <blockquote>{item.passage}</blockquote>}
    </div>
    <button type="button" className="ledger-link" disabled={item.canPractice && busy}
      aria-label={`${item.canPractice ? '从第 1 题开始重练' : '查看原训练记录'} · ${item.source}「${item.variable}」`}
      onClick={() => item.canPractice ? onStartLesson(item.lesson_id) : onOpenSession(item.sessionId)}>
      {item.canPractice ? '从第 1 题开始重练' : '查看原训练记录'} <span aria-hidden="true">→</span></button>
  </li>)}</ul>
}

function Tasks(props: ViewProps) {
  const {data,onOpenSession,onOpenReview} = props
  const [showDue, setShowDue] = useState(false)
  const dueListId = useId()
  const study = data.study.state === 'ready' ? data.study.value : null
  const round = data.round.state === 'ready' && data.round.value?.status === 'IN_PROGRESS' ? data.round.value : null
  const last = round?.current_session_id ? null : study?.unfinished ?? study?.recent[0]
  const lastId = round?.current_session_id ?? last?.session_id
  return <section className="learner-dashboard__tasks" aria-label="学习待办">
    <article className="learner-dashboard__task"><h3>到期复习</h3>
      {study ? <><strong>{study.due.length}<small> 项</small></strong>
        {study.due.length ? <><p>{study.due.slice(0, 2).map(item => '「' + item.variable + '」').join('、')}</p>
          <button className="ledger-link" aria-controls={dueListId} aria-expanded={showDue} type="button" onClick={() => setShowDue(value => !value)}>{showDue ? '收起词句' : '查看到期词句'}</button></> : <p>今天没有到期的复习。</p>}
      </> : <ReadState state={data.study.state === 'error' ? 'error' : 'loading'} retry={data.retry} label="到期复习" />}</article>
    <article className="learner-dashboard__task"><h3>上次学到</h3>
      {data.roundRecoveryRequired ? <button type="button" className="ledger-link" onClick={() => props.onNavigate('home')}>去今日核对进度</button> :
        data.round.state !== 'ready' ? <ReadState state={data.round.state} retry={data.retry} label="训练进度" /> :
        round || study ? lastId ? <><b>{round ? round.articles[(round.current_question ?? 1)-1]?.source : last?.source}</b>
          <p>{round ? `一轮 6 题 · 第 ${round.current_question} 题` : last?.progressLabel}</p>
          {study && (round || study.unfinishedCount > 0) && <p>{study.unfinishedCount + (round ? 1 : 0)} 组未完成</p>}
          <button className="ledger-link" type="button" onClick={() => onOpenSession(lastId)}>{last?.completed ? '回看上次训练' : '回到上次位置'} <span aria-hidden="true">→</span></button></> :
          <p>开始第一题后，可以从这里接着学。</p> : <ReadState state={data.study.state === 'error' ? 'error' : 'loading'} retry={data.retry} label="训练记录" />}</article>
    <article className="learner-dashboard__task"><h3>错题本</h3>
      {study ? <><strong>{study.mistakeCount}<small> 项</small></strong>
        {study.mistakeCount > 0 ? <button type="button" className="ledger-link" onClick={() => onOpenReview('mistakes')}>查看错题 <span aria-hidden="true">→</span></button> : <p>目前没有错题记录。</p>}</> :
        <ReadState state={data.study.state === 'error' ? 'error' : 'loading'} retry={data.retry} label="错题" />}</article>
    <div className="ledger-due-expanded" id={dueListId} hidden={!showDue || !study?.due.length}>
      {showDue && study && study.due.length > 0 && <><h3>到期词句</h3><DueActions {...props} study={study} busy={props.busy || data.roundRecoveryRequired || data.round.state !== 'ready'}/></>}
    </div>
  </section>
}

function Overview({data}: {data: DashboardData}) {
  const resource = data.study
  if(resource.state !== 'ready') return <section className="ledger-section"><h2>学习概览</h2><ReadState state={resource.state} retry={data.retry} label="学习概览" /></section>
  const study = resource.value
  const metrics = [
    ['累计学习天数', `${study.learningDays} 天`], ['已完成题目', `${study.confirmedQuestions} 题`],
    ['练过的词义', `${study.confirmedMeanings} 个`], ['首次正确率', study.firstAnswered ? `${Math.round(study.firstCorrect / study.firstAnswered * 100)}%` : '等待作答'],
  ]
  const peak = Math.max(1,...study.weeks.map(w=>w.completed))
  return <section className="ledger-section"><h2>学习概览</h2>
    {!study.learningDays && !study.confirmedQuestions && !study.firstAnswered ? <p>完成第一题后，这里会出现你的学习记录。</p> : <>
      <dl className="ledger-metrics">{metrics.map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      {study.weeks.some(week=>week.completed>0) && <div className="ledger-trend"><h3>近八周完成题数</h3><ol>
        {study.weeks.map(week=><li key={week.start} aria-label={`${week.start} 起一周完成 ${week.completed} 题`}>
          <span>{week.completed}</span><i aria-hidden="true" style={{height: `${week.completed/peak*32}px`}} /><small>{week.start.slice(5).replace('-','/')}</small></li>)}</ol></div>}
    </>}</section>
}

const dimensionLabels = { vocabulary:'字词', syntax:'句式', context:'语境', chapter:'篇章' } as const

function Abilities({data,onNavigate}: Pick<ViewProps,'data'|'onNavigate'>) {
  const resource = data.ability
  return <section className="ledger-section"><h2>能力画像</h2>
    {resource.state !== 'ready' ? <ReadState state={resource.state} retry={data.retry} label="能力画像" /> : (() => {
      const ability = resource.value
      const formal = Object.keys(dimensionLabels).some(key=>ability.dimensions[key as keyof typeof dimensionLabels].score !== null)
      const dimensions = formal ? ability.dimensions : ability.latest_pilot?.result.dimensions
      if(!dimensions || !Object.keys(dimensionLabels).some(key=>dimensions[key as keyof typeof dimensionLabels].score !== null)) return <p>完成能力试测后，这里会显示有作答记录的维度。</p>
      return <><p>{formal ? '按已确认的评测记录展示各维度得分。' : '参考最近一次试测，各维度按实际作答计分。'}</p>
        <dl className="ledger-dimensions">{(Object.keys(dimensionLabels) as (keyof typeof dimensionLabels)[]).map(key=>
          <div key={key}><dt>{dimensionLabels[key]}</dt><dd>{dimensions[key].score === null ? '待评估' : `${Math.round(dimensions[key].score!)} 分`}</dd></div>)}</dl></>
    })()}
    <button type="button" className="ledger-link" onClick={()=>onNavigate('report')}>查看学习报告 <span aria-hidden="true">→</span></button></section>
}

export function LearnerDashboardView(props: ViewProps) {
  const {profile,data,links,onOpenSession,onOpenReview,onReplayTour,onLogout} = props
  const study = data.study.state === 'ready' ? data.study.value : null
  const [tab, setTab] = useState<WorkspaceTab>('study')
  const stage = profile.school_stage === 'JUNIOR' ? '初中' : '高中'
  const title = profile.total_points >= 60 ? '行读者' : profile.total_points >= 20 ? '见习推理者' : '初入文境'
  const earned = data.achievements.state === 'ready' ? data.achievements.value.achievements.filter(item=>item.unlocked) : []
  return <main className="learner-dashboard" aria-label="我的学习">
    <aside className="learner-dashboard__rail"><header className="learner-dashboard__identity">
      <span aria-hidden="true" className="ledger-monogram">{Array.from(profile.display_name)[0]}</span>
      <div><h1>{profile.display_name}</h1><p>{stage} · {title}</p></div>
      <p className="ledger-standing">{profile.total_points} 学习积分 · 已完成 {profile.completed_levels} 次训练
        {study && study.summary.current_streak_days>0 && <span> · 连续学习 {study.summary.current_streak_days} 天</span>}</p>
    </header><div className="learner-dashboard__menu">{links}
      <section aria-labelledby="profile-help-title"><h2 id="profile-help-title">帮助与反馈</h2>
        <button type="button" className="ledger-link" onClick={onReplayTour}>重新了解产品功能 <span aria-hidden="true">→</span></button>
        <p>需要帮助时，可以在页底展开“反馈与帮助”。</p></section>
      {onLogout && <button type="button" className="ledger-link" onClick={onLogout}>退出登录</button>}</div>
    </aside>
    <div className="learner-dashboard__body">
      <nav className="personal-tabs" aria-label="我的学习工具">{([
        ['study', '学习概览'], ['collection', '收藏与笔记'], ['profile', '编辑资料'],
      ] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={tab === key}
        onClick={() => setTab(key)}>{label}</button>)}</nav>
      {tab !== 'study' ? <LearnerWorkspace key={profile.id + tab} tab={tab} profile={profile}
        onProfileUpdated={props.onProfileUpdated} onStartLesson={props.onStartLesson}
        onBrowse={() => props.onNavigate('practice')} busy={props.busy} startError={props.startError}/> : <>
      <Today {...props}/><Tasks {...props}/><Overview data={data}/>
      <div className="ledger-split"><Abilities {...props}/>
        <section className="ledger-section"><h2>最近学习</h2>
          {study ? study.recent.length ? <ol className="ledger-history">{study.recent.map(row=><li key={row.session_id}>
            <button className="ledger-history-link" type="button" onClick={()=>onOpenSession(row.session_id)}><b>{row.source}</b>
              <span>{row.progressLabel} {recordTime(row.updated_at)} <i aria-hidden="true">↗</i></span></button></li>)}</ol> : <p>目前没有已保存的训练。</p> :
            <ReadState state={data.study.state === 'error' ? 'error' : 'loading'} retry={data.retry} label="最近学习" />}
          {study && (study.recent.length>0 || study.unfinishedCount>0) && <button type="button" className="ledger-link" onClick={()=>onOpenReview('sessions')}>查看学习记录 <span aria-hidden="true">→</span></button>}
        </section></div>
      <section className="ledger-section"><h2>学习成就</h2>
        {data.achievements.state !== 'ready' ? <ReadState state={data.achievements.state} retry={data.retry} label="学习成就" /> :
          earned.length > 0 ? <ul className="ledger-awards">{earned.map(item=><li key={item.id}><b>{item.label}</b><span>{item.description}</span></li>)}</ul> :
          <p>达成第一个学习目标后，你可以在这里看到已获得的成就。</p>}
      </section></>}
    </div>
  </main>
}

export function LearnerDashboard(props: DashboardProps) {
  const data = useProfileDashboard(props.profile.id)
  return <LearnerDashboardView {...props} data={data}/>
}
