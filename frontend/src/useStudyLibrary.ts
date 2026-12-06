import { useCallback, useEffect, useRef, useState } from 'react'
import { studyLibraryApi, writeProblem, type StudyLibrary } from './studyLibraryApi'

export function useStudyLibrary(profileId?:string) {
  const [data,setData] = useState<StudyLibrary|null>(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const id = useRef<string|undefined>(undefined)
  const lock = useRef(false)
  const read = useCallback(async (signal?:AbortSignal) => {
    if (!profileId || lock.current) return
    lock.current=true; setBusy(true); setError(''); setNotice('')
    try {
      const next=await studyLibraryApi.read(profileId,signal)
      if (id.current===profileId && !signal?.aborted) setData(next)
    } catch {
      if (id.current===profileId && !signal?.aborted) setError('暂时读不到收藏和笔记，请稍后重试。')
    } finally {
      if (id.current===profileId && !signal?.aborted) { lock.current=false; setBusy(false) }
    }
  },[profileId])
  useEffect(()=>{
    id.current=profileId; lock.current=false; setData(null); setBusy(false); setError(''); setNotice('')
    const controller = new AbortController()
    void read(controller.signal)
    return ()=>{id.current=undefined; controller.abort()}
  },[profileId,read])
  async function write(change:()=>Promise<StudyLibrary>, success:string) {
    if (!profileId || id.current!==profileId || lock.current || error || !data || data.profile_id!==profileId) return false
    lock.current=true; setBusy(true); setNotice('')
    try {
      const next=await change()
      if (id.current!==profileId) return false
      setData(next); setNotice(success); return true
    } catch (cause) {
      if (id.current===profileId) setError(writeProblem(cause))
      return false
    } finally {
      if (id.current===profileId) {lock.current=false;setBusy(false)}
    }
  }
  return {data:data?.profile_id===profileId ? data : null, busy,error,notice,read,write}
}
export type StudyLibraryState = ReturnType<typeof useStudyLibrary>
