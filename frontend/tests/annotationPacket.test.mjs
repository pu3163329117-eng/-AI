import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { importSource } from './import-source.mjs'

const packetModule = await importSource('annotationPacket.ts')
const id = '1585cb73-aa24-465e-a312-186ef1674b49'
function fixture() {
  return {
    version: 'annotation-review-packet-v1',
    document: { id, source: '合成材料', author: '', era: '', extent: 'EXCERPT', text_version: 'qa-1', work_note: '仅测试', source_url: 'https://example.org/original', paragraphs: ['善𠮷于物也。'] },
    summary: { annotations: 1, draft: 1, approved: 0, missing_citation: 1, missing_source_url: 1, missing_either: 1 },
    items: [{ id: 'baac4b56-38e4-41dd-92d4-c2d2e7327c90', document_id: id, paragraph_index: 0, start: 1, end: 2, token: '𠮷', sentence: '善𠮷于物也。', sense_key: '', meaning: '合成义', part_of_speech: '名词', variability: 'CONTEXTUAL', reasoning: '合成推断材料，不作为教师认证。', status: 'DRAFT', version: 0, citation: '', source_url: '' }],
    snapshot_sha256: '0'.repeat(64),
  }
}
function sign(value = fixture()) { value.snapshot_sha256 = createHash('sha256').update(packetModule.canonicalAnnotationPacket(value), 'utf8').digest('hex'); return value }

test('complete current packet validates codepoint positions, exact summary and stable content SHA', async () => {
  const input = sign()
  assert.equal(packetModule.validAnnotationPacket(input), true)
  assert.equal(await packetModule.verifyAnnotationPacket(input), input)
  assert.equal(Object.isFrozen(input), true)
  assert.equal(Object.isFrozen(input.items[0]), true)
  assert.throws(() => { input.items[0].meaning = 'overwrite' }, TypeError)
  assert.equal(packetModule.canonicalAnnotationPacket(input).includes('𠮷'), true)
  assert.equal(packetModule.canonicalAnnotationPacket(input).includes('snapshot_sha256'), false)
})

test('empty saved article is allowed but no counts or certification are fabricated', async () => {
  const v = fixture(); v.items = []; v.summary = { annotations: 0, draft: 0, approved: 0, missing_citation: 0, missing_source_url: 0, missing_either: 0 }
  assert.ok(await packetModule.verifyAnnotationPacket(sign(v)))
  const invalid = structuredClone(v); invalid.summary.approved = 1
  assert.equal(packetModule.validAnnotationPacket(invalid), false)
})

test('unknown, private, truncated, wrong-document, bad ordering and broken location data fail closed', () => {
  for (const mutate of [
    v => { v.user_id = 'private' }, v => { v.document.terms = [] }, v => { v.items[0].reviewer = 'name' },
    v => { v.summary.missing_either = 2 }, v => { v.summary.annotations = 2 }, v => { v.version = 'future' },
    v => { v.items[0].document_id = 'other' }, v => { v.items[0].end = 3 }, v => { v.items[0].start = -1 },
    v => { v.items[0].version = Number.MAX_SAFE_INTEGER + 1 }, v => { v.items[0].version = true },
    v => { v.items[0].meaning = 'x'.repeat(2001) }, v => { v.document.extent = 'UNKNOWN' },
    v => { v.items[0].citation = null }, v => { v.items[0].status = 'CERTIFIED' },
    v => { v.document.paragraphs = ['wrong original'] }, v => { v.document.author = '\ud800' },
    v => { v.items.push({ ...v.items[0] }); v.summary.annotations++ },
    v => { v.document.paragraphs = Array(501).fill('甲') },
  ]) { const v = fixture(); mutate(v); assert.equal(packetModule.validAnnotationPacket(v), false) }
})

test('registered head blank fields use Python whitespace semantics and union counts', () => {
  const v = fixture(); v.items[0].citation = '\u0085\u001c'; v.items[0].source_url = '\u3000'
  assert.equal(packetModule.validAnnotationPacket(v), true)
  v.items[0].citation = '\ufeff'
  assert.equal(packetModule.validAnnotationPacket(v), false)
  v.summary.missing_citation = 0
  assert.equal(packetModule.validAnnotationPacket(v), true)
})

test('extent, variability and review status reject coerced arrays, objects and every non-string enum', async () => {
  for (const [key, valid] of [['extent', 'EXCERPT'], ['variability', 'CONTEXTUAL'], ['status', 'DRAFT']]) {
    for (const invalid of [[valid], { toString: () => valid }, null, true, 1]) {
      const v = fixture()
      if (key === 'extent') v.document.extent = invalid
      else v.items[0][key] = invalid
      if (key === 'status') { v.summary.draft = 0; v.summary.approved = 1 }
      assert.equal(packetModule.validAnnotationPacket(v), false, `${key} must be a literal string`)
      assert.equal(await packetModule.verifyAnnotationPacket(sign(v)), null)
    }
  }
})

