import { requestJson } from './http'
import type { LearnerProfile } from './types'

export type Bookmark = { lesson_id: string; title: string; version: number }
export type StudyNote = { id: string; text: string; lesson_id: string | null; title: string | null; version: number }
export type StudyLibrary = { profile_id: string; bookmarks: Bookmark[]; notes: StudyNote[]; deleted_bookmarks: Record<string,number> }

const object = (v: unknown): v is Record<string,unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const text = (v:unknown): v is string => typeof v === 'string' && v.trim().length > 0
const positive = (v:unknown) => Number.isSafeInteger(v) && Number(v) > 0
const base = (id:string) => (import.meta.env.VITE_API_ROOT ?? '') + '/api/v1/profiles/' + encodeURIComponent(id)
const json = (method:string, body:unknown):RequestInit => ({method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})

export function newNoteId(random:Crypto = globalThis.crypto):string {
  if (typeof random.randomUUID === 'function') return random.randomUUID()
  const bytes = random.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte=>byte.toString(16).padStart(2,'0')).join('')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')
}

export function readLibrary(v:unknown, owner:string): StudyLibrary {
  if (!object(v) || v.profile_id !== owner || !Array.isArray(v.bookmarks) || !Array.isArray(v.notes)
    || !object(v.deleted_bookmarks) || Object.values(v.deleted_bookmarks).some(n=>!positive(n))
    || v.bookmarks.some(b=>!object(b)||!text(b.lesson_id)||!text(b.title)||!positive(b.version))
    || v.notes.some(n=>!object(n)||!text(n.id)||!text(n.text)||!positive(n.version)
      || !(n.lesson_id===null && n.title===null || text(n.lesson_id) && text(n.title)))) throw Error('INVALID_RESPONSE')
  return v as StudyLibrary
}
export function readProfile(v:unknown, owner:string): LearnerProfile {
  if (!object(v) || !object(v.profile) || v.profile.id !== owner || !text(v.profile.display_name)
    || !['JUNIOR','SENIOR'].includes(String(v.profile.school_stage)) || !Number.isSafeInteger(v.profile.total_points)
    || !Number.isSafeInteger(v.profile.completed_levels)) throw Error('INVALID_RESPONSE')
  return v.profile as LearnerProfile
}
function libraryRequest(id:string, suffix:string, init:RequestInit={}) {
  return requestJson<unknown>(base(id) + '/study-library' + suffix, init).then(v=>readLibrary(v,id))
}
export const studyLibraryApi = {
  read:(id:string, signal?:AbortSignal)=>libraryRequest(id,'',{signal}),
  bookmark:(id:string, lesson:string, version:number)=>libraryRequest(id,'/bookmarks/'+encodeURIComponent(lesson),json('PUT',{expected_version:version})),
  removeBookmark:(id:string, lesson:string, version:number)=>libraryRequest(id,'/bookmarks/'+encodeURIComponent(lesson)+'?expected_version='+version,{method:'DELETE'}),
  saveNote:(id:string, key:string, content:string, lesson:string|null, version:number)=>libraryRequest(id,'/notes/'+encodeURIComponent(key),json('PUT',{text:content,lesson_id:lesson,expected_version:version})),
  removeNote:(id:string, key:string, version:number)=>libraryRequest(id,'/notes/'+encodeURIComponent(key)+'?expected_version='+version,{method:'DELETE'}),
  profile:(id:string)=>requestJson<unknown>(base(id)).then(v=>readProfile(v,id)),
  rename:(id:string, oldName:string, newName:string)=>requestJson<unknown>(base(id),json('PATCH',{display_name:newName,expected_display_name:oldName})).then(v=>readProfile(v,id)),
}
export function writeProblem(error:unknown) {
  const code = error instanceof Error ? error.message : ''
  if (code === 'LIBRARY_CHANGED' || code === 'PROFILE_CHANGED') return '另一处已修改这份内容。请先读取最新记录。'
  if (code === 'SESSION_CHANGED' || code === 'AUTH_REVALIDATION_PENDING' || code === 'AUTHENTICATION_REQUIRED') return '登录状态已变化，请重新打开本页。'
  return '暂时无法确认保存结果，请先读取最新记录。'
}
