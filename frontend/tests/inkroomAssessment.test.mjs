import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/components/AssessmentPage.tsx', import.meta.url), 'utf8')
const css = await readFile(new URL('../src/components/inkroomAssessment.css', import.meta.url), 'utf8')
const dataModule = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const compile = value => ts.transpileModule(value, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText
const hooksUrl = dataModule(['useState', 'useEffect', 'useRef'].map(name =>
  `export const ${name}=(...args)=>globalThis.__inkAssessmentHost.${name}(...args)`).join(';'))
const httpUrl = dataModule(compile(await readFile(new URL('../src/http.ts', import.meta.url), 'utf8')))
const assessmentUrl = dataModule(compile(await readFile(new URL('../src/assessment.ts', import.meta.url), 'utf8')))
const apiUrl = dataModule('export const assessmentApi=new Proxy({},{get:(_,name)=>(...args)=>globalThis.__inkAssessmentApi[name](...args)});export const assessmentRequestId=()=>"inkroom-synthetic-"+(++globalThis.__inkAssessmentKey)')
const confirmUrl = dataModule('export const useConfirmationDialog=()=>({modal:null,ask:request=>{globalThis.__inkAssessmentConfirmation=request}})')
let compiled = compile(source + '\nexport { ProfileAssessmentPage, AssessmentResults }')
for (const [path, target] of [['react', hooksUrl], ['react/jsx-runtime', import.meta.resolve('react/jsx-runtime')],
  ['../assessmentApi', apiUrl], ['../assessment', assessmentUrl], ['../http', httpUrl], ['./ConfirmationDialog', confirmUrl]]) {
  compiled = compiled.replaceAll(`from '${path}'`, `from ${JSON.stringify(target)}`).replaceAll(`from "${path}"`, `from ${JSON.stringify(target)}`)
}
compiled = compiled.replace(/import ['"](?:\.\.\/assessment\.css|\.\/inkroomAssessment\.css)['"];?/g, '')
const { ProfileAssessmentPage, AssessmentResults } = await import(dataModule(compiled))
const { RequestError } = await import(httpUrl)

const nodes = tree => !tree || typeof tree !== 'object' ? []
  : [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]
const text = tree => tree == null || typeof tree === 'boolean' ? '' : typeof tree !== 'object' ? String(tree)
  : [tree.props?.children].flat(Infinity).map(text).join('')
const find = (tree, predicate) => nodes(tree).find(predicate)
const button = (tree, label) => find(tree, node => node.type === 'button' && text(node) === label)
const tick = () => new Promise(resolve => setImmediate(resolve))
const hosts = []
const available = { pilot_available: true, formal_available: false, questions_per_session: 24,
  approved_question_count: 0, pilot_question_count: 48, reason: '真实教研审核尚未完成' }
const defaults = { availability: async () => available, list: async () => [] }
const dimensions = ['vocabulary', 'syntax', 'context', 'chapter']
const fixture = profileId => ({ id: `synthetic-${profileId}`, profile_id: profileId,
  mode: 'PILOT', status: 'IN_PROGRESS', state_version: 1, current_index: 0, answers: {},
  bank_version: 'synthetic-v1', scoring_version: 'synthetic-rule-v1', updated_at: '2026-10-24T01:00:00Z',
  questions: Array.from({ length: 24 }, (_, index) => ({ id: `q-${index}`, version: 'v1',
    dimension: dimensions[Math.floor(index / 6)], difficulty: 'L1', source: `合成原典${index + 1}`,
    source_url: index === 0 ? 'javascript:alert(1)' : 'https://example.com/source',
    passage: `合成原文第${index + 1}句：学不可以已。`, stem: `合成第${index + 1}题，“已”是什么意思？`,
    options: [{ id: 'one', text: '停止' }, { id: 'two', text: '很长的合成选项，用于验证窄屏文字自然换行而不截断内容' }] })) })
const completed = (profileId, score = null) => {
  const session = fixture(profileId)
  return { ...session, status: 'COMPLETED', answers: Object.fromEntries(session.questions.map(question => [question.id, null])),
    self_answers: { level: 'UNSURE', goal: 'READING', word_strategy: 'CONTEXT', reading_experience: 'GUIDED' },
    result: { overall_score: score, suggested_level: null, level_status: 'PILOT_ONLY', sufficiency: 'INSUFFICIENT',
      explanation: '本次仅作规则参考，未测能力待评估。', sufficiency_reasons: ['试测题尚未全部通过人工审核'],
      strengths: [], weaknesses: [], dimensions: Object.fromEntries(dimensions.map(dimension => [dimension, {
        score, presented_count: 6, answered_count: score === null ? 0 : 6, skipped_count: score === null ? 6 : 0, correct_count: 0,
      }])), review: session.questions.map(question => ({ question_id: question.id, correct_option_id: 'one', explanation: '合成规则解析' })) } }
}

// Actual component handlers/effects with fake hooks; no DOM/native layout claim.
function host(Component = ProfileAssessmentPage, props = {}) {
  const slots = [], effects = [], focus = []
  let cursor = 0, changed = true, tree
  const instance = {
    focus,
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { const next = typeof value === 'function' ? value(slots[i]) : value; if (!Object.is(next, slots[i])) { slots[i] = next; changed = true } }] },
    useRef(initial) { return slots[cursor++] ??= { current: initial } },
    useEffect(effect, deps) { const i = cursor++, previous = slots[i]; if (!previous || deps.some((v,n) => !Object.is(v, previous.deps[n]))) { const current = { deps, cleanup: previous?.cleanup }; slots[i] = current; effects.push(() => { current.cleanup?.(); current.cleanup = effect() }) } },
    flush() {
      let limit = 0
      do {
        assert.ok(++limit < 14); changed = false; cursor = 0; globalThis.__inkAssessmentHost = instance
        tree = Component({ onHome() {}, onCreateProfile() {}, ...props })
        for (const node of nodes(tree)) if (node.ref && typeof node.ref === 'object') node.ref.current = {
          focus: options => focus.push({ id: node.props.id, method: 'focus', options }),
          scrollIntoView: options => focus.push({ id: node.props.id, method: 'scroll', options }),
        }
        while (effects.length) effects.shift()()
      } while (changed)
      return tree
    },
    dispose() { for (const slot of slots) slot?.cleanup?.() },
  }
  hosts.push(instance)
  return instance
}
async function loaded(props = {}, api = defaults) {
  globalThis.__inkAssessmentApi = api
  const h = host(ProfileAssessmentPage, { profileId: 'synthetic-profile', ...props })
  h.flush(); await tick(); return { h, tree: h.flush() }
}
function selectSurvey(tree, h) {
  for (const field of ['level', 'goal', 'word_strategy', 'reading_experience']) {
    find(tree, node => node.type === 'input' && node.props.name === `self-${field}`).props.onChange()
    tree = h.flush()
  }
  return tree
}
let storage
test.beforeEach(() => {
  storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const values = new Map()
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key,value) => values.set(key,value), removeItem: key => values.delete(key) }
  globalThis.__inkAssessmentKey = 0
})
test.afterEach(() => {
  while (hosts.length) hosts.pop().dispose()
  if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
  else delete globalThis.localStorage
  for (const name of ['Host','Api','Key','Confirmation']) delete globalThis[`__inkAssessment${name}`]
})

