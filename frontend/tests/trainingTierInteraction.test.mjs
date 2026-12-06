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
const compile = source => ts.transpileModule(source.replace('import.meta.env.VITE_API_ROOT', 'undefined'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const round = (tier = null) => ({ id: id(1), profile_id: id(2), status: 'IN_PROGRESS', question_count: 6, training_tier: tier,
  completed_questions: 0, current_question: 1, current_session_id: id(10), selection_policy_version: 'synthetic-v1',
  articles: Array.from({ length: 6 }, (_, n) => ({ source: `原文${n}`, canonical_work_id: `work-${n}` })),
  sessions: [1, 2, 3].map((ordinal, n) => ({ session_id: id(10 + n), ordinal, completed: false })) })
const catalog = () => ({ schema_version: 'training-tiers-v1', tiers: ['T1', 'T2', 'T3', 'T4', 'T5'].map((id, index) => ({
  id, title: tiers.trainingTierTitles[id], objective: '回到原文判断词义', status: index >= 3 ? 'PLANNED' : index === 0 ? 'INSUFFICIENT_MATERIAL' : 'TRIAL_AVAILABLE',
  can_start: index === 1 || index === 2, eligible_pair_count: index >= 3 ? 0 : index === 0 ? 1 : 4,
  distinct_work_count: index >= 3 ? 0 : index === 0 ? 2 : 8, required_work_count: 6, formal_ready: false, message: index >= 3 ? '筹备中，不可开始' : '本学段词义材料试行',
})) })
const all = node => !node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(all)]
const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join('')
const button = (tree, name) => { const value = all(tree).find(node => node.type === 'button' && text(node).includes(name)); assert.ok(value, name); return value }
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

async function host(kind = 'TrainingRoundEntry', api = {}, store = new Map(), storageOverrides = {}) {
  const slots = [], effects = [], calls = [], opens = [], changedTargets = [], availability = [], exports = {}
  let cursor = 0, changed = true, alive = true, tree, risk = null, seq = 0
  const oldStorage = globalThis.sessionStorage
  globalThis.sessionStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key), ...storageOverrides }
  const same = (deps, old) => old && deps.every((value, index) => Object.is(value, old[index]))
  const hooks = {
    useId() { return slots[cursor++] ??= 'synthetic-tier-id' },
    useRef(value) { return slots[cursor++] ??= { current: value } },
    useCallback(fn, deps) { const i = cursor++; if (!same(deps, slots[i]?.deps)) slots[i] = { fn, deps }; return slots[i].fn },
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { if (!alive) return; const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; changed = true } }] },
    useEffect(fn, deps) { const i = cursor++, old = slots[i]; if (!same(deps, old?.deps)) { const next = { deps, cleanup: old?.cleanup }; slots[i] = next; effects.push(() => { next.cleanup?.(); next.cleanup = fn() }) } },
  }
  const realKeys = {}
  new Function('require', 'exports', compile(await readFile(new URL('../src/trainingRoundsApi.ts', import.meta.url), 'utf8')))(path => {
    if (path === './api') return { requestId: () => `synthetic-request-${++seq}` }
    if (path === './http') return { ...transport, requestJson: () => { throw Error('UNEXPECTED_HTTP') } }
    if (path === './trainingRounds') return model
    throw Error(path)
  }, realKeys)
  function TrainingTierPicker() { return null }
  const apiMock = Object.fromEntries(['current', 'create'].map(name => [name, (...args) => {
    calls.push([name, ...args]); return (api[name] ?? (() => Promise.resolve(name === 'create' ? round(realKeys.roundCreateTier(args[1])) : null)))(...args)
  }]))
  new Function('require', 'exports', compile(await readFile(new URL(`../src/components/${kind}.tsx`, import.meta.url), 'utf8')))(path => {
    if (path === 'react') return hooks
    if (path === 'react/jsx-runtime') return require(path)
    if (path === '../trainingRounds') return model
    if (path === '../trainingTiers') return tiers
    if (path === '../http') return transport
    if (path === '../trainingRoundsApi') return { ...realKeys, trainingRoundsApi: apiMock }
    if (path === './TrainingTierPicker') return { TrainingTierPicker }
    if (path === '../trainingTiersApi') return { trainingTiersApi: { read: (...args) => {
      calls.push(['tiers', ...args]); return (api.read ?? (() => Promise.resolve(catalog())))(...args)
    } } }
    if (path.endsWith('.css')) return {}
    throw Error(path)
  }, exports)
  const props = kind === 'TrainingRoundEntry' ? { profileId: id(2), busy: false, onRiskChange: value => { risk = value }, onOpen: sessionId => opens.push({ sessionId, risk }) }
    : { profileId: id(2), value: null, disabled: false, onChange: value => changedTargets.push(value), onAvailabilityChange: (...args) => availability.push(args) }
  function flush(patch = {}) {
    Object.assign(props, patch); let loops = 0
    do { assert.ok(++loops < 35); changed = false; cursor = 0; tree = exports[kind](props); if (kind === 'TrainingRoundEntry') tree = tree.type(tree.props); while (effects.length) effects.shift()() } while (changed)
    return tree
  }
  async function settle() { for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); flush() } return tree }
  return { flush, settle, calls, opens, store, props, changedTargets, availability,
    picker: () => all(tree).find(node => node.type === TrainingTierPicker).props,
    dispose() { alive = false; for (const slot of slots) slot?.cleanup?.(); globalThis.sessionStorage = oldStorage } }
}

