import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const source = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8')
const hooks = moduleUrl(`export const useState = (...args) => globalThis.__feedbackRecoveryHooks.useState(...args); export const useRef = (...args) => globalThis.__feedbackRecoveryHooks.useRef(...args); export const useEffect = (...args) => globalThis.__feedbackRecoveryHooks.useEffect(...args);`)
const api = moduleUrl(`export const feedbackApi = { submit: (...args) => globalThis.__feedbackRecoveryApi.submit(...args), list: (...args) => globalThis.__feedbackRecoveryApi.list(...args), detail: (...args) => globalThis.__feedbackRecoveryApi.detail(...args) };`)
let js = compile(await source('components/BetaSupportPanel.tsx')).replace(/import ['"]\.\/betaSupport\.css['"];?/, '')
for (const [path, url] of [['react', hooks], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')], ['../feedback', moduleUrl(compile(await source('feedback.ts')))], ['../betaSupport', moduleUrl(compile(await source('betaSupport.ts')))], ['../feedbackApi', api], ['../http', moduleUrl('export const errorMessage = error => error.message; export const uncertainWrite = error => ["NETWORK_ERROR", "REQUEST_TIMEOUT", "INVALID_RESPONSE"].includes(error.message);')]]) js = js.replaceAll(`'${path}'`, JSON.stringify(url)).replaceAll(`"${path}"`, JSON.stringify(url))
js = js.replaceAll('import.meta.env.VITE_BETA_SUPPORT_EMAIL', 'undefined').replaceAll('import.meta.env.VITE_BUILD_VERSION', 'undefined')
const { BetaSupportPanel } = await import(moduleUrl(js))
const receipt = { id: 'd32874d9-96b9-480a-a1aa-949caf59976a', reference: 'WY-1234ABCD5678EF90', kind: 'feedback', status: 'received', created_at: '2026-10-18T00:00:00Z' }
const otherReceipt = { ...receipt, id: '7877df19-8b6a-467b-814c-5bb51bb40b22', reference: 'WY-OTHER12345' }
const session = id => ({ mode: 'invite', authenticated: true, user: { id } })
const detail = item => ({ receipt: item, category: 'bug', message: '这是一段合成的反馈详情，不包含实际用户记录。', page: '#/practice', build_version: 'synthetic', updated_at: receipt.created_at, replies: [] })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const settle = () => new Promise(resolve => setImmediate(resolve))
function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  visit(node)
  if (typeof node.type === 'function') { walk(node.type(node.props), visit); return }
  for (const child of [node.props?.children].flat(Infinity)) walk(child, visit)
}
function setup(identity = 'synthetic-feedback-recovery') {
  const originals = { window: globalThis.window, location: globalThis.location, requestAnimationFrame: globalThis.requestAnimationFrame }
  const frames = [], focused = [], scrolled = [], slots = [], effects = []
  globalThis.window = Object.assign(new EventTarget(), { scrollX: 0, scrollY: 800, scrollTo: options => scrolled.push(options) })
  globalThis.location = { hash: '#/practice' }
  globalThis.requestAnimationFrame = callback => frames.push(callback)
  const account = session(identity), render = BetaSupportPanel({ session: account }).type
  let cursor = 0, dirty = true, tree, disposed = false, lateUpdates = 0
  const host = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { if (disposed) lateUpdates++; const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial } },
    useEffect(effect, deps) { const i = cursor++, old = slots[i]; if (!old || deps.some((value, n) => !Object.is(value, old.deps[n]))) { const entry = { deps, cleanup: old?.cleanup }; slots[i] = entry; effects.push(() => { entry.cleanup?.(); entry.cleanup = effect() }) } },
    flush() {
      let count = 0
      do {
        assert.ok(++count < 12); cursor = 0; dirty = false; globalThis.__feedbackRecoveryHooks = host
        try { tree = render({ session: account }) } finally { delete globalThis.__feedbackRecoveryHooks }
        walk(tree, node => {
          const ref = node.ref
          if (!ref) return
          const element = { focus: () => focused.push(node.props['aria-label'] ?? node.props.children), scrollIntoView() {} }
          if (typeof ref === 'function') ref(element); else ref.current = element
        })
        while (effects.length) effects.shift()()
      } while (dirty)
      return tree
    },
    all(predicate) { const results = []; walk(tree, node => { if (predicate(node)) results.push(node) }); return results },
    find(predicate) { const result = host.all(predicate)[0]; assert.ok(result, 'expected control exists'); return result },
    button(label) { return host.find(node => node.type === 'button' && (node.props.children === label || node.props['aria-label'] === label)) },
    edit(message) { host.find(node => node.type === 'textarea').props.onChange({ target: { value: message } }); host.flush() },
    consent() { host.find(node => node.props?.type === 'checkbox').props.onChange({ target: { checked: true } }); host.flush() },
    submit() { host.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); host.flush() },
    async history() { host.button('查看我的最近提交').props.onClick(); await settle(); host.flush() },
    open(item = receipt) { host.button(`查看 ${item.reference} 的详情与回复`).props.onClick(); host.flush() },
    collapse() { host.find(node => node.type === 'details').props.onToggle({ currentTarget: { open: false } }); host.flush() },
    frames() { while (frames.length) frames.shift()() },
    unmount() { disposed = true; for (const slot of slots) slot?.cleanup?.() },
    dispose() { host.unmount(); for (const [name, value] of Object.entries(originals)) { if (value === undefined) delete globalThis[name]; else globalThis[name] = value } delete globalThis.__feedbackRecoveryApi; delete globalThis.__feedbackRecoveryHooks },
    focused, scrolled, get lateUpdates() { return lateUpdates },
  }
  host.flush()
  return host
}

