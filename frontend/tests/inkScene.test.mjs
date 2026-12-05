import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const source = await readFile(new URL('../src/motion/InkScene.tsx', import.meta.url), 'utf8')
const css = await readFile(new URL('../src/motion/inkScene.css', import.meta.url), 'utf8')
const moduleUrl = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const compile = value => ts.transpileModule(value, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText.replace(/import ['"]\.\/inkScene\.css['"];?/, '')
const hooksUrl = moduleUrl(['useEffect', 'useRef'].map(name => `export const ${name} = (...args) => globalThis.__inkSceneHooks.${name}(...args);`).join('\n'))
const resolveReact = (value, hooks) => value.replaceAll('"react"', JSON.stringify(hooks)).replaceAll("'react'", JSON.stringify(hooks)).replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')))
const { InkScene } = await import(moduleUrl(resolveReact(compile(source), hooksUrl)))
const { InkScene: ServerInkScene } = await import(moduleUrl(resolveReact(compile(source), import.meta.resolve('react'))))

function host(props, options = {}) {
  const slots = [], effects = [], shots = [], listeners = new Set()
  let cursor = 0, disposed = false, queryCalls = 0
  const media = { matches: options.reduced ?? false }
  if (options.legacy) {
    media.addListener = callback => listeners.add(callback)
    media.removeListener = callback => listeners.delete(callback)
  } else {
    media.addEventListener = (name, callback) => { assert.equal(name, 'change'); listeners.add(callback) }
    media.removeEventListener = (name, callback) => { assert.equal(name, 'change'); listeners.delete(callback) }
  }
  const originalWindow = globalThis.window
  globalThis.window = options.noWindow ? undefined : options.noMedia ? {} : {
    matchMedia(query) {
      queryCalls++
      if (options.mediaThrows) throw new Error('synthetic unsupported media')
      if (query === '(prefers-reduced-motion: reduce)') return media
      assert.equal(query, '(max-width: 44rem)')
      return { matches: options.narrow ?? false }
    },
  }
  const art = options.noAnimation ? {} : { animate(frames, timing) {
    if (options.animationThrows) throw new Error('synthetic unsupported animation')
    const animation = { frames, timing, onfinish: null, oncancel: null, cancellations: 0, cancel() { this.cancellations++; this.oncancel?.() } }
    shots.push(animation)
    return animation
  } }
  const hooks = {
    useRef(initial) { return slots[cursor++] ??= { current: initial } },
    useEffect(effect, deps) {
      const at = cursor++, old = slots[at]
      if (!old || deps.some((value, index) => !Object.is(value, old.deps[index]))) {
        const next = { deps, cleanup: old?.cleanup }
        slots[at] = next
        effects.push(() => { next.cleanup?.(); next.cleanup = effect() })
      }
    },
  }
  return {
    props, shots, listeners, get queryCalls() { return queryCalls },
    render() {
      assert.equal(disposed, false); cursor = 0; globalThis.__inkSceneHooks = hooks
      const tree = InkScene(props)
      tree.props.children.ref.current = art
      while (effects.length) effects.shift()()
      return tree
    },
    reduce(value) { media.matches = value; for (const callback of [...listeners]) callback({ matches: value }) },
    dispose() { if (disposed) return; disposed = true; for (const slot of slots) slot?.cleanup?.(); globalThis.window = originalWindow },
  }
}

test('real SSR is a decorative empty scene, never a landmark, label, focus or content wrapper', () => {
  const html = renderToStaticMarkup(createElement(ServerInkScene, { enabled: false, compact: true, sceneKey: '合成篇章' }))
  assert.match(html, /class="ink-scene ink-scene--compact"/)
  assert.match(html, /aria-hidden="true"/); assert.match(html, /data-motion="off"/)
  assert.doesNotMatch(html, /合成篇章|tabindex|role=|<button|<a\s|<img|<h[1-6]/)
  assert.match(html, /<span class="ink-scene__art"><\/span>/)
})

test('disabled scenes never request media queries, allocate an animation, or leave event handles', () => {
  const ui = host({ enabled: false })
  try { assert.equal(ui.render().props['data-motion'], 'off'); assert.equal(ui.queryCalls, 0); assert.equal(ui.shots.length, 0); assert.equal(ui.listeners.size, 0) }
  finally { ui.dispose() }
})

test('a desktop scene plays one 800ms transform-only camera shot matching its static last frame', () => {
  const ui = host({ enabled: true, sceneKey: 'home' })
  try {
    assert.equal(ui.render().props['data-motion'], 'on'); assert.equal(ui.shots.length, 1)
    const shot = ui.shots[0]
    assert.deepEqual(shot.frames, [{ transform: 'translate3d(0, 0, 0) scale(1)' }, { transform: 'translate3d(-0.4%, -0.3%, 0) scale(1.06)' }])
    assert.equal(shot.timing.duration, 800); assert.equal(shot.timing.iterations, 1); assert.equal(shot.timing.fill, 'none')
    assert.match(css, /transform: translate3d\(-0\.4%, -0\.3%, 0\) scale\(1\.06\)/)
  } finally { ui.dispose() }
})

test('narrow viewports and explicit compact scenes use a bounded 500ms shot', () => {
  for (const [compact, narrow] of [[false, true], [true, false], [true, true]]) {
    const ui = host({ enabled: true, compact }, { narrow })
    try { ui.render(); assert.equal(ui.shots.length, 1); assert.equal(ui.shots[0].timing.duration, 500) }
    finally { ui.dispose() }
  }
})

test('compact scenes use a gentler 1.03 camera ending at their exact independent CSS static frame', () => {
  const ui = host({ enabled: true, compact: true })
  try {
    ui.render(); assert.equal(ui.shots[0].frames[1].transform, 'translate3d(-0.2%, -0.15%, 0) scale(1.03)')
    assert.match(css, /\.ink-scene--compact \.ink-scene__art\s*\{[^}]*transform: translate3d\(-0\.2%, -0\.15%, 0\) scale\(1\.03\)/s)
  } finally { ui.dispose() }
})

test('ordinary data rerenders and identical scene identity do not restart or cancel the camera', () => {
  const ui = host({ enabled: true, sceneKey: 'home' })
  try {
    ui.render(); const first = ui.shots[0]
    for (let i = 0; i < 10; i++) { ui.props.unrelatedData = { count: i }; ui.render() }
    assert.equal(ui.shots.length, 1); assert.equal(first.cancellations, 0); assert.equal(ui.listeners.size, 1)
  } finally { ui.dispose() }
})

test('rapid scene changes cancel old animations; captured late callbacks cannot release the new shot', () => {
  const ui = host({ enabled: true, sceneKey: 'a' })
  try {
    ui.render(); const first = ui.shots[0], late = first.onfinish
    ui.props.sceneKey = 'b'; ui.render(); const second = ui.shots[1]
    ui.props.sceneKey = 'c'; ui.render(); const third = ui.shots[2]
    assert.equal(first.cancellations, 1); assert.equal(second.cancellations, 1); assert.equal(third.cancellations, 0)
    assert.equal(first.onfinish, null); assert.equal(second.oncancel, null); late()
    assert.equal(third.cancellations, 0); assert.equal(typeof third.onfinish, 'function'); assert.equal(ui.listeners.size, 1)
  } finally { ui.dispose() }
})

test('turning motion off cancels the active shot and removes listeners, with no automatic delayed work', () => {
  const ui = host({ enabled: true })
  try {
    ui.render(); const first = ui.shots[0]
    ui.props.enabled = false; assert.equal(ui.render().props['data-motion'], 'off')
    assert.equal(first.cancellations, 1); assert.equal(first.onfinish, null); assert.equal(first.oncancel, null); assert.equal(ui.listeners.size, 0)
    ui.render(); assert.equal(ui.shots.length, 1)
    ui.props.enabled = true; ui.render(); assert.equal(ui.shots.length, 2)
  } finally { ui.dispose() }
})

test('initial system reduction prevents animation even with enabled=true and does not replay on preference relaxation', () => {
  const ui = host({ enabled: true, sceneKey: 'a' }, { reduced: true })
  try {
    ui.render(); assert.equal(ui.shots.length, 0)
    ui.reduce(false); ui.render(); assert.equal(ui.shots.length, 0)
    ui.props.sceneKey = 'b'; ui.render(); assert.equal(ui.shots.length, 1)
  } finally { ui.dispose() }
})

test('system reduction cancels an active shot immediately and preference relaxation never resumes that shot', () => {
  const ui = host({ enabled: true })
  try {
    ui.render(); const shot = ui.shots[0]
    ui.reduce(true); assert.equal(shot.cancellations, 1); assert.equal(shot.onfinish, null)
    ui.reduce(false); ui.render(); assert.equal(ui.shots.length, 1)
  } finally { ui.dispose() }
})

test('natural completion drops callbacks without retaining fill or creating a reset animation', () => {
  const ui = host({ enabled: true })
  ui.render(); const shot = ui.shots[0]; shot.onfinish()
  assert.equal(shot.onfinish, null); assert.equal(shot.oncancel, null); assert.equal(shot.cancellations, 0)
  ui.render(); assert.equal(ui.shots.length, 1); ui.dispose(); assert.equal(shot.cancellations, 0); assert.equal(ui.listeners.size, 0)
})

test('unmount clears active callbacks, animation and both modern and legacy media listener handles', () => {
  for (const legacy of [false, true]) {
    const ui = host({ enabled: true }, { legacy })
    ui.render(); const shot = ui.shots[0], captured = [...ui.listeners][0]
    ui.dispose(); assert.equal(shot.cancellations, 1); assert.equal(shot.onfinish, null); assert.equal(shot.oncancel, null); assert.equal(ui.listeners.size, 0)
    captured(); assert.equal(ui.shots.length, 1); assert.equal(shot.cancellations, 1)
  }
})

test('unavailable media, animation API, server window or runtime animation failure degrade to a static decoration', () => {
  for (const options of [{ noWindow: true }, { noMedia: true }, { noAnimation: true }, { mediaThrows: true }, { animationThrows: true }]) {
    const ui = host({ enabled: true }, options)
    try { assert.doesNotThrow(() => ui.render()); assert.equal(ui.shots.length, 0) }
    finally { ui.dispose(); assert.equal(ui.listeners.size, 0) }
  }
})

test('CSS stays absolute, clipped, pointer-free and scoped; static/reduced modes override the camera', () => {
  assert.match(css, /\.ink-scene\s*\{[^}]*position: absolute;[^}]*inset: 0;[^}]*overflow: hidden;/s)
  assert.match(css, /opacity: var\(--ink-scene-opacity, \.74\)/)
  assert.match(css, /\.ink-scene\[data-motion='off'\] \.ink-scene__art\s*\{[^}]*transform: none !important;/s)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*transform: none !important;/)
  assert.equal((css.match(/pointer-events: none/g) ?? []).length, 3)
  assert.match(css, /landscape-1600\.webp/); assert.match(css, /@media \(max-width: 44rem\)[\s\S]*landscape-800\.webp/)
  assert.doesNotMatch(css, /@keyframes|infinite|will-change|https?:|position: fixed/)
  assert.doesNotMatch(source, /requestAnimationFrame|setTimeout|setInterval|fetch\(|localStorage|sessionStorage|useState|addEventListener\('scroll'/)
})
