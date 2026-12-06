import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { restoreStudentCopy } from './helpers/studentCopyBaseline.mjs'

const source = path => readFile(new URL(`../src/${path}`, import.meta.url), 'utf8')
const dataUrl = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const compile = value => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const hookUrl = dataUrl(['useEffect', 'useState', 'useMemo', 'useId'].map(name => `export const ${name} = (...args) => globalThis.__inkroomAbilityRecallHooks.${name}(...args);`).join('\n'))
const apiUrl = dataUrl('export const learningPathApi = { ability: (...args) => globalThis.__inkroomAbilityRead(...args) }')
const httpUrl = dataUrl('export const errorMessage = reason => reason.message')
const pathUrl = dataUrl(compile(await source('learningPath.ts')))
const reviewUrl = dataUrl(compile(await source('reviewRecall.ts')))
const components = {}
for (const name of ['AbilityProfilePanel', 'ReviewRecallBoard']) {
  let js = compile(await source(`components/${name}.tsx`)).replace(/import ['"][^'"]+\.css['"];?/g, '')
  for (const [from, to] of [['react', hookUrl], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')], ['../learningPathApi', apiUrl], ['../http', httpUrl], ['../learningPath', pathUrl], ['../reviewRecall', reviewUrl]]) {
    js = js.replaceAll(`'${from}'`, JSON.stringify(to)).replaceAll(`"${from}"`, JSON.stringify(to))
  }
  components[name] = (await import(dataUrl(js)))[name]
}
const { AbilityProfilePanel, ReviewRecallBoard } = components
function all(node) { return !node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(all)] }
function text(node) { return node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join('') }
function button(tree, label) { const found = all(tree).find(node => node.type === 'button' && text(node).trim() === label); assert.ok(found, label); return found }
const click = node => { if (!node.props.disabled) node.props.onClick() }
const tick = () => new Promise(resolve => setImmediate(resolve))
function host(render) {
  const slots = [], effects = []
  let cursor = 0, dirty = true, disposed = false, tree, lateWrites = 0
  const hooks = {
    useState(initial) { const at = cursor++; if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial; return [slots[at], value => { if (disposed) { lateWrites++; return }; const next = typeof value === 'function' ? value(slots[at]) : value; if (!Object.is(next, slots[at])) { slots[at] = next; dirty = true } }] },
    useEffect(effect, deps) { const at = cursor++, old = slots[at]; if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) { const entry = { deps, cleanup: old?.cleanup }; slots[at] = entry; effects.push(() => { entry.cleanup?.(); entry.cleanup = effect() }) } },
    useMemo(make, deps) { const at = cursor++, old = slots[at]; if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) slots[at] = { deps, value: make() }; return slots[at].value },
    useId() { const at = cursor++; return slots[at] ??= `inkroom-synthetic-${at}` },
    flush() { let passes = 0; do { assert.ok(++passes < 20); cursor = 0; dirty = false; globalThis.__inkroomAbilityRecallHooks = hooks; tree = render(); while (effects.length) effects.shift()() } while (dirty); return tree },
    async settle() { await tick(); return hooks.flush() },
    dispose() { disposed = true; for (const entry of slots) entry?.cleanup?.() },
    get lateWrites() { return lateWrites },
  }
  return hooks
}
const dimensionNames = ['vocabulary', 'syntax', 'context', 'chapter', 'translation', 'transfer']
const ability = () => ({ profile_id: 'synthetic-profile', level: null, level_status: 'UNASSESSED', source_assessment_id: null, bank_version: null, scoring_version: null, assessed_at: null, explanation: '合成正式档案说明', latest_pilot: null, history: [], dimensions: Object.fromEntries(dimensionNames.map(name => [name, { score: null, presented_count: 0, answered_count: 0, correct_count: 0, source_assessment_id: null }])) })
const mistake = (index, overrides = {}) => ({ lesson_id: `lesson-${index}`, title: `合成课程${index}`, source: '合成篇目', passage: `用于回忆的原句${index}`, variable: '之', review_hint: `提示不预先泄露${index}`, wrong_attempts: index + 1, latest_attempt_at: `2026-10-${String(index + 1).padStart(2, '0')}T10:00:00Z`, ...overrides })
const cards = tree => all(tree).filter(node => typeof node.type === 'function' && node.props.item)

test.afterEach(() => { delete globalThis.__inkroomAbilityRead; delete globalThis.__inkroomAbilityRecallHooks })

