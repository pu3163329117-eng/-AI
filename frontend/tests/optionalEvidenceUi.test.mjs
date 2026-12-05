import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { importSource } from './import-source.mjs'

const require = createRequire(import.meta.url)
const basis = await importSource('evidenceBasis.ts')
const reader = await importSource('reader.ts')
const observations = await importSource('observations.ts')
const pause = () => new Promise(resolve => setImmediate(resolve))
const evidence = { paragraph_index: 0, start: 1, end: 3, token: '于物', paragraph: '假于物', sentence: '假于物', scope: 'WORD' }
const base = { stage: 'CORE', source: '合成篇', passage: '假于物', variable: '假', evidence: '于物', state_version: 1, transfer_ready: false, summary_ready: false, completed: false, context_selection: evidence }
const annotation = { sessionId: 'synthetic-session', stage: 'CORE', annotation_id: 'synthetic-annotation', annotation_version: 0, paragraph_index: 0, start: 0, end: 1, token: '假', meaning: '借助（整理草稿）', status: 'DRAFT' }
function all(n) { return !n || typeof n !== 'object' ? [] : [n, ...[n.props?.children].flat(Infinity).flatMap(all)] }
function text(n) { return n == null || typeof n === 'boolean' ? '' : typeof n !== 'object' ? String(n) : [n.props?.children].flat(Infinity).map(text).join('') }
const button = (tree, name) => { const node = all(tree).find(node => node.type === 'button' && text(node) === name); assert.ok(node, name); return node }
async function host(file, name, props, api = {}) {
  const source = await readFile(new URL(`../src/components/${file}`, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const slots = [], effects = [], commands = [], dirty = [], exports = {}
  let cursor = 0, changed = true, disposed = false, tree
  const hooks = {
    useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = typeof value === 'function' ? value() : value; return [slots[i], value => { if (disposed) return; const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; changed = true } }] },
    useRef(value) { return slots[cursor++] ??= { current: value } }, useMemo(fn) { return fn() },
    useEffect(fn, deps) { const i = cursor++, previous = slots[i]; if (!previous || deps.some((value, index) => !Object.is(value, previous.deps[index]))) { const record = { deps, cleanup: previous?.cleanup }; slots[i] = record; effects.push(() => { record.cleanup?.(); record.cleanup = fn() }) } },
  }
  const WordKnowledge = () => null
  new Function('require', 'exports', code)(path => {
    if (path === 'react') return hooks
    if (path === 'react/jsx-runtime') return require(path)
    if (path === '../evidenceBasis') return basis
    if (path === '../navigation') return { jumpTo() {} }
    if (path === '../reader') return reader
    if (path === '../observations') return observations
    if (path === './WordKnowledge') return { WordKnowledge }
    if (path === './KnowledgeCoverage') return { KnowledgeCoverage: () => null }
    if (path === '../api') return { knowledgeApi: { lookup: api.lookup ?? (async () => null) }, trainingApi: { reasoning: api.reasoning ?? (async () => ({ records: [] })) } }
    if (path === '../http') return { errorMessage: value => value.message ?? String(value) }
    if (path.endsWith('.css')) return {}
    throw Error(`UNEXPECTED_IMPORT_${path}`)
  }, exports)
  const context = { sessionId: 'synthetic-session', session: base, answer: '借助', busy: false, onCommand: (...args) => commands.push(args), onDirtyChange: value => dirty.push(value), ...props }
  const flush = patch => { Object.assign(context, patch); let count = 0; do { assert.ok(++count < 15); changed = false; cursor = 0; tree = exports[name](context); while (effects.length) effects.shift()() } while (changed); return tree }
  return { flush, async settle() { await pause(); return flush() }, context, commands, dirty, exports, WordKnowledge, dispose() { disposed = true; for (const slot of slots) slot?.cleanup?.() } }
}

test('empty and 1–4 character reasons are optional; only an explicit basis+answer enables save', async () => {
  for (const reason of ['', '借', '借助', '借助物', '借助外物']) {
    const ui = await host('ReasoningEditor.tsx', 'ReasoningEditor', {})
    let tree = ui.flush()
    assert.equal(button(tree, '保存依据与结论').props.disabled, true)
    button(tree, '将当前原文选段记为证据').props.onClick()
    tree = ui.flush()
    all(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: reason } })
    tree = ui.flush()
    assert.equal(button(tree, '保存依据与结论').props.disabled, false)
    button(tree, '保存依据与结论').props.onClick()
    assert.deepEqual(ui.commands, [['SAVE_REASONING', { basis_kind: 'CONTEXT', paragraph_index: 0, start: 1, end: 3, reason, conclusion: '借助' }]])
    ui.dispose()
  }
})