test('explicit typed start uses saved tier key, blocks double-click, and releases risk before navigation', async () => {
  const d = deferred(), h = await host('TrainingRoundEntry', { create: () => d.promise })
  try {
    h.flush(); await h.settle(); h.picker().onChange('T2'); h.flush(); h.picker().onAvailabilityChange('T2', true)
    let screen = h.flush(); const click = button(screen, '开始 T2').props.onClick
    click(); h.flush(); click(); h.flush(); assert.equal(h.calls.filter(call => call[0] === 'create').length, 1)
    assert.match(h.calls.find(call => call[0] === 'create')[2], /^tier-T2-/)
    assert.equal(h.picker().disabled, true)
    d.resolve(round('T2')); screen = await h.settle()
    assert.deepEqual(h.opens, [{ sessionId: id(10), risk: null }]); assert.equal(h.store.size, 0)
    assert.match(text(screen), /不会替换原轮/)
  } finally { h.dispose() }
})

test('typed unknown POST refresh restores target and original key without automatic write', async () => {
  const store = new Map([[`wenyan.round-create.${id(2)}`, 'tier-T3-synthetic-request-original']])
  const h = await host('TrainingRoundEntry', {}, store)
  try {
    h.flush(); let screen = await h.settle()
    assert.equal(h.picker().value, 'T3'); assert.equal(h.picker().disabled, true)
    h.picker().onChange('T2'); h.flush(); assert.equal(h.picker().value, 'T3')
    assert.equal(h.calls.filter(call => call[0] === 'create').length, 0)
    assert.equal(button(screen, '确认上次进度').props.disabled, false)
  } finally { h.dispose() }
  const restored = await host('TrainingRoundEntry', {}, store)
  try {
    restored.flush(); const screen = await restored.settle(); button(screen, '确认上次进度').props.onClick(); restored.flush(); await restored.settle()
    assert.equal(restored.calls.find(call => call[0] === 'create')[2], 'tier-T3-synthetic-request-original')
    assert.deepEqual(restored.opens, [{ sessionId: id(10), risk: null }])
  } finally { restored.dispose() }
})

test('unknown write retries only original target after manual read, never selector change', async () => {
  let attempts = 0
  const h = await host('TrainingRoundEntry', { create: async () => { if (++attempts === 1) throw new transport.RequestError('REQUEST_TIMEOUT'); return round('T2') } })
  try {
    h.flush(); await h.settle(); h.picker().onChange('T2'); h.flush(); h.picker().onAvailabilityChange('T2', true)
    let screen = h.flush(); button(screen, '开始 T2').props.onClick(); h.flush(); screen = await h.settle()
    assert.match(text(screen), /还没能确认练习是否已经开始/); h.picker().onChange('T3'); h.flush(); assert.equal(h.picker().value, 'T2')
    button(screen, '重新读取').props.onClick(); h.flush(); screen = await h.settle(); assert.equal(attempts, 1)
    button(screen, '确认上次进度').props.onClick(); h.flush(); await h.settle()
    const writes = h.calls.filter(call => call[0] === 'create'); assert.equal(writes[0][2], writes[1][2]); assert.equal(h.opens.length, 1)
  } finally { h.dispose() }
})