for (const [name, expected] of [['AbilityProfilePanel', '2b7ca71e00ea2152a85bba898d3623080275907e612ea5ea3b9fa0124657f277'], ['ReviewRecallBoard', '638d6aec02db1396d3ad99b4da21b356c85fbcbf8615812bd57173b57881e3e7']]) {
  test(`${name}: only the new scoped stylesheet import differs from the public baseline`, async () => {
    const actual = await source(`components/${name}.tsx`)
    assert.equal((actual.match(/import '\.\/inkroomAbilityRecall\.css'/g) ?? []).length, 1)
    const original = restoreStudentCopy(`components/${name}.tsx`, actual).replace(/^import '\.\/inkroomAbilityRecall\.css'\r?\n/m, '').replaceAll('\r\n', '\n')
    assert.equal(createHash('sha256').update(original).digest('hex'), expected, 'all JSX, handlers, identities and network logic must remain byte-identical')
  })
}

test('ability missing profile remains guidance, not fabricated zero scores or an API read', () => {
  globalThis.__inkroomAbilityRead = () => { throw Error('UNEXPECTED_READ') }
  const element = AbilityProfilePanel({ profileId: null }), run = host(() => element.type(element.props))
  try { const tree = run.flush(); assert.match(text(tree), /尚未测评不等于零能力/); assert.equal(all(tree).some(node => node.type === 'meter'), false) } finally { run.dispose() }
})

test('ability loads actual pending boundaries, supports supplied callbacks and explicit failed-read retry', async () => {
  let reads = 0, assessment = 0, practice = 0
  globalThis.__inkroomAbilityRead = async () => { if (++reads === 2) throw Error('合成网络失败'); return ability() }
  const element = AbilityProfilePanel({ profileId: 'synthetic-profile', onAssessment: () => assessment++, onPractice: () => practice++ }), run = host(() => element.type(element.props))
  try {
    assert.match(text(run.flush()), /正在读取能力来源与历史/)
    let tree = await run.settle(); assert.match(text(tree), /“待评估”不是零分，也不是系统正在后台审核/); assert.match(text(tree), /不为缺失记录编造参考分/)
    assert.equal(all(tree).filter(node => node.type === 'meter').length, 0)
    click(button(tree, '进入能力试测')); click(button(tree, '继续练习')); assert.equal(assessment, 1); assert.equal(practice, 1)
    click(button(tree, '刷新能力档案')); assert.match(text(run.flush()), /正在读取/)
    tree = await run.settle(); assert.match(text(tree), /合成网络失败/); assert.equal(all(tree).some(node => node.type === 'meter'), false)
    click(button(tree, '重新读取能力档案')); run.flush(); tree = await run.settle(); assert.equal(reads, 3); assert.match(text(tree), /正式评测档案：待评估/)
  } finally { run.dispose() }
})

test('ability retains exact supplied scores while unmeasured translation and transfer stay pending', async () => {
  const record = ability(); record.dimensions.vocabulary = { score: 75, presented_count: 4, answered_count: 4, correct_count: 3, source_assessment_id: 'synthetic-assessment' }
  globalThis.__inkroomAbilityRead = async () => record
  const element = AbilityProfilePanel({ profileId: 'synthetic-profile' }), run = host(() => element.type(element.props))
  try { run.flush(); const tree = await run.settle(); const meters = all(tree).filter(node => node.type === 'meter'); assert.deepEqual(meters.map(node => node.props.value), [75]); assert.match(text(tree), /75\.0 分/); assert.match(text(tree), /这次试测还不能判断你的翻译能力/) } finally { run.dispose() }
})

test('ability identity remount and abort prevent a late old-account read from writing state', async () => {
  let finish, signal
  globalThis.__inkroomAbilityRead = (_, current) => { signal = current; return new Promise(resolve => { finish = resolve }) }
  const old = AbilityProfilePanel({ profileId: 'old-synthetic' }), fresh = AbilityProfilePanel({ profileId: 'new-synthetic' }); assert.notEqual(old.key, fresh.key)
  const run = host(() => old.type(old.props)); run.flush(); run.dispose(); assert.equal(signal.aborted, true)
  finish(ability()); await tick(); assert.equal(run.lateWrites, 0)
})

