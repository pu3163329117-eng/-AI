import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { importSource } from './import-source.mjs'
const require = createRequire(import.meta.url)
const model = await importSource('trainingRounds.ts')
const tiers = await importSource('trainingTiers.ts')
const transport = await importSource('http.ts')
const apiSource = await readFile(new URL('../src/trainingRoundsApi.ts', import.meta.url), 'utf8')
assert.ok(apiSource.includes('import.meta.env.VITE_API_ROOT'))
const apiCode = ts.transpileModule(apiSource.replace('import.meta.env.VITE_API_ROOT', 'undefined'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
function actualKeyFunctions() {
  const exports = {}; let sequence = 0
  new Function('require', 'exports', apiCode)(path => {
    if (path === './api') return { requestId: () => `synthetic-request-${++sequence}` }
    if (path === './http') return { ...transport, requestJson: () => { throw Error('UNEXPECTED_HTTP') } }
    if (path === './trainingRounds') return model
    throw Error(path)
  }, exports)
  return exports
}
const all = n => !n || typeof n !== 'object' ? [] : [n, ...[n.props?.children].flat(Infinity).flatMap(all)]
const text = n => n == null || typeof n === 'boolean' ? '' : typeof n !== 'object' ? String(n) : [n.props?.children].flat(Infinity).map(text).join('')
const button = (tree, name) => { const n = all(tree).find(n => n.type === 'button' && text(n).includes(name)); assert.ok(n, name); return n }
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const fixture = () => ({ id: id(1), profile_id: id(2), status: 'IN_PROGRESS', question_count: 6,
  completed_questions: 0, current_question: 1, current_session_id: id(10), selection_policy_version: 'synthetic-v1',
  articles: Array.from({ length: 6 }, (_, n) => ({ source: `原文${n}`, canonical_work_id: `work-${n}` })),
  sessions: [1,2,3].map((ordinal, n) => ({ session_id: id(10+n), ordinal, completed: false })) })

async function host(kind = 'TrainingRoundEntry', api = {}, store = new Map(), storageOverrides = {}) {
  const source = await readFile(new URL(`../src/components/${kind}.tsx`, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const slots = [], effects = [], calls = [], opens = [], exports = {}
  let cursor = 0, changed = true, alive = true, tree, risk = null, keys = 0
  const oldStorage = globalThis.sessionStorage
  globalThis.sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k,v), removeItem: k => store.delete(k), ...storageOverrides }
  const realKeys = actualKeyFunctions()
  const hooks = {
    useRef(v) { return slots[cursor++] ??= { current: v } },
    useState(v) { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === 'function' ? v() : v; return [slots[i], next => { if (!alive) return; const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; changed = true } }] },
    useCallback(fn, deps) { const i = cursor++, old = slots[i]; if (!old || deps.some((v,n) => !Object.is(v, old.deps[n]))) slots[i] = { deps, value: fn }; return slots[i].value },
    useEffect(fn, deps) { const i = cursor++, old = slots[i]; if (!old || deps.some((v,n) => !Object.is(v, old.deps[n]))) { const next = { deps, cleanup: old?.cleanup }; slots[i] = next; effects.push(() => { next.cleanup?.(); next.cleanup = fn() }) } },
  }
  const apiMock = Object.fromEntries(['current','create','forSession'].map(name => [name, (...args) => { calls.push([name,...args]); return (api[name] ?? (() => Promise.resolve(name === 'create' ? fixture() : null)))(...args) }]))
  function GuidedTrainingPage() { return null }
  new Function('require','exports',code)(path => {
    if (path === 'react') return hooks
    if (path === 'react/jsx-runtime') return require(path)
    if (path === '../trainingRounds') return model
    if (path === '../trainingTiers') return tiers
    if (path === './TrainingTierPicker') return { TrainingTierPicker: () => null }
    if (path === '../http') return { uncertainWrite: error => ['REQUEST_TIMEOUT','NETWORK_ERROR','INVALID_RESPONSE'].includes(error.message) }
    if (path === '../trainingRoundsApi') return { ...realKeys, trainingRoundsApi: apiMock }
    if (path === './GuidedTrainingPage') return { GuidedTrainingPage }
    if (path === './QuestionReview') return { QuestionReview: () => null }
    if (path.endsWith('.css')) return {}
    throw Error(path)
  }, exports)
  const props = kind === 'TrainingRoundEntry' ? { profileId: id(2), busy: false,
    onRiskChange: value => { risk = value }, onOpen: sessionId => opens.push({ sessionId, risk, accepted: risk === null }) }
    : { profileId: id(2), sessionId: id(10), session: { stage: 'CORE', state_version: 0, completed: false }, busy: false,
      recoveryNeeded: false, renderSummary: () => '旧总结', onOpenSession: sessionId => opens.push(sessionId), onReturnHome() {} }
  function flush(patch = {}) { Object.assign(props, patch); let loops = 0; do { assert.ok(++loops < 30); changed = false; cursor = 0; const outer = exports[kind](props); tree = outer.type(outer.props); while (effects.length) effects.shift()() } while (changed); return tree }
  const settle = async () => { for (let n=0;n<4;n++) { await new Promise(resolve => setImmediate(resolve)); flush() } return tree }
  return { flush, settle, calls, opens, store, props, guided: () => all(tree).find(n => n.type === GuidedTrainingPage).props,
    dispose() { alive = false; for (const slot of slots) slot?.cleanup?.(); globalThis.sessionStorage = oldStorage } }
}

test('mount/refresh only reads; successful explicit create clears risk before guarded navigation', async () => {
  const d = deferred(), h = await host('TrainingRoundEntry', { create: () => d.promise })
  try {
    h.flush(); let tree = await h.settle(); assert.equal(h.calls.filter(c => c[0] === 'create').length, 0)
    const click = button(tree, '开始六题').props.onClick; click(); h.flush(); click(); h.flush()
    assert.equal(h.calls.filter(c => c[0] === 'create').length, 1)
    d.resolve(fixture()); await h.settle()
    assert.deepEqual(h.opens, [{ sessionId: id(10), risk: null, accepted: true }])
    assert.equal(h.store.size, 0)
  } finally { h.dispose() }
})
test('unknown create keeps original key; read never silently retries; explicit recovery enters once', async () => {
  let count = 0
  const h = await host('TrainingRoundEntry', { create: async () => { if (++count === 1) throw Error('REQUEST_TIMEOUT'); return fixture() } })
  try {
    h.flush(); let tree = await h.settle(); button(tree,'开始六题').props.onClick(); h.flush(); tree = await h.settle()
    assert.match(text(tree), /还没能确认练习是否已经开始/); assert.equal(h.opens.length,0); assert.equal(count,1)
    button(tree,'重新读取').props.onClick(); h.flush(); tree = await h.settle(); assert.equal(count,1)
    button(tree,'确认上次进度').props.onClick(); h.flush(); await h.settle()
    const writes = h.calls.filter(c => c[0] === 'create'); assert.equal(writes[0][2], writes[1][2])
    assert.equal(h.opens.length,1); assert.equal(h.opens[0].accepted,true)
  } finally { h.dispose() }
})
test('refresh with pending key does not create; explicit retry uses retained key', async () => {
  const store = new Map([[`wenyan.round-create.${id(2)}`, 'synthetic-pending-original-key']])
  const h = await host('TrainingRoundEntry', {}, store)
  try { h.flush(); const tree = await h.settle(); assert.equal(h.calls.filter(c => c[0] === 'create').length,0)
    button(tree,'确认上次进度').props.onClick(); h.flush(); await h.settle()
    assert.equal(h.calls.find(c => c[0] === 'create')[2], 'synthetic-pending-original-key')
  } finally { h.dispose() }
})
test('foreign late current read and unmounted create cannot open a training page', async () => {
  const d = deferred(), h = await host('TrainingRoundEntry', { create: () => d.promise })
  h.flush(); const tree = await h.settle(); button(tree,'开始六题').props.onClick(); h.flush(); h.dispose(); d.resolve(fixture()); await new Promise(resolve => setImmediate(resolve)); assert.equal(h.opens.length,0)
  const foreign = fixture(); foreign.profile_id = id(999)
  const other = await host('TrainingRoundEntry',{ current: async () => foreign })
  try { other.flush(); const screen = await other.settle(); assert.match(text(screen),/暂时无法确认/); assert.equal(other.opens.length,0) } finally { other.dispose() }
})
test('no material has clear feedback and never opens a two-question substitute', async () => {
  const h = await host('TrainingRoundEntry',{ create: async () => { throw Error('ROUND_MATERIAL_INSUFFICIENT') } })
  try { h.flush(); let tree = await h.settle(); button(tree,'开始六题').props.onClick(); h.flush(); tree = await h.settle(); assert.match(text(tree),/教研审校/); assert.equal(h.opens.length,0); assert.equal(h.store.size,0) } finally { h.dispose() }
})

test('actual recovery storage refuses get/set before POST without an unhandled cleanup error', async () => {
  for (const method of ['getItem', 'setItem']) {
    const denied = () => { throw new DOMException('Storage denied', 'SecurityError') }
    const h = await host('TrainingRoundEntry', {}, new Map(), { [method]: denied, removeItem: denied })
    try {
      h.flush(); let screen = await h.settle(); button(screen, '开始六题').props.onClick(); h.flush(); screen = await h.settle()
      assert.equal(h.calls.filter(c => c[0] === 'create').length, 0)
      assert.equal(h.opens.length, 0); assert.match(text(screen), /暂时无法确认/)
    } finally { h.dispose() }
  }
})

test('actual remove rejection cannot lose a confirmed receipt or prevent guarded navigation', async () => {
  const store = new Map()
  const h = await host('TrainingRoundEntry', {}, store, { removeItem: () => { throw new DOMException('Storage denied', 'SecurityError') } })
  try {
    h.flush(); let screen = await h.settle(); button(screen, '开始六题').props.onClick(); h.flush(); screen = await h.settle()
    assert.deepEqual(h.opens, [{ sessionId: id(10), risk: null, accepted: true }])
    assert.equal(store.size, 1); assert.match(text(screen), /练习已经保存/)
    assert.equal(h.calls.filter(c => c[0] === 'create').length, 1)
  } finally { h.dispose() }
})

test('actual remove rejection after a known server refusal keeps its key without a second throw', async () => {
  const h = await host('TrainingRoundEntry', { create: async () => { throw new transport.RequestError('ROUND_MATERIAL_INSUFFICIENT', 409) } }, new Map(), {
    removeItem: () => { throw new DOMException('Storage denied', 'SecurityError') },
  })
  try {
    h.flush(); let screen = await h.settle(); button(screen, '开始六题').props.onClick(); h.flush(); screen = await h.settle()
    assert.equal(h.opens.length, 0); assert.equal(h.store.size, 1); assert.match(text(screen), /教研审校/)
  } finally { h.dispose() }
})
test('a confirmed completed pair read automatically continues to question three without a new write', async () => {
  const r = fixture(); r.completed_questions = 2; r.current_question = 3; r.current_session_id = id(11); r.sessions[0].completed = true
  const h = await host('RoundTrainingPage',{ forSession: async () => r })
  try { h.flush({ session: { stage: 'TRANSFER', state_version: 5, completed: true } }); await h.settle()
    assert.deepEqual(h.opens,[id(11)]); assert.equal(h.calls.filter(c => c[0] === 'create').length,0)
    h.flush(); await h.settle(); assert.equal(h.opens.length,1)
  } finally { h.dispose() }
})
test('failed round read preserves completion and retries only a GET, not a repeated completion', async () => {
  let n = 0; const r = fixture(); r.completed_questions=2;r.current_question=3;r.current_session_id=id(11);r.sessions[0].completed=true
  const h = await host('RoundTrainingPage',{ forSession: async () => { if (++n===1) throw Error('NETWORK_ERROR'); return r } })
  try { h.flush({session:{stage:'TRANSFER',state_version:5,completed:true}}); await h.settle()
    const summary = h.guided().renderSummary({}); assert.match(text(summary),/进度已保留/); assert.equal(h.opens.length,0)
    button(summary,'重新读取下一题').props.onClick(); h.flush(); await h.settle(); assert.deepEqual(h.opens,[id(11)]); assert.ok(h.calls.every(c=>c[0]==='forSession'))
  } finally { h.dispose() }
})
test('whole-round summary and old session summary are honest, no extra reward write', async () => {
  const r=fixture();r.status='COMPLETED';r.completed_questions=6;r.current_question=null;r.current_session_id=null;r.sessions.forEach(s=>{s.completed=true})
  const h=await host('RoundTrainingPage',{forSession:async()=>r})
  try{h.flush({session:{stage:'TRANSFER',state_version:5,completed:true}});await h.settle();assert.match(text(h.guided().renderSummary({})),/不重复加分/);assert.equal(h.opens.length,0)}finally{h.dispose()}
  const old=await host('RoundTrainingPage')
  try{old.flush({session:{stage:'TRANSFER',state_version:5,completed:true}});await old.settle();assert.equal(old.guided().renderSummary({}),'旧总结');assert.equal(old.opens.length,0)}finally{old.dispose()}
})