test('wrong SHA cannot become a verified downloadable snapshot', async () => {
  const v = sign(); v.items[0].meaning = 'changed after signing'
  assert.equal(await packetModule.verifyAnnotationPacket(v), null)
  assert.throws(() => packetModule.downloadAnnotationPacket(v), /INVALID_RESPONSE/)
})

test('article order is numeric position followed by binary UUID, no locale or UTF16 offsets', () => {
  const v = fixture()
  v.items.push({ ...v.items[0], id: 'cbac4b56-38e4-41dd-92d4-c2d2e7327c90', start: 2, end: 3, token: '于' })
  Object.assign(v.summary, { annotations: 2, draft: 2, missing_citation: 2, missing_source_url: 2, missing_either: 2 })
  assert.equal(packetModule.validAnnotationPacket(v), true)
  v.items.reverse(); assert.equal(packetModule.validAnnotationPacket(v), false)
})

test('item limit rejects a partial oversized article rather than silently slicing it', () => {
  const v = fixture(); v.items = Array(2001).fill(v.items[0])
  assert.equal(packetModule.validAnnotationPacket(v), false)
})

test('UTF8 byte limit refuses a complete-shaped oversized packet without trimming its items', () => {
  const v = fixture()
  v.items = Array.from({ length: 1000 }, (_, index) => ({ ...v.items[0], id: `${index.toString(16).padStart(8, '0')}-38e4-41dd-92d4-c2d2e7327c90`, reasoning: '中'.repeat(4000) }))
  Object.assign(v.summary, { annotations: 1000, draft: 1000, missing_citation: 1000, missing_source_url: 1000, missing_either: 1000 })
  assert.equal(packetModule.validAnnotationPacket(v), false)
})

test('download is explicit JSON with a fixed safe filename and its Blob URL is revoked', async () => {
  const value = await packetModule.verifyAnnotationPacket(sign())
  const before = { document: globalThis.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL, timer: globalThis.setTimeout }
  const events = []; let cleanup, blob
  const anchor = { remove() { events.push('remove') }, click() { events.push('click'); assert.equal(this.href, 'blob:synthetic'); assert.match(this.download, /^annotation-review-[0-9a-f-]{36}-[0-9a-f]{12}\.json$/) } }
  try {
    globalThis.document = { createElement(tag) { assert.equal(tag, 'a'); return anchor }, body: { appendChild(node) { assert.equal(node, anchor); events.push('append') } } }
    URL.createObjectURL = input => { blob = input; events.push('create'); return 'blob:synthetic' }
    URL.revokeObjectURL = input => { assert.equal(input, 'blob:synthetic'); events.push('revoke') }
    globalThis.setTimeout = (callback, ms) => { assert.equal(ms, 1000); cleanup = callback; return 1 }
    packetModule.downloadAnnotationPacket(value)
    assert.deepEqual(events, ['create', 'append', 'click', 'remove'])
    assert.equal(blob.type, 'application/json;charset=utf-8')
    assert.deepEqual(JSON.parse(await blob.text()), value)
    cleanup(); assert.equal(events.at(-1), 'revoke')
  } finally { globalThis.document = before.document; URL.createObjectURL = before.create; URL.revokeObjectURL = before.revoke; globalThis.setTimeout = before.timer }
})

const url = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
const compile = code => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const httpUrl = url(compile(await readFile(new URL('../src/http.ts', import.meta.url), 'utf8')))
const contractUrl = url(compile(await readFile(new URL('../src/annotationPacket.ts', import.meta.url), 'utf8')))
let apiCode = compile(await readFile(new URL('../src/annotationPacketApi.ts', import.meta.url), 'utf8'))
apiCode = apiCode.replace("'./http'", JSON.stringify(httpUrl)).replace("'./annotationPacket'", JSON.stringify(contractUrl)).replace('import.meta.env.VITE_API_ROOT', 'undefined')
const { readAnnotationPacket } = await import(url(apiCode))
const transport = await import(httpUrl)
const originalFetch = globalThis.fetch
test.afterEach(() => { globalThis.fetch = originalFetch; transport.configureAuthTransport(null) })

