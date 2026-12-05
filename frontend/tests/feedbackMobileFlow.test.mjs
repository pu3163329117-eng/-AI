import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const source = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8')
const hooksUrl = dataModule(`export const useState = (...args) => globalThis.__feedbackMobileHooks.useState(...args); export const useRef = (...args) => globalThis.__feedbackMobileHooks.useRef(...args); export const useEffect = (...args) => globalThis.__feedbackMobileHooks.useEffect(...args);`)
const supportUrl = dataModule(compile(await source('betaSupport.ts')))
const feedbackUrl = dataModule(compile(await source('feedback.ts')))
const apiUrl = dataModule('export const feedbackApi = { submit: (...args) => globalThis.__feedbackMobileApi.submit(...args), list: (...args) => globalThis.__feedbackMobileApi.list(...args) };')
const httpUrl = dataModule('export const errorMessage = reason => reason.message; export const uncertainWrite = reason => reason.message === "NETWORK_ERROR";')
let panelJs = compile(await source('components/BetaSupportPanel.tsx')).replace(/import ['"]\.\/betaSupport\.css['"];?/, '')
panelJs = panelJs.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime'))).replaceAll("'react/jsx-runtime'", JSON.stringify(import.meta.resolve('react/jsx-runtime')))
for (const [name, url] of [['react', hooksUrl], ['../http', httpUrl], ['../feedback', feedbackUrl], ['../feedbackApi', apiUrl], ['../betaSupport', supportUrl]]) panelJs = panelJs.replaceAll(`'${name}'`, JSON.stringify(url)).replaceAll(`"${name}"`, JSON.stringify(url))
panelJs = panelJs.replaceAll('import.meta.env.VITE_BETA_SUPPORT_EMAIL', 'undefined').replaceAll('import.meta.env.VITE_BUILD_VERSION', 'undefined')
const { BetaSupportPanel } = await import(dataModule(panelJs))
const receipt = { id: 'd32874d9-96b9-480a-a1aa-949caf59976a', reference: 'WY-1234ABCD5678EF90', kind: 'feedback', status: 'received', created_at: '2026-10-18T00:00:00Z' }
const session = { mode: 'invite', authenticated: true, user: { id: 'synthetic-mobile-feedback' } }
const panel = BetaSupportPanel({ session }).type

function visit(tree, callback) {
  if (!tree || typeof tree !== 'object') return
  callback(tree)
  const children = tree.props?.children
  for (const child of Array.isArray(children) ? children.flat(Infinity) : [children]) visit(child, callback)
}
function find(tree, predicate) { let found; visit(tree, node => { if (!found && predicate(node)) found = node }); assert.ok(found, 'expected control exists'); return found }
function setup() {
  const previous = { window: globalThis.window, location: globalThis.location }
  globalThis.window = new EventTarget()
  globalThis.location = { hash: '#/practice' }
  const slots = [], effects = [], focus = [], scroll = []
  let cursor = 0, dirty = true, tree
  const host = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial } },
    useEffect(effect, deps) { const i = cursor++, previous = slots[i]; if (!previous || deps.some((value, index) => !Object.is(value, previous.deps[index]))) { const entry = { deps, cleanup: previous?.cleanup }; slots[i] = entry; effects.push(() => { entry.cleanup?.(); entry.cleanup = effect() }) } },
    flush() {
      let count = 0
      do {
        assert.ok(++count < 10); dirty = false; cursor = 0; globalThis.__feedbackMobileHooks = host
        try { tree = panel({ session }) } finally { delete globalThis.__feedbackMobileHooks }
        visit(tree, node => { if (node.ref && typeof node.ref === 'object') node.ref.current = { focus: options => focus.push([node.props.children, options]), scrollIntoView: options => scroll.push([node.props.children, options]) } })
        while (effects.length) effects.shift()()
      } while (dirty)
      return tree
    },
    control(predicate) { return find(tree, predicate) },
    edit(type, value) { host.control(node => node.type === type).props.onChange({ target: { value } }); host.flush() },
    consent(checked) { host.control(node => node.props?.type === 'checkbox').props.onChange({ target: { checked } }); host.flush() },
    submit() { host.control(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); return host.flush() },
    button(text) { return host.control(node => node.type === 'button' && node.props.children === text) },
    dispose() { for (const slot of slots) slot?.cleanup?.(); for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete globalThis[name]; else globalThis[name] = value } delete globalThis.__feedbackMobileApi; delete globalThis.__feedbackMobileHooks },
    focus, scroll,
  }
  host.flush()
  return host
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('long mobile form success scrolls and focuses its receipt; write another hands focus to the new form', async () => {
  const host = setup()
  globalThis.__feedbackMobileApi = { submit: async () => ({ ...receipt }) }
  try {
    assert.equal(host.focus.length, 0, 'opening footer must not steal focus')
    host.edit('textarea', '这是手机反馈长表单完成后的可见回执回归测试。')
    host.consent(true); host.submit(); await settle(); host.flush()
    assert.deepEqual(host.scroll.at(-1), ['这份提交已记录。', { block: 'start', behavior: 'instant' }])
    assert.deepEqual(host.focus.at(-1), ['这份提交已记录。', { preventScroll: true }])
    host.button('再写一份').props.onClick(); host.flush()
    assert.equal(host.control(node => node.type === 'textarea').props.value, '')
    assert.equal(host.control(node => node.props?.type === 'checkbox').props.checked, false)
    assert.deepEqual(host.scroll.at(-1), ['使用反馈', { block: 'start', behavior: 'instant' }])
    assert.deepEqual(host.focus.at(-1), ['使用反馈', { preventScroll: true }])
  } finally { host.dispose() }
})

