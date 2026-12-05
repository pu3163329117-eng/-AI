import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const source = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8')
const httpUrl = dataModule(compile(await source('http.ts')))
const feedbackUrl = dataModule(compile(await source('feedback.ts')))
const supportUrl = dataModule(compile(await source('betaSupport.ts')))
const apiSource = await source('feedbackApi.ts')
const apiUrl = dataModule(compile(apiSource).replace("'./http'", JSON.stringify(httpUrl)).replace("'./feedback'", JSON.stringify(feedbackUrl)).replace('import.meta.env.VITE_API_ROOT', 'undefined'))
const { validFeedbackDetail, createFeedbackReadGuard, validFeedbackReceipt, feedbackPage, feedbackBuild } = await import(feedbackUrl)
const { feedbackApi } = await import(apiUrl)
const http = await import(httpUrl)
const receipt = { id: 'd32874d9-96b9-480a-a1aa-949caf59976a', reference: 'WY-1234ABCD5678EF90', kind: 'feedback', status: 'received', created_at: '2026-10-18T00:00:00Z' }
const fixture = () => ({ receipt: { ...receipt }, category: 'bug', message: '我点击文章中的字词后，没有看到相应解释。', page: '#/practice', build_version: 'synthetic-qa', updated_at: '2026-10-18T01:00:00Z', replies: [{ id: '7877df19-8b6a-467b-814c-5bb51bb40b22', message: '我们已确认这个问题，正在排查手机端的点击行为。', created_at: '2026-10-18T01:00:00Z' }] })
const originalFetch = globalThis.fetch
test.afterEach(() => { globalThis.fetch = originalFetch })

test('detail permits bounded original text, empty replies and existing five-field receipts unchanged', () => {
  const detail = fixture()
  assert.equal(validFeedbackDetail(detail), true)
  assert.equal(validFeedbackDetail({ ...detail, replies: [] }), true)
  assert.equal(validFeedbackReceipt(detail.receipt), true)
  assert.deepEqual(Object.keys(detail.receipt).sort(), ['created_at', 'id', 'kind', 'reference', 'status'])
  assert.equal(validFeedbackDetail({ ...detail, message: '😀'.repeat(3000) }), true)
  assert.equal(validFeedbackDetail({ ...detail, replies: [{ ...detail.replies[0], message: '😀'.repeat(2000) }] }), true)
})

test('unknown detail fields and identity/device/request information fail closed', () => {
  const detail = fixture()
  for (const field of ['device', 'user', 'user_id', 'email', 'request_id', 'token', 'unexpected']) assert.equal(validFeedbackDetail({ ...detail, [field]: 'private' }), false, field)
  for (const value of [null, [], {}, 'text', { ...detail, receipt: { ...receipt, message: 'private' } }]) assert.equal(validFeedbackDetail(value), false)
})

test('stored detail metadata accepts the complete backend page and 80-character build contracts', () => {
  const detail = fixture()
  for (const page of ['#/home', '#/onboarding', '#/tour', '#/training', '#/assessment', '#/practice', '#/review', '#/profile', '#/report', '#/ability', '#/skills', '#/admin', '#/login', '#/other']) assert.equal(validFeedbackDetail({ ...detail, page }), true, page)
  for (const build_version of ['.legacy', '_internal', '-old-build', '.', 'x'.repeat(80)]) assert.equal(validFeedbackDetail({ ...detail, build_version }), true, build_version)
  for (const build_version of ['', 'x'.repeat(81), '含中文', 'build name', 'build\nprivate']) assert.equal(validFeedbackDetail({ ...detail, build_version }), false, build_version)
  for (const page of ['#/tour?private=value', '#/ability/id', '#/other#fragment', '#/unknown']) assert.equal(validFeedbackDetail({ ...detail, page }), false, page)
})

