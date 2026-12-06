import { useEffect, useState, type ReactNode } from 'react'
import { validateResponse } from '../contracts'
import { requestJson } from '../http'
import { InkScene } from '../motion/InkScene'
import type { Lesson, SchoolStage } from '../types'
import { BookmarkButton, LibraryStatus } from './LearnerWorkspace'
import { useStudyLibrary } from '../useStudyLibrary'
import './ReadingLibrary.css'

type Entry = Lesson & {
  reading_genre: string
  opening_line: string
  opening_scope: '' | 'FULL' | 'CHAPTER' | 'EXCERPT' | 'PROMPT'
  study_points: string[]
}
type Filters = { query: string; source: string; genre: string; point: string; difficulty: string }
const emptyFilters: Filters = { query: '', source: '', genre: '', point: '', difficulty: '' }
const scopeLabel = { '': '', FULL: '开篇', CHAPTER: '章节开篇', EXCERPT: '选段开篇', PROMPT: '题干原句' }
type Catalogue = { stage: SchoolStage; status: 'loading' | 'error' } | { stage: SchoolStage; status: 'ready'; entries: Entry[] }
type Props = {
  profileId?: string
  schoolStage: SchoolStage
  onStartLesson: (id: string) => void
  starting: boolean
  startError: string | null
  inkMotion?: { enabled: boolean }
  children: ReactNode
}

export function readEntries(data: unknown): Entry[] {
  if (!validateResponse('/api/v1/lessons', data)) throw Error('INVALID_RESPONSE')
  const { lessons } = data as { lessons: Entry[] }
  for (const row of lessons) {
    if (typeof row.reading_genre !== 'string' || typeof row.opening_line !== 'string' ||
      typeof row.opening_scope !== 'string' || !Object.hasOwn(scopeLabel, row.opening_scope) || !Array.isArray(row.study_points) ||
      row.study_points.some(point => typeof point !== 'string')) throw Error('INVALID_RESPONSE')
  }
  return lessons
}

export function filterEntries(entries: Entry[], filters: Filters) {
  const words = filters.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  return entries.filter(row => {
    if ((filters.source && filters.source !== row.source) || (filters.genre && filters.genre !== row.reading_genre) ||
      (filters.point && !row.study_points.includes(filters.point)) || (filters.difficulty && filters.difficulty !== row.difficulty)) return false
    const text = [row.title, row.source, row.summary, row.opening_line, ...row.study_points].join(' ').toLocaleLowerCase()
    return words.every(word => text.includes(word))
  })
}

