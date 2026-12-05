import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const compile = source => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText
const stateSource = await readFile(new URL('../src/studio/studyTrainingState.ts', import.meta.url), 'utf8')
const componentSource = await readFile(new URL('../src/studio/StudyTraining.tsx', import.meta.url), 'utf8')
const css = await readFile(new URL('../src/studio/studyTraining.css', import.meta.url), 'utf8')
const stateUrl = dataModule(compile(stateSource))
const stateModule = await import(stateUrl)
const { createTrainingDemoState: fresh, trainingDemoReducer: reduce, trainingDraftIsDirty,
  trainingDraftError, TRAINING_EXCERPT, TRAINING_PARAGRAPH, TRAINING_CHOICES, TRAINING_NOTES,
  TRAINING_LAYERS, trainingSentenceAt, trainingReadingUnits } = stateModule

// The repository uses deterministic hook/node tests without a DOM dependency.
// This covers component handlers and lifecycle, NOT native dialog focus/layout.
const hooksUrl = dataModule(`
let slots=[],cursor=0,pending=[];
export function reset(){slots=[];cursor=0;pending=[]}
export function begin(){cursor=0;pending=[]}
export function useRef(value){const i=cursor++;if(!slots[i])slots[i]={current:value};return slots[i]}
export function useReducer(reducer,initial,init){const i=cursor++;if(!slots[i])slots[i]={value:init?init(initial):initial};return [slots[i].value,action=>{slots[i].value=reducer(slots[i].value,action)}]}
export function useEffect(fn,deps){const i=cursor++;const old=slots[i];if(!old||!deps||deps.some((value,index)=>!Object.is(value,old.deps[index]))){pending.push(()=>{old?.cleanup?.();const cleanup=fn();slots[i]={deps,cleanup}})}}
export function effects(){pending.forEach(fn=>fn());pending=[]}
export function unmount(){slots.forEach(slot=>slot.cleanup?.());slots=[]}
`)
const jsxUrl = dataModule('export const Fragment=Symbol("fragment");export const jsx=(type,props)=>({type,props});export const jsxs=jsx;')
const dialogUrl = dataModule('export function StudioDialog(){throw new Error("Native dialog belongs to the integration test")};')
const componentUrl = dataModule(compile(componentSource)
  .replace("'react'", JSON.stringify(hooksUrl))
  .replace('"react/jsx-runtime"', JSON.stringify(jsxUrl))
  .replace("'./StudioDialog'", JSON.stringify(dialogUrl))
  .replace("'./studyTrainingState'", JSON.stringify(stateUrl))
  .replace("import './studyTraining.css';", ''))
const { StudyTraining } = await import(componentUrl)
const hooks = await import(hooksUrl)
const { StudioDialog } = await import(dialogUrl)
const globals = Object.fromEntries(['window', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))

function text(node) {
  if (Array.isArray(node)) return node.map(text).join('')
  if (node && typeof node === 'object') return text(node.props?.children)
  return node === null || node === undefined || typeof node === 'boolean' ? '' : String(node)
}
function nodes(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => nodes(child, predicate))
  if (!node || typeof node !== 'object') return []
  return [...(predicate(node) ? [node] : []), ...nodes(node.props?.children, predicate)]
}
function setup() {
  hooks.reset()
  const timers = new Map(), cancelled = []
  let next = 0, exits = 0
  globalThis.window = {
    setTimeout(callback, delay) { timers.set(++next, { callback, delay }); return next },
    clearTimeout(id) { cancelled.push(id); timers.delete(id) },
  }
  globalThis.document = { querySelector: () => null }
  const render = () => { hooks.begin(); const result = StudyTraining({ onExit: () => exits++ }); hooks.effects(); return result }
  return { render, timers, cancelled, get exits() { return exits }, finish() {
    const [id, pending] = timers.entries().next().value; timers.delete(id); pending.callback()
  } }
}
const one = (tree, predicate) => { const results = nodes(tree, predicate); assert.equal(results.length, 1); return results[0] }
const button = (tree, label) => one(tree, node => node.type === 'button' && text(node) === label)
const radio = (tree, value) => one(tree, node => node.type === 'input' && node.props.value === value)
const textarea = tree => one(tree, node => node.type === 'textarea')
const dialog = tree => one(tree, node => node.type === StudioDialog)
const submit = tree => one(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })

test.afterEach(() => {
  hooks.unmount()
  for (const [key, descriptor] of Object.entries(globals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else delete globalThis[key]
  }
})

test('training content is a continuous existing excerpt, not a whole work', () => {
  assert.ok(TRAINING_PARAGRAPH.endsWith(TRAINING_EXCERPT))
  assert.equal(TRAINING_EXCERPT, '假舆马者，非利足也，而致千里；假舟楫者，非能水也，而绝江河。君子生非异也，善假于物也。')
  assert.deepEqual(Object.keys(TRAINING_NOTES), ['假', '利', '绝'])
  assert.match(TRAINING_NOTES.假.meaning, /借助/)
  assert.match(TRAINING_NOTES.绝.meaning, /横渡/)
  assert.deepEqual(TRAINING_LAYERS.map(layer => layer.label), ['词', '句', '段', '篇', '时代'])
})

test('punctuation stays with the previous glyph without changing codepoint positions', () => {
  const units = trainingReadingUnits()
  assert.equal(units.map(unit => unit.character + unit.punctuation).join(''), TRAINING_EXCERPT)
  for (const unit of units) {
    assert.doesNotMatch(unit.character, /[，；。！？、：\s]/u)
    assert.equal(Array.from(TRAINING_EXCERPT)[unit.position], unit.character)
  }
  assert.ok(units.some(unit => unit.punctuation === '；'))
  assert.ok(units.some(unit => unit.punctuation === '。'))
})

test('blank state is fresh and has no score, network or persisted learning state', () => {
  const first = fresh(), second = fresh()
  assert.notEqual(first, second)
  first.draft.reason = 'only the first object'
  assert.equal(second.draft.reason, '')
  assert.equal(trainingDraftIsDirty(second.draft), false)
  assert.doesNotMatch(stateSource + componentSource, /\bfetch\s*\(|localStorage|sessionStorage|indexedDB|from\s+['"].*api/i)
  assert.doesNotMatch(stateSource, /correct_answer|score|points\s*:/)
})

test('both an explicit choice and a nonblank reason are required, no correctness is inferred', () => {
  let state = fresh()
  assert.match(trainingDraftError(state.draft), /选择/)
  state = reduce(state, { type: 'SUBMIT' })
  assert.equal(state.phase, 'editing')
  state = reduce(state, { type: 'ANSWER', answer: TRAINING_CHOICES[0] })
  state = reduce(state, { type: 'REASON', reason: ' \t ' })
  assert.match(trainingDraftError(state.draft), /理由/)
  for (const answer of TRAINING_CHOICES) {
    const ready = { ...fresh(), draft: { answer, reason: '这是一个演示理由' } }
    assert.equal(reduce(ready, { type: 'SUBMIT' }).phase, 'processing')
  }
})

test('reason is bounded by Unicode code points instead of splitting surrogate pairs', () => {
  const state = reduce(fresh(), { type: 'REASON', reason: '𠀀'.repeat(301) })
  assert.equal(Array.from(state.draft.reason).length, 300)
  assert.equal(state.draft.reason.length, 600)
  assert.equal(trainingDraftIsDirty(state.draft), true)
})

test('processing locks the draft, rejects duplicate submits and freezes a submission copy', () => {
  const ready = { ...fresh(), draft: { answer: TRAINING_CHOICES[1], reason: '原文里有一组例子' } }
  const working = reduce(ready, { type: 'SUBMIT' })
  assert.notEqual(working.submitted, working.draft)
  for (const action of [{ type: 'ANSWER', answer: TRAINING_CHOICES[0] }, { type: 'REASON', reason: 'changed' },
    { type: 'SUBMIT' }, { type: 'EDIT' }, { type: 'EXIT' }]) assert.equal(reduce(working, action), working)
  const done = reduce(working, { type: 'COMPLETE' })
  assert.equal(done.phase, 'feedback')
  assert.equal(done.submitted.answer, TRAINING_CHOICES[1])
  const editing = reduce(done, { type: 'EDIT' })
  assert.equal(editing.phase, 'editing')
  assert.deepEqual(editing.draft, ready.draft)
  assert.equal(editing.submitted, null)
})

test('only one overlay can be active, context layers are manual and exit close keeps draft', () => {
  let state = reduce(fresh(), { type: 'REASON', reason: '未完成草稿' })
  state = reduce(state, { type: 'CONTEXT', selection: 2 })
  assert.deepEqual(state.overlay, { kind: 'context' })
  assert.equal(state.layer, 'WORD')
  state = reduce(state, { type: 'LAYER', layer: 'ERA' })
  assert.equal(state.layer, 'ERA')
  assert.equal(reduce(state, { type: 'EXIT' }), state)
  state = reduce(state, { type: 'CLOSE' })
  state = reduce(state, { type: 'EXIT' })
  assert.deepEqual(state.overlay, { kind: 'exit' })
  assert.equal(reduce(state, { type: 'CONTEXT', selection: 0 }), state)
  state = reduce(state, { type: 'CLOSE' })
  assert.equal(state.draft.reason, '未完成草稿')
  assert.deepEqual(reduce(state, { type: 'DISCARD' }), fresh())
})

test('invalid context offsets are ignored and sentence boundaries preserve semicolon context', () => {
  const initial = fresh()
  for (const selection of [-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER]) {
    assert.equal(reduce(initial, { type: 'CONTEXT', selection }), initial)
  }
  const first = trainingSentenceAt(0)
  assert.match(first, /千里；假舟楫/)
  assert.ok(first.endsWith('江河。'))
  assert.equal(trainingSentenceAt(Array.from(TRAINING_EXCERPT).length - 2), '君子生非异也，善假于物也。')
})

test('component shows prototype boundaries and only one native-dialog primitive', () => {
  const e = setup(), tree = e.render()
  assert.match(text(tree), /不会判题、评分或改变/)
  assert.match(text(tree), /刷新或退出会清除/)
  assert.equal(dialog(tree).props.open, false)
  assert.equal(nodes(tree, node => node.type === 'dialog').length, 0)
  assert.equal(e.timers.size, 0)
  assert.equal(nodes(tree, node => node.type === 'input' && node.props.type === 'radio').length, 3)
})

test('component clean exit leaves directly; dirty cancellation and clear exit are distinct', () => {
  const e = setup()
  button(e.render(), '← 退出训练').props.onClick()
  assert.equal(e.exits, 1)
  textarea(e.render()).props.onChange({ target: { value: '保留这一份草稿' } })
  button(e.render(), '← 退出训练').props.onClick()
  let tree = e.render()
  assert.equal(dialog(tree).props.open, true)
  assert.match(dialog(tree).props.title, /清除/)
  button(dialog(tree).props.footer, '留在训练，保留草稿').props.onClick()
  tree = e.render()
  assert.equal(textarea(tree).props.value, '保留这一份草稿')
  assert.equal(e.exits, 1)
  button(tree, '← 退出训练').props.onClick()
  tree = e.render()
  button(dialog(tree).props.footer, '清除草稿并退出').props.onClick()
  assert.equal(e.exits, 2)
  assert.equal(textarea(e.render()).props.value, '')
})

test('closing context retains its title, content and context variant through exit animation', () => {
  const e = setup()
  let tree = e.render()
  one(tree, node => node.type === 'button' && node.props['aria-label'] === '查看“假”的语境，第 1 字').props.onClick()
  tree = e.render()
  assert.equal(dialog(tree).props.variant, 'context')
  assert.match(text(dialog(tree).props.children), /借助、利用/)
  dialog(tree).props.onClose()
  tree = e.render()
  assert.equal(dialog(tree).props.open, false)
  assert.equal(dialog(tree).props.variant, 'context')
  assert.match(dialog(tree).props.title, /“假”的五层语境/)
  assert.match(text(dialog(tree).props.children), /借助、利用/)
  assert.doesNotMatch(text(dialog(tree).props.children), /留在训练/)
})

test('unregistered word never borrows a registered meaning and layers remain available', () => {
  const e = setup()
  let tree = e.render()
  one(tree, node => node.type === 'button' && node.props['aria-label'] === '查看“舆”的语境，第 2 字').props.onClick()
  tree = e.render()
  assert.match(text(dialog(tree).props.children), /本原型未提供该字释义/)
  assert.doesNotMatch(text(dialog(tree).props.children), /借助、利用。/)
  button(dialog(tree).props.children, '段').props.onClick()
  tree = e.render()
  assert.match(text(dialog(tree).props.children), /吾尝终日而思矣/)
  assert.match(text(dialog(tree).props.children), /不是整篇/)
  button(dialog(tree).props.children, '时代').props.onClick()
  assert.match(text(dialog(e.render()).props.children), /荀子 · 战国/)
})

test('reader has one Tab entry and arrow keys move without opening a dialog', () => {
  const e = setup()
  let tree = e.render()
  const words = nodes(tree, node => node.type === 'button' && node.props['aria-label']?.startsWith('查看“'))
  assert.equal(words.filter(node => node.props.tabIndex === 0).length, 1)
  let focused = false
  words[1].props.ref({ focus() { focused = true } })
  let prevented = false
  words[0].props.onKeyDown({ key: 'ArrowRight', preventDefault() { prevented = true } })
  tree = e.render()
  assert.equal(prevented, true)
  assert.equal(focused, true)
  assert.equal(dialog(tree).props.open, false)
  assert.equal(one(tree, node => node.type === 'button' && node.props['aria-label'] === words[1].props['aria-label']).props.tabIndex, 0)
})

test('manual submit validates, prevents synchronous duplicates, then echoes without grading', () => {
  const e = setup()
  let tree = e.render()
  submit(tree)
  assert.match(text(e.render()), /请先选择/)
  radio(e.render(), TRAINING_CHOICES[0]).props.onChange()
  textarea(e.render()).props.onChange({ target: { value: '我想保留的原始理由' } })
  tree = e.render()
  submit(tree)
  submit(tree) // Same stale render handler must still be blocked by the ref.
  tree = e.render()
  assert.equal(e.timers.size, 1)
  assert.equal([...e.timers.values()][0].delay, 500)
  assert.equal(button(tree, '← 退出训练').props.disabled, true)
  assert.equal(textarea(tree).props.disabled, true)
  assert.match(text(tree), /没有真实模型或判题请求/)
  e.finish()
  tree = e.render()
  assert.match(text(tree), /这不代表判题结果/)
  assert.match(text(tree), /我想保留的原始理由/)
  assert.match(text(tree), /假装、装作/)
  button(tree, '返回修改，保留原稿').props.onClick()
  tree = e.render()
  assert.equal(textarea(tree).props.value, '我想保留的原始理由')
  assert.equal(radio(tree, TRAINING_CHOICES[0]).props.checked, true)
})

test('unmount clears the processing timer instead of updating an abandoned prototype', () => {
  const e = setup()
  radio(e.render(), TRAINING_CHOICES[2]).props.onChange()
  textarea(e.render()).props.onChange({ target: { value: '一份演示理由' } })
  submit(e.render())
  e.render()
  assert.equal(e.timers.size, 1)
  hooks.unmount()
  assert.equal(e.timers.size, 0)
  assert.equal(e.cancelled.length, 1)
})

test('scoped styles provide mobile stacking, readable fields and reduced motion without negative tracking', () => {
  assert.match(css, /\.ink-training textarea[^}]*font-size:\s*16px/s)
  assert.match(css, /\.ink-training__word[^}]*min-height:\s*44px[^}]*min-width:\s*24px[^}]*width:\s*1em/s)
  assert.match(css, /\.ink-training__reading-unit[^}]*white-space:\s*nowrap/s)
  assert.match(css, /\.ink-training__layers[^}]*minmax\(44px, 1fr\)[^}]*padding:\s*2px;[^}]*gap:\s*2px/s)
  assert.match(css, /\.ink-training__layers button[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s)
  assert.match(css, /@media \(max-width: 58rem\)[\s\S]*grid-template-columns:\s*minmax\(0, 1fr\)/)
  assert.match(css, /prefers-reduced-motion:\s*reduce/)
  assert.doesNotMatch(css, /letter-spacing:\s*-/)
  assert.doesNotMatch(css, /transition:\s*all/)
})