test('wider stored-detail validation does not expand fresh submission metadata collection', () => {
  for (const hash of ['#/tour', '#/ability', '#/login', '#/other']) assert.equal(feedbackPage(hash), '#/home')
  assert.equal(feedbackPage('#/practice/private-id?reason=private'), '#/practice')
  assert.equal(feedbackBuild('x'.repeat(64)), 'x'.repeat(64))
  for (const version of ['.legacy', '_internal', '-old-build', 'x'.repeat(65), 'x'.repeat(80)]) assert.equal(feedbackBuild(version), 'development-preview')
})

test('detail rejects malformed fields, non-UTC dates, private route params and excessive replies', () => {
  const detail = fixture()
  for (const patch of [{ category: 'admin' }, { message: '短' }, { message: '字'.repeat(3001) }, { message: null }, { page: '#/training/private' }, { page: '#/practice?email=private' }, { page: '#/unknown' }, { build_version: 'bad\nprivate' }, { updated_at: '2026-10-18' }, { updated_at: '2026-10-18T01:00:00+08:00' }, { replies: null }, { replies: [detail.replies[0], detail.replies[0]] }, { replies: Array.from({ length: 21 }, () => detail.replies[0]) }]) assert.equal(validFeedbackDetail({ ...detail, ...patch }), false, JSON.stringify(patch))
})

test('replies validate exact fields, unique IDs and Unicode text bounds', () => {
  const detail = fixture()
  for (const reply of [null, [], {}, { ...detail.replies[0], id: 'not-an-id' }, { ...detail.replies[0], email: 'private' }, { ...detail.replies[0], message: '短' }, { ...detail.replies[0], message: '字'.repeat(2001) }, { ...detail.replies[0], created_at: 'unknown' }]) assert.equal(validFeedbackDetail({ ...detail, replies: [reply] }), false)
})

test('detail API fetches only explicitly requested UUID, uses no-store cookie transport and supports abort', async () => {
  const detail = fixture()
  const controller = new AbortController()
  let calls = 0
  globalThis.fetch = async (url, init) => {
    calls++
    assert.equal(url, `/api/v1/support/feedback/${receipt.id}`)
    assert.equal(init.credentials, 'same-origin'); assert.equal(init.cache, 'no-store')
    assert.equal(init.signal.aborted, false)
    return new Response(JSON.stringify(detail))
  }
  assert.deepEqual(await feedbackApi.detail(receipt.id, controller.signal), detail)
  controller.abort()
  await assert.rejects(feedbackApi.detail(receipt.id, controller.signal), error => error.name === 'AbortError')
  await assert.rejects(feedbackApi.detail('../another-user'), error => error.message === 'RESOURCE_NOT_FOUND')
  assert.equal(calls, 1)
})

test('detail API refuses wrong feedback identity, unknown responses and inaccessible reports', async () => {
  const detail = fixture()
  for (const body of [{ ...detail, receipt: { ...receipt, id: detail.replies[0].id } }, { ...detail, device: 'private' }, { receipt }, { ...detail, replies: 'bad' }]) {
    globalThis.fetch = async () => new Response(JSON.stringify(body))
    await assert.rejects(feedbackApi.detail(receipt.id), error => error.message === 'INVALID_RESPONSE')
  }
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'RESOURCE_NOT_FOUND' } }), { status: 404 })
  await assert.rejects(feedbackApi.detail(receipt.id), error => error.message === 'RESOURCE_NOT_FOUND' && error.status === 404)
})

test('out-of-order old detail cannot overwrite the newer selected report even if transport ignores abort', async () => {
  const guard = createFeedbackReadGuard()
  const first = guard.begin()
  const second = guard.begin()
  assert.equal(first.signal.aborted, true); assert.equal(second.isCurrent(), true)
  let displayed = ''
  const apply = (request, text) => { if (request.isCurrent()) displayed = text }
  await Promise.resolve().then(() => apply(second, 'new report'))
  await Promise.resolve().then(() => apply(first, 'stale report'))
  assert.equal(displayed, 'new report')
})

