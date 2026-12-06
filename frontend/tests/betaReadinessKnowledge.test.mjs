import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { createHash } from 'node:crypto'
import { restoreBeforeBetaReadinessTypes } from './helpers/betaReadinessBaseline.mjs'

const source = await readFile(new URL('../src/components/WordKnowledge.tsx', import.meta.url), 'utf8')
const url = s => `data:text/javascript;base64,${Buffer.from(s).toString('base64')}`
const hooks = url(['useEffect', 'useRef', 'useState'].map(name => `export const ${name} = (...args) => globalThis.__wordAuditHooks.${name}(...args);`).join('\n'))
const api = url('export const knowledgeApi = {lookup:(...args)=>globalThis.__wordAuditRead(...args)};')
const http = url('export const errorMessage = () => "合成读取失败";')
let code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
for (const [from, to] of [['react', hooks], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')], ['../api', api], ['../http', http]]) code = code.replaceAll(`'${from}'`, JSON.stringify(to)).replaceAll(`"${from}"`, JSON.stringify(to))
const { WordKnowledge } = await import(url(code))
const pause = () => new Promise(resolve => setImmediate(resolve))
const children = node => [node?.props?.children].flat(Infinity)
function all(node) { return !node || typeof node !== 'object' ? [] : [node, ...children(node).flatMap(all)] }
function text(node) { return node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : children(node).map(text).join('') }
const selection = { token: '假', paragraph_index: 0, start: 0, end: 1, sentence: '假于物', paragraph: '假于物', scope: 'WORD' }
function fixture() {
  return { document: { annotated_positions: 3, indexed_positions: 3, total_annotations: 2 }, status: 'ANNOTATED',
    annotations: [{ id: 'one', token: '假', start: 0, end: 1, meaning: '借助', part_of_speech: '动词', variability: 'CONTEXTUAL', reasoning: '合成语境依据', status: 'DRAFT', version: 0, citation: '', source_url: 'https://example.org/primary' }],
    related: { total: 1, items: [{ source: '合成篇', token: '假', sentence: '以书假余。', meaning: '借出', paragraph_index: 0, start: 2, end: 3, relation: 'SAME_SENSE', status: 'DRAFT', version: 0, citation: '', source_url: '' }] } }
}
function host(props = { sessionId: 'synthetic-session', selection, stage: 'CORE' }) {
  const slots = [], effects = []; let cursor = 0, changed = true, disposed = false, tree
  const h = {
    useState(value) { const at = cursor++; if (!(at in slots)) slots[at] = typeof value === 'function' ? value() : value; return [slots[at], value => { if (disposed) return; const next = typeof value === 'function' ? value(slots[at]) : value; if (!Object.is(next, slots[at])) { slots[at] = next; changed = true } }] },
    useRef(value) { return slots[cursor++] ??= { current: value } },
    useEffect(effect, deps) { const at = cursor++, old = slots[at]; if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) { const next = { deps, cleanup: old?.cleanup }; slots[at] = next; effects.push(() => { next.cleanup?.(); next.cleanup = effect() }) } },
    flush() { let n = 0; do { assert.ok(++n < 15); changed = false; cursor = 0; globalThis.__wordAuditHooks = h; tree = WordKnowledge(props); while (effects.length) effects.shift()() } while (changed); return tree },
    async settle() { await pause(); return h.flush() },
    dispose() { disposed = true; for (const slot of slots) slot?.cleanup?.() },
    props,
  }
  return h
}

test('main and related meanings show draft/citation gaps and relation is only a candidate', async () => {
  globalThis.__wordAuditRead = async () => fixture()
  const ui = host()
  try {
    ui.flush(); const tree = await ui.settle(), value = text(tree)
    assert.equal((value.match(/草稿 · 释义还在核对/g) ?? []).length, 2)
    for (const label of ['释义出处尚未提供', '来源链接缺失或不可用', '意思可能相近 · 待人工核对', '仍需人工核对', '要查这个解释的来源，请看「注释依据」']) assert.ok(value.includes(label), label)
    assert.doesNotMatch(value, /同义项例证|教师已审核|权威释义/)
    assert.equal(all(tree).filter(node => node.type === 'a').length, 1)
    assert.equal(all(tree).some(node => ['input', 'textarea'].includes(node.type)), false)
  } finally { ui.dispose() }
})

test('signed status and filled citation never claim verified teacher identity or semantic truth', async () => {
  const data = fixture()
  data.annotations[0] = { ...data.annotations[0], status: 'APPROVED', reviewer: '合成署名', citation: '合成注本待核对', version: 2 }
  data.related.items[0] = { ...data.related.items[0], status: 'APPROVED', reviewer: '另一合成署名', citation: '另一注本待核对', version: 3 }
  globalThis.__wordAuditRead = async () => data
  const ui = host()
  try {
    ui.flush(); const value = text(await ui.settle())
    assert.equal((value.match(/本地署名记录（身份未认证）/g) ?? []).length, 2)
    assert.ok(value.includes('合成署名 · v2') && value.includes('另一合成署名 · v3'))
    assert.ok(value.includes('登记的注释依据（待核对）：合成注本待核对'))
    assert.doesNotMatch(value, /教师已审核|教师认证通过|学术已认证/)
  } finally { ui.dispose() }
})

test('legacy absent status and unknown status remain unknown; Python Unicode blanks are missing', async () => {
  for (const status of [undefined, 'BROKEN']) {
    const data = fixture(); data.annotations[0].citation = '\u001c\u00a0\u3000'; data.related.items[0].citation = '\u001f\t'
    data.related.items[0].status = status; data.related.items[0].version = -1
    globalThis.__wordAuditRead = async () => data
    const ui = host()
    try {
      ui.flush(); const value = text(await ui.settle())
      assert.match(value, /这条释义是否核对过，暂时没有记录/)
      assert.equal((value.match(/释义出处尚未提供/g) ?? []).length, 2)
      assert.doesNotMatch(value, /v-1|本地署名记录（身份未认证）/)
    } finally { ui.dispose() }
  }
})

test('missing lookup, unavailable versions and pending gloss remain separate without guesses', async () => {
  for (const status of ['PENDING', 'UNAVAILABLE']) {
    globalThis.__wordAuditRead = async () => ({ status, document: null, annotations: [], related: { total: 0, items: [] } })
    const ui = host()
    try {
      ui.flush(); const value = text(await ui.settle())
      assert.ok(value.includes(status === 'PENDING' ? '释义尚未补齐' : '历史原文版本尚未建库'))
      assert.doesNotMatch(value, /借助|借出|草稿 · 释义还在核对/)
    } finally { ui.dispose() }
  }
})

test('unsafe or credential URLs are not clickable; failure remains a read failure not missing knowledge', async () => {
  const data = fixture(); data.annotations[0].source_url = 'javascript:alert(1)'; data.related.items[0].source_url = 'https://name:secret@example.org/path'
  globalThis.__wordAuditRead = async () => data
  const ui = host()
  try { ui.flush(); assert.equal(all(await ui.settle()).filter(node => node.type === 'a').length, 0) } finally { ui.dispose() }
  globalThis.__wordAuditRead = async () => { throw new Error('synthetic offline') }
  const failed = host()
  try {
    assert.match(text(failed.flush()), /正在查找本句注释/)
    const value = text(await failed.settle())
    assert.match(value, /字词资料暂时未能加载/)
    assert.doesNotMatch(value, /释义尚未补齐|借助|借出/)
  } finally { failed.dispose() }
})

test('changed selection ignores stale completion and retains no other word meaning', async () => {
  let resolve, signal
  globalThis.__wordAuditRead = (_session, _paragraph, _start, _end, _offset, s) => { signal = s; return new Promise(done => { resolve = done }) }
  const ui = host()
  try {
    ui.flush(); const old = resolve, oldSignal = signal
    ui.props.selection = { ...selection, token: '于', start: 1, end: 2 }
    ui.flush(); assert.equal(oldSignal.aborted, true)
    old(fixture()); const value = text(await ui.settle())
    assert.doesNotMatch(value, /借助|借出/)
  } finally { ui.dispose() }
})

test('exact type restoration preserves every historical fixture hash and rejects changed/duplicated additions', async () => {
  const types = await readFile(new URL('../src/types.ts', import.meta.url), 'utf8')
  const fixture = JSON.parse(await readFile(new URL('./fixtures/inkroomPages.baseline.json', import.meta.url), 'utf8'))
  const hash = value => createHash('sha256').update(value).digest('hex')
  assert.equal(hash(restoreBeforeBetaReadinessTypes(types)), fixture['types.ts'])
  for (const [before, after] of [["  status?: 'DRAFT' | 'APPROVED'\n", "  status?: string\n"], ['  citation?: string\n', '  citation?: number\n']]) {
    const start = types.indexOf('export type RelatedContext = {')
    const changed = types.slice(0, start) + types.slice(start).replace(before, after)
    assert.throws(() => restoreBeforeBetaReadinessTypes(changed), /exact type allowlist changed/)
  }
  const start = types.indexOf('export type RelatedContext = {'), end = types.indexOf('\n}\n', start) + 3
  assert.throws(() => restoreBeforeBetaReadinessTypes(types + types.slice(start, end)), /exact type allowlist changed/)
  assert.notEqual(hash(restoreBeforeBetaReadinessTypes(types + '\nexport type UnexpectedChange = string\n')), fixture['types.ts'])
  assert.notEqual(hash(restoreBeforeBetaReadinessTypes(types.replace('export type WordAnnotation = {', 'export type MutatedWordAnnotation = {'))), fixture['types.ts'])
})