test('switching support matters preserves separate in-memory drafts and does not submit a deletion request', () => {
  const host = setup()
  let calls = 0
  globalThis.__feedbackMobileApi = { submit: () => { calls++; throw new Error('unexpected request') } }
  try {
    host.edit('textarea', '反馈草稿需要在切换事项之后继续保留。'); host.consent(true)
    host.button('申请删除数据').props.onClick(); host.flush()
    assert.equal(host.control(node => node.type === 'textarea').props.value, '')
    assert.equal(host.control(node => node.props?.type === 'checkbox').props.checked, false)
    host.edit('textarea', '删除事项草稿，仅切换事项，不应自动执行删除。')
    host.button('使用反馈').props.onClick(); host.flush()
    assert.equal(host.control(node => node.type === 'textarea').props.value, '反馈草稿需要在切换事项之后继续保留。')
    assert.equal(host.control(node => node.props?.type === 'checkbox').props.checked, true)
    host.button('申请删除数据').props.onClick(); host.flush()
    assert.equal(host.control(node => node.type === 'textarea').props.value, '删除事项草稿，仅切换事项，不应自动执行删除。')
    assert.equal(calls, 0)
  } finally { host.dispose() }
})

test('uncertain write freezes the draft and explicit confirmation reuses original request without a duplicate', async () => {
  const host = setup(), payloads = []
  globalThis.__feedbackMobileApi = { submit: async payload => { payloads.push(structuredClone(payload)); if (payloads.length === 1) throw new Error('NETWORK_ERROR'); return { ...receipt } } }
  try {
    const message = '网络断开后应该保留原内容，手动核对不能新建重复提交。'
    host.edit('textarea', message); host.consent(true); host.submit(); await settle(); host.flush()
    assert.equal(payloads.length, 1)
    assert.equal(host.control(node => node.type === 'textarea').props.value, message)
    assert.equal(host.control(node => node.type === 'textarea').props.disabled, true)
    assert.equal(host.button('隐私与数据').props.disabled, true)
    host.button('核对上次提交').props.onClick(); host.button('核对上次提交').props.onClick()
    await settle(); host.flush()
    assert.equal(payloads.length, 2)
    assert.deepEqual(payloads[1], payloads[0])
    assert.equal(host.control(node => node.props?.className === 'feedback-receipt').props['aria-label'], '提交回执')
  } finally { host.dispose() }
})

test('feedback form, receipt and detail focus targets reserve room for the mobile sticky navigation', async () => {
  const css = await source('components/betaSupport.css')
  assert.match(css, /\.beta-support :is\(\.feedback-form, \.feedback-receipt, \.feedback-detail\) h3 \{ scroll-margin-top: 135px; \}/)
  assert.doesNotMatch(css, /\.feedback-detail h3[^}]*scroll-margin-top: 24px/)
})
