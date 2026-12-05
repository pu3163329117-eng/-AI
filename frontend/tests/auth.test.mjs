import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { importSource } from './import-source.mjs'
const { validAuthSession, canManage, validUsername, validEmail, validEmailChallenge, secondsUntil, clearPrivateBrowserState } = await importSource('auth.ts')
const { requestJson, configureAuthTransport, subscribeAuthExpiry, authResponseCheckpoint } = await importSource('http.ts')
const signedOut = { mode: 'invite', authenticated: false, user: null, profile_id: null, csrf_token: null, admin_enabled: false }
const signedIn = { ...signedOut, authenticated: true, user: { id: 'u1', username: 'reader', role: 'learner' }, csrf_token: 'csrf' }
const originalFetch = globalThis.fetch
test.afterEach(() => { globalThis.fetch = originalFetch; configureAuthTransport(null); delete globalThis.location })

test('session envelope fails closed without a real invite identity and CSRF token', () => {
  assert.equal(validAuthSession(signedOut), true)
  assert.equal(validAuthSession(signedIn), true)
  assert.equal(validAuthSession({ ...signedIn, csrf_token: null }), false)
  assert.equal(validAuthSession({ ...signedIn, user: null }), false)
  assert.equal(validAuthSession({ ...signedOut, profile_id: 'old-profile' }), false)
  assert.equal(validAuthSession({ ...signedOut, mode: 'something' }), false)
  assert.equal(validAuthSession({ ...signedOut, admin_enabled: 'true' }), false)
  assert.equal(validAuthSession({ ...signedOut, login_method: 'email_code' }), true)
  assert.equal(validAuthSession({ ...signedIn, login_method: 'email_code', user: { ...signedIn.user, email: 'reader@example.com' } }), true)
  assert.equal(validAuthSession({ ...signedOut, login_method: 'unexpected' }), false)
  assert.equal(validAuthSession({ ...signedIn, user: { ...signedIn.user, email: 42 } }), false)
  assert.equal(validAuthSession({ mode: 'local', authenticated: false, user: null, profile_id: null, csrf_token: null, admin_enabled: true }), true)
})
test('admin UI requires enabled deployment and appropriate role', () => {
  assert.equal(canManage({ ...signedIn, admin_enabled: true }), false)
  assert.equal(canManage({ ...signedIn, user: { ...signedIn.user, role: 'admin' }, admin_enabled: true }), true)
  assert.equal(canManage({ ...signedIn, user: { ...signedIn.user, role: 'admin' }, admin_enabled: false }), false)
  assert.equal(canManage({ ...signedOut, mode: 'local', admin_enabled: true }), true)
})
test('username validation matches ASCII backend boundaries', () => {
  for (const value of ['reader', 'Read_01', 'a.b', 'x'.repeat(40)]) assert.equal(validUsername(value), true, value)
  for (const value of ['ab', '.ab', '-ab', 'a b', '用户', 'x'.repeat(41)]) assert.equal(validUsername(value), false, value)
})
test('email validation accepts common mailboxes but rejects incomplete and oversized input', () => {
  for (const value of ['reader@example.com', 'reader+beta@sub.example.cn', 'Reader_01@qq.com']) assert.equal(validEmail(value), true, value)
  for (const value of ['reader', 'reader@localhost', 'reader@@example.com', '用户@example.com', 'reader@example..com', 'reader@-bad.com', ' reader@example.com', '.reader@example.com', 'reader.@example.com', 're..ader@example.com', 'reader@' + 'x'.repeat(64) + '.com', 'x'.repeat(65) + '@example.com']) assert.equal(validEmail(value), false, value)
})
test('email request contract rejects malformed IDs and unsafe timers', () => {
  const challenge = { ok: true, challenge_id: 'opaque', expires_in_seconds: 600, resend_after_seconds: 60 }
  assert.equal(validEmailChallenge(challenge), true)
  for (const changes of [{ ok: false }, { challenge_id: '' }, { challenge_id: 1 }, { expires_in_seconds: 0 }, { expires_in_seconds: Infinity }, { expires_in_seconds: 1.5 }, { resend_after_seconds: -1 }, { resend_after_seconds: '60' }]) assert.equal(validEmailChallenge({ ...challenge, ...changes }), false)
  assert.equal(validEmailChallenge(null), false)
})
test('cooldown and expiration use wall clock deadlines and clamp at zero', () => {
  assert.equal(secondsUntil(60_000, 0), 60)
  assert.equal(secondsUntil(60_000, 59_001), 1)
  assert.equal(secondsUntil(60_000, 60_000), 0)
  assert.equal(secondsUntil(60_000, 600_000), 0)
})
test('private storage cleanup leaves unrelated products untouched', () => {
  const memory = entries => { const data = new Map(entries); return { get length() { return data.size }, key: i => [...data.keys()][i], removeItem: key => data.delete(key), data } }
  const local = memory([['wenyan.profile-id', 'p'], ['wenyan.active-session', 's'], ['wenyan-assessment:p', 'a'], ['wenyan-assessment-survey:p', '{}'], ['wenyan.first-reading.v1.p', 'pending'], ['other-product', 'keep']])
  const session = memory([['wenyan-ai-review-pending-v1', 'private'], ['wenyan-assessment-editorial-pending-v1', 'private'], ['other', 'keep']])
  local.data.set('wenyan.first-reading.v1.other', 'other pending')
  clearPrivateBrowserState(local, session, 'p')
  assert.deepEqual([...local.data], [['wenyan.first-reading.v1.p', 'pending'], ['other-product', 'keep']])
  clearPrivateBrowserState(local, session)
  assert.deepEqual([...local.data], [['other-product', 'keep']])
  assert.deepEqual([...session.data], [['other', 'keep']])
})
test('unsafe same-origin requests attach in-memory CSRF and credentials without retry', async () => {
  configureAuthTransport('private-csrf')
  let calls = 0
  globalThis.fetch = async (_url, init) => { calls++; assert.equal(init.credentials, 'same-origin'); assert.equal(init.headers.get('X-CSRF-Token'), 'private-csrf'); assert.equal(init.headers.get('Content-Type'), 'application/json'); return new Response('{}') }
  await requestJson('/api/v1/profiles', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
  assert.equal(calls, 1)
})
test('GET and foreign origins never receive CSRF material', async () => {
  globalThis.location = { href: 'https://learn.example/', origin: 'https://learn.example' }
  configureAuthTransport('secret')
  globalThis.fetch = async (_url, init) => { assert.equal(init.headers.has('X-CSRF-Token'), false); return new Response('{}') }
  await requestJson('/api/v1/profiles/p')
  await requestJson('https://foreign.example/api', { method: 'POST' })
})
test('401 expires the private interface, but failed password login does not reload the form', async () => {
  let expired = 0
  const unsubscribe = subscribeAuthExpiry(() => { expired++ })
  globalThis.fetch = async () => new Response(JSON.stringify({ detail: '用户名或密码错误' }), { status: 401 })
  await assert.rejects(requestJson('/api/v1/auth/login', { method: 'POST' }), /用户名或密码错误/)
  await assert.rejects(requestJson('/api/v1/auth/email/request', { method: 'POST' }), /用户名或密码错误/)
  await assert.rejects(requestJson('/api/v1/auth/email/verify', { method: 'POST' }), /用户名或密码错误/)
  assert.equal(expired, 0)
  await assert.rejects(requestJson('/api/v1/profiles/p'), /用户名或密码错误/)
  assert.equal(expired, 1)
  unsubscribe()
})
test('late response from old account cannot populate the next identity', async () => {
  let finish
  globalThis.fetch = () => new Promise(resolve => { finish = resolve })
  const pending = requestJson('/api/v1/profiles/old')
  configureAuthTransport('new-identity')
  finish(new Response(JSON.stringify({ profile: 'old' })))
  await assert.rejects(pending, error => error.message === 'SESSION_CHANGED')
})
test('late unauthorized response cannot expire a newly logged-in account', async () => {
  let finish; let expired = 0
  const unsubscribe = subscribeAuthExpiry(() => { expired++ })
  globalThis.fetch = () => new Promise(resolve => { finish = resolve })
  const pending = requestJson('/api/v1/profiles/old')
  configureAuthTransport('new-identity')
  finish(new Response('{}', { status: 401 }))
  await assert.rejects(pending, error => error.message === 'SESSION_CHANGED')
  assert.equal(expired, 0)
  unsubscribe()
})
test('streaming export checkpoints reject account changes and propagate current 401 expiry', () => {
  let expired = 0
  const unsubscribe = subscribeAuthExpiry(() => { expired++ })
  const checkpoint = authResponseCheckpoint()
  configureAuthTransport('new-user')
  assert.throws(() => checkpoint(401), /SESSION_CHANGED/)
  assert.equal(expired, 0)
  authResponseCheckpoint()(401)
  assert.equal(expired, 1)
  unsubscribe()
})
test('401 hides private data before waiting for an unresponsive error body', async () => {
  let expired = false
  const unsubscribe = subscribeAuthExpiry(() => { expired = true })
  globalThis.fetch = async (_url, { signal }) => ({ ok: false, status: 401, json: () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stalled')))) })
  const pending = requestJson('/api/v1/profiles/p', {}, 20)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(expired, true)
  await assert.rejects(pending, /REQUEST_TIMEOUT/)
  unsubscribe()
})
test('App bootstraps identity before mounting private routes and protects admin mount', async () => {
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const header = await readFile(new URL('../src/components/AppHeader.tsx', import.meta.url), 'utf8')
  assert.match(app, /<AuthBoundary(?:\s|>)/)
  assert.match(app, /auth\.mode === 'invite' \? auth\.profile_id : undefined/)
  assert.match(app, /page === 'admin' && \(canManageSupport\(auth\) && !canManage\(auth\) \? [\s\S]*? : adminAllowed \? <DualAdminWorkbench/)
  assert.match(app, /<AppHeader[^>]*adminAllowed={adminAllowed}/)
  assert.match(header, /adminAllowed && <a href="#\/admin"/)
  assert.match(app, /<WaterinkProfileLinks[^>]*adminAllowed=\{adminAllowed\}/)
  assert.match(app, /exitRisk\.current && !confirmed/)
  assert.match(app, /logoutConfirmation\.ask/)
})
