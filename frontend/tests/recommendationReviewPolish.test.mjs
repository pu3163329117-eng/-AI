import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const dataUrl = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const compile = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const source = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8')
const reactRuntime = import.meta.resolve('react/jsx-runtime')
const hooks = dataUrl(`export const useState=(...args)=>globalThis.__queuePolishHooks.useState(...args); export const useRef=(...args)=>globalThis.__queuePolishHooks.useRef(...args); export const useEffect=(...args)=>globalThis.__queuePolishHooks.useEffect(...args); export const useId=()=>globalThis.__queuePolishHooks.useId();`)
const api = dataUrl(`export const learningPathApi={recommendations:(...args)=>globalThis.__queuePolishApi.recommendations(...args),generate:(...args)=>globalThis.__queuePolishApi.generate(...args),start:(...args)=>globalThis.__queuePolishApi.start(...args)};let n=0;export const pathRequestId=()=> 'synthetic-request-'+(++n);`)
const paths = dataUrl(compile(await source('learningPath.ts')))
const http = dataUrl(compile(await source('http.ts')))
const { RequestError } = await import(http)
const queueSource = await source('components/RecommendationQueue.tsx')
let queueJs = compile(queueSource).replace(/import ['"][^'"]+\.css['"];?/g, '')
for (const [name, value] of [['react', hooks], ['react/jsx-runtime', reactRuntime], ['../learningPathApi', api], ['../learningPath', paths], ['../http', http]]) queueJs = queueJs.replaceAll(`from '${name}'`, `from ${JSON.stringify(value)}`).replaceAll(`from "${name}"`, `from ${JSON.stringify(value)}`)
const { RecommendationQueue } = await import(dataUrl(queueJs))
const task = { id: 'synthetic-task', title: '劝学', category: 'MAIN', status: 'READY', task_type: 'WHOLE_READING', material_extent: 'FULL', ability_level: 'L1', source: '荀子', dimension_tags: [], reason: '阅读已发布课文', content_version: 'synthetic-1' }
const plan = () => ({ profile_id: 'profile-one', practice_level: 'L1', level_source: 'FOUNDATION_DEFAULT', created_at: '2026-10-18T00:00:00Z', explanation: '未定级，按基础起点练习。', tasks: [{ ...task }], gaps: [] })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const tick = async () => { await Promise.resolve(); await Promise.resolve() }
function host(render) {
  const slots = [], effects = []; let cursor = 0, dirty = true, output
  const h = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true } }] },
    useRef(initial) { return slots[cursor++] ??= { current: initial } },
    useId() { return slots[cursor++] ??= `fixture-id-${cursor}` },
    useEffect(effect, deps) { const i = cursor++, previous = slots[i]; if (!previous || deps.some((x, j) => !Object.is(x, previous.deps[j]))) { const entry = { deps, cleanup: previous?.cleanup }; slots[i] = entry; effects.push(() => { entry.cleanup?.(); entry.cleanup = effect() }) } },
    flush() { let attempts = 0; do { assert.ok(++attempts < 10); dirty = false; cursor = 0; globalThis.__queuePolishHooks = h; try { output = render() } finally { delete globalThis.__queuePolishHooks } while (effects.length) effects.shift()() } while (dirty); return output },
    dispose() { for (const slot of slots) slot?.cleanup?.() },
  }; return h
}
function find(tree, predicate) { if (!tree || typeof tree !== 'object') return null; if (predicate(tree)) return tree; for (const child of [tree.props?.children].flat(Infinity)) { const result = find(child, predicate); if (result) return result } return null }
function label(node) { return [node?.props?.children].flat(Infinity).filter(x => typeof x === 'string').join('') }
function button(tree, text) { const result = find(tree, node => node.type === 'button' && label(node).includes(text)); assert.ok(result, text); return result }
function setup(overrides = {}) {
  globalThis.__queuePolishApi = { recommendations: async () => plan(), generate: async () => plan(), start: async () => ({ task: { ...task, status: 'IN_PROGRESS' }, session_id: 'synthetic-session' }), ...overrides }
  const started = [], props = { profileId: 'profile-one', onStartSession: id => started.push(id) }
  const component = RecommendationQueue(props).type
  const runner = host(() => component(props)); return { runner, started, props }
}
test.afterEach(() => { delete globalThis.__queuePolishApi })

test('profile-keyed boundary remounts all saved and uncertain recommendation state on profile changes', () => {
  const first = RecommendationQueue({ profileId: 'one', onStartSession() {} })
  const second = RecommendationQueue({ profileId: 'two', onStartSession() {} })
  assert.notEqual(first.key, second.key)
  assert.equal(RecommendationQueue({ profileId: null, onStartSession() {} }).key, 'no-profile')
})

