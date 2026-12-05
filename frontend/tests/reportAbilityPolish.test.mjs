import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { renderToStaticMarkup } from 'react-dom/server'

const url = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const hookUrl = url(`export const useState = (...args) => globalThis.__reportPolishHooks.useState(...args); export const useEffect = (...args) => globalThis.__reportPolishHooks.useEffect(...args);`)
const apiUrl = url(`export const learningPathApi = { ability: (...args) => globalThis.__reportPolishRead(...args) }; export const observationsApi = { report: (...args) => globalThis.__reportPolishRead(...args) };`)
const httpUrl = url('export const errorMessage = error => error.message;')
const dimensions = ['vocabulary', 'syntax', 'context', 'chapter', 'translation', 'transfer']
const labelsUrl = url(`export const pathDimensions = ${JSON.stringify(dimensions)}; export const pathDimensionLabels = ${JSON.stringify(Object.fromEntries(dimensions.map(dimension => [dimension, dimension])))}; export const pathReasonLabel = value => value;`)
const observationsUrl = url(`export const observationRate = value => value === null ? '暂无样本' : value + '%'; export const observationStageLabels = { CORE: '核心判断', TRANSFER: '迁移判断' }; export const assistanceLabels = {}; export const assistanceStatusLabels = {};`)

async function load(name) {
  let js = ts.transpileModule(await readFile(new URL(`../src/components/${name}.tsx`, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  js = js.replace(/import ['"].*\.css['"];?\s*/g, '')
    .replace(/from ['"]react['"]/g, `from ${JSON.stringify(hookUrl)}`)
    .replace(/from ['"]react\/jsx-runtime['"]/g, `from ${JSON.stringify(import.meta.resolve('react/jsx-runtime'))}`)
    .replace(/from ['"]\.\.\/(learningPathApi|observationsApi)['"]/g, `from ${JSON.stringify(apiUrl)}`)
    .replace(/from ['"]\.\.\/http['"]/g, `from ${JSON.stringify(httpUrl)}`)
    .replace(/from ['"]\.\.\/learningPath['"]/g, `from ${JSON.stringify(labelsUrl)}`)
    .replace(/from ['"]\.\.\/observations['"]/g, `from ${JSON.stringify(observationsUrl)}`)
  return (await import(url(js)))[name]
}
const AbilityProfilePanel = await load('AbilityProfilePanel')
const ObservationReport = await load('ObservationReport')
function host(render) {
  const slots = [], effects = []
  let cursor = 0, dirty = true, output
  const instance = {
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = initial
      return [slots[index], value => { const next = typeof value === 'function' ? value(slots[index]) : value; if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true } }]
    },
    useEffect(effect, deps) {
      const index = cursor++, old = slots[index]
      if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) {
        const entry = { deps, cleanup: old?.cleanup }; slots[index] = entry
        effects.push(() => { entry.cleanup?.(); entry.cleanup = effect() })
      }
    },
    flush() {
      let attempts = 0
      do {
        assert.ok(++attempts < 10)
        cursor = 0; dirty = false; globalThis.__reportPolishHooks = instance
        try { output = render() } finally { delete globalThis.__reportPolishHooks }
        while (effects.length) effects.shift()()
      } while (dirty)
      return output
    },
    dispose() { for (const slot of slots) slot?.cleanup?.() },
  }
  return instance
}
const find = (node, label) => {
  if (!node || typeof node !== 'object') return null
  if (node.type === 'button' && node.props.children === label) return node
  for (const child of [node.props?.children].flat(Infinity)) { const item = find(child, label); if (item) return item }
  return null
}
const html = tree => renderToStaticMarkup(tree)
const settle = () => new Promise(resolve => setImmediate(resolve))
const group = () => ({ count: 0, correct_count: 0, evidence_matched_count: 0, accuracy: null })
const stage = () => ({ observed_stages: 0, unknown_stages: 0, validated_stages: 0, retry_validated_stages: 0, first_no_recorded_assistance: group(), first_assisted: group() })
const report = () => ({ explanation: '真实学习过程', totals: { ...stage(), new_sessions: 0, legacy_sessions: 0, CORE: stage(), TRANSFER: stage() }, trend: [], records: [] })
const ability = () => ({ explanation: '正式档案仅采用合格评测', level: null, level_status: 'UNASSESSED', latest_pilot: null, history: [], dimensions: Object.fromEntries(dimensions.map(name => [name, { score: null, presented_count: 0, answered_count: 0, correct_count: 0 }])) })

test.afterEach(() => { delete globalThis.__reportPolishRead; delete globalThis.__reportPolishHooks })

for (const [name, Panel, fixture, refresh, emptyText] of [
  ['ability', AbilityProfilePanel, ability, '刷新能力档案', '“待评估”不是零分'],
  ['observation', ObservationReport, report, '刷新行为报告', '尚无已提交的判断记录'],
]) {
  test(`${name}: absent profile has immediate guidance and never reads API`, () => {
    globalThis.__reportPolishRead = () => { throw new Error('must not fetch') }
    const element = Panel({ profileId: null }), fixtureHost = host(() => element.type(element.props))
    try { const rendered = html(fixtureHost.flush()); assert.match(rendered, /建立学习档案/); assert.doesNotMatch(rendered, /role="status"/) } finally { fixtureHost.dispose() }
  })

  test(`${name}: profile key remount hides previous body, aborts old read and ignores late response`, async () => {
    let resolveOld, oldSignal
    globalThis.__reportPolishRead = (_, signal) => { oldSignal = signal; return new Promise(resolve => { resolveOld = resolve }) }
    const old = Panel({ profileId: 'old-profile' }), fresh = Panel({ profileId: 'new-profile' }), loggedOut = Panel({ profileId: null })
    assert.notEqual(old.key, fresh.key); assert.notEqual(old.key, loggedOut.key)
    const oldHost = host(() => old.type(old.props)); oldHost.flush(); oldHost.dispose()
    assert.equal(oldSignal.aborted, true)
    globalThis.__reportPolishRead = async () => fixture()
    const freshHost = host(() => fresh.type(fresh.props))
    try {
      assert.match(html(freshHost.flush()), /正在读取/)
      await settle(); assert.match(html(freshHost.flush()), new RegExp(emptyText))
      resolveOld({ ...fixture(), explanation: 'OLD PRIVATE PROFILE' }); await settle()
      assert.doesNotMatch(html(freshHost.flush()), /OLD PRIVATE PROFILE/)
    } finally { freshHost.dispose() }
  })

  test(`${name}: successful state refresh is explicit, reports failures and allows retry`, async () => {
    let reads = 0
    globalThis.__reportPolishRead = async () => { if (++reads === 2) throw new Error('网络暂不可用'); return fixture() }
    const element = Panel({ profileId: 'synthetic-profile' }), fixtureHost = host(() => element.type(element.props))
    try {
      fixtureHost.flush(); await settle(); let tree = fixtureHost.flush()
      assert.match(html(tree), new RegExp(emptyText)); find(tree, refresh).props.onClick()
      tree = fixtureHost.flush(); assert.match(html(tree), /正在读取/)
      await settle(); tree = fixtureHost.flush(); assert.match(html(tree), /role="alert"/); assert.match(html(tree), /网络暂不可用/)
      find(tree, name === 'ability' ? '重新读取能力档案' : '重新读取行为报告').props.onClick()
      fixtureHost.flush(); await settle(); assert.match(html(fixtureHost.flush()), new RegExp(emptyText)); assert.equal(reads, 3)
    } finally { fixtureHost.dispose() }
  })
}

test('report empty state sends user to supplied practice route without manufacturing samples', async () => {
  let practice = 0
  globalThis.__reportPolishRead = async () => report()
  const element = ObservationReport({ profileId: 'p', onPractice: () => practice++ }), fixtureHost = host(() => element.type(element.props))
  try {
    fixtureHost.flush(); await settle(); const tree = fixtureHost.flush()
    find(tree, '开始一次练习').props.onClick(); assert.equal(practice, 1)
    assert.match(html(tree), /不会追加记录/); assert.doesNotMatch(html(tree), /0%/)
  } finally { fixtureHost.dispose() }
})
