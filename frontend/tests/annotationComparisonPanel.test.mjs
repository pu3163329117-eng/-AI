import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = path => readFile(new URL(`../src/${path}`, import.meta.url), 'utf8')
const compile = value => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const moduleUrl = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const httpUrl = moduleUrl(compile(await source('http.ts')))
const { RequestError } = await import(httpUrl)
const comparisonUrl = moduleUrl(compile(await source('annotationComparison.ts')))
const hooksUrl = moduleUrl(['useEffect', 'useId', 'useRef', 'useState'].map(name => `export const ${name} = (...args) => globalThis.__comparisonHooks.${name}(...args);`).join('\n'))
const apiUrl = moduleUrl('export const readAnnotationComparisons = (...args) => globalThis.__comparisonRead(...args);')
const panelSource = await source('components/AnnotationComparisonPanel.tsx')
let js = compile(panelSource).replace(/import ['"]\.\/annotationComparison\.css['"];?/, '')
for (const [from, to] of [['react', hooksUrl], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')], ['../annotationComparisonApi', apiUrl], ['../annotationComparison', comparisonUrl], ['../http', httpUrl]]) js = js.replaceAll(`'${from}'`, JSON.stringify(to)).replaceAll(`"${from}"`, JSON.stringify(to))
const { AnnotationComparisonPanel } = await import(moduleUrl(js))
const anchor = { id: 'baac4b56-38e4-41dd-92d4-c2d2e7327c90', document_id: 'dbae4848-993d-40df-8f1e-c6e309497dd4', version: 2, token: '假', sense_key: 'borrow' }
const syntheticId = label => `00000000-0000-4000-8000-${Array.from(label).reduce((sum, character) => (sum * 31 + character.codePointAt(0)) >>> 0, 0).toString(16).padStart(12, '0')}`
const item = (label, overrides = {}) => ({ id: syntheticId(label), document_id: anchor.document_id, source: '合成材料', paragraph_index: 0, start: 1, end: 2, token: '假', sentence: '善假于物也。', sense_key: 'borrow', meaning: '借助', part_of_speech: '动词', variability: 'CONTEXTUAL', reasoning: '合成语境推断依据', status: 'DRAFT', version: 0, citation: '合成注本第 1 页', source_url: 'https://example.org/annotation', match: 'SAME_KEY', ...overrides })
const fixture = (selected = anchor, offset = 0, overrides = {}) => ({ version: 'annotation-comparison-v1', anchor: { ...selected }, offset, limit: 5, total: 6, items: Array.from({ length: Math.min(5, Math.max(0, 6 - offset)) }, (_, index) => item(`candidate-${offset + index}`, { source: `合成材料页${offset}` })), ...overrides })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const pause = () => new Promise(resolve => setImmediate(resolve))
function expand(node) { return node && typeof node === 'object' && typeof node.type === 'function' ? node.type(node.props) : node }
function all(node) { node = expand(node); if (!node || typeof node !== 'object') return []; return [node, ...(Array.isArray(node.props?.children) ? node.props.children.flat(Infinity) : [node.props?.children]).flatMap(all)] }
function text(node) { node = expand(node); if (node == null || typeof node === 'boolean') return ''; if (typeof node !== 'object') return String(node); return (Array.isArray(node.props?.children) ? node.props.children.flat(Infinity) : [node.props?.children]).map(text).join('') }
const button = (tree, name) => { const value = all(tree).find(node => node.type === 'button' && text(node) === name); assert.ok(value, name); return value }
function host(props) {
  const slots = [], effects = []
  let cursor = 0, changed = true, tree, disposed = false, lateWrites = 0
  const hooks = {
    useState(initial) { const at = cursor++; if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial; return [slots[at], value => { if (disposed) { lateWrites++; return }; const next = typeof value === 'function' ? value(slots[at]) : value; if (!Object.is(next, slots[at])) { slots[at] = next; changed = true } }] },
    useRef(initial) { return slots[cursor++] ??= { current: initial } },
    useId() { const at = cursor++; return slots[at] ??= `comparison-${at}` },
    useEffect(effect, deps) { const at = cursor++, old = slots[at]; if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) { const next = { deps, cleanup: old?.cleanup }; slots[at] = next; effects.push(() => { next.cleanup?.(); next.cleanup = effect() }) } },
    flush() { let count = 0; do { assert.ok(++count < 20, 'hooks settle'); changed = false; cursor = 0; globalThis.__comparisonHooks = hooks; tree = AnnotationComparisonPanel(props); while (effects.length) effects.shift()() } while (changed); return tree },
    async settle() { await pause(); return hooks.flush() },
    dispose() { disposed = true; for (const slot of slots) slot?.cleanup?.() },
    get lateWrites() { return lateWrites },
  }
  return hooks
}

test('comparison is initially folded with zero requests; explicit expand shows readonly categories and evidence', async () => {
  const calls = [], props = { anchor: { ...anchor } }
  globalThis.__comparisonRead = async (...args) => { calls.push(args); return fixture(anchor, 0, { total: 2, items: [item('one'), item('two', { match: 'SAME_TOKEN', sense_key: 'pretend', status: 'APPROVED', citation: '', source_url: '' })] }) }
  const ui = host(props)
  try {
    let tree = ui.flush(); await ui.settle(); assert.equal(calls.length, 0); assert.equal(button(tree, '展开注释对照').props['aria-expanded'], false)
    button(tree, '展开注释对照').props.onClick(); tree = ui.flush(); assert.match(text(tree), /正在读取/); tree = await ui.settle()
    assert.equal(calls.length, 1); assert.deepEqual(calls[0][0], anchor); assert.equal(calls[0][1], 0); assert.ok(calls[0][2] instanceof AbortSignal)
    for (const label of ['同义项键候选（待人工对照）', '同字词其他用法', '合成语境推断依据', '草稿 · 待人工核对', '已署名审核（身份未认证）', '尚未登记注释出处', '尚未登记来源链接', '原典链接不能替代释义出处']) assert.match(text(tree), new RegExp(label.replace(/[（）]/g, '\\$&')))
    assert.equal(all(tree).some(node => ['input','textarea','select'].includes(node.type)), false)
    const link = all(tree).find(node => node.type === 'a'); assert.equal(link.props.href, 'https://example.org/annotation'); assert.equal(link.props.target, '_blank'); assert.equal(link.props.rel, 'noreferrer')
  } finally { ui.dispose() }
})

test('page transitions hide old items, fail explicitly and retry only after a click', async () => {
  const pageTwo = deferred(), calls = []
  globalThis.__comparisonRead = (selected, offset, signal) => { calls.push({ selected, offset, signal }); return offset === 0 ? Promise.resolve(fixture()) : pageTwo.promise }
  const ui = host({ anchor: { ...anchor } })
  try {
    let tree = ui.flush(); button(tree, '展开注释对照').props.onClick(); ui.flush(); tree = await ui.settle()
    assert.match(text(tree), /合成材料页0/); button(tree, '下一页对照').props.onClick(); tree = ui.flush()
    assert.doesNotMatch(text(tree), /合成材料页0/); assert.match(text(tree), /正在读取/); assert.equal(calls.at(-1).offset, 5)
    pageTwo.reject(new RequestError('NETWORK_ERROR')); tree = await ui.settle(); assert.match(text(tree), /对照暂不可用/); assert.doesNotMatch(text(tree), /合成材料页0/)
    await ui.settle(); assert.equal(calls.length, 2)
    globalThis.__comparisonRead = async (selected, offset) => { calls.push({ selected, offset }); return fixture(selected, offset) }
    button(tree, '重新读取本页对照').props.onClick(); ui.flush(); tree = await ui.settle()
    assert.equal(calls.length, 3); assert.match(text(tree), /合成材料页5/); assert.equal(button(tree, '下一页对照').props.disabled, true)
    button(tree, '上一页对照').props.onClick(); ui.flush(); tree = await ui.settle(); assert.equal(calls.at(-1).offset, 0)
  } finally { ui.dispose() }
})

test('switching identity immediately folds and clears prior results without fetching, ignoring old late responses', async () => {
  const first = deferred(), calls = [], props = { anchor: { ...anchor } }
  globalThis.__comparisonRead = (selected, offset, signal) => { calls.push({ selected, offset, signal }); return calls.length === 1 ? first.promise : Promise.resolve(fixture(selected, 0, { total: 1, items: [item('fresh', { source: '新锚点候选' })] })) }
  const ui = host(props)
  try {
    let tree = ui.flush(); button(tree, '展开注释对照').props.onClick(); ui.flush()
    props.anchor = { ...anchor, id: 'cbac4b56-38e4-41dd-92d4-c2d2e7327c90', token: '于' }; tree = ui.flush()
    assert.equal(calls[0].signal.aborted, true); assert.equal(calls.length, 1); assert.equal(button(tree, '展开注释对照').props['aria-expanded'], false)
    button(tree, '展开注释对照').props.onClick(); ui.flush(); tree = await ui.settle(); assert.match(text(tree), /新锚点候选/)
    first.resolve(fixture(anchor, 0, { total: 1, items: [item('old', { source: '晚到旧候选' })] })); tree = await ui.settle(); assert.doesNotMatch(text(tree), /晚到旧候选/)
    props.anchor = { ...props.anchor, version: 3 }; tree = ui.flush(); assert.equal(button(tree, '展开注释对照').props['aria-expanded'], false); assert.doesNotMatch(text(tree), /新锚点候选/); assert.equal(calls.length, 2)
  } finally { ui.dispose() }
})

test('collapse aborts pending fetch and unmount ignores both late success and failure', async () => {
  for (const outcome of ['resolve', 'reject']) {
    const pending = deferred(); let signal
    globalThis.__comparisonRead = (_anchor, _offset, value) => { signal = value; return pending.promise }
    const ui = host({ anchor: { ...anchor } })
    let tree = ui.flush(); button(tree, '展开注释对照').props.onClick(); tree = ui.flush()
    button(tree, '收起注释对照').props.onClick(); tree = ui.flush(); assert.equal(signal.aborted, true); assert.equal(button(tree, '展开注释对照').props['aria-expanded'], false)
    ui.dispose(); if (outcome === 'resolve') pending.resolve(fixture()); else pending.reject(new RequestError('NETWORK_ERROR'))
    await pause(); assert.equal(ui.lateWrites, 0)
  }
})

test('external busy/uncertain state prohibits opening and all new reads without hiding copyable loaded items', async () => {
  let calls = 0; globalThis.__comparisonRead = async () => { calls++; return fixture() }
  const props = { anchor: { ...anchor }, disabled: true }, ui = host(props)
  try {
    let tree = ui.flush(); assert.equal(button(tree, '展开注释对照').props.disabled, true); button(tree, '展开注释对照').props.onClick(); await ui.settle(); assert.equal(calls, 0)
    props.disabled = false; tree = ui.flush(); button(tree, '展开注释对照').props.onClick(); ui.flush(); tree = await ui.settle(); assert.equal(calls, 1)
    props.disabled = true; tree = ui.flush()
    for (const label of ['重新读取本页对照', '上一页对照', '下一页对照']) { const node = button(tree, label); assert.equal(node.props.disabled, true); node.props.onClick() }
    tree = await ui.settle(); assert.equal(calls, 1); assert.match(text(tree), /合成材料页0/); assert.match(text(tree), /已显示内容仍可手动复制/)
  } finally { ui.dispose() }
})

test('409 freezes this anchor and directs explicit main-editor reload, never auto-fetching a replacement version', async () => {
  let calls = 0; globalThis.__comparisonRead = async () => { calls++; throw new RequestError('ANNOTATION_VERSION_CONFLICT', 409) }
  const props = { anchor: { ...anchor } }, ui = host(props)
  try {
    let tree = ui.flush(); button(tree, '展开注释对照').props.onClick(); ui.flush(); tree = await ui.settle()
    assert.match(text(tree), /请回主编辑器保留或复制草稿/); assert.equal(calls, 1)
    for (const label of ['重新读取本页对照', '上一页对照', '下一页对照']) { assert.equal(button(tree, label).props.disabled, true); button(tree, label).props.onClick() }
    await ui.settle(); assert.equal(calls, 1)
    button(tree, '收起注释对照').props.onClick(); tree = ui.flush(); assert.equal(button(tree, '展开注释对照').props.disabled, true)
    props.anchor = { ...anchor, version: 3 }; tree = ui.flush(); assert.equal(button(tree, '展开注释对照').props.disabled, false); assert.equal(calls, 1)
  } finally { ui.dispose() }
})

test('wrong-anchor successful response is never shown and malformed links are not clickable', async () => {
  globalThis.__comparisonRead = async () => fixture({ ...anchor, version: 99 })
  const ui = host({ anchor: { ...anchor } })
  try {
    let tree = ui.flush(); button(tree, '展开注释对照').props.onClick(); ui.flush(); tree = await ui.settle()
    assert.match(text(tree), /对照暂不可用/); assert.doesNotMatch(text(tree), /合成材料页0/)
    globalThis.__comparisonRead = async () => fixture(anchor, 0, { total: 2, items: [item('unsafe', { source_url: 'https://user:password@example.org/source' }), item('script', { source_url: 'javascript:alert(1)' })] })
    button(tree, '重新读取本页对照').props.onClick(); ui.flush(); tree = await ui.settle()
    assert.equal(all(tree).filter(node => node.type === 'a').length, 0); assert.match(text(tree), /来源链接不符合安全格式/)
  } finally { ui.dispose() }
})

test('out-of-range pages display honest empty-page guidance and explicitly recover to the first page', async () => {
  for (const remaining of [2, 0]) {
    const calls = [], props = { anchor: { ...anchor }, disabled: false }
    let shrunk = false
    globalThis.__comparisonRead = async (selected, offset) => {
      calls.push(offset)
      if (offset === 10) { shrunk = true; return fixture(selected, offset, { total: remaining, items: [] }) }
      const total = shrunk ? remaining : 12
      return fixture(selected, offset, { total, items: Array.from({ length: Math.min(5, Math.max(0, total - offset)) }, (_, index) => item(`live-${offset + index}`)) })
    }
    const ui = host(props)
    try {
      let tree = ui.flush(); button(tree, '展开注释对照').props.onClick(); ui.flush(); tree = await ui.settle()
      button(tree, '下一页对照').props.onClick(); ui.flush(); tree = await ui.settle()
      button(tree, '下一页对照').props.onClick(); ui.flush(); tree = await ui.settle()
      assert.deepEqual(calls, [0, 5, 10]); assert.match(text(tree), /本页暂无候选，候选列表可能已变化/)
      assert.doesNotMatch(text(tree), /第 11–10 条|这个词只有一种用法/)
      await ui.settle(); assert.equal(calls.length, 3)
      props.disabled = true; tree = ui.flush(); const recovery = button(tree, '返回第一页对照')
      assert.equal(recovery.props.disabled, true); recovery.props.onClick(); tree = await ui.settle(); assert.equal(calls.length, 3)
      props.disabled = false; tree = ui.flush(); button(tree, '返回第一页对照').props.onClick(); ui.flush(); tree = await ui.settle()
      assert.deepEqual(calls, [0, 5, 10, 0]); assert.doesNotMatch(text(tree), /本页暂无候选/)
      if (remaining === 0) assert.match(text(tree), /当前登记中没有其他候选，不表示这个词只有一种用法/)
      else assert.match(text(tree), /第 1–2 条/)
    } finally { ui.dispose() }
  }
})

test('previous page also recovers after total shrinks below the former previous offset', async () => {
  const calls = []
  globalThis.__comparisonRead = async (selected, offset) => { calls.push(offset); return fixture(selected, offset, { total: offset === 10 ? 1 : 12, items: offset === 10 ? [] : Array.from({ length: 5 }, (_, index) => item(`earlier-${offset + index}`)) }) }
  const ui = host({ anchor: { ...anchor } })
  try {
    let tree = ui.flush(); button(tree, '展开注释对照').props.onClick(); ui.flush(); tree = await ui.settle()
    button(tree, '下一页对照').props.onClick(); ui.flush(); tree = await ui.settle(); button(tree, '下一页对照').props.onClick(); ui.flush(); tree = await ui.settle()
    assert.match(text(tree), /本页暂无候选/); button(tree, '上一页对照').props.onClick(); ui.flush(); await ui.settle()
    assert.deepEqual(calls, [0, 5, 10, 0])
  } finally { ui.dispose() }
})

test('comparison contains no mutation or persistent draft channel and uses scoped responsive controls', async () => {
  assert.doesNotMatch(panelSource, /annotationApi\.|\.edit\(|\.review\(|localStorage|sessionStorage|window\.(confirm|alert)|dangerouslySetInnerHTML/)
  const css = await source('components/annotationComparison.css')
  assert.match(css, /min-height: 44px/); assert.match(css, /font-size: 16px/); assert.match(css, /overflow-wrap: anywhere/); assert.match(css, /prefers-reduced-motion/)
})
