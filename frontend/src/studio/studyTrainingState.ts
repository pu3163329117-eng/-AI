/** In-memory interaction prototype only. No scoring, persistence or API calls. */
export type TrainingLayer = 'WORD' | 'SENTENCE' | 'PARAGRAPH' | 'WORK' | 'ERA'
export type TrainingDraft = { answer: string | null; reason: string }
export type TrainingOverlay = { kind: 'context' } | { kind: 'exit' } | null
export type TrainingDemoState = {
  draft: TrainingDraft
  phase: 'editing' | 'processing' | 'feedback'
  submitted: TrainingDraft | null
  selection: number | null
  readerFocus: number
  layer: TrainingLayer
  overlay: TrainingOverlay
  error: string
}

export const TRAINING_EXCERPT = '假舆马者，非利足也，而致千里；假舟楫者，非能水也，而绝江河。君子生非异也，善假于物也。'
export const TRAINING_PARAGRAPH = '吾尝终日而思矣，不如须臾之所学也，吾尝跂而望矣，不如登高之博见也。登高而招，臂非加长也，而见者远；顺风而呼，声非加疾也，而闻者彰。' + TRAINING_EXCERPT
export const TRAINING_CHOICES = ['假装、装作', '给予、交付', '借助、利用'] as const
export const TRAINING_LAYERS: readonly { id: TrainingLayer; label: string }[] = [
  { id: 'WORD', label: '词' }, { id: 'SENTENCE', label: '句' }, { id: 'PARAGRAPH', label: '段' },
  { id: 'WORK', label: '篇' }, { id: 'ERA', label: '时代' },
]
export const TRAINING_NOTES: Readonly<Record<string, { meaning: string; clue: string }>> = {
  假: { meaning: '借助、利用。', clue: '已有材料草稿把“舆马”“舟楫”“物”作为观察这一用法的线索。' },
  利: { meaning: '使脚走得快、善于快走。', clue: '这里与“足”相连；不要只凭现代常用义理解。' },
  绝: { meaning: '横渡。', clue: '这里与“江河”相连，前面提到了渡水工具“舟楫”。' },
}

/** Keep trailing punctuation with its preceding glyph, preserving codepoint offsets. */
export function trainingReadingUnits() {
  const units: { character: string; position: number; punctuation: string }[] = []
  Array.from(TRAINING_EXCERPT).forEach((character, position) => {
    if (/[，；。！？、：\s]/u.test(character) && units.length) units[units.length - 1].punctuation += character
    else units.push({ character, position, punctuation: '' })
  })
  return units
}

export const createTrainingDemoState = (): TrainingDemoState => ({
  draft: { answer: null, reason: '' }, phase: 'editing', submitted: null,
  selection: null, readerFocus: 0, layer: 'WORD', overlay: null, error: '',
})
export const trainingDraftIsDirty = (draft: TrainingDraft) => draft.answer !== null || draft.reason.length > 0
export const trainingDraftError = (draft: TrainingDraft) => !draft.answer
  ? '请先选择一个解释，再提交演示。'
  : !draft.reason.trim() ? '请写下一句你的理由，再提交演示。' : ''

export type TrainingDemoAction =
  | { type: 'ANSWER'; answer: string }
  | { type: 'REASON'; reason: string }
  | { type: 'SUBMIT' }
  | { type: 'COMPLETE' }
  | { type: 'EDIT' }
  | { type: 'CONTEXT'; selection: number; layer?: TrainingLayer }
  | { type: 'FOCUS'; position: number }
  | { type: 'LAYER'; layer: TrainingLayer }
  | { type: 'EXIT' }
  | { type: 'CLOSE' }
  | { type: 'DISCARD' }

export function trainingDemoReducer(state: TrainingDemoState, action: TrainingDemoAction): TrainingDemoState {
  switch (action.type) {
    case 'ANSWER':
      if (state.phase !== 'editing' || state.overlay || !TRAINING_CHOICES.some(choice => choice === action.answer)) return state
      return { ...state, draft: { ...state.draft, answer: action.answer }, error: '' }
    case 'REASON':
      if (state.phase !== 'editing' || state.overlay) return state
      return { ...state, draft: { ...state.draft, reason: Array.from(action.reason).slice(0, 300).join('') }, error: '' }
    case 'SUBMIT': {
      if (state.phase !== 'editing' || state.overlay) return state
      const error = trainingDraftError(state.draft)
      return error ? { ...state, error } : { ...state, phase: 'processing', submitted: { ...state.draft }, error: '' }
    }
    case 'COMPLETE':
      return state.phase === 'processing' ? { ...state, phase: 'feedback' } : state
    case 'EDIT':
      return state.phase === 'feedback' && !state.overlay ? { ...state, phase: 'editing', submitted: null } : state
    case 'CONTEXT':
      if (state.overlay?.kind === 'exit' || !Number.isSafeInteger(action.selection)
          || action.selection < 0 || action.selection >= Array.from(TRAINING_EXCERPT).length) return state
      return { ...state, selection: action.selection, readerFocus: action.selection, layer: action.layer ?? 'WORD', overlay: { kind: 'context' } }
    case 'FOCUS':
      return !state.overlay && Number.isSafeInteger(action.position) && action.position >= 0
        && action.position < Array.from(TRAINING_EXCERPT).length
        ? { ...state, readerFocus: action.position } : state
    case 'LAYER':
      return state.overlay?.kind === 'context' && TRAINING_LAYERS.some(layer => layer.id === action.layer)
        ? { ...state, layer: action.layer } : state
    case 'EXIT':
      return state.overlay || state.phase === 'processing' ? state : { ...state, overlay: { kind: 'exit' } }
    case 'CLOSE':
      return { ...state, overlay: null }
    case 'DISCARD':
      return createTrainingDemoState()
  }
}

export function trainingSentenceAt(position: number): string {
  const characters = Array.from(TRAINING_EXCERPT)
  let start = 0
  let end = characters.length
  for (let index = 0; index < position; index++) if ('。！？'.includes(characters[index])) start = index + 1
  for (let index = position; index < characters.length; index++) {
    if ('。！？'.includes(characters[index])) { end = index + 1; break }
  }
  return characters.slice(start, end).join('')
}
