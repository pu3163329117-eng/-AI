/** Public round contract. Private frozen manifests/answers are never accepted. */
export type TrainingRound = {
  id: string; profile_id: string; status: 'IN_PROGRESS' | 'COMPLETED'; question_count: 6
  completed_questions: number; current_question: number | null; current_session_id: string | null
  articles: { source: string; canonical_work_id: string }[]
  sessions: { session_id: string; ordinal: number; completed: boolean }[]
  selection_policy_version: string
  training_tier?: 'T1' | 'T2' | 'T3' | null
}
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)

export function validTrainingRound(v: unknown): v is TrainingRound {
  if (!obj(v) || !uuid(v.id) || !uuid(v.profile_id) || v.question_count !== 6
    || v.training_tier !== undefined && v.training_tier !== null && !['T1', 'T2', 'T3'].includes(String(v.training_tier))
    || !integer(v.completed_questions) || v.completed_questions < 0 || v.completed_questions > 6
    || !['IN_PROGRESS', 'COMPLETED'].includes(String(v.status)) || typeof v.selection_policy_version !== 'string'
    || !Array.isArray(v.articles) || v.articles.length !== 6 || !Array.isArray(v.sessions) || v.sessions.length !== 3) return false
  if (!v.articles.every(a => obj(a) && typeof a.source === 'string' && a.source.length > 0
    && typeof a.canonical_work_id === 'string' && a.canonical_work_id.length > 0)
    || new Set(v.articles.map(a => (a as Record<string, unknown>).canonical_work_id)).size !== 6) return false
  if (!v.sessions.every((s, i) => obj(s) && uuid(s.session_id) && s.ordinal === i + 1 && typeof s.completed === 'boolean')
    || new Set(v.sessions.map(s => (s as Record<string, unknown>).session_id)).size !== 3) return false
  const completed = v.status === 'COMPLETED'
  if (completed) return v.completed_questions === 6 && v.current_question === null && v.current_session_id === null
    && v.sessions.every(s => (s as Record<string, unknown>).completed === true)
  // A verified question can remain on screen while CONTINUE/COMPLETE is pending.
  if (!integer(v.current_question) || ![v.completed_questions, v.completed_questions + 1].includes(v.current_question)
    || v.current_question < 1 || v.current_question > 6
    || !uuid(v.current_session_id)) return false
  const index = Math.floor((v.current_question - 1) / 2)
  return v.sessions.every((s, i) => (s as Record<string, unknown>).completed === (i < index))
    && (v.sessions[index] as Record<string, unknown>).session_id === v.current_session_id
}

export function roundSessionQuestion(round: TrainingRound, sessionId: string, stage: 'CORE' | 'TRANSFER'): number | null {
  const item = round.sessions.find(s => s.session_id === sessionId)
  return item ? (item.ordinal - 1) * 2 + (stage === 'CORE' ? 1 : 2) : null
}

export function roundError(error: unknown): string {
  const code = error instanceof Error ? error.message : ''
  if (code === 'ROUND_MATERIAL_INSUFFICIENT') return '当前分级暂时凑不齐六篇互不重复的已发布古文，新增题目需先完成教研审校。不会用重复文章凑数。'
  if (code === 'ROUND_PREVIOUS_SESSION_INCOMPLETE') return '请先完成本轮上一组题，进度不会被跳过。'
  if (code === 'ROUND_NOT_FOUND') return '这轮记录暂时无法读取，请返回首页重新读取；不要重复创建。'
  if (code === 'ROUND_OTHER_TIER_ACTIVE') return '已有另一目标的训练尚未完成。请重新读取并继续原轮，不会替换或丢弃已保存进度。'
  if (code === 'ROUND_IDEMPOTENCY_CONFLICT') return '原请求与训练目标不一致，已停止创建。请重新读取原轮，不会用新目标自动重发。'
  if (code === 'ROUND_RECOVERY_KEY_INVALID') return '原请求恢复标识无法识别，已停止创建。请保留当前页面并联系内测负责人，不会自动换目标重发。'
  return '暂时无法确认六题训练的进度。请重新读取；已保存的作答不会被清除。'
}