test('storage get/set failures prevent POST and invalid retained key is never overwritten', async () => {
  for (const method of ['getItem', 'setItem']) {
    const h = await host('TrainingRoundEntry', {}, new Map(), { [method]() { throw Error('STORAGE_DENIED') } })
    try { h.flush(); const screen = await h.settle(); button(screen, '开始六题').props.onClick(); h.flush(); await h.settle(); assert.equal(h.calls.filter(call => call[0] === 'create').length, 0) } finally { h.dispose() }
  }
  const store = new Map([[`wenyan.round-create.${id(2)}`, 'tier-T4-synthetic-request-1']])
  const h = await host('TrainingRoundEntry', {}, store)
  try { h.flush(); const screen = await h.settle(); assert.equal(button(screen, '开始六题').props.disabled, true); assert.match(text(screen), /暂时找不回上次的练习/); assert.equal(store.values().next().value, 'tier-T4-synthetic-request-1') } finally { h.dispose() }
})

test('a recovery key corrupted after mount is stopped and retained rather than silently replaced', async () => {
  const h = await host()
  try {
    h.flush(); let screen = await h.settle(); const slot = `wenyan.round-create.${id(2)}`
    h.store.set(slot, 'tier-T5-synthetic-unknown-request')
    button(screen, '开始六题').props.onClick(); h.flush(); screen = await h.settle()
    assert.equal(h.calls.filter(call => call[0] === 'create').length, 0)
    assert.equal(h.store.get(slot), 'tier-T5-synthetic-unknown-request')
    assert.match(text(screen), /暂时找不回上次的练习/); assert.equal(h.picker().disabled, true)
  } finally { h.dispose() }
})

test('confirmed receipt survives remove failure and locks original target without keeping exit risk', async () => {
  const h = await host('TrainingRoundEntry', {}, new Map(), { removeItem() { throw Error('STORAGE_DENIED') } })
  try {
    h.flush(); await h.settle(); h.picker().onChange('T2'); h.flush(); h.picker().onAvailabilityChange('T2', true)
    const screen = h.flush(); button(screen, '开始 T2').props.onClick(); h.flush(); await h.settle()
    assert.equal(h.store.size, 1); assert.equal(h.picker().disabled, true); h.picker().onChange('T3'); h.flush()
    assert.equal(h.picker().value, 'T2'); assert.equal(h.opens[0].risk, null)
  } finally { h.dispose() }
})

test('existing generic round continues unchanged even if tier availability cannot be read', async () => {
  const legacy = round(); delete legacy.training_tier
  const h = await host('TrainingRoundEntry', { current: async () => legacy })
  try { h.flush(); const screen = await h.settle(); assert.equal(h.picker().disabled, true); button(screen, '继续六题').props.onClick(); h.flush(); assert.equal(h.calls.filter(call => call[0] === 'create').length, 0); assert.deepEqual(h.opens, [{ sessionId: id(10), risk: null }]); assert.match(text(screen), /正在做的练习：综合六题/) } finally { h.dispose() }
})

test('tier conflict triggers read-back only and permits continuing original round without replacement', async () => {
  let reads = 0
  const h = await host('TrainingRoundEntry', { current: async () => ++reads === 1 ? null : round('T3'), create: async () => { throw new transport.RequestError('ROUND_OTHER_TIER_ACTIVE', 409) } })
  try {
    h.flush(); await h.settle(); h.picker().onChange('T2'); h.flush(); h.picker().onAvailabilityChange('T2', true)
    let screen = h.flush(); button(screen, '开始 T2').props.onClick(); h.flush(); screen = await h.settle()
    assert.equal(h.calls.filter(call => call[0] === 'create').length, 1); assert.match(text(screen), /不会替换/)
    button(screen, '继续已找回').props.onClick(); h.flush(); assert.deepEqual(h.opens, [{ sessionId: id(10), risk: null }]); assert.equal(h.store.size, 1)
  } finally { h.dispose() }
})

