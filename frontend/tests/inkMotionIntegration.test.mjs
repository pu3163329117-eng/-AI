import test from 'node:test'
import { restoreGuidedEvidence } from './helpers/guidedEvidenceBaseline.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { restoreBeforeInkMotionApp, restoreBeforeInkMotionHome, restoreBeforeInkMotionMain } from './helpers/inkMotionBaseline.mjs'
import { restoreBeforeBetaReadinessTypes } from './helpers/betaReadinessBaseline.mjs'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')
const source = await read('../src/motion/useInkMotion.tsx')
const moduleUrl = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const compile = value => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
const replaceImport = (value, from, to) => value.replaceAll(`'${from}'`, JSON.stringify(to)).replaceAll(`"${from}"`, JSON.stringify(to))
const jsxUrl = import.meta.resolve('react/jsx-runtime')
const hooksUrl = moduleUrl(['useEffect', 'useState'].map(name => `export const ${name} = (...args) => globalThis.__inkMotionIntegrationHooks.${name}(...args);`).join('\n'))
const { useInkMotion, InkMotionControl } = await import(moduleUrl(replaceImport(replaceImport(compile(source), 'react', hooksUrl), 'react/jsx-runtime', jsxUrl)))
const sha = value => createHash('sha256').update(value).digest('hex')

// Deterministic hook lifecycles execute the actual shipped hook. No storage,
// account, backend or real OS preferences are touched by these unit fixtures.
function host({ reduced = false, legacy = false, noMedia = false } = {}) {
  const slots = [], effects = [], listeners = new Set()
  const previous = globalThis.matchMedia
  let cursor = 0, changed = true, disposed = false, lateWrites = 0, value
  const media = { matches: reduced }
  if (legacy) {
    media.addListener = callback => listeners.add(callback)
    media.removeListener = callback => listeners.delete(callback)
  } else {
    media.addEventListener = (name, callback) => { assert.equal(name, 'change'); listeners.add(callback) }
    media.removeEventListener = (name, callback) => { assert.equal(name, 'change'); listeners.delete(callback) }
  }
  globalThis.matchMedia = noMedia ? undefined : query => { assert.equal(query, '(prefers-reduced-motion: reduce)'); return media }
  const hooks = {
    useState(initial) {
      const at = cursor++
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial
      return [slots[at], next => {
        if (disposed) { lateWrites++; return }
        next = typeof next === 'function' ? next(slots[at]) : next
        if (!Object.is(next, slots[at])) { slots[at] = next; changed = true }
      }]
    },
    useEffect(effect, deps) {
      const at = cursor++, old = slots[at]
      if (!old || deps.some((item, index) => !Object.is(item, old.deps[index]))) {
        const next = { deps, cleanup: old?.cleanup }; slots[at] = next
        effects.push(() => { next.cleanup?.(); next.cleanup = effect() })
      }
    },
  }
  return {
    listeners, get lateWrites() { return lateWrites },
    flush() {
      let loops = 0
      do {
        assert.ok(++loops < 10, 'hook effects settle'); changed = false; cursor = 0
        globalThis.__inkMotionIntegrationHooks = hooks; value = useInkMotion()
        while (effects.length) effects.shift()()
      } while (changed)
      return value
    },
    changeSystem(next) { media.matches = next; for (const callback of [...listeners]) callback({ matches: next }) },
    dispose() { if (disposed) return; disposed = true; for (const slot of slots) slot?.cleanup?.(); globalThis.matchMedia = previous },
  }
}

test('actual motion hook starts enabled only when both memory preference and system allow it', () => {
  const ui = host()
  try {
    let v = ui.flush(); assert.equal(v.enabled, true); assert.equal(v.reduced, false); assert.equal(v.systemReduced, false)
    v.setReduced(true); v = ui.flush(); assert.equal(v.enabled, false); assert.equal(v.reduced, true)
    v.setReduced(false); v = ui.flush(); assert.equal(v.enabled, true)
    assert.equal(ui.listeners.size, 1)
  } finally { ui.dispose() }
})

test('system reduction takes precedence at mount and cannot be overridden by the local setter', () => {
  const ui = host({ reduced: true })
  try {
    let v = ui.flush(); assert.equal(v.enabled, false); assert.equal(v.systemReduced, true)
    v.setReduced(false); v = ui.flush(); assert.equal(v.enabled, false); assert.equal(v.systemReduced, true)
    v.setReduced(true); ui.flush(); ui.changeSystem(false); v = ui.flush()
    assert.equal(v.systemReduced, false); assert.equal(v.reduced, true); assert.equal(v.enabled, false)
  } finally { ui.dispose() }
})

