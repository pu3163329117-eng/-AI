import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const source = await readFile(new URL('../src/studio/StudyHome.tsx', import.meta.url), 'utf8')
let js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
js = js.replace(/import ['"]\.\/studyHome\.css['"];?/, '').replace('from "react/jsx-runtime"', `from ${JSON.stringify(import.meta.resolve('react/jsx-runtime'))}`)
const { StudyHome } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
const render = () => renderToStaticMarkup(createElement(StudyHome, { onStart() {}, onGuide() {} }))
const flatten = value => !value || typeof value !== 'object' ? [] : Array.isArray(value) ? value.flatMap(flatten) : [value, ...flatten(value.props?.children)]

test('studio home leads with one specific reading sample and honest prototype boundaries', () => {
  const html = render()
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1)
  assert.match(html, /<main class="ink-home" aria-labelledby="ink-home-title">/)
  for (const label of ['今天，从读懂一句开始', '假：从施受关系辨析借用', '《劝学》', '君子生非异也', '善<mark>假</mark>于物也', '交互示例', '不连接账号、不保存学习记录', '不是能力测评，也不生成正式等级']) assert.ok(html.includes(label), label)
  assert.doesNotMatch(html, /连续打卡|已完成 \d|总积分|正式等级：|能力认证|《岳阳楼记》|《师说》/)
})

test('home has exactly the two working callback actions, not fake lesson cards or links', () => {
  const calls = []
  const tree = StudyHome({ onStart: () => calls.push('start'), onGuide: () => calls.push('guide') })
  const buttons = flatten(tree).filter(node => node.type === 'button')
  assert.equal(buttons.length, 2)
  assert.equal(buttons[0].props.type, 'button'); assert.equal(buttons[1].props.type, 'button')
  for (const button of buttons) button.props.onClick()
  assert.deepEqual(calls, ['start', 'guide'])
  assert.equal(flatten(tree).some(node => node.type === 'a'), false)
  assert.doesNotMatch(source, /fetch\(|localStorage|sessionStorage|window\.|document\.|location\.|useEffect|https?:\/\//)
})

test('five context layers and three reading steps explain the learning approach without revealing a fake result', () => {
  const html = render()
  assert.match(html, /aria-label="词、句、段、篇、时代五层语境"/)
  for (const label of ['词', '句', '段', '篇', '时代']) assert.ok(html.includes(`class="ink-home-layer">${label}</span>`))
  for (const label of ['先读，再试着判断', '在原文里找依据', '换个语境，再想一想', '背景不是答案', '谁借助什么']) assert.ok(html.includes(label), label)
  assert.match(html, /aria-hidden="true"/)
  assert.doesNotMatch(html, /role="progressbar"|得分|正确率|教师审核通过/)
})

test('isolated home layout uses shared tokens, readable mobile controls, constrained tracks and reduced motion', async () => {
  const css = await readFile(new URL('../src/studio/studyHome.css', import.meta.url), 'utf8')
  assert.match(css, /width: min\(100%, 1160px\)/)
  assert.match(css, /\.ink-home \{ padding: 24px 20px 40px/)
  assert.match(css, /min-height: 48px/); assert.match(css, /font-size: 16px/)
  assert.match(css, /var\(--ink/); assert.match(css, /var\(--line/); assert.match(css, /var\(--surface/)
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\)/)
  assert.match(css, /focus-visible/); assert.match(css, /prefers-reduced-motion/)
  assert.doesNotMatch(css, /letter-spacing:\s*-|url\(|position:\s*fixed/)
})
