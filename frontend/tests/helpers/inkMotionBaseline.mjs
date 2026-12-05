// Exact visual-only additions. Existing historical behavior hashes stay pinned;
// do not replace whole functions or bless new baseline digests.
import { restoreBeforeSupportInboxApp } from './supportInboxBaseline.mjs'
import { restoreBeforeFeedbackActionMain } from './feedbackActionBaseline.mjs'
import { restoreBeforeSixRound } from './sixRoundBaseline.mjs'
function undo(source, added, original = '') {
  if (source.split(added).length !== 2) throw Error('Ink motion allowlisted fragment changed')
  return source.replace(added, original)
}
export function restoreBeforeInkMotionApp(source) {
  source = restoreBeforeSupportInboxApp(source)
  source = undo(source, "import { InkScene } from './motion/InkScene'\n")
  source = undo(source, "import { InkMotionControl, useInkMotion } from './motion/useInkMotion'\n")
  source = undo(source, '  const inkMotion = useInkMotion()\n')
  source = undo(source, '  inkMotion,\n')
  source = undo(source, '  inkMotion?: { enabled: boolean }\n')
  source = undo(source, '      <header className={`practice-heading${inkMotion ? \' has-ink-scene\' : \'\'}`}>\n        {inkMotion && <InkScene enabled={inkMotion.enabled} compact sceneKey="practice" />}','      <header className="practice-heading">')
  source = undo(source, "    {profile && (page === 'home' || page === 'practice') && <InkMotionControl reduced={inkMotion.reduced} systemReduced={inkMotion.systemReduced} onChange={inkMotion.setReduced} />}\n")
  source = undo(source, '<ReadingHomePage inkMotion={inkMotion}', '<ReadingHomePage')
  return undo(source, '<SpecializedPracticePage inkMotion={inkMotion}', '<SpecializedPracticePage')
}
export function restoreBeforeInkMotionMain(source) {
  source = restoreBeforeFeedbackActionMain(source)
  return undo(source, "import './motion/inkMotionIntegration.css'\n")
}
export function restoreBeforeInkMotionHome(source) {
  source = restoreBeforeSixRound('components/ReadingHomePage.tsx', source)
  source = undo(source, "import { InkScene } from '../motion/InkScene'\n")
  source = undo(source, "import { RepellingTitle } from '../motion/RepellingTitle'\n")
  source = undo(source, '  inkMotion?: { enabled: boolean }\n')
  source = undo(source, 'missionError, inkMotion }: ReadingHomePageProps)', 'missionError }: ReadingHomePageProps)')
  source = undo(source, '<section className={`reading-home-today${inkMotion ? \' has-ink-scene\' : \'\'}`} aria-label="今日阅读与任务">\n      {inkMotion && <InkScene enabled={inkMotion.enabled} sceneKey="home" />}', '<section className="reading-home-today" aria-label="今日阅读与任务">')
  return undo(source, '{inkMotion ? <RepellingTitle id="home-title" text={todayLesson.title} enabled={inkMotion.enabled} /> : <h1 id="home-title">{todayLesson.title}</h1>}', '<h1 id="home-title">{todayLesson.title}</h1>')
}
