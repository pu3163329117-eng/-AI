import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/components/AppHeader.tsx', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
const jsx = (type, props) => ({ type, props: props ?? {} })
const navSource = await readFile(new URL('../src/learnerNavigation.ts', import.meta.url), 'utf8')
const nav = { exports: {} }
new Function('exports', ts.transpileModule(navSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(nav.exports)
const target = { exports: {} }
new Function('require', 'exports', compiled)(name => {
  if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
  if (name === '../learnerNavigation') return nav.exports
  if (name === '../navigation') return { routeHash: ({ page }) => `#/${page}` }
  if (name.endsWith('.css')) return {}
  throw Error(name)
}, target.exports)
function nodes(node) { return !node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(4).flatMap(nodes)] }
function setup(props = {}) {
  const actions = []
  const tree = target.exports.AppHeader({ page: 'home', profile: { id: 'test', display_name: '学生' }, adminAllowed: false, onNavigate: value => actions.push(value), ...props })
  const controls = nodes(tree)
  return { actions, controls, tabs: nodes(controls.find(n => n.type === 'nav')).filter(n => n.type === 'a') }
}
function click(node, mods = {}) {
  const event = { prevented: false, preventDefault() { this.prevented = true }, ...mods }; node.props.onClick(event); return event
}
test('header has exactly four learner tabs in order at the original destinations', () => {
  const { tabs } = setup()
  assert.deepEqual(tabs.map(n => n.props.children), ['今日','选文','复习','我的'])
  assert.deepEqual(tabs.map(n => n.props.href), ['#/home','#/practice','#/review','#/profile'])
})
test('training highlights its origin tab, including direct links and secondary sections', () => {
  for (const [page, origin, label] of [['training', undefined, '今日'],['training','practice','选文'],['training','review','复习'],['skills',undefined,'我的'],['about',undefined,'我的']]) {
    const { tabs } = setup({page, trainingFrom: origin})
    assert.deepEqual(tabs.filter(tab => tab.props['aria-current']).map(tab => tab.props.children), [label])
  }
})
test('normal clicks use guarded router; modifier-click keeps native link', () => {
  const { tabs, actions } = setup()
  assert.equal(click(tabs[1]).prevented, true)
  for (const mod of ['ctrlKey','metaKey','shiftKey','altKey']) assert.equal(click(tabs[1],{[mod]:true}).prevented, false)
  assert.deepEqual(actions,['practice'])
})
test('before profile creation, private entries are disabled and about remains reachable', () => {
  const { tabs, actions, controls } = setup({ profile: null })
  for (const tab of tabs.slice(1)) { assert.equal(tab.props.tabIndex,-1); assert.equal(click(tab).prevented,true) }
  assert.deepEqual(actions,[]); assert.ok(controls.some(n => n.props.href === '#/about'))
  assert.ok(!controls.some(n => n.props.href === '#/admin'))
  assert.ok(setup({profile:null, adminAllowed:true}).controls.some(n => n.props.href === '#/admin'))
})
test('profile and brand controls use existing guarded navigation', () => {
  const { actions, controls } = setup()
  for (const name of ['返回首页','查看学习档案']) controls.find(n => n.props['aria-label'] === name).props.onClick()
  assert.deepEqual(actions,['home','profile'])
})