test('optional details starts closed, collapsing preserves text, max length and locked handlers remain enforced', async () => {
  const ui = await host('ReasoningEditor.tsx', 'ReasoningEditor', {})
  let tree = ui.flush()
  const details = all(tree).find(node => node.props?.className === 'optional-reason')
  assert.equal(details.props.open, undefined)
  assert.equal(details.props.onToggle, undefined, 'native disclosure cannot clear draft on collapse')
  assert.equal(all(tree).find(node => node.type === 'textarea').props.minLength, undefined)
  assert.equal(all(tree).find(node => node.type === 'textarea').props.maxLength, undefined, 'native UTF-16 maxlength must not truncate a codepoint-counted draft')
  button(tree, '将当前原文选段记为证据').props.onClick()
  all(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: '我自己补充的理由' } })
  tree = ui.flush(); assert.match(text(tree), /已填写 8 字/)
  tree = ui.flush(); assert.equal(all(tree).find(node => node.type === 'textarea').props.value, '我自己补充的理由')
  all(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: '𠮷'.repeat(2000) } })
  tree = ui.flush(); assert.equal(button(tree, '保存依据与结论').props.disabled, false)
  assert.equal(Array.from(all(tree).find(node => node.type === 'textarea').props.value).length, 2000)
  all(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: '字'.repeat(2001) } })
  tree = ui.flush(); assert.equal(button(tree, '保存依据与结论').props.disabled, true)
  button(tree, '保存依据与结论').props.onClick(); assert.equal(ui.commands.length, 0)
  for (const patch of [{ busy: true }, { busy: false, session: { ...base, transfer_ready: true } }, { session: { ...base, completed: true } }]) {
    tree = ui.flush(patch)
    assert.equal(all(tree).find(node => node.type === 'fieldset').props.disabled, true)
    button(tree, '保存依据与结论').props.onClick()
    assert.equal(ui.commands.length, 0)
  }
  ui.dispose()
})

test('explicit annotation selection retains authored reason but submits only versioned source identity', async () => {
  const ui = await host('ReasoningEditor.tsx', 'ReasoningEditor', {})
  let tree = ui.flush(); all(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: '我补充' } })
  tree = ui.flush({ annotationSelection: annotation })
  assert.match(text(tree), /已选字词注释/)
  assert.match(text(tree), /整理草稿，待核对/)
  assert.equal(all(tree).find(node => node.type === 'textarea').props.value, '我补充')
  assert.equal(ui.commands.length, 0)
  button(tree, '保存依据与结论').props.onClick()
  assert.deepEqual(ui.commands, [['SAVE_REASONING', { basis_kind: 'ANNOTATION', paragraph_index: 0, start: 0, end: 1, annotation_id: 'synthetic-annotation', annotation_version: 0, reason: '我补充', conclusion: '借助' }]])
  assert.doesNotMatch(JSON.stringify(ui.commands), /借助（整理草稿）|"status"|"meaning"/)
  button(tree, '将当前原文选段记为证据').props.onClick(); tree = ui.flush()
  assert.match(text(tree), /已选原文上下文/)
  assert.equal(all(tree).find(node => node.type === 'textarea').props.value, '我补充')
  ui.dispose()
})

test('wrong session, wrong stage, missing version and locked annotation intentions never replace evidence', async () => {
  for (const value of [{ ...annotation, sessionId: 'other-session' }, { ...annotation, stage: 'TRANSFER' }, { ...annotation, annotation_version: undefined }, { ...annotation, annotation_version: -1 }]) {
    const ui = await host('ReasoningEditor.tsx', 'ReasoningEditor', { annotationSelection: value })
    const tree = ui.flush(); assert.doesNotMatch(text(tree), /已选字词注释/); assert.equal(ui.commands.length, 0); ui.dispose()
  }
  const ui = await host('ReasoningEditor.tsx', 'ReasoningEditor', { busy: true, annotationSelection: annotation })
  assert.doesNotMatch(text(ui.flush()), /已选字词注释/); ui.dispose()
})

