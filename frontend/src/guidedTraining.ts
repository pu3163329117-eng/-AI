import type { TrainingSession } from './types'

export type GuidedTrainingStep = 'READ' | 'CHOOSE' | 'BASIS' | 'CHECK'
export const guidedTrainingSteps: Array<{ id: GuidedTrainingStep; label: string }> = [
  { id: 'READ', label: '读原文' }, { id: 'CHOOSE', label: '选词义' }, { id: 'BASIS', label: '找依据' }, { id: 'CHECK', label: '核对判断' },
]

export function guidedFirstJudgment(session: TrainingSession): boolean {
  const trace = session.learning_trace?.stages[session.stage]
  return !!trace && trace.first_attempt === null
}

/** Resume confirmed server state only; local screen navigation never creates a learning event. */
export function initialGuidedStep(session: TrainingSession): GuidedTrainingStep {
  if (session.completed || session.transfer_ready || session.summary_ready) return 'CHECK'
  if (session.reasoning_graph) return guidedFirstJudgment(session) ? 'CHOOSE' : 'CHECK'
  const trace = session.learning_trace?.stages[session.stage]
  return trace && trace.first_attempt !== null ? 'BASIS' : 'READ'
}

export function canOpenGuidedStep(step: GuidedTrainingStep, session: TrainingSession, answer: string | null, dirty: boolean): boolean {
  const ready = session.transfer_ready || session.summary_ready || session.completed
  if (step === 'READ') return true
  if (step === 'CHOOSE') return !ready
  if (step === 'BASIS') return !guidedFirstJudgment(session) && !!answer
  return !dirty && (ready || !guidedFirstJudgment(session) && !!session.reasoning_graph && session.reasoning_graph.conclusion === answer)
}

export function canSubmitGuidedJudgment(session: TrainingSession, answer: string | null, dirty: boolean, locked: boolean): boolean {
  return !!answer && !locked && !dirty && !session.completed && !session.transfer_ready && !session.summary_ready
    && (guidedFirstJudgment(session) || !!session.reasoning_graph && session.reasoning_graph.conclusion === answer)
}

/** Unified task screens: reading is part of the question; checking is not a separate user step. */
export function initialUnifiedTrainingStep(session: TrainingSession): 'CHOOSE' | 'BASIS' {
  if (session.transfer_ready || session.summary_ready || session.completed) return 'BASIS'
  if (needsWordCorrection(session)) return 'CHOOSE'
  if (session.reasoning_graph) return guidedFirstJudgment(session) ? 'CHOOSE' : 'BASIS'
  return session.learning_trace?.stages[session.stage]?.first_attempt != null ? 'BASIS' : 'CHOOSE'
}

export function needsWordCorrection(session: TrainingSession): boolean {
  return !!session.selected_answer && (session.state === 'AWAITING_INITIAL_ATTEMPT' || session.state === 'AWAITING_TRANSFER_ATTEMPT')
}

/** Only interpret confirmed server states. A missing round or an unconfirmed write says nothing about correctness. */
export function judgmentFeedback(session: TrainingSession, answer: string | null): string {
  if (session.selected_answer !== answer && answer) return '当前词义已修改，保存后将重新核验。'
  if (session.state === 'AWAITING_REASONING' || session.state === 'AWAITING_TRANSFER_REASONING') {
    if (session.reasoning_graph?.conclusion === answer && session.reasoning_graph?.evidence_rule_matched === false) {
      return '词义选对了。上次保存的依据没有覆盖本题线索，请重新选择依据。（EVIDENCE_NOT_IN_PRESET）'
    }
    return '词义选对了，请选一句依据。'
  }
  if (needsWordCorrection(session)) {
    return '上次选择的词义与原文不符，请修改词义。（ANSWER_MISMATCH）'
  }
  return session.feedback
}
