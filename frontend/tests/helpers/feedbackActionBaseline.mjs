import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { restoreBeforeGuidedTrainingApp, restoreBeforeGuidedTrainingMain } from './guidedTrainingBaseline.mjs'
const practice = readFileSync(new URL('../fixtures/feedbackPractice.baseline.txt', import.meta.url),'utf8')
if(createHash('sha256').update(practice).digest('hex')!=='6b1fde09de97c9a7cb0bd4344e4d9b2c4d453c20a2cd6b2fa58e44c393f97170')throw Error('Feedback original practice fixture changed')
export const TRAINING_GUIDE = `              <TrainingWayfinding session={session} answer={answer} dirty={reasoningDirty} busy={busy} recoveryNeeded={recoveryNeeded} onLocate={target => {
                if (target === 'training-tools') { const tools = document.getElementById('training-tools'); if (tools instanceof HTMLDetailsElement) tools.open = true }
                jumpTo(target)
              }} />
`
function undo(source, added, before=''){
  if(source.split(added).length!==2)throw Error('Feedback exact allowlist changed')
  return source.replace(added,before)
}
export function restoreBeforeFeedbackActionApp(source){
  source=restoreBeforeGuidedTrainingApp(source)
  source=undo(source,"import { TrainingWayfinding } from './components/TrainingWayfinding'\n")
  source=undo(source,"import { SpecializedPracticePage } from './components/SpecializedPracticePage'\n")
  source=undo(source,TRAINING_GUIDE)
  source=undo(source,'<details className="reasoning-tools" id="training-tools">','<details className="reasoning-tools">')
  return undo(source,'}\n\n\ntype ContentForm = {','}\n\n'+practice+'\ntype ContentForm = {')
}
export function restoreBeforeFeedbackActionMain(source){return undo(restoreBeforeGuidedTrainingMain(source),"import './feedbackLayout.css'\n")}
