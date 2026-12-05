import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { importSource } from './import-source.mjs'

const q = await importSource('annotationQuality.ts')
const row = { id: 'baac4b56-38e4-41dd-92d4-c2d2e7327c90', source: '合成原文', annotations: 2, draft: 1, approved: 1, missing_citation: 1, missing_source_url: 2 }
const result = () => ({ version: 'annotation-quality-v1', totals: { documents: 1, annotations: 2, draft: 1, approved: 1, missing_citation: 1, missing_source_url: 2 }, documents: [{ ...row }] })

test('current annotation counts have an exact bounded contract and overlapping deficits', () => {
  assert.equal(q.validAnnotationQuality(result()), true)
  assert.equal(q.validAnnotationQuality({ version: 'annotation-quality-v1', totals: { documents: 0, annotations: 0, draft: 0, approved: 0, missing_citation: 0, missing_source_url: 0 }, documents: [] }), true)
})
test('invalid counters, inconsistent sums and undocumented certification fields fail closed', () => {
  for (const mutate of [
    value => { value.version = 'unknown' }, value => { value.totals.documents = true },
    value => { value.totals.annotations = -1 }, value => { value.documents[0].draft = 1.5 },
    value => { value.documents[0].approved = Number.MAX_SAFE_INTEGER + 1 },
    value => { value.documents[0].missing_citation = 3 }, value => { value.totals.missing_citation = 0 },
    value => { value.documents[0].id = 'not-a-uuid' }, value => { value.documents[0].source = ' ' },
    value => { value.documents[0].teacher_verified = true }, value => { value.user_id = 'private' },
    value => { value.totals.total_points = 5 }, value => { value.documents = Array(1001).fill(row) },
  ]) { const value = result(); mutate(value); assert.equal(q.validAnnotationQuality(value), false) }
})
test('repeated documents are rejected even when the aggregate has matching doubled counts', () => {
  const value = result(); value.documents.push({ ...row })
  for (const key of Object.keys(value.totals)) value.totals[key] *= 2
  assert.equal(q.validAnnotationQuality(value), false)
  value.documents[1].id = row.id.toUpperCase()
  assert.equal(q.validAnnotationQuality(value), false)
})

const dataModule = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const compile = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const httpUrl = dataModule(compile(await readFile(new URL('../src/http.ts', import.meta.url), 'utf8')))
const contractUrl = dataModule(compile(await readFile(new URL('../src/annotationQuality.ts', import.meta.url), 'utf8')))
const apiSource = await readFile(new URL('../src/annotationQualityApi.ts', import.meta.url), 'utf8')
const apiUrl = dataModule(compile(apiSource).replace("'./http'", JSON.stringify(httpUrl)).replace("'./annotationQuality'", JSON.stringify(contractUrl)).replace('import.meta.env.VITE_API_ROOT', 'undefined'))
const { readAnnotationQuality } = await import(apiUrl)
const originalFetch = globalThis.fetch
test.afterEach(() => { globalThis.fetch = originalFetch })

test('quality transport sends only one cancellable same-origin GET', async () => {
  let calls = 0
  const controller = new AbortController()
  globalThis.fetch = async (url, init) => {
    calls++; assert.equal(url, '/api/v1/admin/knowledge/quality')
    assert.equal(init.method ?? 'GET', 'GET'); assert.equal(init.credentials, 'same-origin'); assert.ok(init.signal)
    assert.equal(init.body, undefined)
    return new Response(JSON.stringify(result()), { status: 200 })
  }
  assert.deepEqual(await readAnnotationQuality(controller.signal), result()); assert.equal(calls, 1)
})
test('bad successful response is explicit rather than rendering fake zero readiness', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({}), { status: 200 })
  await assert.rejects(readAnnotationQuality(new AbortController().signal), /INVALID_RESPONSE/)
})
test('server failure is not retried and an already-cancelled read does not fetch', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls++; return new Response('{"error":{"code":"SYNTHETIC_FAILURE"}}', { status: 503 }) }
  await assert.rejects(readAnnotationQuality(new AbortController().signal)); assert.equal(calls, 1)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(readAnnotationQuality(controller.signal)); assert.equal(calls, 1)
})
