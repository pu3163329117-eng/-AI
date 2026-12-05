import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { importSource } from './import-source.mjs'

const tiers = await importSource('trainingTiers.ts')
const rounds = await importSource('trainingRounds.ts')
const transport = await importSource('http.ts')
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const fixture = () => ({ id: id(1), profile_id: id(2), status: 'IN_PROGRESS', question_count: 6, training_tier: 'T2',
  completed_questions: 0, current_question: 1, current_session_id: id(10), selection_policy_version: 'synthetic-v1',
  articles: Array.from({ length: 6 }, (_, n) => ({ source: `原文${n}`, canonical_work_id: `work-${n}` })),
  sessions: [1, 2, 3].map((ordinal, n) => ({ session_id: id(10 + n), ordinal, completed: false })) })
const catalog = () => ({ schema_version: 'training-tiers-v1', tiers: ['T1', 'T2', 'T3', 'T4', 'T5'].map((id, i) => ({
  id, title: tiers.trainingTierTitles[id], objective: '从本句与邻句定位词义。',
  status: i >= 3 ? 'PLANNED' : i === 0 ? 'INSUFFICIENT_MATERIAL' : 'TRIAL_AVAILABLE', can_start: i === 1 || i === 2,
  eligible_pair_count: i >= 3 ? 0 : i === 0 ? 1 : 4, distinct_work_count: i >= 3 ? 0 : i === 0 ? 2 : 8,
  required_work_count: 6, formal_ready: false, message: i >= 3 ? '筹备中。' : '词义试行，未正式校准。',
})) })
async function apiModule(file, requestJson = async () => { throw Error('NO_NETWORK') }) {
  const source = (await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')).replace('import.meta.env.VITE_API_ROOT', 'undefined')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}; let seq = 0
  new Function('require', 'exports', code)(path => {
    if (path === './api') return { requestId: () => `synthetic-request-${++seq}` }
    if (path === './http') return { ...transport, requestJson }
    if (path === './trainingRounds') return rounds
    if (path === './trainingTiers') return tiers
    throw Error(path)
  }, exports)
  return exports
}

test('tier catalog accepts only five ordered targets and honest trial/planned states', () => {
  assert.equal(tiers.validTrainingTiers(catalog()), true)
  for (const mutate of [v => { v.tiers.pop() }, v => { v.tiers.reverse() }, v => { v.schema_version = 'v2' },
    v => { v.tiers[1].can_start = false }, v => { v.tiers[1].distinct_work_count = 5 },
    v => { v.tiers[1].eligible_pair_count = 2 }, v => { v.tiers[0].can_start = true },
    v => { v.tiers[4].status = 'TRIAL_AVAILABLE'; v.tiers[4].can_start = true },
    v => { v.tiers[4].distinct_work_count = 6 }, v => { v.tiers[1].formal_ready = true },
    v => { v.tiers[0].message = '' }, v => { v.tiers[1].distinct_work_count = Infinity },
    v => { v.answers = ['hidden'] }, v => { v.tiers[1].correct_answer = 'A' }, v => { v.tiers[1].objective = '<'.repeat(601) },
  ]) { const value = catalog(); mutate(value); assert.equal(tiers.validTrainingTiers(value), false) }
})

test('tier read validates before use and carries abort signal without extra write', async () => {
  const calls = [], controller = new AbortController()
  const api = await apiModule('trainingTiersApi.ts', async (...args) => { calls.push(args); return catalog() })
  assert.deepEqual(await api.trainingTiersApi.read(id(2), controller.signal), catalog())
  assert.equal(calls[0][0], `/api/v1/profiles/${id(2)}/training-tiers`)
  assert.equal(calls[0][1].signal, controller.signal)
  const bad = await apiModule('trainingTiersApi.ts', async () => ({ ...catalog(), private_key: 'not accepted' }))
  await assert.rejects(bad.trainingTiersApi.read(id(2)), /INVALID_RESPONSE/)
})

test('round contract accepts old generic responses and rejects non-startable or malformed tier values', () => {
  assert.equal(rounds.validTrainingRound(fixture()), true)
  const old = fixture(); delete old.training_tier
  assert.equal(rounds.validTrainingRound(old), true)
  for (const tier of [null, 'T1', 'T2', 'T3']) assert.equal(rounds.validTrainingRound({ ...fixture(), training_tier: tier }), true)
  for (const tier of ['T4', 'T5', '', false, { id: 'T2' }]) assert.equal(rounds.validTrainingRound({ ...fixture(), training_tier: tier }), false)
})

test('typed opaque recovery key retains original target, legacy key always maps to empty body', async () => {
  const exports = await apiModule('trainingRoundsApi.ts')
  const data = new Map(), store = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) }
  const key = exports.roundCreateKey(id(2), store, 'T2')
  assert.match(key, /^tier-T2-/); assert.equal(exports.roundCreateTier(key), 'T2')
  assert.equal(exports.roundCreateKey(id(2), store, 'T3'), key)
  data.set(`wenyan.round-create.${id(2)}`, 'original-legacy-key-1234')
  assert.equal(exports.roundCreateTier(exports.roundCreateKey(id(2), store, 'T3')), null)
  for (const bad of ['tier-T4-synthetic-request-1', 'tier-T2-short', 'tiny', 'tier-T6-synthetic-request-1']) {
    data.set(`wenyan.round-create.${id(2)}`, bad)
    assert.throws(() => exports.roundCreateKey(id(2), store, 'T2'), /ROUND_RECOVERY_KEY_INVALID/)
    assert.equal(data.get(`wenyan.round-create.${id(2)}`), bad)
  }
})

