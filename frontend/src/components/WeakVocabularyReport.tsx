import { useEffect, useState } from 'react'
import { profileApi } from '../api'
import type { Mistake } from '../types'
import './studyReport.css'

type Word = { variable: string; attempts: number; sources: string[] }

export function frequentMistakes(mistakes: Mistake[]): Word[] {
  const words = new Map<string, Word>()
  for (const item of mistakes) {
    if (!item.variable.trim() || item.variable === '目标词未记录') continue
    const word = words.get(item.variable) ?? { variable: item.variable, attempts: 0, sources: [] }
    word.attempts += item.wrong_attempts
    if (item.source && item.source !== '历史错答语境未完整保存' && !word.sources.includes(item.source)) word.sources.push(item.source)
    words.set(item.variable, word)
  }
  return [...words.values()].sort((a, b) => b.attempts - a.attempts || a.variable.localeCompare(b.variable, 'zh-CN')).slice(0, 5)
}

export function WeakVocabularyReport({ profileId, onOpenMistakes }: { profileId: string; onOpenMistakes: () => void }) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ id: string; attempt: number; words: Word[] | null; hasRecords: boolean } | null>(null)
  useEffect(() => {
    let live = true
    profileApi.listMistakes(profileId).then(({ mistakes }) => {
      if (live) setResult({ id: profileId, attempt, words: frequentMistakes(mistakes), hasRecords: mistakes.length > 0 })
    }).catch(() => { if (live) setResult({ id: profileId, attempt, words: null, hasRecords: false }) })
    return () => { live = false }
  }, [profileId, attempt])
  const current = result?.id === profileId && result.attempt === attempt ? result : null
  return <section className="report-word-panel" aria-labelledby="report-words-title">
    <h2 id="report-words-title">最常选错的词</h2>
    {!current ? <p role="status">正在读取错题…</p> : !current.words ? <>
      <p role="alert">错题暂时无法读取。</p>
      <button type="button" className="text-button" onClick={() => setAttempt(n => n + 1)}>重新读取错题</button>
    </> : current.words.length === 0 ? <>{current.hasRecords ? <>
      <p>已有历史错题，记录中缺少可核对的目标词。</p>
      <button type="button" className="text-button" onClick={onOpenMistakes}>查看历史错题</button>
    </> : <p>目前没有选错词义的记录。练习中选错的词会出现在这里。</p>}</> : <>
      <p>按历史选错词义的次数列出前五个。可以去错题本对照当时的原句，再从第 1 题开始重练。</p>
      <ol>{current.words.map(word => <li key={word.variable}><strong>{word.variable}</strong><span>{word.sources.join('、')}</span><small>选错 {word.attempts} 次</small></li>)}</ol>
      <button type="button" className="button button-secondary" onClick={onOpenMistakes}>去错题本重练</button>
    </>}
  </section>
}