test('history retains legacy prose and labels absent optional reason without claiming failed reasoning', async () => {
  const ui = await host('ReasoningEditor.tsx', 'ReasoningPath', { graph: { stage: 'CORE', source: '合成篇', text_version: 'v1', target: '假', evidence, reason: '', conclusion: '借助', evidence_rule_matched: true, reason_review_status: 'NOT_PROVIDED', basis_kind: 'ANNOTATION', annotation: { id: annotation.annotation_id, version: 0, meaning: annotation.meaning, status: 'DRAFT' } } })
  const tree = ui.flush(); assert.match(text(tree), /字词注释依据/); assert.match(text(tree), /未补充（选填）/); assert.match(text(tree), /整理草稿，待核对/)
  const legacy = ui.exports.ReasoningPath({ graph: { ...ui.context.graph, basis_kind: undefined, annotation: undefined, reason: '旧记录仍完整保留' } })
  assert.match(text(legacy), /原文证据/); assert.match(text(legacy), /旧记录仍完整保留/)
  ui.dispose()
})

const lookup = () => ({ document: { id: 'synthetic-doc' }, selection: { paragraph_index: 0, start: 0, end: 1 }, status: 'ANNOTATED', annotations: [{ id: annotation.annotation_id, token: '假', start: 0, end: 1, meaning: annotation.meaning, part_of_speech: '动词', variability: 'CONTEXTUAL', reasoning: '公开合成资料', status: 'DRAFT', version: 0, citation: '', source_url: null }], related: { total: 1, items: [{ token: '假', source: '另一篇', sentence: '另一句', meaning: '另一义', relation: 'OTHER_SENSE', paragraph_index: 0, start: 0, end: 1 }] } })
test('knowledge explicitly selects current annotation, not related glosses; pending/error/missing-version cannot select', async () => {
  const calls = [], ui = await host('WordKnowledge.tsx', 'WordKnowledge', { selection: { ...evidence, start: 0, end: 1 }, stage: 'CORE', onUseAnnotation: value => calls.push(value) }, { lookup: async () => lookup() })
  ui.flush(); let tree = await ui.settle()
  assert.equal(calls.length, 0)
  const buttons = all(tree).filter(node => node.type === 'button' && text(node) === '选这条注释作为依据')
  assert.equal(buttons.length, 1); assert.equal(buttons[0].props.disabled, false)
  buttons[0].props.onClick(); assert.equal(calls.length, 1); assert.equal(calls[0].annotation_version, 0)
  assert.match(text(tree), /不自动保存或作答/)
  tree = ui.flush({ annotationDisabled: true }); button(tree, '选这条注释作为依据').props.onClick(); buttons[0].props.onClick(); assert.equal(calls.length, 1)
  ui.dispose(); buttons[0].props.onClick(); assert.equal(calls.length, 1)
  for (const version of [undefined, -1, 1.5]) {
    const data = lookup(); data.annotations[0].version = version
    const h = await host('WordKnowledge.tsx', 'WordKnowledge', { selection: evidence, stage: 'CORE', onUseAnnotation: value => calls.push(value) }, { lookup: async () => data })
    h.flush(); tree = await h.settle(); assert.equal(button(tree, '选这条注释作为依据').props.disabled, true); button(tree, '选这条注释作为依据').props.onClick(); assert.equal(calls.length, 1); h.dispose()
  }
})

test('reader bridge preserves meaning assistance gate and read-only/locked contexts cannot select annotations', async () => {
  const callback = () => {}, ui = await host('ContextReader.tsx', 'ContextReader', { onUseAnnotation: callback, meaningMode: 'TRACKED', isMeaningAllowed: false })
  let tree = ui.flush(); assert.equal(all(tree).some(node => node.type === ui.WordKnowledge), false)
  tree = ui.flush({ isMeaningAllowed: true }); let knowledge = all(tree).find(node => node.type === ui.WordKnowledge)
  assert.equal(knowledge.props.onUseAnnotation, callback); assert.equal(knowledge.props.annotationDisabled, false)
  tree = ui.flush({ busy: true }); knowledge = all(tree).find(node => node.type === ui.WordKnowledge); assert.equal(knowledge.props.annotationDisabled, true)
  tree = ui.flush({ busy: false, meaningMode: 'REVIEW' }); knowledge = all(tree).find(node => node.type === ui.WordKnowledge); assert.equal(knowledge.props.onUseAnnotation, undefined)
  assert.deepEqual(ui.commands, []); ui.dispose()
})

