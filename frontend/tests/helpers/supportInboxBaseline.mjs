// Exact support-inbox display wiring only; old behavior baselines stay pinned.
import { restoreBeforeFeedbackActionApp } from './feedbackActionBaseline.mjs'
function undo(source, added, original = '') {
  if (source.split(added).length !== 2) throw Error('Support inbox allowlisted fragment changed')
  return source.replace(added, original)
}
export function restoreBeforeSupportInboxApp(source) {
  source = restoreBeforeFeedbackActionApp(source)
  source = undo(source, "import { SupportInbox } from './components/SupportInbox'\n")
  return undo(source, " support={auth.mode === 'invite' && auth.user?.role === 'admin' ? callback => <SupportInbox onRiskChange={callback} /> : undefined}")
}
import { restoreDelivery } from './deliveryProjection.mjs'
export function restoreBeforeSupportInboxWorkbench(source) {
  source = restoreDelivery('local', 'components/KnowledgeWorkbench.tsx', source)
  source = undo(source, "export function AdminWorkbench({ onExitRiskChange, children, ability, questions, aiReview, support }: { onExitRiskChange: (risk: ExitRisk) => void; children: (callback: (risk: ExitRisk) => void) => React.ReactNode; ability?: (callback: (risk: ExitRisk) => void) => React.ReactNode; questions?: (callback: (risk: ExitRisk) => void) => React.ReactNode; aiReview?: (callback: (risk: ExitRisk) => void) => React.ReactNode; support?: (callback: (risk: ExitRisk) => void) => React.ReactNode }) {", "export function AdminWorkbench({ onExitRiskChange, children, ability, questions, aiReview }: { onExitRiskChange: (risk: ExitRisk) => void; children: (callback: (risk: ExitRisk) => void) => React.ReactNode; ability?: (callback: (risk: ExitRisk) => void) => React.ReactNode; questions?: (callback: (risk: ExitRisk) => void) => React.ReactNode; aiReview?: (callback: (risk: ExitRisk) => void) => React.ReactNode }) {")
  source = undo(source, "useState<'lessons' | 'words' | 'ability' | 'questions' | 'ai' | 'support'>", "useState<'lessons' | 'words' | 'ability' | 'questions' | 'ai'>")
  source = undo(source, "const change = (next: 'lessons' | 'words' | 'ability' | 'questions' | 'ai' | 'support')", "const change = (next: 'lessons' | 'words' | 'ability' | 'questions' | 'ai')")
  source = undo(source, "{support && <button aria-pressed={tab === 'support'} onClick={() => change('support')}>用户反馈</button>}")
  return undo(source, " : tab === 'support' && support ? support(report)", '')
}
