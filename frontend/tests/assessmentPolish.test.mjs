import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/components/AssessmentPage.tsx', import.meta.url), 'utf8')
const compile = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const dataModule = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const hooks = dataModule(['useState', 'useEffect', 'useRef'].map(name => `export const ${name} = (...args) => globalThis.__assessmentPolishHost.${name}(...args)`).join(';'))
const http = dataModule(compile(await readFile(new URL('../src/http.ts', import.meta.url), 'utf8')))
const assessment = dataModule(compile(await readFile(new URL('../src/assessment.ts', import.meta.url), 'utf8')))
const api = dataModule('export const assessmentApi = new Proxy({}, { get: (_, name) => (...args) => globalThis.__assessmentPolishApi[name](...args) }); export const assessmentRequestId = () => "synthetic-request"')
const confirmation = dataModule('export const useConfirmationDialog = () => ({ modal: null, ask: request => { globalThis.__assessmentPolishConfirmation = request } })')
let compiled = compile(source + '\nexport { ProfileAssessmentPage }')
for (const [path, url] of [['react', hooks], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')], ['../assessmentApi', api], ['../assessment', assessment], ['../http', http], ['./ConfirmationDialog', confirmation]]) compiled = compiled.replaceAll(`from '${path}'`, `from ${JSON.stringify(url)}`).replaceAll(`from "${path}"`, `from ${JSON.stringify(url)}`)
compiled = compiled.replace(/import ['"](?:\.\.\/assessment\.css|\.\/inkroomAssessment\.css)['"];?/g, '')
const { AssessmentPage, ProfileAssessmentPage } = await import(dataModule(compiled))
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  return [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]
}
const text = tree => tree == null || typeof tree === 'boolean' ? '' : typeof tree !== 'object' ? String(tree) : [tree.props?.children].flat(Infinity).map(text).join('')
const find = (tree, predicate) => nodes(tree).find(predicate)
const button = (tree, label) => find(tree, node => node.type === 'button' && text(node) === label)
function host(props) {
  const slots = [], effects = [], focus = []
  let cursor = 0, dirty = true, tree
  const instance = {
    focus,
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; dirty = true } }] },
    useRef(initial) { return slots[cursor++] ??= { current: initial } },
    useEffect(effect, deps) { const i = cursor++, previous = slots[i]; if (!previous || deps.some((v, j) => !Object.is(v, previous.deps[j]))) { const item = { deps, cleanup: previous?.cleanup }; slots[i] = item; effects.push(() => { item.cleanup?.(); item.cleanup = effect() }) } },
    flush() {
      let attempts = 0
      do {
        assert.ok(++attempts < 12)
        dirty = false; cursor = 0; globalThis.__assessmentPolishHost = instance
        tree = ProfileAssessmentPage({ onHome() {}, onCreateProfile() {}, ...props })
        for (const node of nodes(tree)) if (node.ref && typeof node.ref === 'object') node.ref.current = { focus: () => focus.push('focus'), scrollIntoView: options => focus.push(options) }
        while (effects.length) effects.shift()()
      } while (dirty)
      return tree
    },
    dispose() { for (const slot of slots) slot?.cleanup?.() },
  }
  return instance
}
const tick = () => new Promise(resolve => setImmediate(resolve))
const available = { pilot_available: true, formal_available: false, approved_question_count: 0, pilot_question_count: 48, reason: '尚待审核' }
const fixture = profileId => ({ id: `session-${profileId}`, profile_id: profileId, mode: 'PILOT', status: 'IN_PROGRESS', current_index: 0, state_version: 1, answers: {}, questions: Array.from({ length: 24 }, (_, i) => ({ id: `q-${i}`, version: 'v1', dimension: 'vocabulary', difficulty: 'L1', source: '原典', passage: '学不可以已。', stem: `第 ${i + 1} 题题干`, options: [{ id: 'one', text: '停止' }, { id: 'two', text: '已经' }] })) })
const defaults = { availability: async () => available, list: async () => [] }
test.afterEach(() => { delete globalThis.__assessmentPolishHost; delete globalThis.__assessmentPolishApi; delete globalThis.__assessmentPolishConfirmation })

test('assessment state is mounted under a profile identity key', () => {
  assert.equal(AssessmentPage({ profileId: 'p-one' }).key, 'p-one')
  assert.equal(AssessmentPage({ profileId: 'p-two' }).key, 'p-two')
  assert.equal(AssessmentPage({ profileId: null }).key, 'no-profile')
})

test('self survey explains creation requirements and can collapse without losing chosen answers', async () => {
  globalThis.__assessmentPolishApi = defaults
  const h = host({ profileId: 'survey-profile' })
  try {
    h.flush(); await tick(); let tree = h.flush()
    button(tree, '先做四道轻自评，再开始试测').props.onClick(); tree = h.flush()
    assert.match(text(tree), /已完成 0 \/ 4 项/)
    assert.equal(button(tree, '创建 24 题试测').props.disabled, true)
    find(tree, node => node.type === 'input' && node.props.name === 'self-level').props.onChange(); tree = h.flush()
    assert.match(text(tree), /已完成 1 \/ 4 项/)
    button(tree, '暂不开始，收起自评').props.onClick(); tree = h.flush()
    assert.equal(button(tree, '创建 24 题试测'), undefined)
    button(tree, '先做四道轻自评，再开始试测').props.onClick(); tree = h.flush()
    assert.equal(find(tree, node => node.type === 'input' && node.props.name === 'self-level').props.checked, true)
  } finally { h.dispose() }
})

