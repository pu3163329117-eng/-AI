import { useEffect, useState } from 'react'
import { requestJson } from '../http'
import './studyReport.css'

export type QuestionReceipt = {
  stage: 'CORE' | 'TRANSFER'; source: string; variable: string; first_correct: boolean | null;
  evidence: string | null; due_on: string | null; other_sources: string[]
}

export function parseQuestionReceipts(value: unknown): QuestionReceipt[] {
  const data = (value as { question_review?: unknown } | null)?.question_review
  if (!Array.isArray(data) || data.length > 2 || !data.every(row => row
    && ['CORE','TRANSFER'].includes(row.stage) && typeof row.source === 'string' && typeof row.variable === 'string'
    && (row.first_correct === null || typeof row.first_correct === 'boolean')
    && (row.evidence === null || typeof row.evidence === 'string')
    && (row.due_on === null || typeof row.due_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.due_on))
    && Array.isArray(row.other_sources) && row.other_sources.every((s: unknown) => typeof s === 'string'))
    || new Set(data.map(r => r.stage)).size !== data.length) throw Error('INVALID_RESPONSE')
  return data
}

export function QuestionReview({ sessionId, revision }: { sessionId: string; revision: string }) {
  const [expanded, setExpanded] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ key: string; rows: QuestionReceipt[] | null } | null>(null)
  const key = sessionId + ':' + revision + ':' + attempt
  useEffect(() => {
    if (!expanded || result?.key === key) return
    const controller = new AbortController()
    const url = (import.meta.env.VITE_API_ROOT ?? '') + '/api/v1/training/sessions/' + encodeURIComponent(sessionId) + '?question_review=true'
    requestJson(url, { signal: controller.signal }).then(parseQuestionReceipts).then(rows => {
      if (!controller.signal.aborted) setResult({ key, rows })
    }).catch(() => { if (!controller.signal.aborted) setResult({ key, rows: null }) })
    return () => controller.abort()
  }, [expanded, key, sessionId, result?.key])
  const current = result?.key === key ? result : null
  const known = current?.rows?.filter(row => row.first_correct !== null) ?? []
  const correct = known.filter(row => row.first_correct).length
  return <details className="question-receipt" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>已完成的题目 · 查看依据与复习安排</summary>
    {expanded && (!current ? <p role="status">正在读取已保存的结果…</p> : current.rows === null ? <>
      <p role="alert">暂时读不到题目反馈，已保存的训练可以继续。</p>
      <button type="button" className="text-button" onClick={() => setAttempt(n => n + 1)}>重试读取</button>
    </> : !current.rows.length ? <p>这份历史记录没有可核对的题目反馈。</p> : <>
      <p>词义和原文依据由答题规则核验。人工智能（AI）仅可预览选填理由，不参与判分。</p>
      {known.length > 0 && <p>本组已核验题目的首次词义正确率为 {Math.round(correct / known.length * 100)}%（{correct}/{known.length}）。</p>}
      {current.rows.map(row => <article key={row.stage}>
        <h3>{row.source} · 「{row.variable}」</h3>
        <p>已完成 1 题 · {row.first_correct === null ? '未保留首次选择' : row.first_correct ? '首次词义选对' : '改选后通过'}</p>
        {row.evidence && <p>本题预设依据　{row.evidence}</p>}
        {row.other_sources.length > 0 && <p>也出现过这个词　{row.other_sources.join('、')}。词义需结合各篇原文判断。</p>}
        <p>{row.due_on ? '本次错词复习日期　' + row.due_on + '（北京时间）' : '这次作答目前没有待复习安排。'}</p>
      </article>)}
    </>)}
  </details>
}
