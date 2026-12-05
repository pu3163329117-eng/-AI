import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { importSource } from './import-source.mjs'

const contract = await importSource('annotationComparison.ts')
const anchor = { id: 'baac4b56-38e4-41dd-92d4-c2d2e7327c90', document_id: '1585cb73-aa24-465e-a312-186ef1674b49', version: 3, token: '假', sense_key: 'borrow' }
const item = { ...anchor, id: '6ffca715-53d4-4980-8bcd-17da122aee41', source: '合成原文', paragraph_index: 0, start: 2, end: 3,
  sentence: '善假于物也。', meaning: '借助', part_of_speech: '动词', variability: 'CONTEXTUAL', reasoning: '只作合成接口验收，不代表真实教研核对。', status: 'DRAFT', citation: '', source_url: '', match: 'SAME_KEY' }
const result = () => ({ version: 'annotation-comparison-v1', anchor: { ...anchor }, offset: 0, limit: 5, total: 1, items: [{ ...item }] })

test('candidate contract accepts empty and out-of-range pages without inventing equivalence', () => {
  assert.equal(contract.validAnnotationComparison(result()), true)
  const empty = result(); empty.offset = 10; empty.items = []
  assert.equal(contract.validAnnotationComparison(empty), true)
  empty.offset = 0; empty.total = 0
  assert.equal(contract.validAnnotationComparison(empty), true)
  const other = result(); other.items[0].sense_key = ''; other.items[0].match = 'SAME_TOKEN'
  assert.equal(contract.validAnnotationComparison(other), true)
})
test('contract rejects extra certification, identity, broken pagination, bounds and false candidate matches', () => {
  for (const mutate of [
    v => { v.version = 'future' }, v => { v.user_id = 'private' }, v => { v.anchor.reviewer = 'invented' },
    v => { v.items[0].teacher_verified = true }, v => { v.items[0].version = -1 }, v => { v.total = Number.MAX_SAFE_INTEGER + 1 },
    v => { v.limit = 0 }, v => { v.limit = 11 }, v => { v.offset = 1.5 }, v => { v.total = 2 },
    v => { v.items[0].status = 'CERTIFIED' }, v => { v.items[0].variability = 'KNOWN' },
    v => { v.items[0].source_url = null }, v => { v.items[0].reasoning = 'x'.repeat(4001) },
    v => { v.items[0].end = 4 }, v => { v.items[0].document_id = 'bad' },
    v => { v.items[0].match = 'SAME_TOKEN' }, v => { v.items[0].sense_key = 'different' },
    v => { v.anchor.sense_key = ''; v.items[0].sense_key = '' },
    v => { v.items[0].id = anchor.id.toUpperCase() },
  ]) { const v = result(); mutate(v); assert.equal(contract.validAnnotationComparison(v), false) }
})
test('codepoint offsets and unique UUID identities are enforced', () => {
  const v = result(); v.items[0].token = '𠮷'; v.items[0].sense_key = anchor.sense_key
  assert.equal(contract.validAnnotationComparison(v), true)
  v.items.push({ ...v.items[0], id: v.items[0].id.toUpperCase() }); v.total = 2
  assert.equal(contract.validAnnotationComparison(v), false)
})
test('link allowlist refuses executable, relative, credentials and whitespace URLs', () => {
  for (const value of ['', '/source', '//example.org', 'javascript:alert(1)', 'data:text/html,x', 'file:///source', 'https://user:secret@example.org', 'https://example.org\n', ' https://example.org']) assert.equal(contract.safeComparisonUrl(value), null)
  assert.equal(contract.safeComparisonUrl('https://example.org/source'), 'https://example.org/source')
})

const url = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const compile = value => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const httpUrl = url(compile(await readFile(new URL('../src/http.ts', import.meta.url), 'utf8')))
const contractUrl = url(compile(await readFile(new URL('../src/annotationComparison.ts', import.meta.url), 'utf8')))
let js = compile(await readFile(new URL('../src/annotationComparisonApi.ts', import.meta.url), 'utf8'))
js = js.replace("'./http'", JSON.stringify(httpUrl)).replace("'./annotationComparison'", JSON.stringify(contractUrl)).replace('import.meta.env.VITE_API_ROOT', 'undefined')
const { readAnnotationComparisons } = await import(url(js))
const originalFetch = globalThis.fetch
test.afterEach(() => { globalThis.fetch = originalFetch })
test('transport binds one GET to frozen identity/version/page and transmits no text or actor', async () => {
  let calls = 0
  globalThis.fetch = async (path, init) => {
    calls++; const parsed = new URL(path, 'https://example.org')
    assert.equal(parsed.pathname, `/api/v1/admin/knowledge/annotations/${anchor.id}/comparisons`)
    assert.deepEqual([...parsed.searchParams], [['expected_version', '3'], ['offset', '0'], ['limit', '5']])
    assert.equal(init.method ?? 'GET', 'GET'); assert.equal(init.credentials, 'same-origin'); assert.ok(init.signal); assert.equal(init.body, undefined)
    return new Response(JSON.stringify(result()))
  }
  assert.deepEqual(await readAnnotationComparisons(anchor, 0, new AbortController().signal), result()); assert.equal(calls, 1)
})
test('valid-shaped responses for a wrong anchor, version, token, key or page fail closed', async () => {
  for (const mutate of [v => { v.anchor.id = item.id }, v => { v.anchor.document_id = item.id }, v => { v.anchor.version++ },
    v => { v.anchor.token = '借' }, v => { v.anchor.sense_key = 'other'; v.items[0].sense_key = 'other' },
    v => { v.offset = 5; v.items = [] }, v => { v.limit = 10 }]) {
    const v = result(); mutate(v)
    globalThis.fetch = async () => new Response(JSON.stringify(v))
    await assert.rejects(readAnnotationComparisons(anchor, 0, new AbortController().signal), /INVALID_RESPONSE/)
  }
})
test('invalid input and already cancelled reads do not fetch; conflict is never retried', async () => {
  let calls = 0
  globalThis.fetch = async () => { calls++; return new Response('{"error":{"code":"ANNOTATION_VERSION_CONFLICT"}}', { status: 409 }) }
  await assert.rejects(readAnnotationComparisons({ ...anchor, id: 'bad' }, 0, new AbortController().signal), /INVALID_COMPARISON_REQUEST/)
  await assert.rejects(readAnnotationComparisons(anchor, -1, new AbortController().signal), /INVALID_COMPARISON_REQUEST/)
  const c = new AbortController(); c.abort()
  await assert.rejects(readAnnotationComparisons(anchor, 0, c.signal)); assert.equal(calls, 0)
  await assert.rejects(readAnnotationComparisons(anchor, 0, new AbortController().signal), /ANNOTATION_VERSION_CONFLICT/)
  assert.equal(calls, 1)
})