test('entry exposes real trial structure and preserves disabled formal gate and empty history', async () => {
  const { tree } = await loaded()
  assert.equal(find(tree, node => node.props?.className === 'assessment-intro').props['aria-labelledby'], 'assessment-intro-title')
  assert.match(text(tree), /24 道选择题/); assert.match(text(tree), /四个阅读维度/)
  assert.equal(find(tree, node => node.type === 'aside').props['aria-label'], '试测边界')
  assert.match(text(tree), /正式审核题：0/); assert.match(text(tree), /不做正式定级/)
  assert.equal(button(tree, '正式测评（尚未开放）').props.disabled, true)
  assert.equal(button(tree, '先做四道轻自评，再开始试测').props.disabled, false)
  assert.match(text(tree), /尚无试测记录。旧训练档案保持不变。/)
})

test('trial start owns a block layout rather than inheriting the legacy homepage flex row', async () => {
  const { tree } = await loaded()
  const intro = find(tree, node => node.props?.className === 'assessment-intro')
  const start = find(intro, node => node.props?.className === 'assessment-start')
  assert.ok(start)
  assert.equal(find(tree, node => node.props?.className === 'assessment-entry'), undefined)
  assert.match(css, /\.inkroom-formal \.assessment-page \.assessment-start \{[^}]*display: block;[^}]*min-width: 0;[^}]*margin: 0;[^}]*padding: 0;[^}]*border: 0;/)
  const legacy = await readFile(new URL('../src/polish.css', import.meta.url), 'utf8')
  assert.match(legacy, /\.polished \.assessment-entry \{[^}]*display: flex/)
  assert.doesNotMatch(legacy, /\.assessment-start\b/)
  assert.ok(find(start, node => node.props?.id === 'assessment-intro-title'))
  assert.ok(button(start, '先做四道轻自评，再开始试测'))
  assert.ok(find(intro, node => node.type === 'aside' && node.props['aria-label'] === '试测边界'))
})

