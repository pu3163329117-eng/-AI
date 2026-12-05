import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const httpUrl = dataModule(compile(await readFile(new URL('../src/http.ts', import.meta.url), 'utf8')))
const apiSource = await readFile(new URL('../src/experienceTour.ts', import.meta.url), 'utf8')
const apiUrl = dataModule(compile(apiSource).replace("'./http'", JSON.stringify(httpUrl)).replace('import.meta.env.VITE_API_ROOT', 'undefined'))
const api = await import(apiUrl)
const http = await import(httpUrl)
const originalFetch = globalThis.fetch
test.afterEach(() => { globalThis.fetch = originalFetch; http.configureAuthTransport(null) })
const fixture = patch => ({ version: '2026-10-v1', step: 0, completed: false, completed_at: null, ...patch })

test('tour contract accepts current account state and explicit completed UTC timestamp', () => {
  for (let step = 0; step < 4; step++) assert.equal(api.validTourState(fixture({ step })), true)
  for (const completed_at of ['2026-10-18T08:00:00Z', '2026-10-18T08:00:00.123456+00:00']) assert.equal(api.validTourState(fixture({ step: 3, completed: true, completed_at })), true)
})

test('tour contract fails closed on stale version, skipped metadata or false completion', () => {
  for (const patch of [{ version: 'old' }, { step: -1 }, { step: 4 }, { step: 1.2 }, { step: '1' }, { completed: 'yes' }, { completed_at: '2026-10-18T08:00:00Z' }, { completed: true }, { step: 2, completed: true, completed_at: '2026-10-18T08:00:00Z' }, { step: 3, completed: true, completed_at: '2026-10-18T08:00:00+08:00' }, { step: 3, completed: true, completed_at: 'bad' }]) assert.equal(api.validTourState(fixture(patch)), false, JSON.stringify(patch))
  for (const value of [null, undefined, [], 3, {}, '']) assert.equal(api.validTourState(value), false)
})

test('account gate does not call account APIs for local previews or logged-out identities', () => {
  assert.equal(api.tourNeedsAccount({ mode: 'local', authenticated: true, user: { id: 'local' } }), false)
  assert.equal(api.tourNeedsAccount({ mode: 'invite', authenticated: false, user: null }), false)
  assert.equal(api.tourNeedsAccount({ mode: 'invite', authenticated: true, user: null }), false)
  assert.equal(api.tourNeedsAccount({ mode: 'invite', authenticated: true, user: { id: 'account' } }), true)
})

test('swipe threshold preserves vertical scroll, small word taps and slow reading gestures', () => {
  assert.equal(api.tourSwipeDirection(-100, 10, 300), 1)
  assert.equal(api.tourSwipeDirection(100, 10, 300), -1)
  for (const args of [[-63, 0, 100], [-100, 100, 100], [0, 100, 100], [-120, 5, 900], [10, 0, 10]]) assert.equal(api.tourSwipeDirection(...args), 0)
})

test('GET uses account transport, bounded cancellation and validates malformed responses', async () => {
  const controller = new AbortController()
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/v1/experience/tour'); assert.equal(init.credentials, 'same-origin'); assert.equal(init.cache, 'no-store')
    assert.equal(init.signal.aborted, false)
    return new Response(JSON.stringify(fixture()))
  }
  assert.deepEqual(await api.experienceTourApi.get(controller.signal), fixture())
  controller.abort()
  await assert.rejects(api.experienceTourApi.get(controller.signal), error => error.name === 'AbortError')
  globalThis.fetch = async () => new Response(JSON.stringify(fixture({ version: 'old' })))
  await assert.rejects(api.experienceTourApi.get(), error => error.message === 'INVALID_RESPONSE')
})

test('POST sends only tour state, retains CSRF and never retries an unknown write', async () => {
  http.configureAuthTransport('test-csrf-only')
  let calls = 0
  globalThis.fetch = async (url, init) => {
    calls++
    assert.equal(url, '/api/v1/experience/tour'); assert.equal(init.method, 'POST')
    assert.equal(init.headers.get('X-CSRF-Token'), 'test-csrf-only')
    assert.deepEqual(JSON.parse(init.body), { version: '2026-10-v1', step: 1, complete: false })
    throw new TypeError('network interrupted')
  }
  await assert.rejects(api.experienceTourApi.save(1), error => error.message === 'NETWORK_ERROR')
  assert.equal(calls, 1)
})

