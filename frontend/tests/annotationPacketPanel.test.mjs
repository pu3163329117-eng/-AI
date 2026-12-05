import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = path => readFile(new URL(`../src/${path}`, import.meta.url), 'utf8')
const compile = value => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const moduleUrl = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const hooksUrl = moduleUrl(['useEffect', 'useId', 'useRef', 'useState'].map(name => `export const ${name} = (...args) => globalThis.__packetHooks.${name}(...args);`).join('\n'))
const packetContractUrl = moduleUrl(compile(await source('annotationPacket.ts')))
const packetUrl = moduleUrl(`export { packetFieldBlank } from ${JSON.stringify(packetContractUrl)}; export const downloadAnnotationPacket = (...args) => globalThis.__packetDownload(...args);`)
const apiUrl = moduleUrl('export const readAnnotationPacket = (...args) => globalThis.__packetRead(...args);')
const httpUrl = moduleUrl(compile(await source('http.ts')))
const { RequestError } = await import(httpUrl)
const panelSource = await source('components/AnnotationPacketPanel.tsx')
let js = compile(panelSource).replace(/import ['"]\.\/annotationPacket\.css['"];?/, '')
for (const [from, to] of [['react', hooksUrl], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')], ['../annotationPacket', packetUrl], ['../annotationPacketApi', apiUrl], ['../http', httpUrl]]) js = js.replaceAll(`'${from}'`, JSON.stringify(to)).replaceAll(`"${from}"`, JSON.stringify(to))
const { AnnotationPacketPanel } = await import(moduleUrl(js))
const selected = { id: 'doc-one', source: '合成审校材料' }
const fixture = (document = selected, count = 4) => ({ version: 'annotation-review-packet-v1', document: { ...document, author: '合成作者', era: '合成时代', extent: 'EXCERPT', text_version: '合成版本一', work_note: '仅为合成连续节选', source_url: 'https://example.org/text', paragraphs: ['假0假1假2假3'] }, summary: { annotations: count, draft: Math.max(0, count - 1), approved: count ? 1 : 0, missing_citation: Math.min(2, count), missing_source_url: count ? Math.min(1, count) + (count > 2 ? 1 : 0) : 0, missing_either: Math.min(3, count) }, items: Array.from({ length: count }, (_, index) => ({ id: `word-${index}`, document_id: document.id, paragraph_index: 0, start: index * 2, end: index * 2 + 2, token: `假${index}`, sentence: '假0假1假2假3', sense_key: 'borrow', meaning: `合成释义${index}`, part_of_speech: '动词', variability: index === 0 ? 'STABLE' : 'CONTEXTUAL', reasoning: '合成施受关系', status: index === 0 ? 'APPROVED' : 'DRAFT', version: 1, citation: index < 2 ? '' : '合成注本第 1 页', source_url: index === 0 || index === 2 ? '' : 'https://example.org/annotation' })), snapshot_sha256: 'a'.repeat(64) })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const pause = () => new Promise(resolve => setImmediate(resolve))
function all(node) { if (!node || typeof node !== 'object') return []; return [node, ...(Array.isArray(node.props?.children) ? node.props.children.flat(Infinity) : [node.props?.children]).flatMap(all)] }
function text(node) { if (node == null || typeof node === 'boolean') return ''; if (typeof node !== 'object') return String(node); return (Array.isArray(node.props?.children) ? node.props.children.flat(Infinity) : [node.props?.children]).map(text).join('') }
const button = (tree, name) => { const value = all(tree).find(node => node.type === 'button' && text(node) === name); assert.ok(value, name); return value }
function host(props) {
  const slots = [], effects = []
  let cursor = 0, changed = true, tree, disposed = false, lateWrites = 0
  const hooks = {
    useState(initial) { const at = cursor++; if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial; return [slots[at], value => { if (disposed) { lateWrites++; return }; const next = typeof value === 'function' ? value(slots[at]) : value; if (!Object.is(next, slots[at])) { slots[at] = next; changed = true } }] },
    useRef(initial) { return slots[cursor++] ??= { current: initial } },
    useId() { const at = cursor++; return slots[at] ??= `packet-${at}` },
    useEffect(effect, deps) { const at = cursor++, old = slots[at]; if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) { const next = { deps, cleanup: old?.cleanup }; slots[at] = next; effects.push(() => { next.cleanup?.(); next.cleanup = effect() }) } },
    flush() { let count = 0; do { assert.ok(++count < 20, 'hooks settle'); changed = false; cursor = 0; globalThis.__packetHooks = hooks; tree = AnnotationPacketPanel(props); while (effects.length) effects.shift()() } while (changed); return tree },
    async settle() { await pause(); return hooks.flush() },
    dispose() { disposed = true; for (const slot of slots) slot?.cleanup?.() },
    get lateWrites() { return lateWrites },
  }
  return hooks
}
const propsFor = () => ({ document: { ...selected }, disabled: false, refreshKey: 0 })
const readButton = tree => all(tree).find(node => node.type === 'button' && /^(重新)?读取单篇审校资料$/.test(text(node)))
const downloadName = '下载已读取的审校资料 JSON'

test('packet is idle until an explicit read, previews at most three and never automatically downloads', async () => {
  const calls = [], downloads = [], packet = fixture()
  globalThis.__packetRead = async (...args) => { calls.push(args); return packet }; globalThis.__packetDownload = value => downloads.push(value)
  const ui = host(propsFor())
  try {
    let tree = ui.flush(); await ui.settle(); assert.equal(calls.length, 0); assert.equal(downloads.length, 0)
    readButton(tree).props.onClick(); tree = ui.flush(); assert.match(text(tree), /正在读取/); tree = await ui.settle()
    assert.equal(calls.length, 1); assert.equal(calls[0][0], selected.id); assert.ok(calls[0][1] instanceof AbortSignal)
    assert.equal(downloads.length, 0); assert.equal(all(tree).filter(node => node.type === 'article').length, 3); assert.doesNotMatch(text(tree), /合成释义3/)
    for (const label of ['任一缺口（去重）', '不证明语义正确或教师身份', '本材料不是整篇全文', '草稿 · 待人工核对', '已署名审核（身份未认证）', '不自动填入编辑器']) assert.ok(text(tree).includes(label), label)
    assert.equal(all(tree).some(node => node.type === 'a'), false)
    button(tree, downloadName).props.onClick(); tree = ui.flush(); assert.deepEqual(downloads, [packet]); assert.match(text(tree), /已发起本机 JSON 下载/); assert.equal(calls.length, 1)
  } finally { ui.dispose() }
})

test('cancel is immediate, permits an explicit fresh read and ignores an out-of-order canceled success', async () => {
  const pending = deferred(), calls = []; let downloads = 0
  globalThis.__packetRead = (id, signal) => { calls.push({ id, signal }); return calls.length === 1 ? pending.promise : Promise.resolve(fixture({ ...selected, source: '新读取快照' })) }; globalThis.__packetDownload = () => downloads++
  const ui = host(propsFor())
  try {
    let tree = ui.flush(); readButton(tree).props.onClick(); readButton(tree).props.onClick(); tree = ui.flush(); assert.equal(calls.length, 1)
    button(tree, '取消资料包读取').props.onClick(); tree = ui.flush(); assert.equal(calls[0].signal.aborted, true); assert.match(text(tree), /读取已取消/)
    readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle(); assert.equal(calls.length, 2); assert.match(text(tree), /新读取快照/)
    pending.resolve(fixture({ ...selected, source: '迟到旧快照' })); tree = await ui.settle(); assert.doesNotMatch(text(tree), /迟到旧快照/); assert.equal(downloads, 0)
  } finally { ui.dispose() }
})

test('changing document or refresh key invalidates data without issuing another GET or permitting a stale download', async () => {
  for (const change of ['document', 'refresh']) {
    let reads = 0, downloads = 0; globalThis.__packetRead = async () => { reads++; return fixture() }; globalThis.__packetDownload = () => downloads++
    const props = propsFor(), ui = host(props)
    try {
      let tree = ui.flush(); readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle(); const staleDownload = button(tree, downloadName)
      if (change === 'document') props.document = { id: 'doc-two', source: '另一合成材料' }; else props.refreshKey++
      tree = ui.flush(); assert.equal(all(tree).some(node => node.type === 'button' && text(node) === downloadName), false); assert.equal(reads, 1)
      staleDownload.props.onClick(); tree = await ui.settle(); assert.equal(downloads, 0); assert.doesNotMatch(text(tree), /合成释义/)
    } finally { ui.dispose() }
  }
})

test('dirty, busy and uncertain parent guards prevent reads and downloads and revoke pending snapshots', async () => {
  for (const risk of ['dirty', 'busy', 'uncertain']) {
    const pending = deferred(), calls = []; let downloads = 0
    globalThis.__packetRead = (id, signal) => { calls.push({ id, signal }); return pending.promise }; globalThis.__packetDownload = () => downloads++
    const props = { ...propsFor(), disabled: true }, ui = host(props)
    try {
      let tree = ui.flush(); assert.equal(readButton(tree).props.disabled, true); readButton(tree).props.onClick(); await ui.settle(); assert.equal(calls.length, 0, risk)
      props.disabled = false; tree = ui.flush(); readButton(tree).props.onClick(); tree = ui.flush(); props.disabled = true; tree = ui.flush()
      assert.equal(calls[0].signal.aborted, true); pending.resolve(fixture()); tree = await ui.settle(); assert.doesNotMatch(text(tree), /合成释义/)
      props.disabled = false; tree = ui.flush(); await ui.settle(); assert.equal(calls.length, 1); assert.equal(downloads, 0)
    } finally { ui.dispose() }
  }
  let downloads = 0; globalThis.__packetRead = async () => fixture(); globalThis.__packetDownload = () => downloads++
  const props = propsFor(), ui = host(props)
  try { let tree = ui.flush(); readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle(); const old = button(tree, downloadName); props.disabled = true; ui.flush(); old.props.onClick(); assert.equal(downloads, 0) } finally { ui.dispose() }
})

test('pending reads lose identity on document/refresh changes and late resolutions cannot populate a replacement', async () => {
  for (const change of ['document', 'refresh']) {
    for (const outcome of ['resolve', 'reject']) {
      const pending = deferred(); let calls = 0, signal
      globalThis.__packetRead = (_id, value) => { calls++; signal = value; return pending.promise }
      const props = propsFor(), ui = host(props)
      try {
        let tree = ui.flush(); const staleRead = readButton(tree); staleRead.props.onClick(); ui.flush()
        if (change === 'document') props.document = { id: 'doc-two', source: '另一合成材料' }; else props.refreshKey++
        tree = ui.flush(); assert.equal(signal.aborted, true); staleRead.props.onClick(); assert.equal(calls, 1)
        if (outcome === 'resolve') pending.resolve(fixture()); else pending.reject(new Error('NETWORK_ERROR'))
        tree = await ui.settle(); assert.doesNotMatch(text(tree), /合成释义|资料包暂不可用|正在读取/); assert.equal(calls, 1)
      } finally { ui.dispose() }
    }
  }
})

test('a prior download handler cannot export the replaced snapshot; an empty packet remains explicit', async () => {
  let calls = 0; const downloads = []
  globalThis.__packetRead = async () => { calls++; return calls === 1 ? fixture() : fixture(selected, 0) }; globalThis.__packetDownload = value => downloads.push(value)
  const ui = host(propsFor())
  try {
    let tree = ui.flush(); readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle(); const oldDownload = button(tree, downloadName)
    readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle(); oldDownload.props.onClick(); assert.equal(downloads.length, 0)
    assert.match(text(tree), /当前没有已保存注释，不表示审校已完成/); assert.equal(all(tree).filter(node => node.type === 'article').length, 0)
    button(tree, downloadName).props.onClick(); ui.flush(); assert.equal(downloads.length, 1); assert.equal(downloads[0].items.length, 0)
  } finally { ui.dispose() }
})

test('unmount ignores late success and failure with an aborted owned request', async () => {
  for (const outcome of ['resolve', 'reject']) {
    const pending = deferred(); let signal
    globalThis.__packetRead = (_id, value) => { signal = value; return pending.promise }
    const ui = host(propsFor()); let tree = ui.flush(); readButton(tree).props.onClick(); ui.flush(); ui.dispose(); assert.equal(signal.aborted, true)
    if (outcome === 'resolve') pending.resolve(fixture()); else pending.reject(new Error('NETWORK_ERROR'))
    await pause(); assert.equal(ui.lateWrites, 0)
  }
})

test('preview missing-field labels use the same Python whitespace rule as packet counts without trimming nonempty text', async () => {
  const packet = fixture()
  packet.items[0].citation = '\u0085'; packet.items[0].source_url = '\u001c\u001d\u001e\u001f'
  packet.items[1].citation = '  合成注本原貌  '; packet.items[1].source_url = '  https://example.org/preserved  '
  globalThis.__packetRead = async () => packet
  const ui = host(propsFor())
  try {
    let tree = ui.flush(); readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle()
    const articles = all(tree).filter(node => node.type === 'article')
    assert.match(text(articles[0]), /注释出处：尚未登记/); assert.match(text(articles[0]), /来源链接：尚未登记/)
    assert.ok(text(articles[1]).includes('注释出处：  合成注本原貌  ')); assert.ok(text(articles[1]).includes('来源链接：  https://example.org/preserved  '))
  } finally { ui.dispose() }
})

test('read failure, size limit and wrong document do not display or download a packet; retry is explicit', async () => {
  for (const reason of [new RequestError('NETWORK_ERROR'), ...['TOO_LARGE', 'UNAVAILABLE', 'INVALID_DATA', 'INVALID_REQUEST'].map(code => new Error(`ANNOTATION_PACKET_${code}`)), 'wrong-id']) {
    let reads = 0, downloads = 0
    globalThis.__packetRead = async () => { reads++; if (reason === 'wrong-id') return fixture({ ...selected, id: 'wrong' }); throw reason }; globalThis.__packetDownload = () => downloads++
    const ui = host(propsFor())
    try {
      let tree = ui.flush(); readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle(); assert.match(text(tree), /资料包暂不可用/); assert.doesNotMatch(text(tree), /合成释义/); assert.equal(all(tree).some(node => node.type === 'button' && text(node) === downloadName), false)
      await ui.settle(); assert.equal(reads, 1); assert.equal(downloads, 0)
      globalThis.__packetRead = async () => { reads++; return fixture() }; readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle(); assert.equal(reads, 2); assert.equal(downloads, 0); assert.match(text(tree), /合成释义/)
    } finally { ui.dispose() }
  }
})

test('no document is a useful empty state, and downloads fail honestly without claiming a file was saved', async () => {
  let reads = 0; globalThis.__packetRead = async () => { reads++; return fixture() }; globalThis.__packetDownload = () => { throw new Error('INVALID_RESPONSE') }
  const props = { ...propsFor(), document: null }, ui = host(props)
  try {
    let tree = ui.flush(); assert.match(text(tree), /尚未选择原文/); assert.equal(readButton(tree).props.disabled, true); readButton(tree).props.onClick(); await ui.settle(); assert.equal(reads, 0)
    props.document = selected; tree = ui.flush(); readButton(tree).props.onClick(); ui.flush(); tree = await ui.settle(); button(tree, downloadName).props.onClick(); tree = ui.flush(); assert.match(text(tree), /资料包暂不可用/); assert.doesNotMatch(text(tree), /已发起本机 JSON 下载/)
  } finally { ui.dispose() }
})

test('panel has no mutation, HTML injection or persistence and uses scoped accessible responsive controls', async () => {
  assert.doesNotMatch(panelSource, /annotationApi\.|\.edit\(|\.review\(|localStorage|sessionStorage|window\.(confirm|alert)|dangerouslySetInnerHTML|fetch\(/)
  const css = await source('components/annotationPacket.css')
  assert.match(css, /\.annotation-packet/); assert.match(css, /min-height:\s*44px/); assert.match(css, /font-size:\s*16px/); assert.match(css, /prefers-reduced-motion/); assert.match(css, /overflow-wrap:\s*anywhere/)
  const workbench = await source('components/KnowledgeWorkbench.tsx')
  assert.match(workbench, /<AnnotationPacketPanel[^\n]*disabled=\{busy \|\| uncertain \|\| dirty\}[^\n]*refreshKey=\{refresh\}/)
})