test('opening self survey focuses its heading and collapsing retains answers without creating', async () => {
  let writes = 0
  const { h, tree: initial } = await loaded({}, { ...defaults, create: async () => writes++ })
  button(initial, '先做四道轻自评，再开始试测').props.onClick(); let tree = h.flush()
  const heading = find(tree, node => node.props?.id === 'assessment-survey-title')
  assert.equal(heading.props.tabIndex, -1)
  assert.deepEqual(h.focus.slice(-2), [
    { id: 'assessment-survey-title', method: 'focus', options: { preventScroll: true } },
    { id: 'assessment-survey-title', method: 'scroll', options: { block: 'start', behavior: 'instant' } },
  ])
  tree = selectSurvey(tree, h)
  assert.equal(button(tree, '创建 24 题试测').props.disabled, false)
  button(tree, '暂不开始，收起自评').props.onClick(); tree = h.flush()
  assert.equal(find(tree, node => node.props?.className === 'assessment-survey'), undefined)
  button(tree, '先做四道轻自评，再开始试测').props.onClick(); tree = h.flush()
  assert.match(text(tree), /已完成 4 \/ 4 项/); assert.equal(writes, 0)
})

test('unknown answer recovery preserves exact command key/content and freezes competing actions', async () => {
  const session = fixture('pending-profile'), calls = [], risks = []
  const api = { ...defaults, list: async () => [{ id: session.id, status: 'IN_PROGRESS' }], get: async () => session,
    command: async (...args) => { calls.push(args); if (calls.length === 1) throw new RequestError('REQUEST_TIMEOUT'); return { ...session, state_version: 2, current_index: 1, answers: { 'q-0': 'two' } } } }
  const { h, tree: initial } = await loaded({ profileId: session.profile_id, onRiskChange: risk => risks.push(risk) }, api)
  find(initial, node => node.type === 'input' && node.props.name === 'assessment-q-0' && !node.props.checked).props.onChange()
  let tree = h.flush(); button(tree, '保存并下一题').props.onClick(); h.flush(); await tick(); tree = h.flush()
  assert.ok(button(tree, '恢复上一次提交'))
  assert.equal(button(tree, '保存并下一题').props.disabled, true)
  assert.equal(button(tree, '下一题（不保存）').props.disabled, true)
  assert.ok(risks.includes('uncertain')); assert.equal(calls.length, 1)
  button(tree, '恢复上一次提交').props.onClick(); h.flush(); await tick(); tree = h.flush()
  assert.equal(calls.length, 2); assert.equal(calls[0][2], calls[1][2]); assert.deepEqual(calls[0][1], calls[1][1])
  assert.equal(calls[0][1].expected_state_version, 1)
  assert.match(text(find(tree, node => node.props?.id === 'assessment-source')), /第 2 题/)
  assert.equal(button(tree, '恢复上一次提交'), undefined)
})