test('unmounted typed creation cannot navigate or discard stored recovery key', async () => {
  const d = deferred(), h = await host('TrainingRoundEntry', { create: () => d.promise })
  h.flush(); await h.settle(); h.picker().onChange('T2'); h.flush(); h.picker().onAvailabilityChange('T2', true)
  button(h.flush(), '开始 T2').props.onClick(); h.flush(); h.dispose(); d.resolve(round('T2')); await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.opens.length, 0); assert.equal(h.store.size, 1)
})

test('picker shows three real states, blocks unavailable targets and offers explicit generic fallback', async () => {
  const h = await host('TrainingTierPicker')
  try {
    h.flush({ value: 'T1' }); let screen = await h.settle()
    assert.match(text(screen), /材料待补/); assert.deepEqual(h.availability.at(-1), ['T1', false])
    button(screen, '返回综合六题').props.onClick(); assert.deepEqual(h.changedTargets, [null])
    h.flush({ value: 'T2' }); screen = await h.settle(); assert.match(text(screen), /词义试练/); assert.deepEqual(h.availability.at(-1), ['T2', true])
    h.flush({ value: 'T5' }); screen = await h.settle(); assert.match(text(screen), /筹备中，不可开始/); assert.deepEqual(h.availability.at(-1), ['T5', false])
    assert.equal(all(screen).filter(node => node.type === 'input' && node.props.type === 'radio').length, 6)
    assert.match(text(screen), /不自动晋级/); assert.doesNotMatch(text(screen), /240/)
  } finally { h.dispose() }
})

test('missing material and planned tiers cannot POST until user explicitly returns to generic training', async () => {
  const h = await host()
  try {
    h.flush(); await h.settle()
    for (const tier of ['T1', 'T4', 'T5']) {
      h.picker().onChange(tier); let screen = h.flush(); h.picker().onAvailabilityChange(tier, false); screen = h.flush()
      const action = button(screen, `开始 ${tier}`); assert.equal(action.props.disabled, true)
      action.props.onClick(); h.flush(); assert.equal(h.calls.filter(call => call[0] === 'create').length, 0)
    }
    h.picker().onChange(null); const screen = h.flush(); button(screen, '开始六题').props.onClick(); h.flush(); await h.settle()
    assert.equal(h.calls.filter(call => call[0] === 'create').length, 1); assert.equal(h.opens.length, 1)
  } finally { h.dispose() }
})

test('active typed round always labels actual target and selector cannot replace it', async () => {
  const h = await host('TrainingRoundEntry', { current: async () => round('T3') })
  try {
    h.flush(); const screen = await h.settle(); assert.equal(h.picker().value, 'T3'); assert.equal(h.picker().disabled, true)
    h.picker().onChange('T2'); h.flush(); assert.equal(h.picker().value, 'T3'); assert.match(text(screen), /正在做的练习：T3/)
  } finally { h.dispose() }
})

test('picker read failure preserves target, permits generic practice, and only manually retries GET', async () => {
  let count = 0
  const h = await host('TrainingTierPicker', { read: async () => { if (++count === 1) throw Error('NETWORK_ERROR'); return catalog() } })
  try {
    h.flush({ value: 'T2' }); let screen = await h.settle(); assert.match(text(screen), /未切换你的训练目标/); assert.deepEqual(h.changedTargets, []); assert.deepEqual(h.availability.at(-1), ['T2', false])
    button(screen, '重新读取训练阶梯').props.onClick(); h.flush(); screen = await h.settle(); assert.equal(count, 2); assert.deepEqual(h.availability.at(-1), ['T2', true])
    h.flush({ value: null }); await h.settle(); assert.deepEqual(h.availability.at(-1), [null, true])
  } finally { h.dispose() }
})

test('aborted out-of-order tier response cannot replace current profile catalog', async () => {
  const first = deferred(), h = await host('TrainingTierPicker', { read: (profileId) => profileId === id(2) ? first.promise : Promise.resolve(catalog()) })
  try {
    h.flush({ value: 'T2' }); h.flush({ profileId: id(3) }); await h.settle()
    assert.equal(h.calls[0][2].aborted, true)
    const old = catalog(); old.tiers[1].message = 'obsolete response'; first.resolve(old)
    const screen = await h.settle(); assert.doesNotMatch(text(screen), /obsolete response/)
  } finally { h.dispose() }
})