test('create uses target encoded in original key and checks target of confirmed receipt', async () => {
  const calls = []
  const api = await apiModule('trainingRoundsApi.ts', async (...args) => { calls.push(args); return { round: fixture() } })
  const key = 'tier-T2-synthetic-request-1'
  await api.trainingRoundsApi.create(id(2), key)
  assert.equal(calls[0][1].headers['Idempotency-Key'], key)
  assert.deepEqual(JSON.parse(calls[0][1].body), { training_tier: 'T2' })
  await assert.rejects(api.trainingRoundsApi.create(id(2), 'tier-T3-synthetic-request-1'), /INVALID_RESPONSE/)
  const genericCalls = []
  const old = await apiModule('trainingRoundsApi.ts', async (...args) => {
    genericCalls.push(args); const round = fixture(); delete round.training_tier; return { round }
  })
  await old.trainingRoundsApi.create(id(2), 'original-legacy-key-1234')
  assert.equal(genericCalls[0][1].body, '{}')
  await assert.rejects(old.trainingRoundsApi.create(id(2), key), /INVALID_RESPONSE/)
})

test('key persistence failure refuses creation metadata and preserves original key on cleanup refusal', async () => {
  const api = await apiModule('trainingRoundsApi.ts')
  for (const method of ['getItem', 'setItem']) {
    const store = { getItem: () => null, setItem() {}, [method]() { throw Error('STORAGE_DENIED') } }
    assert.throws(() => api.roundCreateKey(id(2), store, 'T2'), /STORAGE_DENIED/)
  }
  const old = globalThis.sessionStorage
  globalThis.sessionStorage = { removeItem() { throw Error('STORAGE_DENIED') } }
  try { assert.equal(api.clearRoundCreateKey(id(2)), false) } finally { globalThis.sessionStorage = old }
})

test('tier conflict messages explicitly forbid replacing the active or original request', () => {
  assert.match(rounds.roundError(new Error('ROUND_OTHER_TIER_ACTIVE')), /不会替换/)
  assert.match(rounds.roundError(new Error('ROUND_IDEMPOTENCY_CONFLICT')), /不会用新目标自动重发/)
})
