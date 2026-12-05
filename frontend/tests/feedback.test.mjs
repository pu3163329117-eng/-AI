import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { importSource } from './import-source.mjs'
import ts from 'typescript'
const f = await importSource('feedback.ts')
const draft = { message: '我在手机上点击字词后没有出现解释。', device: '', category: 'bug', consent: true }
const receipt = { id: 'd32874d9-96b9-480a-a1aa-949caf59976a', reference: 'WY-1234ABCD5678EF90', kind: 'feedback', status: 'received', created_at: '2026-10-18T00:00:00Z' }

test('about feedback uses a bounded route and its persisted detail remains readable', () => {
  assert.equal(f.feedbackPage('#/about?private=ignored'), '#/about')
  assert.equal(f.validFeedbackDetail({ receipt, category: 'bug', message: draft.message,
    page: '#/about', build_version: 'synthetic-qa', updated_at: receipt.created_at, replies: [] }), true)
})
test('feedback only permits bounded typed content and explicit consent', () => {
  assert.equal(f.feedbackDraftError(draft), null)
  for (const changes of [{ message: '短' }, { message: '字'.repeat(3001) }, { device: '字'.repeat(121) }, { consent: false }, { message: '验证码：123456，我要提交问题' }]) assert.ok(f.feedbackDraftError({ ...draft, ...changes }))
  assert.equal(f.feedbackDraftError({ ...draft, message: '😀'.repeat(3000) }), null)
})
test('readiness explains short text, trimmed Unicode length, optional device and consent', () => {
  assert.match(f.feedbackDraftHint({ ...draft, message: ' 一般一般。 ' }), /还差 5 个字/)
  assert.match(f.feedbackDraftHint({ ...draft, message: ' 😀😀😀😀😀 ' }), /还差 5 个字/)
  assert.match(f.feedbackDraftHint({ ...draft, message: '字'.repeat(3001) }), /超出 1 个字/)
  assert.match(f.feedbackDraftHint({ ...draft, device: '字'.repeat(121) }), /最多 120 个字/)
  assert.match(f.feedbackDraftHint({ ...draft, message: '验证码：123456，这是一段合成测试。' }), /请移除后再提交/)
  assert.match(f.feedbackDraftHint({ ...draft, consent: false }), /勾选上方确认项/)
  assert.match(f.feedbackDraftHint(draft), /可以提交/)
})
test('best-effort secret guard refuses common credential patterns but keeps normal prose', () => {
  for (const text of ['sk-' + 'x'.repeat(20), 're_' + 'y'.repeat(20), 'cookie=secretvalue', 'Bearer abcdefghijkl', '验证码是123456', '123456', '邀请码：' + 'A'.repeat(43)]) assert.equal(f.containsFeedbackSecret(text), true, text)
  assert.equal(f.containsFeedbackSecret(draft.message), false)
})
test('request IDs are real UUIDv4, metadata discards private routes and params', () => {
  assert.match(f.feedbackRequestId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  assert.equal(f.feedbackPage('#/training/private?reason=secret'), '#/training')
  assert.equal(f.feedbackPage('#/admin?token=secret'), '#/admin')
  assert.equal(f.feedbackPage('#/unknown/private'), '#/home')
  assert.equal(f.feedbackBuild('beta-20261018-experience-1'), 'beta-20261018-experience-1')
  assert.equal(f.feedbackBuild('private\nvalue'), 'development-preview')
})
test('receipt allows only a known summary with UTC date, never content or another identity', () => {
  assert.equal(f.validFeedbackReceipt(receipt), true)
  for (const changes of [{ user_id: 'someone' }, { message: 'private' }, { kind: 'admin' }, { status: 'unknown' }, { created_at: '2026-10-18T00:00:00' }, { id: 'not-uuid' }]) assert.equal(f.validFeedbackReceipt({ ...receipt, ...changes }), false)
  assert.match(f.feedbackDate(receipt.created_at), /08:00/)
})
test('API sends once and does not collect screenshots or auto-resend after network failure', async () => {
  const api = await readFile(new URL('../src/feedbackApi.ts', import.meta.url), 'utf8')
  const panel = await readFile(new URL('../src/components/BetaSupportPanel.tsx', import.meta.url), 'utf8')
  assert.match(api, /method: 'POST'/)
  assert.match(api, /validFeedbackReceipt/)
  assert.doesNotMatch(api, /retry|setTimeout|setInterval|localStorage|sessionStorage/)
  assert.doesNotMatch(panel, /navigator\.(userAgent|platform)|type="file"|sendBeacon/)
  assert.match(panel, /onClick={\(\) => void send\(pending\)}/)
  assert.match(panel, /controller.current\?\.abort\(\)/)
})
const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const httpUrl = dataModule(compile(await readFile(new URL('../src/http.ts', import.meta.url), 'utf8')))
const feedbackUrl = dataModule(compile(await readFile(new URL('../src/feedback.ts', import.meta.url), 'utf8')))
const apiUrl = dataModule(compile(await readFile(new URL('../src/feedbackApi.ts', import.meta.url), 'utf8')).replace("'./http'", JSON.stringify(httpUrl)).replace("'./feedback'", JSON.stringify(feedbackUrl)).replace('import.meta.env.VITE_API_ROOT', 'undefined'))
const { feedbackApi } = await import(apiUrl)
const http = await import(httpUrl)
const originalFetch = globalThis.fetch
test.afterEach(() => { globalThis.fetch = originalFetch; http.configureAuthTransport(null) })
test('feedback transport retains CSRF and posts one explicit minimal payload', async () => {
  http.configureAuthTransport('synthetic-csrf')
  const payload = { request_id: receipt.id, kind: 'feedback', category: 'bug', message: draft.message, device: '', page: '#/practice', build_version: 'synthetic-qa' }
  let calls = 0
  globalThis.fetch = async (url, init) => {
    calls++
    assert.equal(url, '/api/v1/support/feedback')
    assert.equal(init.headers.get('X-CSRF-Token'), 'synthetic-csrf')
    assert.equal(init.credentials, 'same-origin')
    assert.deepEqual(JSON.parse(init.body), payload)
    return new Response(JSON.stringify(receipt), { status: 201 })
  }
  assert.deepEqual(await feedbackApi.submit(payload), receipt)
  assert.equal(calls, 1)
  globalThis.fetch = async () => { calls++; throw new TypeError('interrupted') }
  await assert.rejects(feedbackApi.submit(payload), error => error.message === 'NETWORK_ERROR')
  assert.equal(calls, 2)
})
test('history rejects hidden content, duplicate IDs, malformed responses and oversized lists', async () => {
  for (const invalid of [null, [], {}, { items: [], message: 'private' }, { items: [receipt, receipt] }, { items: [{ ...receipt, message: 'private' }] }, { items: Array.from({ length: 21 }, () => receipt) }]) {
    globalThis.fetch = async () => new Response(JSON.stringify(invalid))
    await assert.rejects(feedbackApi.list(), error => error.message === 'INVALID_RESPONSE')
  }
  globalThis.fetch = async () => new Response(JSON.stringify({ items: [receipt] }))
  assert.deepEqual(await feedbackApi.list(), [receipt])
})