export function LibraryEntries({entries, starting, onStartLesson, profileId}: Pick<Props, 'starting'|'onStartLesson'|'profileId'> & {entries: Entry[]}) {
  const [filters, setFilters] = useState<Filters>(emptyFilters)
  const library = useStudyLibrary(profileId)
  const visible = filterEntries(entries, filters)
  const fields = [
    ['source', '篇目', entries.map(row => row.source)],
    ['genre', '体裁', entries.map(row => row.reading_genre)],
    ['point', '考点', entries.flatMap(row => row.study_points)],
    ['difficulty', '难度', entries.map(row => row.difficulty)],
  ] as const
  const active = fields.filter(([key]) => filters[key]).length
  const reset = () => setFilters(emptyFilters)
  return <section className="reading-library__catalogue" aria-label="篇目目录">
    <label className="reading-library__query">搜索文章
      <input type="search" value={filters.query} placeholder="输入篇名、原句或考点"
        onChange={event => setFilters({...filters, query: event.target.value})} /></label>
    <details className="reading-library__filters"><summary>筛选篇目{active > 0 && `（已选 ${active} 项）`}</summary>
      <div>{fields.map(([key, label, values]) => <label key={key}>{label}
        <select value={filters[key]} onChange={event=>setFilters({...filters, [key]:event.target.value})}>
          <option value="">全部{label}</option>{[...new Set(values.filter(Boolean))].map(value=><option key={value}>{value}</option>)}
        </select></label>)}</div></details>
    <div className="reading-library__count"><span role="status">{visible.length} 个可练课程</span>
      {(active > 0 || filters.query) && <button type="button" onClick={reset}>清除筛选与搜索</button>}</div>
    {profileId && <LibraryStatus library={library}/>}
    {visible.length === 0 && <p>{entries.length ? '没有找到符合条件的文章。试试其他关键词，或清除筛选。' : '当前学段暂时没有已发布的课程。'}</p>}
    {visible.map(row => <article className="reading-library__entry" key={row.id}>
      <div><p className="reading-library__meta">{[row.reading_genre,row.difficulty,`约 ${row.estimated_minutes} 分钟`].filter(Boolean).join(' · ')}</p>
        <h2>{row.source}</h2><p>{row.title}</p>
        {row.opening_line && <blockquote><small>{scopeLabel[row.opening_scope]}</small>{row.opening_line}</blockquote>}
        {row.study_points.length > 0 && <p className="reading-library__points">考点 · {row.study_points.join('、')}</p>}</div>
      <div className="personal-book-actions"><button type="button" className="button button-secondary" disabled={starting} aria-label={`开始训练 · ${row.source} · ${row.title}`}
        onClick={()=>{ if (!starting) onStartLesson(row.id) }}>{starting ? '正在进入…' : '开始训练'} <span aria-hidden="true">→</span></button>
      {profileId && <BookmarkButton library={library} lessonId={row.id} title={row.source+' · '+row.title}/>}</div>
    </article>)}
  </section>
}

export function ReadingLibrary({schoolStage, profileId, onStartLesson, starting, startError, inkMotion, children}: Props) {
  const [topics,setTopics] = useState(false)
  const [retry,setRetry] = useState(0)
  const [state,setState] = useState<Catalogue>({stage:schoolStage, status:'loading'})
  useEffect(()=>{
    const controller = new AbortController()
    setState({stage:schoolStage,status:'loading'})
    const path = `/api/v1/lessons?school_stage=${schoolStage}&reading_library=true`
    requestJson<unknown>((import.meta.env.VITE_API_ROOT ?? '') + path, {signal:controller.signal})
      .then(readEntries).then(entries => {if(!controller.signal.aborted) setState({stage:schoolStage,status:'ready',entries})})
      .catch(()=>{if(!controller.signal.aborted) setState({stage:schoolStage,status:'error'})})
    return ()=>controller.abort()
  },[schoolStage,retry])
  const loading = state.stage !== schoolStage || state.status === 'loading'
  return <>
    <nav className="reading-library__modes" aria-label="选文方式">
      <button type="button" disabled={starting} aria-pressed={!topics} onClick={()=>setTopics(false)}>篇目目录</button>
      <button type="button" disabled={starting} aria-pressed={topics} onClick={()=>setTopics(true)}>按专题练习</button>
    </nav>
    {topics ? children : <main className="practice-page practice-discovery reading-library">
      <header className={`practice-heading${inkMotion ? ' has-ink-scene' : ''}`}>
        {inkMotion && <InkScene enabled={inkMotion.enabled} compact sceneKey="reading-library"/>}
        <div><h1>选文</h1><p>读一句开篇，选一篇文章开始训练。</p></div>
      </header>
      {startError && <p role="alert">无法开始训练。{startError}</p>}
      {loading ? <p role="status">正在读取本学段的文章…</p> : state.status === 'error' ? <div role="alert">
        <p>篇目目录暂时无法读取。</p><button className="button button-secondary" type="button" onClick={()=>setRetry(value=>value+1)}>重新读取目录</button>
      </div> : state.status === 'ready' && <LibraryEntries key={profileId+schoolStage} profileId={profileId} entries={state.entries} starting={starting} onStartLesson={onStartLesson}/>}
    </main>}
  </>
}
