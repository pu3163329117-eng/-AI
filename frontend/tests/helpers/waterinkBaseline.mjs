// Two separate allowlists: presentation changes and the explicitly declared
// ContentAdmin confirmation migration. Neither ignores a whole function/file.
// The new behavior has actual handler tests in waterinkContentDialogs.test.mjs.
import { restoreBeforeInkMotionApp, restoreBeforeInkMotionMain } from './inkMotionBaseline.mjs'
function undoExact(source, added, original) {
  if (source.split(added).length !== 2) throw Error('Waterink allowlisted fragment changed')
  return source.replace(added, original)
}
export function restoreBeforeWaterinkContentAdmin(source) {
  source = undoExact(source, `    requestContentChange(() => {
      setActiveId('new'); setEditingLesson(null); setForm(emptyContentForm()); setSavedForm(emptyContentForm()); setFormError(null); setSuccess(null); setReviewNote('')
    }, '当前有未保存修改，确定放弃并新建课程吗？')`, `    if (dirty && !window.confirm('当前有未保存修改，确定放弃并新建课程吗？')) return
    setActiveId('new'); setEditingLesson(null); setForm(emptyContentForm()); setSavedForm(emptyContentForm()); setFormError(null); setSuccess(null); setReviewNote('')`)
  source = undoExact(source, `  const openLesson = (lessonId: string) => requestContentChange(() => { void readLesson(lessonId) }, '当前有未保存修改，确定切换课程吗？')
  const readLesson = async (lessonId: string) => {`, `  const openLesson = async (lessonId: string) => {
    if (dirty && !window.confirm('当前有未保存修改，确定切换课程吗？')) return`)
  source = undoExact(source, `  // The original blocking confirm could not outlive its draft. Bind the async
  // modal to the visible draft and work state so a stale acceptance cannot discard it.
  const contentConfirmation = useConfirmationDialog(JSON.stringify([activeId, form, savedForm, editingLesson?.review?.content_version, reviewer, reviewNote, working]))
  const requestContentChange = (action: () => void, message: string) => {
    if (working) return
    if (!dirty) { action(); return }
    contentConfirmation.ask({ title: '保留当前修改？', message, confirmLabel: '放弃修改并继续', onConfirm: action })
  }
`, '')
  source = undoExact(source, '<><main className="content-admin-page">', '<main className="content-admin-page">')
  return undoExact(source, '</main>{contentConfirmation.modal}</>', '</main>')
}
export function restoreBeforeWaterinkApp(source) {
  return restoreBeforeWaterinkContentAdmin(restoreBeforeInkMotionApp(source))
    .replace("import { WaterinkMobileNavigation, WaterinkProfileLinks } from './components/WaterinkNavigation'\n", '')
    .replace('function ProfilePage({ profile, onStart, onReplayTour, onNavigate, adminAllowed }: { profile: LearnerProfile; onStart: () => void; onReplayTour: () => void; onNavigate: (page: Page) => void; adminAllowed: boolean })', 'function ProfilePage({ profile, onStart, onReplayTour }: { profile: LearnerProfile; onStart: () => void; onReplayTour: () => void })')
    .replace('      <WaterinkProfileLinks onNavigate={onNavigate} adminAllowed={adminAllowed} />\n', '')
    .replace('app-shell polished waterink-theme${', 'app-shell polished${')
    .replace('    <WaterinkMobileNavigation page={page} hasProfile={!!profile} onNavigate={navigate} />\n', '')
    .replace('onReplayTour={replayTour} onNavigate={navigate} adminAllowed={adminAllowed} />}', 'onReplayTour={replayTour} />}')
}
export function restoreBeforeWaterinkMain(source) {
  return restoreBeforeInkMotionMain(source)
    .replace("import './waterink.css'\n", '')
    .replace("import './waterinkEntry.css'\n", '')
    .replace("import './waterinkStudy.css'\n", '')
    .replace("import './waterinkAdmin.css'\n", '')
    .replace('<div className="waterink-theme waterink-root"><RenderBoundary><ConnectionStatus /><App /></RenderBoundary></div>', '<RenderBoundary><ConnectionStatus /><App /></RenderBoundary>')
}
