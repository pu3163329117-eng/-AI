import type { ContextSelection, TrainingSession } from './types'

export type ReadingToken = { token: string; suffix: string; start: number; end: number; clickable: boolean }
export type ReadingTarget = { paragraph: number; start: number }

export function sentenceAt(paragraph: string, start: number, end: number) {
  const characters = Array.from(paragraph)
  while (start > 0 && !'。！？'.includes(characters[start - 1])) start -= 1
  if (!'。！？'.includes(characters[end - 1])) {
    while (end < characters.length) {
      const character = characters[end++]
      if ('。！？'.includes(character)) break
    }
  }
  return characters.slice(start, end).join('')
}

export function tokensFor(paragraph: string, terms: string[], characterMode: boolean): ReadingToken[] {
  const characters = Array.from(paragraph)
  const dictionary = characterMode ? [] : [...new Set(terms)].filter(term => term && Array.from(term).length <= 8).sort((a, b) => Array.from(b).length - Array.from(a).length)
  const tokens: ReadingToken[] = []
  for (let start = 0; start < characters.length;) {
    const remainder = characters.slice(start).join('')
    const token = dictionary.find(term => remainder.startsWith(term)) ?? characters[start]
    const end = start + Array.from(token).length
    let next = end
    while (next < characters.length && '，。；：！？、”’）》」』】'.includes(characters[next])) next += 1
    tokens.push({ token, suffix: characters.slice(end, next).join(''), start, end, clickable: /[\p{L}\p{N}]/u.test(token) })
    start = next
  }
  return tokens
}

/** One Tab stop for the text; arrows navigate without making learning commands. */
export function readingIndex(key: string, current: number, targets: ReadingTarget[]) {
  if (!targets[current]) return null
  if (key === 'ArrowLeft') return Math.max(0, current - 1)
  if (key === 'ArrowRight') return Math.min(targets.length - 1, current + 1)
  const paragraph = targets[current].paragraph
  const indexes = targets.map((target, index) => ({ ...target, index }))
  if (key === 'Home') return indexes.find(target => target.paragraph === paragraph)?.index ?? current
  if (key === 'End') return indexes.filter(target => target.paragraph === paragraph).at(-1)?.index ?? current
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const candidates = indexes.filter(target => key === 'ArrowDown' ? target.paragraph > paragraph : target.paragraph < paragraph)
    if (!candidates.length) return current
    const nextParagraph = key === 'ArrowDown' ? Math.min(...candidates.map(target => target.paragraph)) : Math.max(...candidates.map(target => target.paragraph))
    return candidates.filter(target => target.paragraph === nextParagraph).sort((a, b) => Math.abs(a.start - targets[current].start) - Math.abs(b.start - targets[current].start))[0].index
  }
  return null
}

export function defaultSelection(session: TrainingSession, paragraphs: string[], allowApproximate = true): ContextSelection | null {
  // The same glyph may occur several times in one paragraph. Locate it inside
  // the frozen prompt first, rather than taking the paragraph's first glyph.
  const normalizedPassage = Array.from(session.passage).filter(char => /[\p{L}\p{N}]/u.test(char)).join('')
  const normalizedVariable = Array.from(session.variable).filter(char => /[\p{L}\p{N}]/u.test(char)).join('')
  const variableOffset = normalizedPassage.indexOf(normalizedVariable)
  let match: ContextSelection | null = null
  if (normalizedPassage && normalizedVariable && variableOffset >= 0) {
    for (let paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex++) {
      const paragraph = paragraphs[paragraphIndex]
      const positions = Array.from(paragraph).map((char, index) => ({ char, index })).filter(item => /[\p{L}\p{N}]/u.test(item.char))
      const normalized = positions.map(item => item.char).join('')
      const passageOffset = normalized.indexOf(normalizedPassage)
      if (passageOffset < 0) continue
      if (!allowApproximate && (match || normalized.indexOf(normalizedPassage, passageOffset + 1) >= 0)) return null
      const before = Array.from(normalized.slice(0, passageOffset)).length
      const within = Array.from(normalizedPassage.slice(0, variableOffset)).length
      const length = Array.from(normalizedVariable).length
      const start = positions[before + within].index
      const end = positions[before + within + length - 1].index + 1
      match = { paragraph_index: paragraphIndex, start, end, token: Array.from(paragraph).slice(start, end).join(''), paragraph, sentence: sentenceAt(paragraph, start, end), scope: 'WORD' }
      if (allowApproximate) return match
    }
  }
  if (!allowApproximate) return match
  const paragraphIndex = paragraphs.findIndex(paragraph => paragraph.includes(session.variable) && paragraph.includes(session.evidence))
  const index = paragraphIndex < 0 ? paragraphs.findIndex(paragraph => paragraph.includes(session.variable)) : paragraphIndex
  if (index < 0) return null
  const paragraph = paragraphs[index]
  const start = Array.from(paragraph.slice(0, paragraph.indexOf(session.variable))).length
  const end = start + Array.from(session.variable).length
  return { paragraph_index: index, start, end, token: session.variable, paragraph, sentence: sentenceAt(paragraph, start, end), scope: 'WORD' }
}

/** Use only the frozen passage and its original paragraph offsets. No answer key or live catalogue lookup. */
export type InlineEvidenceCandidate = ContextSelection & { adjacentPair?: boolean }
export function inlineEvidenceCandidates(session: TrainingSession): InlineEvidenceCandidate[] {
  const paragraphs = session.reading_context?.paragraphs
  if (!paragraphs?.length) return []
  const anchor = defaultSelection(session, paragraphs, false)
  if (!anchor) return []
  const chars = Array.from(anchor.paragraph)
  const sentences: ContextSelection[] = []
  let anchorIndex = -1
  let start = 0
  for (let end = 1; end <= chars.length; end++) {
    if (end < chars.length && !'。！？!?'.includes(chars[end - 1])) continue
    while (end < chars.length && '”’」』'.includes(chars[end])) end++
    const token = chars.slice(start, end).join('')
    if (/[\p{L}\p{N}]/u.test(token)) {
      if (start <= anchor.start && anchor.start < end) anchorIndex = sentences.length
      sentences.push({ paragraph_index: anchor.paragraph_index, paragraph: anchor.paragraph, start, end, token, sentence: token, scope: 'SENTENCE' })
    }
    start = end
  }
  if (anchorIndex < 0) return []
  const candidates: InlineEvidenceCandidate[] = sentences.filter(item => item.end - item.start <= 80)
  // A comparison can span the target sentence and the next one (e.g. a reply in dialogue).
  // Offer the same neighbouring context for every item, without marking any option as correct.
  const current = sentences[anchorIndex], next = sentences[anchorIndex + 1]
  if (next && next.end - current.start <= 80) {
    const token = chars.slice(current.start, next.end).join('')
    candidates.push({ ...current, end: next.end, token, sentence: token, adjacentPair: true })
  }
  const distance = (item: ContextSelection) => Math.max(0, item.start - anchor.start, anchor.start - item.end + 1)
  return candidates.sort((a, b) => distance(a) - distance(b)).slice(0, 5).sort((a, b) => a.start - b.start || a.end - b.end)
}
