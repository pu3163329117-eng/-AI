import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { renderToStaticMarkup } from 'react-dom/server'

const source = await readFile(new URL('../src/components/SpecializedPracticePage.tsx', import.meta.url), 'utf8')
const compile = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const moduleUrl = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const navigation = moduleUrl(compile(await readFile(new URL('../src/navigation.ts', import.meta.url), 'utf8')))
let js = compile(source)
  .replace(/import ['"]\.\/specializedPractice\.css['"];?/, '')
  .replace(/import \{ useState \} from ['"]react['"];?/, 'const useState = value => globalThis.__practiceHarness.useState(value);')
  .replace(/import \{ errorMessage \} from ['"]\.\.\/http['"];?/, 'const errorMessage = error => String(error);')
  .replace(/import \{ InkScene \} from ['"]\.\.\/motion\/InkScene['"];?/, 'const InkScene = () => null;')
  .replace(/from ['"]\.\.\/navigation['"]/, `from ${JSON.stringify(navigation)}`)
  .replace('from "react/jsx-runtime"', `from ${JSON.stringify(import.meta.resolve('react/jsx-runtime'))}`)
const { SpecializedPracticePage } = await import(moduleUrl(js))
test.afterEach(() => { delete globalThis.__practiceHarness })

const lesson = id => ({ id, title: `合成文章 ${id}`, source: '合成材料', summary: '只用于本地测试。', difficulty: '基础', estimated_minutes: 5 })
const plan = (id, lessons = [lesson(`${id}-lesson`)]) => ({ id, label: `专题 ${id}`, lesson_count: lessons.length, lessons })
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ''
function nodes(value, visibleOnly = true) {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(node => nodes(node, visibleOnly))
  if (visibleOnly && value.props?.hidden) return []
  return [value, ...nodes(value.props?.children, visibleOnly)]
}
function setup(patch = {}) {
  const calls = [], states = []
  let cursor = 0, groupKey
  const props = { plans: [plan('one'), plan('two')], groupBy: 'theme', loading: false, error: null, startingLesson: false, startError: null,
    onGroupByChange: value => calls.push(['group', value]), onRetry: () => calls.push(['retry']), onStartLesson: id => calls.push(['start', id]), ...patch }
  globalThis.__practiceHarness = { useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }] } }
  const render = (changes = {}) => {
    Object.assign(props, changes)
    const child = SpecializedPracticePage(props)
    if (child.key !== groupKey) { states.length = 0; groupKey = child.key }
    cursor = 0
    return child.type(child.props)
  }
  const button = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node).includes(label))
  return { props, calls, render, button }
}

test('first render explains the three steps and opens actual usable courses without starting a session', () => {
  const f = setup({ plans: [plan('empty', []), plan('usable')] }), tree = f.render(), html = renderToStaticMarkup(tree)
  for (const label of ['选专题', '选文章', '开始训练题', '题目在文章训练里']) assert.ok(html.includes(label), label)
  assert.equal(f.button(tree, '专题 empty').props['aria-expanded'], false)
  assert.equal(f.button(tree, '专题 usable').props['aria-expanded'], true)
  assert.equal(f.button(tree, '开始训练题').props['aria-label'], '开始训练题：合成文章 usable-lesson')
  assert.deepEqual(f.calls, [])
})

test('disclosure opens a different topic, permits explicit collapse and binds a stable controlled panel', () => {
  const f = setup(); let tree = f.render()
  f.button(tree, '专题 two').props.onClick(); tree = f.render()
  assert.equal(f.button(tree, '专题 two').props['aria-expanded'], true)
  assert.equal(f.button(tree, '专题 one').props['aria-expanded'], false)
  const control = f.button(tree, '专题 two').props['aria-controls']
  assert.ok(nodes(tree).some(node => node.props?.id === control))
  f.button(tree, '专题 two').props.onClick(); tree = f.render()
  assert.equal(nodes(tree).some(node => node.type === 'button' && text(node).includes('开始训练题')), false)
  assert.equal(f.button(tree, '专题 two').props['aria-expanded'], false)
})

test('changing group resets disclosure even if different groups reuse identical plan IDs', () => {
  const f = setup(); let tree = f.render()
  f.button(tree, '专题 two').props.onClick(); tree = f.render()
  assert.equal(f.button(tree, '专题 two').props['aria-expanded'], true)
  tree = f.render({ groupBy: 'reasoning_point' })
  assert.equal(f.button(tree, '专题 one').props['aria-expanded'], true)
  assert.equal(f.button(tree, '专题 two').props['aria-expanded'], false)
  f.button(tree, '专题 one').props.onClick(); tree = f.render({ groupBy: 'theme' })
  assert.equal(f.button(tree, '专题 one').props['aria-expanded'], true)
})

test('same-group refresh preserves a valid choice and falls back when that choice disappears', () => {
  const f = setup(); let tree = f.render()
  f.button(tree, '专题 two').props.onClick(); tree = f.render({ plans: [plan('one'), plan('two')] })
  assert.equal(f.button(tree, '专题 two').props['aria-expanded'], true)
  tree = f.render({ plans: [plan('three')] })
  assert.equal(f.button(tree, '专题 three').props['aria-expanded'], true)
})

test('only explicit start invokes the existing callback for the chosen real lesson', () => {
  const f = setup(); let tree = f.render()
  f.button(tree, '专题 two').props.onClick(); tree = f.render()
  assert.deepEqual(f.calls, [])
  f.button(tree, '开始训练题').props.onClick()
  assert.deepEqual(f.calls, [['start', 'two-lesson']])
})

test('loading, read error, empty list and zero lessons never expose phantom training questions', () => {
  for (const patch of [{ loading: true }, { error: 'NETWORK_ERROR' }, { plans: [] }, { plans: [{ ...plan('empty', []), lesson_count: 99 }] }]) {
    const f = setup(patch), tree = f.render(), html = renderToStaticMarkup(tree)
    assert.equal(nodes(tree).filter(node => node.type === 'button' && node.props?.className?.includes('practice-start')).length, 0)
    assert.deepEqual(f.calls, [])
    if (patch.loading) assert.match(html, /正在整理专项练习/)
    if (patch.error) { assert.match(html, /role="alert"/); f.button(tree, '重新读取').props.onClick(); assert.deepEqual(f.calls, [['retry']]) }
    if (patch.plans?.[0]) { assert.match(html, /0 个可开始课程/); assert.doesNotMatch(html, /99 个|99 节/) }
  }
})

test('starting state disables topic changes, disclosures, starts and retry while reporting progress and error', () => {
  const f = setup({ startingLesson: true, startError: '合成错误' }), tree = f.render()
  for (const button of nodes(tree).filter(node => node.type === 'button')) assert.equal(button.props.disabled, true)
  f.button(tree, '专题 two').props.onClick()
  f.button(tree, '正在进入训练').props.onClick()
  f.button(tree, '教材标签').props.onClick()
  assert.deepEqual(f.calls, [])
  const html = renderToStaticMarkup(tree)
  assert.match(html, /正在创建训练并打开题目/)
  assert.match(html, /无法开始专项练习：合成错误/)
})

test('tab arrows wrap, Home and End work and keyboard navigation focuses the selected tab', () => {
  const f = setup(), tree = f.render(), focused = [], prevented = []
  const tabs = nodes(tree).filter(node => node.props?.role === 'tab')
  assert.deepEqual(tabs.map(node => node.props.tabIndex), [0, -1, -1])
  const key = (index, value) => tabs[index].props.onKeyDown({ key: value, preventDefault: () => prevented.push(value), currentTarget: { parentElement: { querySelectorAll: () => tabs.map((_, position) => ({ focus: () => focused.push(position) })) } } })
  key(0, 'ArrowLeft'); key(0, 'End'); key(2, 'Home'); key(0, 'Enter')
  assert.deepEqual(f.calls, [['group', 'reasoning_point'], ['group', 'reasoning_point'], ['group', 'theme']])
  assert.deepEqual(focused, [2, 2, 0]); assert.deepEqual(prevented, ['ArrowLeft', 'End', 'Home'])
})

test('component remains presentational and local CSS preserves paper tokens and mobile reading sizes', async () => {
  assert.doesNotMatch(source, /fetch\(|localStorage|sessionStorage|trainingApi|profileApi|window\.|document\./)
  const css = await readFile(new URL('../src/components/specializedPractice.css', import.meta.url), 'utf8')
  assert.match(css, /var\(--waterink-surface/)
  assert.match(css, /\.practice-start \{[^}]*min-height: 48px; font-size: 16px/)
  assert.match(css, /minmax\(0, 1fr\)/)
  assert.match(css, /\.practice-lessons\[hidden\] \{ display: none; \}/)
})