const componentSource = await readFile(new URL('../src/components/ProductTour.tsx', import.meta.url), 'utf8')
let componentJs = compile(componentSource).replace(/import ['"]\.\/productTour\.css['"];?/, '')
for (const path of ['react/jsx-runtime', 'react']) componentJs = componentJs.replaceAll(`from "${path}"`, `from ${JSON.stringify(import.meta.resolve(path))}`).replaceAll(`from '${path}'`, `from ${JSON.stringify(import.meta.resolve(path))}`)
componentJs = componentJs.replaceAll("'../http'", JSON.stringify(httpUrl)).replaceAll("'../experienceTour'", JSON.stringify(apiUrl))
const { ProductTour, ProductTourBoundary } = await import(dataModule(componentJs))
const render = props => renderToStaticMarkup(createElement(ProductTour, { onComplete() {}, ...props }))

test('four pages teach actual workflow and only the last page starts usage', () => {
  const first = render({ initialStep: 0 })
  assert.match(first, /读一篇文章/); assert.match(first, /1 \/ 4/); assert.doesNotMatch(first, />开始使用</)
  assert.match(render({ initialStep: 1 }), /查看学的示例语境/)
  const flow = render({ initialStep: 2 })
  for (const label of ['先试着回答', '选择一处依据', '理由可选填', '不写也能继续', '再检查一次', '换一句试试', '规则通过不等于理由已经审核', '迁移挑战']) assert.match(flow, new RegExp(label))
  const final = render({ initialStep: 3 })
  for (const label of ['复习', '专项练习', '能力试测', '学习报告', '不等于正式能力认证', '开始使用']) assert.match(final, new RegExp(label))
  assert.doesNotMatch(first + flow + final, /AI 评分|正式认证已开放/)
})

test('first page shows the next real actions without promising a new curriculum or resetting profiles', () => {
  const first = render({ initialStep: 0 })
  for (const label of ['开始使用的三个步骤', '完善学习资料', '查看推荐文章', '开始今天的练习', '选择初中或高中', '已有档案无需重填', '不需要现在就答题']) assert.match(first, new RegExp(label))
  assert.equal((first.match(/<li>/g) ?? []).length, 3)
  assert.doesNotMatch(first, /小学|自动定级|已匹配|已完成/)
  const final = render({ initialStep: 3 })
  assert.match(final, /class="tour-primary-path"/)
  assert.match(final, /<h2>今日训练<\/h2>/)
  assert.match(final, /练过之后，再按需要选择/)
  assert.match(final, /已有档案就继续使用，不用重新填写/)
})

test('example explains context plainly and displays the selected word meaning separately', () => {
  const example = render({ initialStep: 1 })
  assert.match(example, /这些前后文就是“语境”/)
  assert.match(example, /先点“学”或“已”/)
  assert.match(example, /aria-label="查看已的示例语境" aria-pressed="true"/)
  assert.match(example, /class="tour-context-answer" aria-live="polite"/)
  assert.match(example, /停止。不是现代汉语中“已经”的意思/)
})

test('example is a self-contained demonstration and replays never reset account state', () => {
  const example = render({ initialStep: 1 })
  assert.match(example, /不计入学习记录/)
  for (const label of ['词', '句', '段', '篇', '时代']) assert.ok(example.includes(`>${label}</button>`))
  assert.match(render({ mode: 'preview' }), /本地演示，不保存账号导览进度/)
  assert.match(render({ mode: 'replay', initialStep: 3, onClose() {} }), /返回产品/)
  assert.doesNotMatch(componentSource, /localStorage|sessionStorage|trainingApi|knowledgeApi|window\.location|navigator\./)
})

test('save uncertainty locks forward progress, offers explicit re-read and keeps logout available', () => {
  const html = render({ error: '结果尚未确认', needsRecheck: true, onRecheck() {}, onLogout() {} })
  assert.match(html, /role="alert"/); assert.match(html, /重新读取进度/); assert.match(html, /退出登录/)
  assert.match(html, /class="tour-next" disabled=""/)
})

test('local boundary renders app without a blocking account gate', () => {
  const html = renderToStaticMarkup(createElement(ProductTourBoundary, { session: { mode: 'local', authenticated: true, user: null, profile_id: null, csrf_token: null, admin_enabled: true } }, createElement('p', null, '本地学习界面')))
  assert.match(html, /本地学习界面/); assert.doesNotMatch(html, /正在读取产品导览/)
})

test('responsive footer handles safe areas and motion respects user preferences', async () => {
  const css = await readFile(new URL('../src/components/productTour.css', import.meta.url), 'utf8')
  assert.match(css, /100dvh/); assert.match(css, /env\(safe-area-inset-bottom\)/)
  assert.match(css, /touch-action: pan-y pinch-zoom/); assert.match(css, /prefers-reduced-motion: reduce/)
  assert.match(css, /position: sticky/)
  assert.match(css, /\.tour-start-path\s*\{[^}]*border-top: 3px solid var\(--tour-ink\)/)
  assert.match(css, /\.tour-primary-path\s*\{[^}]*border-left: 4px solid #111/)
  assert.match(css, /grid-template-columns: 30px minmax\(0, 1fr\)/)
  assert.match(componentSource, /direction === 1 && step === 3/)
  assert.match(componentSource, /previousFocus\.current\.focus\(\{ preventScroll: true \}\)/)
  assert.match(componentSource, /window\.scrollTo\(\{ top: 0, left: 0, behavior: 'instant' \}\)/)
  assert.match(componentSource, /top: previousScroll\.current\.y/)
})
