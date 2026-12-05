import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { importSource } from './import-source.mjs'

const require = createRequire(import.meta.url)
const reader = await importSource('reader.ts')
const observations = await importSource('observations.ts')
const evidenceBasis = await importSource('evidenceBasis.ts')

// Execute the real component handlers with a small deterministic hook host.
// No server, environment file, learner state or browser session is loaded.
async function componentFixture(file, name, props) {
  const source = await readFile(new URL(`../src/components/${file}`, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  const state = [], effects = [], jumps = [], commands = [], dirty = []
  let cursor = 0
  const hooks = {
    useState(initial) {
      const index = cursor++
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value }]
    },
    useEffect(fn) { effects.push(fn) }, useMemo(fn) { return fn() }, useRef() { return { current: null } },
  }
  const exports = {}
  new Function('require', 'exports', compiled)(path => {
    if (path === 'react') return hooks
    if (path === 'react/jsx-runtime') return require(path)
    if (path === '../navigation') return { jumpTo: id => jumps.push(id) }
    if (path === '../reader') return reader
    if (path === '../observations') return observations
    if (path === '../evidenceBasis') return evidenceBasis
    if (path === './KnowledgeCoverage') return { KnowledgeCoverage: () => null }
    if (path === './WordKnowledge') return { WordKnowledge: () => null }
    if (path.endsWith('.css')) return {}
    return {}
  }, exports)
  const context = { ...props, onCommand: (...args) => commands.push(args), onDirtyChange: value => dirty.push(value) }
  const render = () => {
    cursor = 0; effects.length = 0
    const tree = exports[name](context)
    for (const effect of effects) effect()
    return tree
  }
  return { render, context, state, jumps, commands, dirty }
}
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  const children = [tree.props?.children].flat(Infinity)
  return [tree, ...children.flatMap(nodes)]
}
function content(tree) {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree)
  if (!tree || typeof tree !== 'object') return ''
  return [tree?.props?.children].flat(Infinity).map(content).join('')
}
const find = (tree, predicate) => nodes(tree).find(predicate)
const button = (tree, label) => find(tree, node => node.type === 'button' && content(node) === label)
const evidence = { paragraph_index: 0, start: 1, end: 3, token: '于物', paragraph: '假于物', sentence: '假于物', scope: 'WORD' }
const base = { stage: 'CORE', source: '劝学', passage: '假于物', variable: '假', evidence: '于物', state_version: 1, transfer_ready: false, summary_ready: false, context_selection: evidence }

test('reasoning editor requires an explicit basis and conclusion but optional reason can be empty or short', async () => {
  const host = await componentFixture('ReasoningEditor.tsx', 'ReasoningEditor', { session: base, answer: null, busy: false })
  let tree = host.render()
  assert.match(content(tree), /先从原文选择一段/)
  button(tree, '将当前原文选段记为证据').props.onClick()
  tree = host.render()
  assert.match(content(tree), /请先回到题目选择一个词义结论/)
  assert.match(content(tree), /当前证据与理由尚未保存/)
  host.context.answer = '借助'
  tree = host.render()
  assert.match(content(tree), /手写理由选填/)
  assert.equal(button(tree, '保存依据与结论').props.disabled, false)
  find(tree, node => node.type === 'textarea').props.onChange({ target: { value: '借助' } })
  tree = host.render()
  assert.match(content(tree), /2 \/ 2000 字/)
  assert.equal(button(tree, '保存依据与结论').props.disabled, false)
  assert.equal(host.commands.length, 0)
})