test('modern and legacy system preference changes are observed and preserve the explicit local reduction', () => {
  for (const legacy of [false, true]) {
    const ui = host({ legacy })
    try {
      ui.flush(); assert.equal(ui.listeners.size, 1)
      ui.changeSystem(true); let v = ui.flush(); assert.equal(v.systemReduced, true); assert.equal(v.enabled, false)
      ui.changeSystem(false); v = ui.flush(); assert.equal(v.enabled, true)
      v.setReduced(true); ui.flush(); ui.changeSystem(true); ui.flush(); ui.changeSystem(false); v = ui.flush()
      assert.equal(v.enabled, false); assert.equal(v.reduced, true)
    } finally { ui.dispose(); assert.equal(ui.listeners.size, 0) }
  }
})

test('unmount removes listeners and a captured late media callback cannot update an unmounted hook', () => {
  for (const legacy of [false, true]) {
    const ui = host({ legacy }); ui.flush(); const callback = [...ui.listeners][0]
    assert.equal(typeof callback, 'function'); ui.dispose(); assert.equal(ui.listeners.size, 0)
    callback({ matches: true }); assert.equal(ui.lateWrites, 0)
  }
})

test('no matchMedia support is conservatively static and a new mount does not persist the last local choice', () => {
  const unsupported = host({ noMedia: true })
  try { const v = unsupported.flush(); assert.equal(v.systemReduced, true); assert.equal(v.enabled, false); assert.equal(unsupported.listeners.size, 0) }
  finally { unsupported.dispose() }
  const first = host()
  first.flush().setReduced(true); assert.equal(first.flush().enabled, false); first.dispose()
  const next = host()
  try { assert.equal(next.flush().reduced, false); assert.equal(next.flush().enabled, true) }
  finally { next.dispose() }
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(|requestAnimationFrame|setInterval|setTimeout/)
})

test('motion settings label their purpose and respect the system preference', () => {
  const html = renderToStaticMarkup(createElement(InkMotionControl, { reduced: false, systemReduced: false, onChange() {} }))
  assert.match(html, /页面动效/); assert.doesNotMatch(html, /本地交互样板/); assert.match(html, /<label><input type="checkbox"\/>减少动效<\/label>/)
  assert.doesNotMatch(html, /disabled|checked|遵循系统设置|aria-hidden/)
  const disabled = renderToStaticMarkup(createElement(InkMotionControl, { reduced: false, systemReduced: true, onChange() { assert.fail('SSR must not dispatch') } }))
  assert.match(disabled, /type="checkbox" disabled="" checked=""/); assert.match(disabled, /遵循系统设置/)
  const local = renderToStaticMarkup(createElement(InkMotionControl, { reduced: true, systemReduced: false, onChange() {} }))
  assert.match(local, /checked=""/); assert.doesNotMatch(local, /disabled/)
})

test('the actual enabled control forwards the checked boolean; native disabled control cannot dispatch', () => {
  const calls = []
  const tree = InkMotionControl({ reduced: false, systemReduced: false, onChange: value => calls.push(value) })
  const input = tree.props.children[1].props.children[0]
  assert.equal(input.type, 'input'); assert.equal(input.props.disabled, false)
  input.props.onChange({ target: { checked: true } }); input.props.onChange({ target: { checked: false } })
  assert.deepEqual(calls, [true, false])
  const blocked = InkMotionControl({ reduced: false, systemReduced: true, onChange: value => calls.push(value) }).props.children[1].props.children[0]
  assert.equal(blocked.props.disabled, true)
  // Model the native checkbox dispatch rule rather than invoking a disabled
  // DOM node's callback programmatically and mislabelling that a user event.
  if (!blocked.props.disabled) blocked.props.onChange({ target: { checked: false } })
  assert.deepEqual(calls, [true, false])
})

