import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const source = await readFile(new URL('../src/components/AboutPage.tsx', import.meta.url), 'utf8')
let js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
js = js.replace(/import ['"]\.\/AboutPage\.css['"];?/, '')
js = js.replace('from "react/jsx-runtime"', `from ${JSON.stringify(import.meta.resolve('react/jsx-runtime'))}`)
const { AboutPage } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
const render = props => renderToStaticMarkup(createElement(AboutPage, { onNavigate() {}, ...props }))
const flatten = value => {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(flatten)
  return [value, ...flatten(value.props?.children)]
}

test('about page explains its purpose and aspiration without invented credentials', () => {
  const html = render()
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1)
  assert.match(html, /<main class="about-page" aria-labelledby="about-title">/)
  assert.match(html, /<h1 id="about-title">关于我们<\/h1>/)
  for (const text of ['我们的初心', '我们的愿景', '为什么在这里是这个意思', '持续打磨的方向', '不是一次练习就能保证的效果']) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, /权威认证|保证提分|名校联合|所有作品全文|AI 已开放/)
})

test('introduction teaches five context layers and the actual learner path', () => {
  const html = render()
  for (const label of ['词', '句', '段', '篇', '时代']) assert.ok(html.includes(`<strong>${label}</strong>`))
  for (const text of ['先读原文', '找出依据', '核对判断', '理由可以展开选填', '不写也能继续训练', '换句试试', '初中或高中', '已有档案', '复习与专项练习', '能力地图与学习报告']) assert.ok(html.includes(text), text)
  assert.match(html, /aria-label="五层语境"/)
})

test('pilot and annotation limitations are stated beside the features', () => {
  const html = render()
  for (const text of ['文章或选段', '覆盖和审核状态', '待审核内容', '试测参考分不等于正式能力等级', '翻译或开放表达能力', '题目审核与校准后再开放', '反馈与帮助']) assert.ok(html.includes(text), text)
})

test('all page actions go through provided guarded navigation callbacks', () => {
  const calls = []
  const tree = AboutPage({ onNavigate: page => calls.push(page), onReplayTour: () => calls.push('tour') })
  const buttons = flatten(tree).filter(node => node.type === 'button')
  assert.deepEqual(buttons.map(node => node.props.children), ['进入今日训练', '重新了解产品功能', '打开复习', '查看学习报告'])
  for (const button of buttons) button.props.onClick()
  assert.deepEqual(calls, ['home', 'tour', 'review', 'report'])
  assert.doesNotMatch(source, /fetch\(|localStorage|sessionStorage|window\.|document\.|location\.|https?:\/\//)
})

test('tour replay is absent rather than a dead action when unavailable', () => {
  assert.doesNotMatch(render(), /重新了解产品功能/)
  assert.match(render({ onReplayTour() {} }), />重新了解产品功能<\/button>/)
})

test('about layout constrains grid tracks and keeps mobile controls readable and reachable', async () => {
  const css = await readFile(new URL('../src/components/AboutPage.css', import.meta.url), 'utf8')
  assert.match(css, /grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/)
  assert.match(css, /@media \(max-width: 760px\)/)
  assert.match(css, /\.about-context-layers \{ grid-template-columns: minmax\(0, 1fr\); \}/)
  assert.match(css, /\.about-context-layers li \{[^}]*grid-template-columns: 60px minmax\(0, 1fr\)/)
  assert.match(css, /\.about-context-layers strong \{[^}]*white-space: nowrap/)
  assert.match(css, /\.about-action \{[^}]*min-height: 48px/)
  assert.match(css, /\.about-page p \{[^}]*line-height: 1\.85; font-size: 16px/)
  assert.match(css, /safe-area-inset-bottom/)
  assert.match(css, /\.about-action:focus-visible/)
  assert.doesNotMatch(css, /animation:|transition:|url\(/)
})
