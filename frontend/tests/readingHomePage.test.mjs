import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const source = path => readFile(new URL(`../src/${path}`, import.meta.url), 'utf8')
const compile = value => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const moduleUrl = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const httpUrl = moduleUrl(compile(await source('http.ts')))
// RecommendationQueue has its own real-state tests. Stub only its independent
// network boundary here, then inspect the actual forwarded callback contract.
const queueUrl = moduleUrl('export function RecommendationQueue() { return null }')
const motionUrl = moduleUrl('export function InkScene() { return null }; export function RepellingTitle() { return null }')
const roundUrl = moduleUrl('export function TrainingRoundEntry() { return null }')
const hooksUrl = moduleUrl('export const useCallback=cb=>cb; export const useRef=value=>({current:value}); export const useState=value=>[value?.status===\'loading\' ? {status:\'ready\',active:null} : value,()=>{}];')
const componentSource = await source('components/ReadingHomePage.tsx')
let js = compile(componentSource).replace(/import ['"]\.\/readingHomePage\.css['"];?/, '')
for (const [from, to] of [['react', hooksUrl], ['./TrainingRoundEntry', roundUrl], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')], ['./RecommendationQueue', queueUrl], ['../motion/InkScene', motionUrl], ['../motion/RepellingTitle', motionUrl], ['../http', httpUrl]]) js = js.replaceAll(`'${from}'`, JSON.stringify(to)).replaceAll(`"${from}"`, JSON.stringify(to))
const { ReadingHomePage } = await import(moduleUrl(js))
const first = { id: 'course-first', title: '第一篇真实课程的标题', source: '第一篇资料', difficulty: '基础', estimated_minutes: 7, summary: '来自服务端的第一课内容概述。' }
const second = { id: 'course-recommended', title: '今日服务端推荐的另一篇', source: '第二篇资料', difficulty: '进阶', estimated_minutes: 13, summary: '这是今日推荐记录中的内容概述。' }
const fixture = overrides => ({ profile: { id: 'synthetic-profile', display_name: '合成学习者', school_stage: 'JUNIOR', total_points: 42, completed_levels: 3 }, lessons: [first, second], loading: false, catalogError: null, onRetry() {}, onStart() {}, onAssessment() {}, onPractice() {}, onStartSession() {}, onRiskChange() {}, isStarting: false, error: null, mission: { mission_date: '2026-10-22', target_completed_sessions: 2, completed_sessions_today: 1, completed: false, recommended_lesson: second }, missionLoading: false, missionError: null, ...overrides })
const render = overrides => renderToStaticMarkup(createElement(ReadingHomePage, fixture(overrides)))
function text(node) { if (node == null || typeof node === 'boolean') return ''; if (typeof node !== 'object') return String(node); return (Array.isArray(node.props?.children) ? node.props.children.flat(Infinity) : [node.props?.children]).map(text).join('') }
function flatten(node) { if (!node || typeof node !== 'object') return []; if (typeof node.type === 'function') return [node, ...flatten(node.type(node.props))]; return [node, ...(Array.isArray(node.props?.children) ? node.props.children.flat(Infinity) : [node.props?.children]).flatMap(flatten)] }

test('formal home displays server-selected lesson, actual mission counters and all available courses, never prototype samples', () => {
  const html = render()
  assert.match(html, /<main class="reading-home" aria-labelledby="home-title">/)
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1)
  assert.match(html, /<h1 id="home-title">今日服务端推荐的另一篇<\/h1>/)
  for (const label of [first.title, second.title, first.summary, second.summary, '约 13 分钟 · 2 题 · 原文判断 + 跨篇迁移', '2 个可选练习', '初中文章短练习', '今日已完成 1 / 2 次训练']) assert.ok(html.includes(label), label)
  assert.match(html, /<progress value="1" max="2"/)
  assert.doesNotMatch(html, /君子生非异也|假：从施受关系|交互示例|不连接账号|不保存学习记录|已获认证|保证提分/)
})

test('mission recommendation takes precedence, null recommendation falls back to first course, and empty courses stay honest', () => {
  assert.match(render({ mission: null }), /<h1 id="home-title">第一篇真实课程的标题<\/h1>/)
  assert.match(render({ mission: { ...fixture().mission, recommended_lesson: null } }), /<h1 id="home-title">第一篇真实课程的标题<\/h1>/)
  const empty = render({ lessons: [], mission: null })
  assert.match(empty, /初中暂时没有可练习的文章/); assert.doesNotMatch(empty, /开始今日关卡|<progress|0 个可选关卡/)
  const senior = render({ profile: { ...fixture().profile, school_stage: 'SENIOR' } })
  assert.match(senior, /高中文章短练习/)
})

test('primary start, each catalogue choice, assessment and retry preserve actual callback identities', () => {
  const calls = []
  const tree = ReadingHomePage(fixture({ onStart: id => calls.push(['start', id]), onAssessment: () => calls.push(['assessment']) }))
  const buttons = flatten(tree).filter(node => node.type === 'button')
  assert.deepEqual(buttons.map(text), ['开始今天的练习 →', '换一篇', '进入能力试测 →', '开始 →', '选择 →'])
  const hero = flatten(tree).find(n => n.props.className?.startsWith('reading-home-today'))
  assert.equal(flatten(hero).filter(n => n.type === 'button' && n.props.className.includes('button-primary')).length, 1)
  const more = flatten(tree).find(n => n.type === 'details')
  assert.equal(more.props.open, undefined)
  assert.equal(flatten(more).filter(n => n.type?.name === 'TrainingRoundEntry').length,1)
  for (const node of buttons) node.props.onClick()
  assert.deepEqual(calls, [['start',second.id], ['assessment'], ['start', first.id], ['start', second.id]])
  const errorTree = ReadingHomePage(fixture({ catalogError: 'NETWORK_ERROR', onRetry: () => calls.push(['retry']) }))
  const retries = flatten(errorTree).filter(node => node.type === 'button' && text(node) === '重新读取 →')
  assert.equal(retries.length, 2); for (const retry of retries) retry.props.onClick()
  assert.equal(calls.filter(call => call[0] === 'retry').length, 2)
})

test('recommendation queue receives profile, busy, all guarded actions and original exit-risk callback unchanged', () => {
  const calls = []
  const props = fixture({ isStarting: true, onAssessment: () => calls.push('assessment'), onPractice: () => calls.push('practice'), onStartSession: id => calls.push(id), onRiskChange: risk => calls.push(risk) })
  const tree = ReadingHomePage(props)
  const queue = flatten(tree).find(node => typeof node.type === 'function' && node.type.name === 'RecommendationQueue')
  assert.ok(queue); assert.equal(queue.props.profileId, props.profile.id); assert.equal(queue.props.externalBusy, true)
  for (const key of ['onAssessment', 'onPractice', 'onStartSession']) assert.equal(queue.props[key], props[key])
  queue.props.onPractice(); queue.props.onStartSession('server-session'); queue.props.onRiskChange('uncertain')
  assert.deepEqual(calls, ['practice', 'server-session', 'uncertain'])
})

test('catalogue loading and read failure do not display stale courses, while start failures stay visible', () => {
  const loading = render({ loading: true })
  assert.match(loading, /正在读取练习篇目/); assert.doesNotMatch(loading, /今日服务端推荐的另一篇|开始今日关卡|个可选关卡/)
  const failed = render({ catalogError: 'NETWORK_ERROR' })
  assert.match(failed, /role="alert"/); assert.match(failed, /暂时打不开篇目列表/); assert.doesNotMatch(failed, /今日服务端推荐的另一篇|开始今日关卡/)
  assert.match(render({ error: '合成开始错误' }), /无法开始训练：合成开始错误/)
})

test('busy state disables all course starts and retains preparation status, without changing callback wiring', () => {
  const tree = ReadingHomePage(fixture({ isStarting: true }))
  const buttons = flatten(tree).filter(node => node.type === 'button')
  assert.equal(text(buttons[0]), '开始今天的练习 →')
  for (const node of buttons.filter(node => !text(node).includes('能力试测'))) assert.equal(node.props.disabled, true)
  const round = flatten(tree).find(node => typeof node.type === 'function' && node.type.name === 'TrainingRoundEntry')
  assert.equal(round.props.busy, true)
})

test('mission loading/error/absent states never invent counts; completed mission respects actual numerator and target', () => {
  const loading = render({ missionLoading: true }), error = render({ missionError: 'SYNTHETIC_FAILURE' }), absent = render({ mission: null })
  assert.match(loading, /正在整理进度/); assert.match(error, /进度暂不可用/)
  for (const html of [loading, error, absent]) assert.doesNotMatch(html, /<progress|今日已完成/)
  const completed = render({ mission: { ...fixture().mission, completed: true, completed_sessions_today: 3 } })
  assert.match(completed, /今天的任务已完成/); assert.match(completed, /今日已完成 3 \/ 2 次训练/); assert.match(completed, /<progress value="2" max="2"/)
  assert.doesNotMatch(render({ mission: { ...fixture().mission, target_completed_sessions: 0 } }), /<progress/)
})

test('server-provided text remains escaped, and composition adds no network, persistence or answer material', () => {
  const unsafe = { ...first, title: '<script>synthetic-title</script>', summary: '<img src=x onerror=synthetic()>' }
  const html = render({ lessons: [unsafe], mission: null })
  assert.match(html, /&lt;script&gt;/); assert.match(html, /&lt;img/); assert.doesNotMatch(html, /<script>|<img/)
  assert.doesNotMatch(componentSource, /fetch\(|localStorage|sessionStorage|window\.|document\.|dangerouslySetInnerHTML|\.choices|\.answer|\.passage|useEffect/)
})

test('formal home stylesheet is scoped, token-based and readable without negative Chinese spacing', async () => {
  const css = await source('components/readingHomePage.css')
  for (const token of ['--inkroom-paper', '--inkroom-ink', '--inkroom-muted', '--inkroom-line']) assert.ok(css.includes(token))
  assert.match(css, /padding: 24px 20px 40px/); assert.match(css, /min-width: 44px; min-height: 48px/)
  assert.match(css, /font-size: 16px/); assert.match(css, /grid-template-columns: minmax\(0, 1fr\)/)
  assert.match(css, /focus-visible/); assert.match(css, /prefers-reduced-motion/)
  assert.doesNotMatch(css, /letter-spacing:\s*-|url\(|position:\s*fixed|\.hero\b|\.streak\b/)
})

test('home resumes a saved single-article session without creating another session', () => {
  const calls = []
  const tree = ReadingHomePage(fixture({activeSession:{session_id:'existing',source:'前次阅读'},onStart(){throw Error('unexpected create')},onStartSession:id=>calls.push(id)}))
  const hero = flatten(tree).find(n => n.props.className?.startsWith('reading-home-today'))
  const button = flatten(hero).find(n=>n.type==='button' && n.props.className.includes('button-primary'))
  assert.equal(text(button),'继续学习 →'); button.props.onClick(); assert.deepEqual(calls,['existing'])
  assert.equal(flatten(hero).some(n=>n.type==='button' && text(n)==='换一篇'),false)
})
test('history read failure keeps the primary action read-only', () => {
  let retries=0
  const tree=ReadingHomePage(fixture({historyError:'NETWORK_ERROR',onRetryHistory:()=>retries++,onStart(){throw Error('unexpected create')}}))
  const button=flatten(tree).find(n=>n.type==='button' && n.props.className.includes('button-primary'))
  assert.equal(text(button),'重新读取进度 →'); button.props.onClick(); assert.equal(retries,1)
})
