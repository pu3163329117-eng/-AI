// Reverse this iteration's exact small edits only. Historical digests stay pinned.
// New round behavior is exercised separately; unrelated mutations remain visible.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { restoreBeforeUxLearning } from './uxLearningBaseline.mjs'
const raw = readFileSync(new URL('../fixtures/sixRound.baseline.json', import.meta.url), 'utf8')
if (createHash('sha256').update(raw).digest('hex') !== '6385cef7e22d2786a68bbc369f0a333eb48ce90d0ac1d5bc0f2d79897add8628') throw Error('Six round exact fixture changed')
const files = JSON.parse(raw)
export function restoreBeforeSixRound(path, source) {
  source = restoreBeforeUxLearning(path, source)
  const record = files[path]
  if (!record) return source
  const marker = path === 'App.tsx' ? "import { RoundTrainingPage }" : path === 'components/ReadingHomePage.tsx' ? "import { TrainingRoundEntry }" : 'progressLabel'
  if (!source.includes(marker)) return source
  for (const edit of [...record.edits].reverse()) {
    if (!edit.after || source.split(edit.after).length !== 2) throw Error('Six round allowlisted fragment changed')
    source = source.replace(edit.after, edit.before)
  }
  return source
}