test('moving questions refocuses the new original text and dirty navigation still requires confirmation', async () => {
  const current = fixture('move-profile')
  globalThis.__assessmentPolishApi = { ...defaults, list: async () => [{ id: current.id, status: 'IN_PROGRESS' }], get: async () => current }
  const h = host({ profileId: current.profile_id })
  try {
    h.flush(); await tick(); let tree = h.flush()
    assert.match(text(find(tree, node => node.props?.id === 'assessment-source')), /第 1 题/)
    assert.deepEqual(h.focus.slice(-2), ['focus', { block: 'start', behavior: 'instant' }])
    find(tree, node => node.type === 'input' && node.props.name === 'assessment-q-0').props.onChange(); tree = h.flush()
    button(tree, '下一题（不保存）').props.onClick(); tree = h.flush()
    assert.match(text(find(tree, node => node.props?.id === 'assessment-source')), /第 1 题/)
    assert.match(text(tree), /本题有未保存的选择/)
    globalThis.__assessmentPolishConfirmation.onConfirm(); tree = h.flush()
    assert.match(text(find(tree, node => node.props?.id === 'assessment-source')), /第 2 题/)
    assert.match(text(tree), /本题尚未作答/)
    assert.equal(h.focus.length, 4)
    assert.deepEqual(current.answers, {})
  } finally { h.dispose() }
})

test('late command completion from an unmounted profile cannot install in the new profile', async () => {
  const current = fixture('old-profile'); let resolveCommand
  globalThis.__assessmentPolishApi = { ...defaults, list: async id => id === current.profile_id ? [{ id: current.id, status: 'IN_PROGRESS' }] : [], get: async () => current, command: () => new Promise(resolve => { resolveCommand = resolve }) }
  const old = host({ profileId: current.profile_id }), next = host({ profileId: 'new-profile' })
  try {
    old.flush(); await tick(); let tree = old.flush()
    find(tree, node => node.type === 'input' && node.props.name === 'assessment-q-0').props.onChange(); tree = old.flush()
    button(tree, '保存并下一题').props.onClick(); old.flush(); old.dispose()
    next.flush(); await tick(); next.flush()
    resolveCommand({ ...current, current_index: 1, answers: { 'q-0': 'one' } }); await tick()
    tree = next.flush()
    assert.ok(button(tree, '先做四道轻自评，再开始试测'))
    assert.equal(find(tree, node => node.props?.className === 'assessment-workspace'), undefined)
  } finally { next.dispose() }
})

test('confirmed submission focuses result overview instead of leaving the viewport at the old question bottom', async () => {
  const current = fixture('submit-profile')
  current.answers = Object.fromEntries(current.questions.map(question => [question.id, 'one']))
  globalThis.__assessmentPolishApi = { ...defaults, list: async () => [{ id: current.id, status: 'IN_PROGRESS' }], get: async () => current, command: async () => ({ ...current, state_version: current.state_version + 1, status: 'COMPLETED' }) }
  const h = host({ profileId: current.profile_id })
  try {
    h.flush(); await tick(); let tree = h.flush()
    button(tree, '确认交卷并查看结果').props.onClick()
    globalThis.__assessmentPolishConfirmation.onConfirm(); h.flush(); await tick(); tree = h.flush()
    assert.match(text(find(tree, node => node.props?.id === 'assessment-title')), /看见表现/)
    assert.equal(find(tree, node => node.props?.id === 'assessment-title').props.tabIndex, -1)
    assert.deepEqual(h.focus.slice(-2), ['focus', { block: 'start', behavior: 'instant' }])
    assert.equal(find(tree, node => node.props?.className === 'assessment-workspace'), undefined)
  } finally { h.dispose() }
})

test('failed reload does not show stale availability and history as fresh data', async () => {
  let failedReload = false
  globalThis.__assessmentPolishApi = {
    availability: async () => { if (failedReload) throw new Error('NETWORK_ERROR'); return available },
    list: async () => [{ id: 'unavailable-session', status: 'IN_PROGRESS', updated_at: '2026-10-18T00:00:00Z', answered_count: 2, question_count: 24, skipped_count: 0 }],
    get: async () => { throw new Error('ASSESSMENT_NOT_FOUND') },
  }
  const h = host({ profileId: 'reload-profile' })
  try {
    h.flush(); await tick(); let tree = h.flush()
    assert.ok(find(tree, node => node.props?.className === 'assessment-intro'))
    failedReload = true
    button(tree, '重新读取进度').props.onClick(); h.flush(); await tick(); tree = h.flush()
    assert.match(text(find(tree, node => node.props?.role === 'alert')), /无法连接学习服务/)
    assert.equal(find(tree, node => node.props?.className === 'assessment-intro'), undefined)
    assert.equal(find(tree, node => node.props?.className === 'assessment-history'), undefined)
  } finally { h.dispose() }
})

test('assessment scoped styles distinguish original text and support narrow long options without new global selectors', async () => {
  const css = await readFile(new URL('../src/assessment.css', import.meta.url), 'utf8')
  assert.match(css, /\.assessment-passage \{[^}]*background: #f7f7f4/)
  assert.match(css, /\.assessment-options label > span:last-child \{[^}]*min-width: 0; overflow-wrap: anywhere/)
  assert.match(css, /\.assessment-passage h2 \{ scroll-margin-top: 130px/)
  assert.match(css, /prefers-reduced-motion: reduce/)
  assert.match(css, /\.assessment-options label:focus-within/)
})
