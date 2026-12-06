import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { LearnerProfile } from '../types'
import { studyLibraryApi, newNoteId, writeProblem, type Bookmark, type StudyNote } from '../studyLibraryApi'
import { useStudyLibrary, type StudyLibraryState } from '../useStudyLibrary'
import './learnerWorkspace.css'

export type WorkspaceTab = 'study' | 'collection' | 'profile'
type WorkspaceProps = {
  tab:'collection'|'profile'; profile:LearnerProfile; onProfileUpdated?: (profile:LearnerProfile)=>void
  onStartLesson:(id:string)=>void; onBrowse:()=>void; busy?:boolean; startError?:string|null
}

export function LibraryStatus({library}:{library:StudyLibraryState}) {
  if(library.error) return <div className="personal-workspace__error" role="alert"><p>{library.error}</p>
    <button type="button" className="personal-secondary" disabled={library.busy} onClick={()=>void library.read()}>读取最新记录</button></div>
  if (!library.busy && !library.notice) return null
  return <p className="personal-workspace__message" role="status">{library.busy ? (library.data ? '正在处理…':'正在读取收藏与笔记…') : library.notice}</p>
}

export function BookmarkButton({library,lessonId,title}:{library:StudyLibraryState;lessonId:string;title:string}) {
  const data=library.data
  const saved=data?.bookmarks.find(item=>item.lesson_id===lessonId)
  const label=saved ? '取消收藏' : '收藏篇目'
  function toggle() {
    if(!data) return
    void library.write(()=>saved ? studyLibraryApi.removeBookmark(data.profile_id,lessonId,saved.version)
      :studyLibraryApi.bookmark(data.profile_id,lessonId,data.deleted_bookmarks[lessonId]??0), saved ? '已取消收藏。' : '已收藏，可在“我的”查看。')
  }
  return <button className="personal-bookmark" type="button" disabled={library.busy || !data || !!library.error}
    aria-label={label+' · '+title} aria-pressed={!!saved} onClick={toggle}>{label}</button>
}

function EditProfile({profile,onProfileUpdated}:Pick<WorkspaceProps,'profile'|'onProfileUpdated'>) {
  const [name,setName]=useState(profile.display_name)
  const [previous,setPrevious]=useState(profile.display_name)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [message,setMessage]=useState('')
  const [readNeeded,setReadNeeded]=useState(false)
  const lock=useRef(false)
  const active=useRef(true)
  useEffect(()=>{active.current=true; return ()=>{active.current=false}},[])
  const length=Array.from(name.trim()).length
  const valid=length>0 && length<=20
  async function update(readOnly:boolean) {
    if(lock.current || (!readOnly && (readNeeded || !valid || name.trim()===previous))) return
    lock.current=true;setBusy(true);setMessage('')
    try {
      const next=readOnly ? await studyLibraryApi.profile(profile.id) : await studyLibraryApi.rename(profile.id,previous,name.trim())
      if(!active.current) return
      setPrevious(next.display_name);setReadNeeded(false);setError('');onProfileUpdated?.(next)
      if(!readOnly || next.display_name===name.trim()) {setName(next.display_name);setMessage('昵称已保存。')}
      else setMessage('当前保存的昵称是“'+next.display_name+'”。你的输入已保留，请核对后再保存。')
    } catch(cause) {
      if(active.current){setReadNeeded(true);setError(readOnly?'暂时读不到资料，请稍后再试。':writeProblem(cause))}
    } finally {if(active.current){lock.current=false;setBusy(false)}}
  }
  return <section className="personal-workspace" aria-label="编辑资料"><h2>编辑资料</h2>
    <p>学习阶段 · {profile.school_stage==='JUNIOR'?'初中':'高中'}</p>
    <form onSubmit={e=>{e.preventDefault();void update(false)}}>
      <label>学习昵称<input aria-describedby="nickname-limit" value={name} autoComplete="off" disabled={busy} onChange={e=>{setName(e.target.value);setMessage('')}} /></label>
      <p id="nickname-limit">填写 1 至 20 个字，可用化名。</p>
      <button className="button button-primary" type="submit" disabled={busy||readNeeded||!valid||name.trim()===previous}>保存昵称</button>
    </form>
    {error && <div role="alert" className="personal-workspace__error">{error} <button type="button" className="personal-secondary" disabled={busy} onClick={()=>void update(true)}>读取最新资料</button></div>}
    <p role="status">{busy?'正在处理…':message}</p>
  </section>
}

type Draft = {id:string; text:string; lesson:string|null; title:string|null; version:number}
const draftOf=(note:StudyNote):Draft=>({id:note.id,text:note.text,lesson:note.lesson_id,title:note.title,version:note.version})
function newDraft(book?:Bookmark):Draft {
  return {id:newNoteId(),text:'',lesson:book?.lesson_id??null,title:book?.title??null,version:0}
}

