import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const compile = s => ts.transpileModule(s, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const url = s => `data:text/javascript;base64,${Buffer.from(s).toString('base64')}`
const source = p => readFile(new URL(`../src/${p}`, import.meta.url), 'utf8')
const contractUrl = url(compile(await source('knowledgeEvidence.ts'))), httpUrl = url(compile(await source('http.ts')))
const { verifyKnowledgeEvidence, EVIDENCE_MAX_BYTES } = await import(contractUrl)
const transport = await import(httpUrl)
let apiCode = compile(await source('knowledgeEvidenceApi.ts')).replace(/import\.meta\.env\.VITE_API_ROOT/g, "''")
for (const [from, to] of [['./http', httpUrl], ['./knowledgeEvidence', contractUrl]]) apiCode = apiCode.replaceAll(`'${from}'`, JSON.stringify(to))
const { readKnowledgeEvidence } = await import(url(apiCode))
const doc = '1585cb73-aa24-465e-a312-186ef1674b49'
function fixture() {
  return { version: 'knowledge-evidence-v1', batch_id: 'core-eight-20261025', summary: { targets: 1, candidates: 1, available: 1, unavailable: 0, original_context: 1, interpretation_sources: 0, applied: 0 }, items: [{
    id: 'core-eight-20261025:jia-xunzi', token: '假', document_id: doc, source: '合成材料', corpus_hash: 'a'.repeat(64), text_version: 'qa-1', extent: 'EXCERPT', paragraph_index: 0, start: 1, end: 2, sentence: '善假于物也。', annotation_id: 'baac4b56-38e4-41dd-92d4-c2d2e7327c90', sense_key: 'jia.borrow', availability: 'AVAILABLE', annotation_version: 0, annotation_status: 'DRAFT', evidence_kind: 'ORIGINAL_CONTEXT', catalog_status: 'CANDIDATE', source_title: '合成出处', source_url: 'https://zh.wikisource.org/wiki/荀子/勸學篇', source_locator: '合成定位', source_quote: '假輿馬者', source_checked_on: '2026-10-25', version_note: '仅测试，不是释义审定', interpretation_source_status: 'NOT_PROVIDED', related_ids: ['core-eight-20261025:jia-songdongyang'],
  }] }
}
test('literal shape accepts saved candidate and unavailable/null without equating approval', () => {
  const v = fixture(); assert.equal(verifyKnowledgeEvidence(v, doc), v)
  v.items[0].availability = 'UNAVAILABLE'; v.items[0].annotation_version = null; v.items[0].annotation_status = null
  v.summary.available = 0; v.summary.unavailable = 1; assert.equal(verifyKnowledgeEvidence(v), v)
  v.items[0].annotation_version = 0; assert.equal(verifyKnowledgeEvidence(v), null)
})
test('empty filtered catalog is legitimate and must not claim any evidence', () => {
  const v = fixture(); v.items = []; for (const k of Object.keys(v.summary)) v.summary[k] = 0
  assert.equal(verifyKnowledgeEvidence(v, doc), v)
  v.summary.targets = 1; assert.equal(verifyKnowledgeEvidence(v), null)
})
test('private keys, counters, locations, source injection and coerced enum values fail closed', () => {
  const mutations = [v => { v.email = 'private' }, v => { v.summary.extra = 0 }, v => { v.items[0].reviewer = 'private' },
    v => { v.items[0].source_url = 'javascript:alert(1)' }, v => { v.items[0].source_url = 'https://zh.wikisource.org.evil.test/wiki/X' },
    v => { v.items[0].source_url = 'https://secret@zh.wikisource.org/wiki/X' }, v => { v.items[0].source_url += '?q=private' },
    v => { v.items[0].end = 3 }, v => { v.items[0].start = -1 }, v => { v.items[0].end = Number.MAX_SAFE_INTEGER + 1 },
    v => { v.items[0].annotation_version = true }, v => { v.items[0].sentence = '不同的句子' },
    v => { v.items[0].related_ids = [v.items[0].id] }, v => { v.items[0].related_ids = [] },
    v => { v.items[0].corpus_hash = 'invalid' }, v => { v.items[0].source_checked_on = '2026-10-26' },
    v => { v.items[0].version_note = 'a'.repeat(4097) }, v => { v.items[0].source = '\0' },
    ...['targets', 'candidates', 'available', 'unavailable', 'original_context', 'interpretation_sources', 'applied'].map(k => v => { v.summary[k]++ }),
  ]
  for (const [key, literal] of [['extent', 'EXCERPT'], ['annotation_status', 'DRAFT'], ['availability', 'AVAILABLE'], ['evidence_kind', 'ORIGINAL_CONTEXT'], ['catalog_status', 'CANDIDATE'], ['interpretation_source_status', 'NOT_PROVIDED']]) {
    for (const wrong of [[literal], { toString: () => literal }, true, null, 1]) mutations.push(v => { v.items[0][key] = wrong })
  }
  for (const mutate of mutations) { const v = fixture(); mutate(v); assert.equal(verifyKnowledgeEvidence(v), null) }
  assert.equal(verifyKnowledgeEvidence(fixture(), 'other'), null)
  assert.equal(verifyKnowledgeEvidence(fixture(), 'baac4b56-38e4-41dd-92d4-c2d2e7327c90'), null)
})
test('explicit GET has no write headers, retries or extraneous fields, and filters selected document', async () => {
  const calls = []; globalThis.fetch = async (...args) => { calls.push(args); return new Response(JSON.stringify(fixture())) }
  const result = await readKnowledgeEvidence(doc, new AbortController().signal)
  assert.equal(result.items.length, 1); assert.equal(calls.length, 1)
  assert.equal(calls[0][0], `/api/v1/admin/knowledge/evidence-candidates?document=${doc}`)
  assert.equal(calls[0][1].credentials, 'same-origin'); assert.equal(calls[0][1].cache, 'no-store')
  assert.equal(calls[0][1].method, undefined); assert.equal(calls[0][1].body, undefined)
  await readKnowledgeEvidence(null, new AbortController().signal); assert.equal(calls[1][0], '/api/v1/admin/knowledge/evidence-candidates')
  await assert.rejects(readKnowledgeEvidence('bad', new AbortController().signal), /EVIDENCE_INVALID_REQUEST/); assert.equal(calls.length, 2)
})
test('byte limit is streamed and never trusts missing or dishonest Content-Length', async () => {
  for (const length of [null, '1', String(EVIDENCE_MAX_BYTES + 1)]) {
    let cancelled = false
    globalThis.fetch = async () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(EVIDENCE_MAX_BYTES + 1)) }, cancel() { cancelled = true } }), { headers: length ? { 'Content-Length': length } : {} })
    await assert.rejects(readKnowledgeEvidence(null, new AbortController().signal), /EVIDENCE_TOO_LARGE/); assert.equal(cancelled, true)
  }
})
test('identity checkpoints cover connection, success and delayed errors', async () => {
  globalThis.fetch = async () => { transport.configureAuthTransport(null); return new Response(JSON.stringify(fixture())) }
  await assert.rejects(readKnowledgeEvidence(null, new AbortController().signal), /SESSION_CHANGED/)
  for (const status of [200, 503]) {
    globalThis.fetch = async () => new Response(new ReadableStream({ async pull(c) { await new Promise(r => setImmediate(r)); transport.configureAuthTransport(null); c.enqueue(new TextEncoder().encode(JSON.stringify(status === 200 ? fixture() : { detail: { code: 'EVIDENCE_CANDIDATES_INVALID_REQUEST' } }))); c.close() } }), { status })
    await assert.rejects(readKnowledgeEvidence(null, new AbortController().signal), /SESSION_CHANGED/)
  }
})
test('401 expires immediately and 403 denies without parsing a stalled response body', async () => {
  for (const status of [401, 403]) {
    let expired = 0, cancelled = false; const stop = transport.subscribeAuthExpiry(() => expired++)
    try {
      globalThis.fetch = async () => new Response(new ReadableStream({ cancel() { cancelled = true } }), { status })
      await assert.rejects(readKnowledgeEvidence(null, new AbortController().signal), status === 401 ? /AUTH_REQUIRED/ : /ADMIN_REQUIRED/)
      assert.equal(expired, status === 401 ? 1 : 0); assert.equal(cancelled, true)
    } finally { stop() }
  }
})
test('cancel and deadline cover pending connection and body with no retries', async () => {
  const aborted = new AbortController(); aborted.abort(); let calls = 0
  globalThis.fetch = async () => { calls++; throw new Error('not used') }
  await assert.rejects(readKnowledgeEvidence(null, aborted.signal), /abort/i); assert.equal(calls, 0)
  const { readKnowledgeEvidence: quick } = await import(url(apiCode.replace('20_000', '15')))
  globalThis.fetch = async (_path, options) => new Promise((_r, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }))
  await assert.rejects(quick(null, new AbortController().signal), /REQUEST_TIMEOUT/)
  let cancelled = false; globalThis.fetch = async () => new Response(new ReadableStream({ cancel() { cancelled = true } }))
  await assert.rejects(quick(null, new AbortController().signal), /REQUEST_TIMEOUT/); assert.equal(cancelled, true)
})
test('bounded 422 and malformed responses are errors, never automatically retried', async () => {
  let calls = 0; globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ detail: { code: 'EVIDENCE_CANDIDATES_INVALID_REQUEST' } }), { status: 422 }) }
  await assert.rejects(readKnowledgeEvidence(null, new AbortController().signal), /EVIDENCE_INVALID_REQUEST/); assert.equal(calls, 1)
  globalThis.fetch = async () => new Response('{not-json'); await assert.rejects(readKnowledgeEvidence(null, new AbortController().signal), /INVALID_RESPONSE/)
  globalThis.fetch = async () => new Response(JSON.stringify({ ...fixture(), private: true })); await assert.rejects(readKnowledgeEvidence(null, new AbortController().signal), /INVALID_RESPONSE/)
})