test('CAS failure preserves draft until explicit reread confirmation and does not resubmit', async () => {
  const session = fixture('conflict-profile'); let reads = 0, writes = 0
  const api = { ...defaults, list: async () => [{ id: session.id, status: 'IN_PROGRESS' }],
    get: async () => ++reads === 1 ? session : { ...session, state_version: 4, answers: { 'q-0': 'one' } },
    command: async () => { writes++; throw new RequestError('ASSESSMENT_VERSION_CONFLICT', 409) } }
  const { h, tree: initial } = await loaded({ profileId: session.profile_id }, api)
  find(initial, node => node.type === 'input' && node.props.name === 'assessment-q-0').props.onChange()
  let tree = h.flush(); button(tree, '保存并下一题').props.onClick(); h.flush(); await tick(); tree = h.flush()
  assert.match(text(tree), /本次没有覆盖/); assert.match(text(tree), /本题有未保存的选择/)
  button(tree, '重新读取进度').props.onClick(); h.flush()
  assert.equal(reads, 1); assert.equal(writes, 1)
  assert.equal(globalThis.__inkAssessmentConfirmation.title, '重新读取进度？')
  globalThis.__inkAssessmentConfirmation.onConfirm(); h.flush(); await tick(); tree = h.flush()
  assert.equal(reads, 2); assert.equal(writes, 1)
  assert.match(text(tree), /本题答案已保存/)
})

test('unknown creation recovers existing trial without creating a second session', async () => {
  const session = fixture('creation-profile'); let creates = 0, lists = 0
  const api = { ...defaults, list: async () => ++lists === 1 ? [] : [{ id: session.id, status: 'IN_PROGRESS', mode:session.mode }],
    get: async () => session, create: async () => { creates++; throw new RequestError('SERVER_UNAVAILABLE', 503) } }
  const { h, tree: initial } = await loaded({ profileId: session.profile_id }, api)
  button(initial, '先做四道轻自评，再开始试测').props.onClick(); let tree = selectSurvey(h.flush(), h)
  button(tree, '创建 24 题试测').props.onClick(); h.flush(); await tick(); tree = h.flush()
  assert.equal(creates, 1); assert.ok(button(tree, '读取当前试卷核对'))
  assert.equal(button(tree, '创建 24 题试测').props.disabled, true)
  button(tree, '读取当前试卷核对').props.onClick(); h.flush(); await tick(); tree = h.flush()
  assert.equal(creates, 1); assert.equal(lists, 2)
  assert.match(text(tree), /不能证明它由本次创建产生/)
  assert.ok(button(tree,'结束核对'))
  assert.equal(find(tree, node => node.props?.className === 'assessment-workspace'),undefined)
})

test('question navigation and submit remain distinct, with current and skipped state labels', async () => {
  const session = fixture('navigation-profile'); session.answers['q-1'] = null
  const { h, tree: initial } = await loaded({ profileId: session.profile_id }, { ...defaults,
    list: async () => [{ id: session.id, status: 'IN_PROGRESS' }], get: async () => session })
  const grid = find(initial, node => node.props?.className === 'assessment-number-grid')
  assert.equal(nodes(grid).filter(node => node.type === 'button').length, 24)
  assert.equal(find(grid, node => node.props?.['aria-current'] === 'step').props['aria-label'], '第 1 题，未处理')
  assert.ok(find(grid, node => node.props?.['aria-label'] === '第 2 题，已跳过'))
  assert.equal(button(initial, '确认交卷并查看结果').props.disabled, true)
  find(initial, node => node.type === 'input' && node.props.name === 'assessment-q-0').props.onChange()
  let tree = h.flush(); button(tree, '下一题（不保存）').props.onClick(); tree = h.flush()
  assert.match(text(find(tree, node => node.props?.id === 'assessment-source')), /第 1 题/)
  globalThis.__inkAssessmentConfirmation.onConfirm(); tree = h.flush()
  assert.match(text(find(tree, node => node.props?.id === 'assessment-source')), /第 2 题/)
  assert.match(text(tree), /本题已明确跳过，可重新作答/)
})