test('valid reasoning saves the exact trimmed draft and refuses busy or frozen handler calls', async () => {
  const host = await componentFixture('ReasoningEditor.tsx', 'ReasoningEditor', { session: base, answer: '借助', busy: false })
  let tree = host.render()
  button(tree, '将当前原文选段记为证据').props.onClick()
  find(tree, node => node.type === 'textarea').props.onChange({ target: { value: '  这里说明借助外物  ' } })
  tree = host.render()
  assert.equal(button(tree, '保存依据与结论').props.disabled, false)
  button(tree, '保存依据与结论').props.onClick()
  assert.deepEqual(host.commands, [['SAVE_REASONING', { basis_kind: 'CONTEXT', paragraph_index: 0, start: 1, end: 3, reason: '这里说明借助外物', conclusion: '借助' }]])
  host.context.busy = true; tree = host.render()
  assert.match(content(tree), /正在处理当前操作/)
  button(tree, '保存依据与结论').props.onClick()
  host.context.busy = false; host.context.session = { ...base, transfer_ready: true }; tree = host.render()
  assert.match(content(tree), /本阶段已提交/)
  button(tree, '保存依据与结论').props.onClick()
  assert.equal(host.commands.length, 1)
})

test('context reader has nearby return actions without writing an auxiliary event', async () => {
  const host = await componentFixture('ContextReader.tsx', 'ContextReader', { sessionId: 'synthetic-session', session: base, busy: false })
  const tree = host.render()
  button(tree, '回到证据与理由 ↑').props.onClick()
  button(tree, '回到题目 ↑').props.onClick()
  assert.deepEqual(host.jumps, ['reasoning-title', 'training-question'])
  assert.deepEqual(host.commands, [])
})

test('range selection labels explain the next tap rather than claiming to show a meaning', async () => {
  const host = await componentFixture('ContextReader.tsx', 'ContextReader', { sessionId: 'synthetic-session', session: base, busy: false })
  let tree = host.render()
  button(tree, '选择任意词组').props.onClick()
  tree = host.render()
  const first = find(tree, node => node.type === 'button' && node.props.className?.startsWith('text-token'))
  assert.match(first.props['aria-label'], /选择起始字/)
  first.props.onClick()
  tree = host.render()
  const next = find(tree, node => node.type === 'button' && node.props.className?.startsWith('text-token'))
  assert.match(next.props['aria-label'], /选择结束字/)
  assert.equal(host.commands.length, 0)
})

test('reader returns use semantic callbacks without legacy jumps; explicit disabled and busy events cannot navigate', async () => {
  const calls = []
  const host = await componentFixture('ContextReader.tsx', 'ContextReader', { sessionId: 'synthetic-session', session: base, busy: false, onReturnToReasoning: () => calls.push('basis'), onReturnToQuestion: () => calls.push('check'), questionReturnLabel: '回到核对判断 ↑' })
  let tree = host.render()
  button(tree, '回到证据与理由 ↑').props.onClick(); button(tree, '回到核对判断 ↑').props.onClick()
  assert.deepEqual(calls, ['basis', 'check']); assert.deepEqual(host.jumps, []); assert.deepEqual(host.commands, [])
  host.context.reasoningReturnDisabled = true; host.context.reasoningReturnHint = '请先提交首次判断'; tree = host.render()
  assert.equal(button(tree, '回到证据与理由 ↑').props.disabled, true)
  assert.match(content(tree), /请先提交首次判断/)
  button(tree, '回到证据与理由 ↑').props.onClick(); assert.equal(calls.length, 2)
  host.context.busy = true; tree = host.render()
  assert.equal(button(tree, '回到核对判断 ↑').props.disabled, true)
  button(tree, '回到核对判断 ↑').props.onClick(); assert.equal(calls.length, 2)
  delete host.context.onReturnToReasoning; delete host.context.onReturnToQuestion
  button(host.render(), '回到核对判断 ↑').props.onClick(); assert.deepEqual(host.jumps, [], 'busy also guards legacy fallback')
  host.context.busy = false; host.context.questionReturnDisabled = true; host.context.questionReturnHint = '请先处理未保存改动'; tree = host.render()
  assert.equal(button(tree, '回到核对判断 ↑').props.disabled, true); assert.match(content(tree), /未保存改动/)
  button(tree, '回到核对判断 ↑').props.onClick(); assert.deepEqual(host.jumps, [])
})