test('back, collapse or account unmount invalidates pending reads before clearing private content', () => {
  const guard = createFeedbackReadGuard()
  const request = guard.begin()
  guard.cancel()
  assert.equal(request.signal.aborted, true); assert.equal(request.isCurrent(), false)
  const reopened = guard.begin()
  assert.equal(reopened.isCurrent(), true); assert.equal(request.isCurrent(), false)
  guard.cancel(); guard.cancel()
  assert.equal(reopened.isCurrent(), false)
})

const panelSource = await source('components/BetaSupportPanel.tsx')
let panelJs = compile(panelSource).replace(/import ['"]\.\/betaSupport\.css['"];?/, '')
for (const path of ['react/jsx-runtime', 'react']) panelJs = panelJs.replaceAll(`from "${path}"`, `from ${JSON.stringify(import.meta.resolve(path))}`).replaceAll(`from '${path}'`, `from ${JSON.stringify(import.meta.resolve(path))}`)
for (const [name, url] of [['../http', httpUrl], ['../feedback', feedbackUrl], ['../feedbackApi', apiUrl], ['../betaSupport', supportUrl]]) panelJs = panelJs.replaceAll(`'${name}'`, JSON.stringify(url))
panelJs = panelJs.replaceAll('import.meta.env.VITE_BETA_SUPPORT_EMAIL', 'undefined').replaceAll('import.meta.env.VITE_BUILD_VERSION', 'undefined')
const { FeedbackDetailView } = await import(dataModule(panelJs))
const render = props => renderToStaticMarkup(createElement(FeedbackDetailView, { selected: receipt, detail: fixture(), loading: false, error: '', onBack() {}, onRefresh() {}, ...props }))

test('detail renders original feedback, status and staff replies as escaped plain text', () => {
  const detail = fixture()
  detail.message = '<script>alert("original")</script> 原反馈文字内容'
  detail.replies[0].message = '<img src=x onerror=alert(1)> 负责人回复内容'
  const html = render({ detail })
  for (const label of ['这份提交的进展', '已收到', '你提交的内容', '负责人的站内回复', '内测负责人', '返回提交列表', '刷新详情与回复']) assert.match(html, new RegExp(label))
  assert.match(html, /&lt;script&gt;/); assert.match(html, /&lt;img/)
  assert.doesNotMatch(html, /<script>|<img|复制.*内容|mailto:/)
})

test('loading and error states hide all previous bodies, while zero replies has an honest empty state', () => {
  const detail = fixture()
  const loading = render({ loading: true })
  assert.match(loading, /role="status"/); assert.doesNotMatch(loading, /我点击文章中的字词|我们已确认这个问题/)
  const error = render({ error: '当前账号无法查看' })
  assert.match(error, /role="alert"/); assert.doesNotMatch(error, /我点击文章中的字词|我们已确认这个问题/)
  assert.match(render({ detail: { ...detail, replies: [] } }), /暂时还没有站内回复/)
})

test('detail UI is explicit-only, account-keyed, abort-safe and drops body on collapse/back', async () => {
  assert.match(panelSource, /key=\{`\$\{session\?\.mode/)
  assert.match(panelSource, /detailReads\.current\.cancel\(\)/)
  assert.match(panelSource, /if \(!alive\.current \|\| !request\.isCurrent\(\)\) return/)
  assert.match(panelSource, /setSelected\(null\); setDetail\(null\)/)
  assert.match(panelSource, /if \(!event\.currentTarget\.open\) closeDetail\(false\)/)
  assert.match(panelSource, /detailTriggers\.current\.get\(detailReturn\.current\)\?\.focus\(\{ preventScroll: true \}\)/)
  assert.match(panelSource, /top: detailScroll\.current\.y/)
  assert.match(panelSource, /scrollIntoView\(\{ block: 'start', behavior: 'instant' \}\)/)
  assert.doesNotMatch(panelSource, /dangerouslySetInnerHTML|localStorage|sessionStorage|setInterval|setTimeout|console\.|navigator\.(userAgent|platform)/)
  assert.doesNotMatch(apiSource, /setInterval|setTimeout|localStorage|sessionStorage/)
  const css = await source('components/betaSupport.css')
  assert.match(css, /white-space: pre-wrap/); assert.match(css, /overflow-wrap: anywhere/)
  assert.match(css, /font-size: 16px/); assert.match(css, /min-height: 44px/)
})

test('feedback disclosure and new submits share reactive sanitized page state without discarding drafts', () => {
  assert.match(panelSource, /const \[page, setPage\] = useState\(\(\) => feedbackPage\(typeof location === 'undefined' \? '' : location\.hash\)\)/)
  assert.match(panelSource, /const updatePage = \(\) => setPage\(feedbackPage\(location\.hash\)\)/)
  for (const event of ['hashchange', 'popstate', 'wenyan:route-change']) {
    assert.ok(panelSource.includes(`window.addEventListener('${event}', updatePage)`))
    assert.ok(panelSource.includes(`window.removeEventListener('${event}', updatePage)`))
  }
  assert.match(panelSource, /device: draft\.device\.trim\(\), page, build_version: buildVersion/)
  assert.doesNotMatch(panelSource, /page: feedbackPage\(location\.hash\)/)
  assert.match(panelSource, /const metadataPage = pending\?\.page \?\? page/)
  assert.match(panelSource, /const metadataBuild = pending\?\.build_version \?\? buildVersion/)
  assert.match(panelSource, /<code>\{metadataPage\}<\/code> 与版本 <code>\{metadataBuild\}<\/code>/)
  assert.match(panelSource, /待核对提交仍沿用页面类型/)
  const pageEffect = panelSource.slice(panelSource.indexOf('const updatePage'), panelSource.indexOf('}, [])', panelSource.indexOf('const updatePage')))
  assert.doesNotMatch(pageEffect, /setDrafts|setPending|setReceipt/)
})

// Execute the actual route hook and support component with a tiny deterministic
// hook host. This exercises event/state behavior, not just source spelling, and
// does not require adding a DOM library or changing browser history globally.
function createHookHost(render) {
  const slots = [], effects = []
  let cursor = 0, dirty = true, output
  const host = {
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], value => { const next = typeof value === 'function' ? value(slots[index]) : value; if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true } }]
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial } },
    useEffect(effect, deps) {
      const index = cursor++, previous = slots[index]
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        const entry = { deps, cleanup: previous?.cleanup }; slots[index] = entry
        effects.push(() => { entry.cleanup?.(); entry.cleanup = effect() })
      }
    },
    flush() {
      let attempts = 0
      do {
        assert.ok(++attempts < 10, 'hook fixture must settle')
        dirty = false; cursor = 0; globalThis.__wenyanFeedbackTestHooks = host
        try { output = render() } finally { delete globalThis.__wenyanFeedbackTestHooks }
        while (effects.length) effects.shift()()
      } while (dirty)
      return output
    },
    dispose() { for (const slot of slots) slot?.cleanup?.() },
  }
  return host
}

function findElement(tree, predicate) {
  if (!tree || typeof tree !== 'object') return null
  if (predicate(tree)) return tree
  const children = tree.props?.children
  for (const child of Array.isArray(children) ? children.flat(Infinity) : [children]) { const found = findElement(child, predicate); if (found) return found }
  return null
}

test('actual feedback form explains invalid submits instead of silently disabling, then sends only once', async () => {
  const originalWindow = globalThis.window, originalLocation = globalThis.location
  globalThis.window = new EventTarget()
  globalThis.location = { hash: '#/practice', href: 'http://127.0.0.1:5174/#/practice', origin: 'http://127.0.0.1:5174' }
  http.configureAuthTransport('synthetic-form-csrf')
  const hookUrl = dataModule(`export const useState = (...args) => globalThis.__wenyanFeedbackTestHooks.useState(...args); export const useRef = (...args) => globalThis.__wenyanFeedbackTestHooks.useRef(...args); export const useEffect = (...args) => globalThis.__wenyanFeedbackTestHooks.useEffect(...args);`)
  const module = await import(dataModule(panelJs.replaceAll(JSON.stringify(import.meta.resolve('react')), JSON.stringify(hookUrl))))
  const session = { mode: 'invite', authenticated: true, user: { id: 'synthetic-form-qa' }, admin_enabled: false }
  const panel = module.BetaSupportPanel({ session }).type
  const host = createHookHost(() => panel({ session }))
  let calls = 0, resolveRequest
  globalThis.fetch = async () => { calls++; return new Promise(resolve => { resolveRequest = resolve }) }
  try {
    let tree = host.flush()
    const submitButton = () => findElement(tree, node => node.props?.className === 'feedback-submit')
    const submit = () => findElement(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.equal(submitButton().props.disabled, false)
    assert.equal(findElement(tree, node => node.type === 'form').props.noValidate, true)
    findElement(tree, node => node.type === 'textarea').props.onChange({ target: { value: '一般一般。' } })
    tree = host.flush()
    findElement(tree, node => node.props?.type === 'checkbox').props.onChange({ target: { checked: true } })
    tree = host.flush()
    assert.match(findElement(tree, node => node.props?.id === 'feedback-submit-help').props.children, /还差 5 个字/)
    submit(); tree = host.flush()
    assert.match(findElement(tree, node => node.props?.role === 'alert').props.children, /10–3000/)
    assert.equal(calls, 0)
    const message = '我在手机上点击字词后没有显示相应的解释。'
    findElement(tree, node => node.type === 'textarea').props.onChange({ target: { value: message } })
    tree = host.flush()
    findElement(tree, node => node.props?.type === 'checkbox').props.onChange({ target: { checked: false } })
    tree = host.flush(); submit(); tree = host.flush()
    assert.match(findElement(tree, node => node.props?.role === 'alert').props.children, /先确认/)
    assert.equal(calls, 0)
    findElement(tree, node => node.props?.type === 'checkbox').props.onChange({ target: { checked: true } })
    tree = host.flush(); submit(); submit(); tree = host.flush()
    assert.equal(calls, 1)
    assert.equal(submitButton().props.disabled, true)
    resolveRequest(new Response(JSON.stringify(receipt), { status: 201 }))
    await new Promise(resolve => setImmediate(resolve))
    tree = host.flush()
    assert.ok(findElement(tree, node => node.props?.className === 'feedback-receipt'))
  } finally {
    host.dispose()
    http.configureAuthTransport(null)
    if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow
    if (originalLocation === undefined) delete globalThis.location; else globalThis.location = originalLocation
    delete globalThis.__wenyanFeedbackTestHooks
  }
})

test('actual internal setPage updates metadata, keeps draft and freezes uncertain request metadata', async () => {
  const previousGlobals = { window: globalThis.window, location: globalThis.location, history: globalThis.history }
  const events = new EventTarget()
  globalThis.window = events
  globalThis.location = { hash: '#/practice', href: 'http://127.0.0.1:5174/#/practice' }
  globalThis.history = { state: null, pushState(state, _title, hash) { this.state = state; globalThis.location.hash = hash }, replaceState(state, _title, hash) { this.state = state; if (hash.startsWith('#')) globalThis.location.hash = hash }, go() { assert.fail('ordinary accepted navigation must not travel history') } }
  const hookUrl = dataModule(`export const useState = (...args) => globalThis.__wenyanFeedbackTestHooks.useState(...args); export const useRef = (...args) => globalThis.__wenyanFeedbackTestHooks.useRef(...args); export const useEffect = (...args) => globalThis.__wenyanFeedbackTestHooks.useEffect(...args); export const useCallback = fn => fn;`)
  const confirmationUrl = dataModule(`export function useConfirmationDialog() { return { ask: request => { globalThis.__wenyanFeedbackTestConfirmation = request }, modal: null } }`)
  const navigationUrl = dataModule(compile(await source('navigation.ts')))
  const hookPanelUrl = dataModule(panelJs.replaceAll(JSON.stringify(import.meta.resolve('react')), JSON.stringify(hookUrl)))
  const routeJs = compile(await source('usePageRoute.ts')).replace("'react'", JSON.stringify(hookUrl)).replace("'./navigation'", JSON.stringify(navigationUrl)).replace("'./components/ConfirmationDialog'", JSON.stringify(confirmationUrl))
  const { usePageRoute } = await import(dataModule(routeJs))
  const panelModule = await import(hookPanelUrl)
  const session = { mode: 'invite', authenticated: true, user: { id: 'synthetic-account', username: 'qa', role: 'learner' }, profile_id: null, csrf_token: 'synthetic', admin_enabled: false }
  const accountPanel = panelModule.BetaSupportPanel({ session }).type
  const risk = { current: null }
  const routeHost = createHookHost(() => usePageRoute(risk))
  const panelHost = createHookHost(() => accountPanel({ session }))
  const meta = tree => findElement(tree, node => node.props?.className === 'feedback-metadata').props.children.filter(node => node?.type === 'code').map(node => node.props.children)
  let nativeEvents = 0
  events.addEventListener('hashchange', () => { nativeEvents++ }); events.addEventListener('popstate', () => { nativeEvents++ })
  try {
    const routes = routeHost.flush()
    let tree = panelHost.flush()
    assert.equal(meta(tree)[0], '#/practice')
    const message = '这是用于回归的合成反馈，页面跳转不能丢失这段草稿。'
    findElement(tree, node => node.type === 'textarea').props.onChange({ target: { value: message } })
    tree = panelHost.flush()
    findElement(tree, node => node.props?.type === 'checkbox').props.onChange({ target: { checked: true } })
    panelHost.flush()
    assert.equal(routes.setPage('assessment'), true)
    tree = panelHost.flush(); assert.equal(meta(tree)[0], '#/assessment')
    assert.equal(routes.setPage('report'), true)
    tree = panelHost.flush(); assert.equal(meta(tree)[0], '#/report')
    assert.equal(globalThis.location.hash, '#/report'); assert.equal(nativeEvents, 0)
    assert.equal(findElement(tree, node => node.type === 'textarea').props.value, message)
    let submitted
    globalThis.fetch = async (_url, init) => { submitted = JSON.parse(init.body); throw new TypeError('synthetic uncertain write') }
    findElement(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    await new Promise(resolve => setImmediate(resolve))
    tree = panelHost.flush()
    assert.equal(submitted.page, '#/report'); assert.equal(meta(tree)[0], submitted.page)
    assert.equal(routes.setPage('practice'), true)
    tree = panelHost.flush()
    assert.equal(globalThis.location.hash, '#/practice')
    assert.deepEqual(meta(tree), [submitted.page, submitted.build_version])
    assert.equal(findElement(tree, node => node.type === 'textarea').props.value, message)
    risk.current = 'dirty'
    assert.equal(routes.setPage('review'), false)
    assert.equal(globalThis.location.hash, '#/practice')
    assert.ok(globalThis.__wenyanFeedbackTestConfirmation)
  } finally {
    panelHost.dispose(); routeHost.dispose()
    for (const [name, value] of Object.entries(previousGlobals)) { if (value === undefined) delete globalThis[name]; else globalThis[name] = value }
    delete globalThis.__wenyanFeedbackTestHooks; delete globalThis.__wenyanFeedbackTestConfirmation
  }
})