test('recall keeps actual search, sort, pagination and content keys without exposing hints through search', () => {
  const items = Array.from({ length: 12 }, (_, i) => mistake(i)), props = { items, busy: false, onStart() {} }, run = host(() => ReviewRecallBoard(props))
  try {
    let tree = run.flush(); assert.equal(cards(tree).length, 10); assert.equal(cards(tree)[0].props.item.lesson_id, 'lesson-11'); assert.match(text(tree), /先展示 10 项/)
    click(button(tree, '再展示 2 项 ↓')); tree = run.flush(); assert.equal(cards(tree).length, 12)
    all(tree).find(node => node.type === 'select').props.onChange({ target: { value: 'oldest' } }); tree = run.flush(); assert.equal(cards(tree).length, 10); assert.equal(cards(tree)[0].props.item.lesson_id, 'lesson-0')
    all(tree).find(node => node.type === 'input').props.onChange({ target: { value: '提示不预先泄露' } }); tree = run.flush(); assert.match(text(tree), /没有找到匹配的错题/); assert.equal(cards(tree).length, 0)
    click(button(tree, '清空搜索 →')); tree = run.flush(); assert.equal(cards(tree).length, 10)
    const before = cards(tree)[0].key; props.items = [{ ...items[0], review_hint: '新的合成提示' }]; tree = run.flush(); assert.notEqual(cards(tree)[0].key, before)
  } finally { run.dispose() }
})

test('recall disclosure and real lesson callback are retained; busy prevents starting and fallback is honest', () => {
  const started = [], props = { items: [mistake(1, { review_hint: '  ' })], busy: true, onStart: id => started.push(id) }, board = host(() => ReviewRecallBoard(props))
  let element = cards(board.flush())[0]
  const run = host(() => element.type(element.props))
  try {
    let tree = run.flush(); assert.equal(text(tree).includes('回看线索'), false); click(button(tree, '正在进入… →')); assert.deepEqual(started, [])
    const reveal = button(tree, '回忆后，查看提示 +'); const id = reveal.props['aria-controls']; assert.equal(reveal.props['aria-expanded'], false); click(reveal)
    tree = run.flush(); assert.equal(button(tree, '收起回看提示 −').props['aria-controls'], id); assert.match(text(tree), /这道题还没有提示/)
    props.busy = false; element = cards(board.flush())[0]; tree = run.flush(); click(button(tree, '回到语境重练 →')); assert.deepEqual(started, ['lesson-1'])
    click(button(tree, '收起回看提示 −')); assert.equal(text(run.flush()).includes('这道题暂未配置'), false)
  } finally { run.dispose(); board.dispose() }
})

test('recall empty state never invents mastery, while style stays scoped, phone-safe and motion-optional', async () => {
  const run = host(() => ReviewRecallBoard({ items: [], busy: false, onStart() {} }))
  try { const tree = run.flush(); assert.match(text(tree), /当前还没有错题记录/); assert.match(text(tree), /没有记录不代表已经掌握/); assert.equal(cards(tree).length, 0) } finally { run.dispose() }
  const css = await source('components/inkroomAbilityRecall.css')
  assert.match(css, /\.inkroom-formal \.ability-profile-panel/); assert.match(css, /\.inkroom-formal \.recall-board/)
  assert.match(css, /font-size: 16px/); assert.match(css, /min-width: 44px; min-height: 48px/); assert.match(css, /prefers-reduced-motion: reduce/); assert.doesNotMatch(css, /letter-spacing:\s*-/)
})

test('expanded recall disclosure explicitly keeps readable ink on paper instead of legacy white text', async () => {
  const css = await source('components/inkroomAbilityRecall.css')
  const rule = css.match(/\.inkroom-formal \.recall-board \.recall-actions button\[aria-expanded='true'\] \{([^}]+)\}/)?.[1]
  assert.ok(rule, 'expanded disclosure needs a scope more specific than the legacy aria-expanded rule')
  assert.match(rule, /color: var\(--inkroom-ink, #202421\)/)
  assert.match(rule, /background: var\(--inkroom-paper, #f6f7f3\)/)
  assert.match(rule, /border: 1px solid var\(--inkroom-line-strong, #c0c9bd\)/)
  const linear = value => { const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4 }
  const luminance = ([red, green, blue]) => .2126 * linear(red) + .7152 * linear(green) + .0722 * linear(blue)
  const contrast = (luminance([246, 247, 243]) + .05) / (luminance([32, 36, 33]) + .05)
  assert.ok(contrast > 4.5, `ink/paper must meet normal-text AA; actual ${contrast}`)
})