test('App and home restore exactly to pinned pre-motion sources; no generated output tree is required', async () => {
  const app = await read('../src/App.tsx'), home = await read('../src/components/ReadingHomePage.tsx'), main = await read('../src/main.tsx')
  // Public baseline from the completed full-page waterink local review. These
  // constants are not recomputed from the candidate under test.
  assert.equal(sha(restoreBeforeInkMotionApp(app)), '0b2f0033d05a41eeaefe2230852203929a36ce8f6976b83422eb5ed05a8bf20d')
  assert.equal(sha(restoreBeforeInkMotionHome(home)), 'b8193d54b6a59749e61cd6b36e3c320362cafbede0056fede1cce047c7d63e7b')
  assert.equal(sha(restoreBeforeInkMotionMain(main)), 'd59e04936347e8740f4a5eea681deaa4c0487da09f7d8354a2e678128e6913dc')
  assert.match(app, /profile && \(page === 'home' \|\| page === 'practice'\) && <InkMotionControl/)
  assert.match(await read('../src/components/SpecializedPracticePage.tsx'), /<InkScene enabled=\{inkMotion\.enabled\} compact sceneKey="practice"/)
  assert.match(home, /<InkScene enabled=\{inkMotion\.enabled\} sceneKey="home"/)
})

test('restoration does not hide handler mutations or accept a changed or duplicated motion allowlist fragment', async () => {
  const app = await read('../src/App.tsx'), home = await read('../src/components/ReadingHomePage.tsx')
  assert.ok(app.includes('onCommand={command}')); assert.ok(home.includes('<TrainingRoundEntry'))
  assert.throws(() => restoreBeforeInkMotionApp(app.replace('onCommand={command}', 'onCommand={undefined}')), /allowlisted fragment changed/)
  assert.throws(() => restoreBeforeInkMotionHome(home.replace('onStartSession} onRiskChange={roundRisk}', 'onStartSession} onRiskChange={undefined}')), /allowlisted fragment changed/)
  assert.throws(() => restoreBeforeInkMotionApp(app.replace('<SpecializedPracticePage inkMotion={inkMotion}', '<SpecializedPracticePage inkMotion={{enabled:false}}')), /allowlisted fragment changed/)
  const added = "import { InkScene } from './motion/InkScene'\n"
  assert.throws(() => restoreBeforeInkMotionApp(app + added), /allowlisted fragment changed/)
})

test('existing API, auth, route, draft, reader and feedback hashes remain protected by the old portable fixture', async () => {
  const baseline = JSON.parse(await read('./fixtures/inkroomPages.baseline.json'))
  const required = ['api.ts', 'auth.ts', 'authBoundary.tsx', 'navigation.ts', 'usePageRoute.ts', 'trainingDraft.ts', 'types.ts', 'contracts.ts', 'components/ContextReader.tsx', 'components/BetaSupportPanel.tsx']
  for (const path of required) assert.ok(baseline[path], `historical fixture required: ${path}`)
  for (const [path, digest] of Object.entries(baseline)) {
    if (['App.tsx', 'main.tsx', 'components/ReadingHomePage.tsx'].includes(path)) continue
    const current = await read('../src/' + path)
    assert.equal(sha(path === 'types.ts' ? restoreBeforeBetaReadinessTypes(current) : restoreGuidedEvidence(path,current)), digest, path)
  }
})

test('local config is evaluated without loading private env or public assets and binds only loopback 5250→8050', async () => {
  const configSource = await read('../vite.inkMotion.local.config.ts')
  assert.doesNotMatch(configSource, /loadEnv|process\.env|readFile|dotenv|password|api_key|0\.0\.0\.0/)
  const vite = moduleUrl('export const defineConfig = value => value;')
  const react = moduleUrl('export default () => ({name:"synthetic-react-config-only"});')
  const { default: config } = await import(moduleUrl(replaceImport(replaceImport(compile(configSource), 'vite', vite), '@vitejs/plugin-react', react)))
  assert.equal(config.envDir, false); assert.equal(config.publicDir, false)
  assert.deepEqual(config.define, { 'import.meta.env.VITE_API_ROOT': JSON.stringify(''), 'import.meta.env.VITE_APP_VERSION': JSON.stringify('local-ink-motion-20261025') })
  assert.equal(config.server.host, '127.0.0.1'); assert.equal(config.server.port, 5250); assert.equal(config.server.strictPort, true)
  assert.deepEqual(config.server.proxy, { '/api': { target: 'http://127.0.0.1:8050', changeOrigin: false } })
  assert.equal(config.build.emptyOutDir, false); assert.equal(config.build.outDir, '../output/ink-motion-local-dist-20261025')
})