test('history failure preserves the editable draft and retries only on an explicit click', async () => {
  const host = setup(); let calls = 0
  globalThis.__feedbackRecoveryApi = { list: async () => { calls++; if (calls === 1) throw new Error('NETWORK_ERROR'); return [] } }
  try {
    host.edit('这是列表读取失败之后仍需要保留的合成反馈草稿。'); host.consent()
    await host.history(); await settle(); host.flush()
    assert.equal(calls, 1)
    assert.match(host.find(node => node.type === 'textarea').props.value, /保留/)
    assert.equal(host.find(node => node.type === 'textarea').props.disabled, false)
    assert.equal(host.find(node => node.props?.type === 'checkbox').props.checked, true)
    await host.history(); assert.equal(calls, 2)
  } finally { host.dispose() }
})

test('repeated unknown outcomes keep the same frozen payload until explicit recovery succeeds', async () => {
  const host = setup(), payloads = []
  globalThis.__feedbackRecoveryApi = { submit: async payload => { payloads.push(structuredClone(payload)); if (payloads.length < 3) throw new Error('REQUEST_TIMEOUT'); return receipt } }
  try {
    host.edit('这是结果不明确时沿用同一个编号的合成反馈测试。'); host.consent(); host.submit(); await settle(); host.flush()
    host.button('核对上次提交').props.onClick(); host.button('核对上次提交').props.onClick()
    await settle(); host.flush(); await settle()
    assert.equal(payloads.length, 2)
    assert.equal(host.find(node => node.type === 'textarea').props.disabled, true)
    assert.deepEqual(payloads[1], payloads[0])
    host.button('核对上次提交').props.onClick(); await settle(); host.flush()
    assert.equal(payloads.length, 3); assert.deepEqual(payloads[2], payloads[0])
    assert.ok(host.find(node => node.props?.className === 'feedback-receipt'))
  } finally { host.dispose() }
})

test('same-tick detail clicks issue one request; a failed read can be explicitly refreshed', async () => {
  const host = setup(), request = deferred(); let calls = 0
  globalThis.__feedbackRecoveryApi = { list: async () => [receipt], detail: () => { calls++; return calls === 1 ? request.promise : Promise.resolve(detail(receipt)) } }
  try {
    await host.history()
    const open = host.button(`查看 ${receipt.reference} 的详情与回复`).props.onClick
    open(); open(); host.flush()
    assert.equal(calls, 1)
    request.reject(new Error('REQUEST_TIMEOUT')); await settle(); host.flush()
    assert.ok(host.find(node => node.props?.role === 'alert'))
    host.button('刷新详情与回复').props.onClick(); await settle(); host.flush()
    assert.equal(calls, 2)
    assert.ok(host.find(node => node.props?.className === 'feedback-detail-original'))
  } finally { host.dispose() }
})

test('a queued back-focus never steals focus after another detail opens or help collapses', async () => {
  const host = setup()
  globalThis.__feedbackRecoveryApi = { list: async () => [receipt, otherReceipt], detail: async item => detail(item === receipt.id ? receipt : otherReceipt) }
  try {
    await host.history(); host.open(); await settle(); host.flush()
    host.button('返回提交列表').props.onClick(); host.flush()
    host.open(otherReceipt); await settle(); host.flush(); host.frames()
    assert.equal(host.scrolled.length, 0, 'the old return must not scroll away from the new detail')
    host.button('返回提交列表').props.onClick(); host.flush(); host.collapse(); host.frames()
    assert.equal(host.scrolled.length, 0, 'a collapsed footer must not receive delayed focus or scrolling')
    host.open(); await settle(); host.flush(); host.button('返回提交列表').props.onClick(); host.flush(); host.frames()
    assert.equal(host.scrolled.length, 1, 'an ordinary back action still restores its list position')
    assert.equal(host.focused.at(-1), `查看 ${receipt.reference} 的详情与回复`)
  } finally { host.dispose() }
})

test('closing detail invalidates a late response and allows a fresh explicit read', async () => {
  const host = setup(), stale = deferred(); let calls = 0, oldSignal
  globalThis.__feedbackRecoveryApi = { list: async () => [receipt], detail: (_id, signal) => { calls++; if (calls === 1) { oldSignal = signal; return stale.promise } return Promise.resolve(detail(receipt)) } }
  try {
    await host.history(); host.open(); host.collapse()
    assert.equal(oldSignal.aborted, true)
    stale.resolve(detail(receipt)); await settle(); host.flush()
    assert.equal(host.all(node => node.props?.className === 'feedback-detail').length, 0)
    host.open(); await settle(); host.flush(); assert.equal(calls, 2)
    assert.ok(host.find(node => node.props?.className === 'feedback-detail-original'))
  } finally { host.dispose() }
})

test('account identity remounts its private panel and late submit completion cannot repopulate it', async () => {
  const host = setup(), request = deferred(); let signal
  globalThis.__feedbackRecoveryApi = { submit: (_payload, suppliedSignal) => { signal = suppliedSignal; return request.promise } }
  try {
    assert.notEqual(BetaSupportPanel({ session: session('first') }).key, BetaSupportPanel({ session: session('second') }).key)
    assert.notEqual(BetaSupportPanel({ session: session('first') }).key, BetaSupportPanel({ session: { ...session('first'), authenticated: false } }).key)
    host.edit('这是一份切换账号之前发出的合成反馈，不应回填新账号。'); host.consent(); host.submit()
    host.unmount(); assert.equal(signal.aborted, true)
    request.resolve(receipt); await settle()
    assert.equal(host.lateUpdates, 0)
  } finally { host.dispose() }
})