test('one cancellable GET sends only the article UUID and verifies the actual response digest', async () => {
  const calls = []; const response = sign()
  globalThis.fetch = async (path, options) => { calls.push({ path, options }); return new Response(JSON.stringify(response)) }
  const result = await readAnnotationPacket(id, new AbortController().signal)
  assert.equal(result.document.id, id); assert.equal(calls.length, 1)
  assert.equal(calls[0].path, `/api/v1/admin/knowledge/documents/${id}/review-packet`)
  assert.equal(calls[0].options.body, undefined)
  assert.equal(calls[0].options.credentials, 'same-origin')
  assert.equal(calls[0].options.cache, 'no-store')
})

test('wrong ID or mismatched packet is rejected, without an automatic retry', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify(sign())) }
  await assert.rejects(readAnnotationPacket('../private', new AbortController().signal), /ANNOTATION_PACKET_INVALID_REQUEST/)
  assert.equal(calls, 0)
  await assert.rejects(readAnnotationPacket('baac4b56-38e4-41dd-92d4-c2d2e7327c90', new AbortController().signal), /INVALID_RESPONSE/)
  assert.equal(calls, 1)
})

test('auth identity change and explicit cancellation do not deliver a stale saved packet', async () => {
  globalThis.fetch = async () => { transport.configureAuthTransport(null); return new Response(JSON.stringify(sign())) }
  await assert.rejects(readAnnotationPacket(id, new AbortController().signal), /SESSION_CHANGED/)
  const controller = new AbortController(); controller.abort()
  let calls = 0; globalThis.fetch = async () => { calls++; throw new Error('should not fetch') }
  await assert.rejects(readAnnotationPacket(id, controller.signal), /abort|cancel/i)
  assert.equal(calls, 0)
})

test('actual streamed byte cap does not trust missing or false Content-Length and cancels oversized input', async () => {
  for (const length of [undefined, '1', String(packetModule.ANNOTATION_PACKET_MAX_BYTES + 1)]) {
    let cancelled = false
    globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(packetModule.ANNOTATION_PACKET_MAX_BYTES + 1)) }, cancel() { cancelled = true } }),
      { headers: length ? { 'Content-Length': length } : {} })
    await assert.rejects(readAnnotationPacket(id, new AbortController().signal), /ANNOTATION_PACKET_TOO_LARGE/)
    assert.equal(cancelled, true)
  }
})

test('413 never reads an error body and known bounded errors do not cause automatic retries', async () => {
  let calls = 0, cancelled = false
  globalThis.fetch = async () => { calls++; return new Response(new ReadableStream({ cancel() { cancelled = true } }), { status: 413 }) }
  await assert.rejects(readAnnotationPacket(id, new AbortController().signal), /ANNOTATION_PACKET_TOO_LARGE/)
  assert.equal(calls, 1); assert.equal(cancelled, true)
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({ detail: { code: 'ANNOTATION_PACKET_INVALID_DATA' } }), { status: 503 }) }
  await assert.rejects(readAnnotationPacket(id, new AbortController().signal), /ANNOTATION_PACKET_INVALID_DATA/)
  assert.equal(calls, 2)
})

test('explicit abort cancels a pending body stream instead of waiting indefinitely', async () => {
  const controller = new AbortController(); let cancel = false, started
  const ready = new Promise(resolve => { started = resolve })
  globalThis.fetch = async () => new Response(new ReadableStream({ start() { started() }, cancel() { cancel = true } }))
  const pending = readAnnotationPacket(id, controller.signal)
  await ready; await new Promise(resolve => setImmediate(resolve)); controller.abort()
  await assert.rejects(pending, /abort/i); assert.equal(cancel, true)
})

test('identity changes during an error-body read cannot deliver an old-account error', async () => {
  globalThis.fetch = async () => new Response(new ReadableStream({
    async pull(controller) {
      await new Promise(resolve => setImmediate(resolve)); transport.configureAuthTransport(null)
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ detail: { code: 'ANNOTATION_PACKET_INVALID_DATA' } }))); controller.close()
    },
  }), { status: 503 })
  await assert.rejects(readAnnotationPacket(id, new AbortController().signal), /SESSION_CHANGED/)
})

test('deadline covers both connection and stalled body; only the test clock threshold is shortened', async () => {
  const { readAnnotationPacket: shortDeadline } = await import(url(apiCode.replace('20_000', '15')))
  globalThis.fetch = async (_path, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }))
  await assert.rejects(shortDeadline(id, new AbortController().signal), /REQUEST_TIMEOUT/)
  let cancelled = false
  globalThis.fetch = async () => new Response(new ReadableStream({ cancel() { cancelled = true } }))
  await assert.rejects(shortDeadline(id, new AbortController().signal), /REQUEST_TIMEOUT/)
  assert.equal(cancelled, true)
})
