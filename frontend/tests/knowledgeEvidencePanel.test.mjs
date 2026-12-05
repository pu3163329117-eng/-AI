import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = p => readFile(new URL(`../src/${p}`, import.meta.url), 'utf8')
const compile = s => ts.transpileModule(s, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const url = s => `data:text/javascript;base64,${Buffer.from(s).toString('base64')}`
const hooksUrl = url(['useEffect', 'useId', 'useRef', 'useState'].map(k => `export const ${k} = (...args) => globalThis.__evidenceHooks.${k}(...args);`).join('\n'))
const apiUrl = url('export const readKnowledgeEvidence = (...args) => globalThis.__evidenceRead(...args);')
const httpUrl = url(compile(await source('http.ts')))
let code = compile(await source('components/KnowledgeEvidencePanel.tsx')).replace(/import ['"]\.\/knowledgeEvidence\.css['"];?/, '')
for (const [from, to] of [['react', hooksUrl], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')], ['../knowledgeEvidenceApi', apiUrl], ['../http', httpUrl]]) code = code.replaceAll(`'${from}'`, JSON.stringify(to)).replaceAll(`"${from}"`, JSON.stringify(to))
const { KnowledgeEvidencePanel } = await import(url(code))
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const pause = () => new Promise(r => setImmediate(r))
function all(n) { return !n || typeof n !== 'object' ? [] : [n, ...(Array.isArray(n.props?.children) ? n.props.children.flat(Infinity) : [n.props?.children]).flatMap(all)] }
function text(n) { return n == null || typeof n === 'boolean' ? '' : typeof n !== 'object' ? String(n) : (Array.isArray(n.props?.children) ? n.props.children.flat(Infinity) : [n.props?.children]).map(text).join('') }
const button = (tree, name) => { const b = all(tree).find(n => n.type === 'button' && text(n) === name); assert.ok(b, name); return b }
const currentName = '读取当前篇原典证据候选', allName = '读取八词全部候选'
const propsFor = () => ({ document: { id: 'doc-one', source: '合成材料' }, disabled: false, refreshKey: 0 })
const fixture = () => ({ summary: { targets: 1, candidates: 1, available: 1, unavailable: 0, interpretation_sources: 0, applied: 0 }, items: [{ id: 'one', token: '假', source: '合成材料', availability: 'AVAILABLE', paragraph_index: 0, start: 1, end: 2, extent: 'EXCERPT', sentence: '善假于物', sense_key: 'jia.borrow', annotation_status: 'DRAFT', annotation_version: 0, source_title: '合成原典', source_locator: '定位', source_quote: '假輿馬者', source_url: 'https://zh.wikisource.org/wiki/荀子', source_checked_on: '2026-10-25', version_note: '仅测试', text_version: 'qa-1', related_ids: ['other'] }] })
function host(props) {
  const slots = [], effects = []; let cursor = 0, changed = true, tree, disposed = false, lateWrites = 0
  const hooks = {
    useState(v) { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === 'function' ? v() : v; return [slots[i], v => { if (disposed) { lateWrites++; return }; const next = typeof v === 'function' ? v(slots[i]) : v; if (!Object.is(next, slots[i])) { slots[i] = next; changed = true } }] },
    useRef(v) { return slots[cursor++] ??= { current: v } },
    useId() { const i = cursor++; return slots[i] ??= `evidence-${i}` },
    useEffect(fn, deps) { const i = cursor++, old = slots[i]; if (!old || deps.some((v, j) => !Object.is(v, old.deps[j]))) { const next = { deps, cleanup: old?.cleanup }; slots[i] = next; effects.push(() => { next.cleanup?.(); next.cleanup = fn() }) } },
    flush() { let count = 0; do { assert.ok(++count < 20); changed = false; cursor = 0; globalThis.__evidenceHooks = hooks; tree = KnowledgeEvidencePanel(props); while (effects.length) effects.shift()() } while (changed); return tree },
    async settle() { await pause(); return hooks.flush() },
    dispose() { disposed = true; for (const s of slots) s?.cleanup?.() },
    get lateWrites() { return lateWrites },
  }; return hooks
}
test('no automatic read/write; explicit current/all scopes and accurate boundaries', async () => {
  const calls = []; globalThis.__evidenceRead = async (...args) => { calls.push(args); return fixture() }
  const ui = host(propsFor())
  try {
    let tree = ui.flush(); await ui.settle(); assert.equal(calls.length, 0)
    button(tree, currentName).props.onClick(); ui.flush(); tree = await ui.settle(); assert.equal(calls[0][0], 'doc-one'); assert.ok(calls[0][1] instanceof AbortSignal)
    for (const label of ['释义出处仍未提供', '同字关联不代表同义', '不修改注释或完成审核', '释义出处 0', '写入 0', '草稿待核对', '连续节选']) assert.ok(text(tree).includes(label), label)
    const link = all(tree).find(n => n.type === 'a'); assert.equal(link.props.rel, 'noopener noreferrer'); assert.equal(link.props.referrerPolicy, 'no-referrer')
    button(tree, allName).props.onClick(); ui.flush(); await ui.settle(); assert.equal(calls[1][0], null)
    assert.equal(all(tree).some(n => ['input', 'textarea', 'select'].includes(n.type)), false)
  } finally { ui.dispose() }
})
test('cancel revokes late result, allows manual retry, no automatic replay', async () => {
  const pending = deferred(), calls = []; globalThis.__evidenceRead = (...args) => { calls.push(args); return calls.length === 1 ? pending.promise : Promise.resolve(fixture()) }
  const ui = host(propsFor())
  try {
    let tree = ui.flush(); button(tree, allName).props.onClick(); tree = ui.flush(); button(tree, '取消证据读取').props.onClick(); tree = ui.flush()
    assert.equal(calls[0][1].aborted, true); pending.resolve(fixture()); tree = await ui.settle(); assert.doesNotMatch(text(tree), /合成原典/); assert.equal(calls.length, 1)
    button(tree, currentName).props.onClick(); ui.flush(); tree = await ui.settle(); assert.match(text(tree), /合成原典/)
  } finally { ui.dispose() }
})
test('APPROVED head is only a saved status, never inferred reviewer attribution', async () => {
  const data = fixture(); data.items[0].annotation_status = 'APPROVED'
  globalThis.__evidenceRead = async () => data
  const ui = host(propsFor())
  try {
    const tree = ui.flush(); button(tree, allName).props.onClick(); ui.flush()
    const rendered = await ui.settle()
    assert.match(text(rendered), /APPROVED（已保存状态，非教师认证）/)
    assert.doesNotMatch(text(rendered), /已署名|已由教师审核|教师已认证/)
  } finally { ui.dispose() }
})
test('document/refresh/dirty changes invalidate results, pending success/error and stale callbacks', async () => {
  for (const kind of ['document', 'refresh', 'disabled']) for (const outcome of ['resolve', 'reject']) {
    const props = propsFor(), pending = deferred(), calls = []; globalThis.__evidenceRead = (...args) => { calls.push(args); return pending.promise }
    const ui = host(props)
    try {
      let tree = ui.flush(); const stale = button(tree, currentName); stale.props.onClick(); ui.flush()
      if (kind === 'document') props.document = { id: 'doc-two', source: '其他篇' }; else if (kind === 'refresh') props.refreshKey++; else props.disabled = true
      tree = ui.flush(); assert.equal(calls[0][1].aborted, true)
      if (outcome === 'resolve') pending.resolve(fixture()); else pending.reject(new Error('NETWORK_ERROR'))
      tree = await ui.settle(); assert.doesNotMatch(text(tree), /合成原典|无法连接学习服务/)
      stale.props.onClick(); await ui.settle(); assert.equal(calls.length, 1)
    } finally { ui.dispose() }
  }
})
test('busy guards both scopes, empty states and retry errors remain explicit', async () => {
  let calls = 0; globalThis.__evidenceRead = async () => { calls++; if (calls === 1) throw new Error('NETWORK_ERROR'); return { summary: { targets: 0, candidates: 0, available: 0, unavailable: 0, interpretation_sources: 0, applied: 0 }, items: [] } }
  const props = propsFor(); props.disabled = true; const ui = host(props)
  try {
    let tree = ui.flush(); for (const name of [currentName, allName]) { assert.equal(button(tree, name).props.disabled, true); button(tree, name).props.onClick() }; await ui.settle(); assert.equal(calls, 0)
    props.disabled = false; tree = ui.flush(); button(tree, currentName).props.onClick(); ui.flush(); tree = await ui.settle(); assert.match(text(tree), /无法连接学习服务/); assert.equal(calls, 1)
    button(tree, allName).props.onClick(); ui.flush(); tree = await ui.settle(); assert.match(text(tree), /没有列入本批八词候选/); assert.equal(calls, 2)
    props.refreshKey++; tree = ui.flush(); assert.doesNotMatch(text(tree), /没有列入本批八词候选/)
  } finally { ui.dispose() }
})
test('unmount cancels and ignores late success and error, including stored callbacks', async () => {
  for (const outcome of ['resolve', 'reject']) {
    const p = deferred(); let calls = 0, signal; globalThis.__evidenceRead = (_doc, s) => { calls++; signal = s; return p.promise }
    const ui = host(propsFor()), tree = ui.flush(), stale = button(tree, allName); stale.props.onClick(); ui.flush(); ui.dispose(); assert.equal(signal.aborted, true)
    if (outcome === 'resolve') p.resolve(fixture()); else p.reject(new Error('NETWORK_ERROR'))
    await pause(); stale.props.onClick(); await pause(); assert.equal(ui.lateWrites, 0); assert.equal(calls, 1)
  }
})