test('null trial result stays unevaluated with no invented score, meter, strengths or formal level', () => {
  const h = host(AssessmentResults, { session: completed('result-null'), onReturn() {} })
  const tree = h.flush()
  assert.equal(text(find(tree, node => node.props?.className === 'assessment-score')), '待评估')
  assert.equal(nodes(tree).filter(node => node.type === 'meter').length, 0)
  assert.match(text(tree), /正式能力等级：待审核与校准/)
  assert.match(text(tree), /目前不足以确定优势/); assert.match(text(tree), /不补造弱项/)
  assert.match(text(tree), /翻译：待评估 · 迁移：待评估/)
  assert.equal(nodes(tree).filter(node => node.type === 'a').length, 0)
})

test('zero is a genuine zero, review selection changes original text and retains safe source links', () => {
  let returned = 0
  const h = host(AssessmentResults, { session: completed('result-zero', 0), onReturn: () => returned++ })
  let tree = h.flush()
  assert.match(text(find(tree, node => node.props?.className === 'assessment-score')), /^0\.0/)
  assert.equal(nodes(tree).filter(node => node.type === 'meter').length, 4)
  find(tree, node => node.type === 'select').props.onChange({ target: { value: '1' } }); tree = h.flush()
  assert.match(text(find(tree, node => node.props?.className === 'assessment-review')), /合成原文第2句/)
  const link = find(tree, node => node.type === 'a')
  assert.equal(link.props.href, 'https://example.com/source'); assert.equal(link.props.rel, 'noopener noreferrer')
  button(tree, '查看试测入口与历史').props.onClick(); assert.equal(returned, 1)
})

test('history preserves completed/abandoned records and reads results only on explicit action', async () => {
  let reads = 0
  const result = completed('history-profile')
  const { h, tree } = await loaded({ profileId: result.profile_id }, { ...defaults,
    list: async () => [{ id: result.id, mode: 'PILOT', status: 'COMPLETED', updated_at: result.updated_at, answered_count: 0, skipped_count: 24 },
      { id: 'abandoned', mode: 'PILOT', status: 'ABANDONED', updated_at: result.updated_at, answered_count: 2, skipped_count: 1 }],
    get: async () => { reads++; return result } })
  const history = find(tree, node => node.props?.className === 'assessment-history')
  assert.equal(nodes(history).filter(node => node.type === 'li').length, 2)
  assert.match(text(history), /已放弃/); assert.equal(reads, 0)
  assert.equal(nodes(history).filter(node => node.type === 'button').length, 1)
  button(tree, '查看结果').props.onClick(); h.flush(); await tick(); h.flush()
  assert.equal(reads, 1)
})

test('no profile and load failure expose meaningful existing recovery callbacks', async () => {
  let creates = 0, home = 0
  const { tree } = await loaded({ profileId: null, onCreateProfile: () => creates++, onHome: () => home++ })
  button(tree, '建立学习档案').props.onClick(); button(tree, '返回学习首页').props.onClick()
  assert.equal(creates, 1); assert.equal(home, 1)
  const failed = await loaded({}, { ...defaults, availability: async () => { throw new RequestError('NETWORK_ERROR') } })
  assert.match(text(find(failed.tree, node => node.props?.role === 'alert')), /无法连接学习服务/)
  assert.ok(button(failed.tree, '重新读取进度'))
  assert.equal(find(failed.tree, node => node.props?.className === 'assessment-history'), undefined)
})

test('new visual rules stay scoped and retain readable narrow text, targets and motion preference', () => {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+\{/g) ?? []
  for (const rule of rules) if (!rule.trim().startsWith('@')) assert.ok(rule.trim().startsWith('.inkroom-formal .assessment-page'), rule)
  assert.match(css, /font-size: 16px/); assert.match(css, /min-height: 48px/)
  assert.match(css, /min-width: 44px/); assert.match(css, /letter-spacing: 0/)
  assert.match(css, /minmax\(0,1fr\)/); assert.match(css, /overflow-wrap: anywhere/)
  assert.match(css, /prefers-reduced-motion/); assert.doesNotMatch(css, /letter-spacing:\s*-/)
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|window\.confirm|fetch\s*\(/)
})