test('dirty start uses inline confirmation; cancel keeps choice and confirm sends exactly once', async () => {
  let calls = 0
  const waiting = deferred(), { runner, started } = setup({ start: () => { calls++; return waiting.promise } })
  try {
    runner.flush(); await tick(); let tree = runner.flush()
    find(tree, node => node.type === 'input' && node.props.name === 'path-practice-level' && node.props.checked === false).props.onChange()
    tree = runner.flush()
    button(tree, '开始这条训练').props.onClick({ currentTarget: { focus() {} } })
    tree = runner.flush()
    assert.ok(find(tree, node => node.props?.role === 'dialog')); assert.equal(calls, 0)
    button(tree, '保留选择').props.onClick(); tree = runner.flush()
    assert.equal(find(tree, node => node.props?.role === 'dialog'), null)
    button(tree, '开始这条训练').props.onClick({ currentTarget: { focus() {} } }); tree = runner.flush()
    const confirm = button(tree, '沿用当前队列并开始'); confirm.props.onClick(); confirm.props.onClick()
    assert.equal(calls, 1)
    waiting.resolve({ task: { ...task, status: 'IN_PROGRESS' }, session_id: 'synthetic-session' }); await tick(); runner.flush()
    assert.deepEqual(started, ['synthetic-session'])
  } finally { runner.dispose() }
})

test('Escape cancels only the inline decision without a write or lost choice', async () => {
  const { runner } = setup()
  try {
    runner.flush(); await tick(); let tree = runner.flush()
    find(tree, node => node.type === 'input' && node.props.checked === false).props.onChange(); tree = runner.flush()
    button(tree, '开始这条训练').props.onClick({ currentTarget: { focus() {} } }); tree = runner.flush()
    let prevented = false
    find(tree, node => node.props?.role === 'dialog').props.onKeyDown({ key: 'Escape', preventDefault() { prevented = true } })
    tree = runner.flush(); assert.equal(prevented, true); assert.equal(find(tree, node => node.props?.role === 'dialog'), null)
    assert.ok(find(tree, node => node.type === 'input' && node.props.checked === true))
  } finally { runner.dispose() }
})

test('uncertain generation only retries its original idempotency key and practice level', async () => {
  const calls = [], uncertain = new RequestError('NETWORK_ERROR')
  const { runner } = setup({ generate: async (...args) => { calls.push(args); if (calls.length === 1) throw uncertain; return plan() } })
  try {
    runner.flush(); await tick(); let tree = runner.flush()
    button(tree, '确认起点并生成').props.onClick(); await tick(); tree = runner.flush()
    assert.equal(button(tree, '确认起点并生成').props.disabled, true)
    button(tree, '恢复上一次提交').props.onClick(); await tick(); runner.flush()
    assert.equal(calls.length, 2); assert.deepEqual(calls[0], calls[1])
  } finally { runner.dispose() }
})

test('unmounted queue ignores a late start success instead of navigating another profile', async () => {
  const waiting = deferred(), { runner, started } = setup({ start: () => waiting.promise })
  runner.flush(); await tick(); const tree = runner.flush()
  button(tree, '开始这条训练').props.onClick({ currentTarget: { focus() {} } }); runner.dispose()
  waiting.resolve({ task: { ...task, status: 'IN_PROGRESS' }, session_id: 'late-session' }); await tick()
  assert.deepEqual(started, [])
})

test('review empty state distinguishes no stored mistakes from a failed search and invents no mastery', async () => {
  const reviewHelper = dataUrl(compile(await source('reviewRecall.ts')))
  let js = compile(await source('components/ReviewRecallBoard.tsx')).replace(/import ['"][^'"]+\.css['"];?/g, '')
  for (const [name, value] of [['react', import.meta.resolve('react')], ['react/jsx-runtime', reactRuntime], ['../reviewRecall', reviewHelper]]) js = js.replaceAll(`from '${name}'`, `from ${JSON.stringify(value)}`).replaceAll(`from "${name}"`, `from ${JSON.stringify(value)}`)
  const { ReviewRecallBoard } = await import(dataUrl(js))
  const html = renderToStaticMarkup(createElement(ReviewRecallBoard, { items: [], busy: false, onStart() {} }))
  assert.match(html, /当前还没有错题记录/); assert.match(html, /没有记录不代表已经掌握/)
  assert.doesNotMatch(html, /没有找到匹配的错题|清空搜索/)
})

test('native confirmation is absent and page-owned styles retain narrow-screen and reduced-motion fallbacks', async () => {
  assert.doesNotMatch(queueSource, /window\.confirm/)
  const css = await source('components/recommendationQueue.css')
  assert.match(css, /max-width: 32rem/); assert.match(css, /min-width: 0/)
  assert.match(await source('components/reviewRecall.css'), /prefers-reduced-motion: reduce/)
})