function NoteForm({draft,setDraft,library,close}:{draft:Draft;setDraft:(d:Draft)=>void;library:StudyLibraryState;close:()=>void}) {
  const data=library.data!
  const saved=data.notes.find(n=>n.id===draft.id)
  const conflict=(saved?.version??0)!==draft.version
  const matches=saved && saved.text===draft.text.trim() && saved.lesson_id===draft.lesson
  const length=Array.from(draft.text.trim()).length
  async function submit(e:FormEvent) {
    e.preventDefault()
    if (conflict || length<1 || length>1000) return
    if(await library.write(()=>studyLibraryApi.saveNote(data.profile_id,draft.id,draft.text.trim(),draft.lesson,draft.version),'笔记已保存。')) close()
  }
  const extra=draft.lesson && !data.bookmarks.some(b=>b.lesson_id===draft.lesson)
  return <form className="personal-workspace__note-form" onSubmit={submit}>
    <h3>{draft.version?'编辑笔记':'写笔记'}</h3>
    <label>关联篇目<select disabled={library.busy} value={draft.lesson??''} onChange={e=>{
      const book=data.bookmarks.find(b=>b.lesson_id===e.target.value)
      setDraft({...draft,lesson:book?.lesson_id??null,title:book?.title??null})
    }}>
      <option value="">独立笔记</option>{extra && <option value={draft.lesson!}>{draft.title}</option>}
      {data.bookmarks.map(b=><option value={b.lesson_id} key={b.lesson_id}>{b.title}</option>)}
    </select></label>
    <label>笔记内容<textarea value={draft.text} disabled={library.busy} rows={4} onChange={e=>setDraft({...draft,text:e.target.value})}/></label>
    <p>{length} / 1000 字</p>
    {conflict && <div className="personal-workspace__error" role="status">{matches ? '这份笔记已保存。' : saved ?
      <><p>笔记有新版本。请先比较已保存的内容。</p><blockquote>{saved.text}</blockquote><button type="button" className="personal-secondary" onClick={()=>setDraft({...draft,version:saved.version})}>保留草稿，按新版本继续编辑</button></>
      : <><p>这份笔记已在其他设备删除。可以把草稿另存为新笔记。</p><button type="button" className="personal-secondary" onClick={()=>setDraft({...draft,id:newNoteId(),version:0})}>另存草稿</button></>}
    </div>}
    <div className="personal-workspace__actions"><button className="button button-primary" type="submit" disabled={library.busy||!!library.error||conflict||!length||length>1000}>保存笔记</button>
      <button type="button" className="personal-secondary" onClick={close} disabled={library.busy}>{matches?'完成':'取消编辑'}</button></div>
  </form>
}

function Collection({profile,onBrowse,onStartLesson,busy,startError}:Omit<WorkspaceProps,'tab'|'onProfileUpdated'>) {
  const library=useStudyLibrary(profile.id)
  const [draft,setDraft]=useState<Draft|null>(null)
  const [deletion,setDeletion]=useState<StudyNote|null>(null)
  const editorRef=useRef<HTMLDivElement>(null)
  const firstDraftId=draft?.id
  useEffect(()=>{if(firstDraftId) editorRef.current?.querySelector('textarea')?.focus()},[firstDraftId])
  const data=library.data
  const locked=library.busy || !!library.error || !!draft || !!deletion
  async function remove(note:StudyNote) {
    await library.write(()=>studyLibraryApi.removeNote(profile.id,note.id,note.version),'笔记已删除。')
    setDeletion(null)
  }
  return <section className="personal-workspace" aria-label="收藏与笔记"><h2>收藏与笔记</h2>
    <p>使用同一学习账号登录，换设备也能查看你的收藏和笔记。</p>
    <LibraryStatus library={library}/>
    {data && <>
      <section className="personal-workspace__section"><h3>已收藏的篇目（{data.bookmarks.length}）</h3>
        {!data.bookmarks.length ? <><p>在选文页点“收藏篇目”，下次可从这里打开。</p><button className="ledger-link" type="button" onClick={onBrowse}>去选文</button></>
        : <ul className="personal-list">{data.bookmarks.map(book=><li key={book.lesson_id}>
          <b>{book.title}</b><div className="personal-workspace__actions">
          <button className="ledger-link" type="button" disabled={locked||busy} onClick={()=>onStartLesson(book.lesson_id)}>开始训练</button>
          <button className="ledger-link" type="button" disabled={locked} onClick={()=>setDraft(newDraft(book))}>为这篇写笔记</button>
          <BookmarkButton library={library} lessonId={book.lesson_id} title={book.title}/></div>
        </li>)}</ul>}{startError && <p role="alert">{startError}</p>}</section>
      <section className="personal-workspace__section"><div className="personal-workspace__toolbar"><h3>我的笔记（{data.notes.length}）</h3>
        <button className="personal-secondary" type="button" disabled={locked} onClick={()=>setDraft(newDraft())}>写笔记</button></div>
        <div ref={editorRef}>{draft && <NoteForm draft={draft} setDraft={setDraft} library={library} close={()=>setDraft(null)}/>}</div>
        {!data.notes.length ? <p>还没有笔记。可以先记下一句原文或自己的理解。</p>
        : <ul className="personal-list">{data.notes.map(n=><li key={n.id}>
          <span className="personal-workspace__source">{n.title??'独立笔记'}</span><p>{n.text}</p>
          {deletion?.id===n.id ? <div className="personal-workspace__actions"><span>确定删除这条笔记？</span>
            <button className="personal-secondary" type="button" disabled={library.busy||!!library.error} onClick={()=>void remove(deletion)}>确认删除</button>
            <button className="ledger-link" type="button" disabled={library.busy} onClick={()=>setDeletion(null)}>保留笔记</button></div>
          : <div className="personal-workspace__actions"><button className="ledger-link" type="button" disabled={locked} onClick={()=>setDraft(draftOf(n))}>编辑笔记</button>
            <button className="ledger-link" type="button" disabled={locked} onClick={()=>setDeletion(n)}>删除笔记</button></div>}
        </li>)}</ul>}</section>
    </>}
  </section>
}
export function LearnerWorkspace({tab,...props}:WorkspaceProps) {
  return tab==='profile' ? <EditProfile {...props}/> : <Collection {...props}/>
}
