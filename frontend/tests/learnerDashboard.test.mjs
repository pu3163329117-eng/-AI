import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

// Render the real dashboard; these fixtures never mount the read hook or create a training.
const source = await readFile(new URL('../src/components/LearnerDashboard.tsx', import.meta.url), 'utf8')
let js = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
}}).outputText.replace(/import ['"]\.\/learnerDashboard\.css['"];?/, '')
  .replace(/import \{ useProfileDashboard \} from ['"]\.\.\/profileDashboardData['"];/, 'const useProfileDashboard=()=>{throw Error("network hook mounted")}')
for (const name of ['react/jsx-runtime','react']) {
  js = js.replaceAll("'" + name + "'", JSON.stringify(import.meta.resolve(name))).replaceAll('"' + name + '"', JSON.stringify(import.meta.resolve(name)))
}
const { LearnerDashboardView } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
const ready = value => ({ state: 'ready', value })
const emptyStudy = {
  summary:{ current_streak_days:0 }, due:[], mistakeCount:0, unfinishedCount:0, unfinished:null, recent:[],
  learningDays:0, confirmedQuestions:0, confirmedMeanings:0, firstCorrect:0, firstAnswered:0, weeks:[],
}
const mission = { target_completed_sessions:1, completed_sessions_today:0, completed:false,
  recommended_lesson:{id:'A',title:'借上下文判断词义',source:'《劝学》',estimated_minutes:8} }
const ability = { dimensions:Object.fromEntries(['vocabulary','syntax','context','chapter'].map(key=>[key,{score:null}])), latest_pilot:null }
const base = { mission:ready(mission), study:ready(emptyStudy), round:ready(null), roundRecoveryRequired:false,
  ability:ready(ability), achievements:ready({achievements:[]}), retry(){} }
const noop = () => {}
function render(data) {
  return renderToStaticMarkup(createElement(LearnerDashboardView, {
    profile:{id:'fixture',display_name:'小读者',school_stage:'JUNIOR',total_points:3,completed_levels:0},
    data, onOpenSession:noop, onStartLesson:noop, onNavigate:noop, onOpenReview:noop, onReplayTour:noop, links:null,
  }))
}
test('new learner sees the recommended task and genuine empty states', () => {
  const html=render(base)
  assert.equal((html.match(/class="button button-primary"/g) || []).length,1)
  for (const copy of ['借上下文判断词义','开始今天的练习','还差 1 次完整训练','今天没有到期的复习','目前没有已保存的训练']) assert.ok(html.includes(copy),copy)
  assert.doesNotMatch(html,/ledger-trend|class="ledger-metrics"|0%<\/dd>/)
})
test('unfinished lesson and due vocabulary are discoverable on the first screen', () => {
  const last = {session_id:'S',source:'《岳阳楼记》',stage:'CORE',completed:false,updated_at:null,progressLabel:'第 1 题 · 待选原文依据'}
  const data = {...base, study:ready({...emptyStudy,unfinished:last,unfinishedCount:1,recent:[last],mistakeCount:1,
    due:[{lesson_id:'A',variable:'归',source:'《岳阳楼记》',dueOn:'2026-11-29',sessionId:'S',canPractice:true}]})}
  const html = render(data)
  for (const copy of ['继续学习','待选原文依据','「归」','查看到期词句','1 组未完成']) assert.ok(html.includes(copy),copy)
  assert.doesNotMatch(html,/开始今天的练习|今天没有到期的复习/)
})
test('six-question resume takes priority; pending or failed reads suppress creation', () => {
  const round={status:'IN_PROGRESS',current_session_id:'R',current_question:2,completed_questions:1,articles:[{source:'第一篇'},{source:'第二篇'}]}
  const active=render({...base,round:ready(round)})
  assert.match(active,/第二篇/); assert.match(active,/接下来是第 2 题/)
  for(const data of [{...base,round:{state:'error',message:'失败'}},{...base,roundRecoveryRequired:true}]) {
    const html=render(data)
    assert.doesNotMatch(html,/开始今天的练习/)
    assert.match(html,/重试读取进度|去核对进度/)
  }
  const broken = render({...base,study:{state:'error',message:'连接失败'}})
  assert.match(broken,/到期复习暂时无法读取/); assert.doesNotMatch(broken,/今天没有到期的复习/)
})