test('pending and unavailable knowledge remain empty, and same-position paging errors cannot select retained annotations', async () => {
  const chosen = []
  for (const status of ['PENDING', 'UNAVAILABLE']) {
    const ui = await host('WordKnowledge.tsx', 'WordKnowledge', { selection: evidence, stage: 'CORE', onUseAnnotation: value => chosen.push(value) }, { lookup: async () => ({ status, document: null, annotations: [], related: { total: 0, items: [] } }) })
    assert.equal(all(ui.flush()).some(node => node.type === 'button' && text(node) === '选这条注释作为依据'), false)
    const tree = await ui.settle()
    assert.equal(all(tree).some(node => node.type === 'button' && text(node) === '选这条注释作为依据'), false)
    assert.match(text(tree), status === 'PENDING' ? /释义尚未补齐/ : /历史原文版本尚未建库/)
    ui.dispose()
  }
  let calls = 0
  const data = lookup(); data.related.total = 6
  const ui = await host('WordKnowledge.tsx', 'WordKnowledge', { selection: evidence, stage: 'CORE', onUseAnnotation: value => chosen.push(value) }, { lookup: async () => { if (++calls > 1) throw Error('合成分页失败'); return data } })
  ui.flush(); let tree = await ui.settle(); const original = button(tree, '选这条注释作为依据')
  button(tree, '下一页').props.onClick(); tree = ui.flush(); assert.equal(button(tree, '选这条注释作为依据').props.disabled, true)
  original.props.onClick(); tree = await ui.settle(); assert.equal(button(tree, '选这条注释作为依据').props.disabled, true)
  button(tree, '选这条注释作为依据').props.onClick(); assert.deepEqual(chosen, [])
  ui.dispose()
})

test('pure basis helper rejects stale identities and excludes display fields from the command', () => {
  assert.equal(basis.annotationSelectionIsCurrent(annotation, 'synthetic-session', 'CORE'), true)
  assert.equal(basis.annotationSelectionIsCurrent(annotation, 'synthetic-session', 'TRANSFER'), false)
  const payload = basis.evidencePayload({ kind: 'ANNOTATION', annotation }, '', '借助')
  assert.equal(payload.annotation_version, 0); assert.equal(payload.reason, '')
  assert.deepEqual(Object.keys(payload).sort(), ['annotation_id','annotation_version','basis_kind','conclusion','end','paragraph_index','reason','start'].sort())
})

test('explicit context bridge selects only same-session/stage draft and opening reader uses parent callback', async () => {
  const requests = [], ui = await host('ReasoningEditor.tsx', 'ReasoningEditor', { onRequestContext: () => requests.push('reader') })
  let tree = ui.flush()
  all(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: '保留手写' } })
  button(tree, '返回原文选择证据或注释').props.onClick(); assert.deepEqual(requests, ['reader'])
  tree = ui.flush({ contextBasisSelection: { sessionId: 'other', stage: 'CORE', selection: evidence } })
  assert.doesNotMatch(text(tree), /已选原文上下文/)
  tree = ui.flush({ contextBasisSelection: { sessionId: 'synthetic-session', stage: 'CORE', selection: evidence } })
  assert.match(text(tree), /已选原文上下文/)
  assert.equal(all(tree).find(node => node.type === 'textarea').props.value, '保留手写')
  assert.deepEqual(ui.commands, [])
  ui.dispose()
  const contexts = [], readerUi = await host('ContextReader.tsx', 'ContextReader', { onUseContext: selection => contexts.push(selection) })
  tree = readerUi.flush(); button(tree, '用这段原文作为依据').props.onClick()
  assert.deepEqual(contexts, [{ sessionId: 'synthetic-session', stage: 'CORE', selection: evidence }])
  assert.deepEqual(readerUi.commands, [])
  tree = readerUi.flush({ busy: true }); button(tree, '用这段原文作为依据').props.onClick(); assert.equal(contexts.length, 1)
  tree = readerUi.flush({ busy: false, meaningMode: 'REVIEW' }); assert.equal(all(tree).some(node => node.type === 'button' && text(node) === '用这段原文作为依据'), false)
  readerUi.dispose()
  assert.equal(basis.contextBasisSelectionIsCurrent({ sessionId: 'synthetic-session', stage: 'CORE', selection: evidence }, 'synthetic-session', 'CORE'), true)
  assert.equal(basis.contextBasisSelectionIsCurrent({ sessionId: 'synthetic-session', stage: 'TRANSFER', selection: evidence }, 'synthetic-session', 'CORE'), false)
})
