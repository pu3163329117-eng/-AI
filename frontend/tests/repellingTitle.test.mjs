import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/motion/RepellingTitle.tsx', import.meta.url), 'utf8')
const mathSource = await readFile(new URL('../src/motion/repellingTitleMath.ts', import.meta.url), 'utf8')
const css = await readFile(new URL('../src/motion/repellingTitle.css', import.meta.url), 'utf8')
const url = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const compile = source => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText
const mathUrl = url(compile(mathSource))
const math = await import(mathUrl)
const hooksUrl = url(`
let slots=[],cursor=0,pending=[];export let renders=0;
export function reset(){slots=[];cursor=0;pending=[];renders=0}
export function begin(){cursor=0;pending=[];renders++}
export function useRef(value){const i=cursor++;if(!slots[i])slots[i]={current:value};return slots[i]}
export function useMemo(fn,deps){const i=cursor++;if(!slots[i]||deps.some((v,n)=>!Object.is(v,slots[i].deps[n])))slots[i]={value:fn(),deps};return slots[i].value}
export function useLayoutEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((v,n)=>!Object.is(v,old.deps[n])))pending.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:fn()}})}
export function effects(){const queue=pending;pending=[];queue.forEach(fn=>fn())}
export function unmount(){slots.forEach(slot=>slot?.cleanup?.());slots=[];pending=[]}
`)
const hooks = await import(hooksUrl)
const jsxUrl = url('export const jsx=(type,props)=>({type,props});export const jsxs=jsx;')
const componentUrl = url(compile(source)
  .replace("'react'", JSON.stringify(hooksUrl))
  .replace('"react/jsx-runtime"', JSON.stringify(jsxUrl))
  .replace("'./repellingTitleMath'", JSON.stringify(mathUrl))
  .replace("import './repellingTitle.css';", ''))
const { RepellingTitle } = await import(componentUrl)
const globals = Object.fromEntries(['window', 'document', 'ResizeObserver'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
const domText = node => Array.isArray(node) ? node.map(domText).join('') : node && typeof node === 'object'
  ? domText(node.props.children) : node == null || typeof node === 'boolean' ? '' : String(node)

function emitter(extra = {}) {
  const listeners = new Map()
  return Object.assign({ listeners,
    addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener) },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener) },
    emit(type, event = {}) { for (const listener of [...listeners.get(type) ?? []]) listener(event) },
  }, extra)
}

// Deterministic execution of the REAL component hooks/event callbacks, not a
// browser/paint substitute. Root owns the rendered integration verification.
function setup({ enabled = true, text = '从文字出发', fine = true, reduced = false, matchMedia = true, mediaApi = 'modern' } = {}) {
  hooks.reset()
  let sequence = 0, selected = false, view, props = { enabled, text, id: 'real-title', className: 'existing-title' }
  const frames = new Map(), timers = new Map(), observers = [], cancelled = []
  const media = new Map([
    ['(hover: hover) and (pointer: fine)', emitter({ matches: fine })],
    ['(prefers-reduced-motion: reduce)', emitter({ matches: reduced })],
  ])
  if (mediaApi !== 'modern') for (const query of media.values()) {
    query.addListener = fn => { if (!query.listeners.has('change')) query.listeners.set('change', new Set()); query.listeners.get('change').add(fn) }
    query.removeListener = fn => query.listeners.get('change')?.delete(fn)
    query.addEventListener = undefined; query.removeEventListener = undefined
    if (mediaApi === 'none') { query.addListener = undefined; query.removeListener = undefined }
  }
  const box = { left: 20, right: 220, top: 100, bottom: 160, width: 200, height: 60 }
  const heading = emitter({ dataset: {}, clientTop: 0, getBoundingClientRect: () => box })
  const original = { firstChild: { nodeType: 3 } }
  let glyphs = []
  const overlay = { getBoundingClientRect: () => box, querySelectorAll: () => glyphs }
  const rangeCalls = []
  globalThis.window = emitter({
    requestAnimationFrame(fn) { frames.set(++sequence, fn); return sequence },
    cancelAnimationFrame(id) { cancelled.push(id); frames.delete(id) },
    setTimeout(fn, delay) { timers.set(++sequence, { fn, delay }); return sequence },
    clearTimeout(id) { timers.delete(id) },
    getSelection: () => ({ isCollapsed: !selected }),
    getComputedStyle: () => ({ paddingTop: '0px' }),
    ...(matchMedia ? { matchMedia: query => media.get(query) } : {}),
  })
  globalThis.document = emitter({ hidden: false, documentElement: { clientWidth: 1440 },
    createRange() {
      let start, end
      return { setStart(node, value) { assert.equal(node, original.firstChild); start = value },
        setEnd(node, value) { assert.equal(node, original.firstChild); end = value },
        getBoundingClientRect() { rangeCalls.push([start, end]); const left = 20 + start * 40;
          return { left, right: left + 40, top: 110, bottom: 150, height: 40, width: 40 } },
        detach() {},
      }
    },
  })
  globalThis.ResizeObserver = class {
    constructor(fn) { this.fn = fn; this.disconnected = false; observers.push(this) }
    observe(node) { assert.equal(node, heading) }
    disconnect() { this.disconnected = true }
  }
  function render(next = {}) {
    props = { ...props, ...next }
    hooks.begin(); view = RepellingTitle(props)
    view.props.ref.current = heading
    view.props.children[0].props.ref.current = original
    view.props.children[1].props.ref.current = overlay
    heading.dataset.motionEnabled = props.enabled ? 'true' : 'false'
    const children = view.props.children[1].props.children
    glyphs = children.map((child, i) => glyphs[i] ?? { style: {},
      getBoundingClientRect() { assert.fail('transformed glyph must never be a baseline measurement') } })
    hooks.effects()
    return view
  }
  render()
  return { render, heading, box, media, frames, timers, cancelled, observers, rangeCalls,
    get view() { return view }, get glyphs() { return glyphs },
    move(event = {}) { heading.emit('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 42, clientY: 128, ...event }) },
    tick() { const [id, fn] = frames.entries().next().value; frames.delete(id); fn(); return fn },
    tickReturn() { const [id, item] = timers.entries().next().value; timers.delete(id); item.fn(); return item.fn },
    select(value) { selected = value; document.emit('selectionchange') },
    preference(query, matches) { const entry = media.get(query); entry.matches = matches; entry.emit('change') },
  }
}

test.afterEach(() => {
  hooks.unmount()
  for (const [key, descriptor] of Object.entries(globals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else delete globalThis[key]
  }
})

test('repulsion is finite, bounded to16px, away from pointer, smooth and zero at110px', () => {
  assert.deepEqual(math.titleRepulsion({ x: 0, y: 0 }, { x: 110, y: 0 }), { x: 0, y: 0 })
  for (const x of [-200, -100, -10, 0, 10, 100, 200]) for (const y of [-100, 0, 100]) {
    const push = math.titleRepulsion({ x: 0, y: 0 }, { x, y })
    assert.ok(Number.isFinite(push.x) && Number.isFinite(push.y) && Math.hypot(push.x, push.y) <= 16.000001)
    assert.ok(push.x * -x + push.y * -y >= 0)
  }
  assert.deepEqual(math.titleRepulsion({ x: 0, y: 0 }, { x: NaN, y: 1 }), { x: 0, y: 0 })
})

test('grapheme segmentation preserves surrogate, combining, emoji family and flags with UTF16 offsets', () => {
  const text = '甲𠀀e\u0301👩🏽‍💻🇨🇳乙'
  const segments = math.segmentTitle(text)
  assert.deepEqual(segments.map(item => item.text), ['甲', '𠀀', 'é', '👩🏽‍💻', '🇨🇳', '乙'])
  assert.equal(segments.map(item => text.slice(item.start, item.end)).join(''), text)
  assert.deepEqual(math.segmentTitle(''), [])
  assert.equal(math.segmentTitle('甲'.repeat(96)).length, 96)
  assert.deepEqual(math.segmentTitle('甲'.repeat(97)), [])
})

test('missing Segmenter falls back to complete static real text, never unsafe codepoint splitting', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')
  Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true })
  try {
    const e = setup({ text: '👩🏽‍💻甲' })
    assert.equal(domText(e.view), '👩🏽‍💻甲'); assert.equal(e.glyphs.length, 0)
    e.move(); assert.equal(e.frames.size, 0)
  } finally { Object.defineProperty(Intl, 'Segmenter', descriptor) }
})

test('one real h1/text, inert hidden empty decoration, no duplicate copy nodes or focus target', () => {
  const e = setup()
  assert.equal(e.view.type, 'h1'); assert.equal(e.view.props.id, 'real-title')
  assert.equal(domText(e.view), '从文字出发'); assert.equal(e.view.props.tabIndex, undefined)
  assert.equal(e.view.props['aria-label'], undefined)
  assert.equal(e.view.props.children[1].props['aria-hidden'], 'true')
  assert.ok(e.view.props.children[1].props.children.every(node => node.props.children === undefined))
  assert.match(e.view.props.className, /existing-title/)
})

test('many events coalesce into one rAF without React rerenders or transformed-bbox feedback', () => {
  const e = setup(); const renders = hooks.renders
  for (let i = 0; i < 100; i++) e.move()
  assert.equal(e.frames.size, 1); assert.equal(e.rangeCalls.length, 0)
  e.tick(); assert.equal(e.heading.dataset.motionActive, 'true')
  assert.equal(e.rangeCalls.length, 5); assert.equal(hooks.renders, renders)
  assert.ok(e.glyphs.some(glyph => glyph.style.transform.includes('translate3d')))
  e.move({ clientX: 44 }); e.tick()
  assert.equal(e.rangeCalls.length, 5, 'baseline remains original, measured once not each visual frame')
  assert.equal(hooks.renders, renders)
})


test('high frequency mouse events are heading-local and entry/leave do not change focus or hit areas', () => {
  const e = setup()
  window.emit('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 42, clientY: 128 })
  assert.equal(e.frames.size, 0)
  e.heading.emit('pointerenter', { pointerType: 'mouse', buttons: 0, clientX: 42, clientY: 128 })
  e.tick(); assert.equal(e.heading.dataset.motionActive, 'true')
  e.heading.emit('pointerleave'); assert.equal(e.heading.dataset.motionResting, 'true')
  assert.equal([...e.timers.values()][0].delay, 320)
  e.tickReturn(); assert.equal(e.heading.dataset.motionActive, 'false')
})

test('legacy MediaQueryList listeners work and unknown APIs degrade to static without mount error', () => {
  const e = setup({ mediaApi: 'legacy' })
  e.move(); e.tick(); assert.equal(e.heading.dataset.motionActive, 'true')
  e.preference('(prefers-reduced-motion: reduce)', true); assert.equal(e.heading.dataset.motionActive, 'false')
  hooks.unmount(); assert.ok([...e.media.values()].every(query => [...query.listeners.values()].every(set => set.size === 0)))
  const staticTitle = setup({ mediaApi: 'none' }); staticTitle.move(); assert.equal(staticTitle.frames.size, 0)
  assert.equal(domText(staticTitle.view), '从文字出发')
})

test('only mouse fine+hover and non-reduced events may animate; no pointer focus calls', () => {
  for (const options of [{ fine: false }, { reduced: true }, { enabled: false }, { matchMedia: false }]) {
    hooks.unmount(); const e = setup(options); e.move(); assert.equal(e.frames.size, 0)
  }
  hooks.unmount(); const e = setup()
  e.move({ pointerType: 'touch' }); assert.equal(e.frames.size, 0)
  e.move({ pointerType: 'pen' }); assert.equal(e.frames.size, 0)
  e.move({ buttons: 1 }); assert.equal(e.frames.size, 0)
  e.move(); e.tick(); assert.equal(e.heading.dataset.motionActive, 'true')
})

test('pointerdown and text selection immediately cancel motion and preserve original text', () => {
  const e = setup(); e.move(); e.tick()
  window.emit('pointerdown'); assert.equal(e.heading.dataset.motionActive, 'false')
  e.move(); assert.equal(e.frames.size, 0)
  window.emit('pointerup'); e.move(); e.tick()
  document.emit('selectstart'); assert.equal(e.heading.dataset.motionActive, 'false')
  e.move(); assert.equal(e.frames.size, 0)
  window.emit('pointerup'); e.select(true); e.move(); assert.equal(e.frames.size, 0)
  assert.equal(domText(e.view), '从文字出发')
  e.select(false); e.move(); e.tick(); assert.equal(e.heading.dataset.motionActive, 'true')
})

test('leaving radius returns320ms then original paint; obsolete return cannot hide newer interaction', () => {
  const e = setup(); e.move(); e.tick(); e.move({ clientX: 1200, clientY: 900 }); e.tick()
  assert.equal(e.heading.dataset.motionResting, 'true'); assert.equal(e.timers.size, 1)
  assert.equal([...e.timers.values()][0].delay, 320)
  const obsolete = [...e.timers.values()][0].fn
  e.move(); e.tick(); assert.equal(e.timers.size, 0)
  obsolete(); assert.equal(e.heading.dataset.motionActive, 'true')
  e.move({ clientX: 1200, clientY: 900 }); e.tick()
  obsolete(); assert.equal(e.heading.dataset.motionActive, 'true')
  e.tickReturn(); assert.equal(e.heading.dataset.motionActive, 'false')
})

test('blur hidden keyboard resize scroll and pointercancel stop queued work and return immediately', () => {
  const e = setup()
  for (const [surface, event] of [[window, 'blur'], [document, 'visibilitychange'], [window, 'keydown'],
    [window, 'resize'], [window, 'scroll'], [window, 'pointercancel']]) {
    e.move(); e.tick(); e.move(); assert.equal(e.frames.size, 1)
    surface.emit(event); assert.equal(e.heading.dataset.motionActive, 'false'); assert.equal(e.frames.size, 0)
  }
  document.hidden = true; e.move(); assert.equal(e.frames.size, 0)
})

test('live reduced/coarse changes return immediately; fresh mouse needed after restoring preference', () => {
  const e = setup(); e.move(); e.tick()
  e.preference('(prefers-reduced-motion: reduce)', true)
  assert.equal(e.heading.dataset.motionActive, 'false'); e.move(); assert.equal(e.frames.size, 0)
  e.preference('(prefers-reduced-motion: reduce)', false); assert.equal(e.frames.size, 0)
  e.move(); e.tick(); e.preference('(hover: hover) and (pointer: fine)', false)
  assert.equal(e.heading.dataset.motionActive, 'false')
})

test('disabled/unmount cancel rAF/timers/listeners and stale frames cannot reset a newer effect', () => {
  const e = setup(); e.move()
  const stale = [...e.frames.values()][0]
  e.render({ enabled: false }); assert.equal(e.frames.size, 0)
  assert.equal(e.heading.dataset.motionActive, 'false'); assert.equal(e.heading.dataset.motionEnabled, 'false')
  e.render({ enabled: true }); e.move(); e.tick()
  stale(); assert.equal(e.heading.dataset.motionActive, 'true')
  e.move({ clientX: 1300 }); e.tick(); assert.equal(e.timers.size, 1)
  const timer = [...e.timers.values()][0].fn
  hooks.unmount(); assert.equal(e.timers.size, 0); assert.equal(e.frames.size, 0)
  timer(); assert.equal(e.heading.dataset.motionActive, 'false')
  assert.ok([...window.listeners.values()].every(set => set.size === 0))
  assert.ok([...document.listeners.values()].every(set => set.size === 0))
  assert.ok([...e.heading.listeners.values()].every(set => set.size === 0))
  assert.ok(e.observers.every(observer => observer.disconnected))
})

test('layout invalidation remeasures genuine ranges only on next mouse interaction', () => {
  const e = setup(); e.move(); e.tick(); assert.equal(e.rangeCalls.length, 5)
  e.observers[0].fn(); assert.equal(e.heading.dataset.motionActive, 'false')
  assert.equal(e.rangeCalls.length, 5)
  e.move(); e.tick(); assert.equal(e.rangeCalls.length, 10)
})


test('an ancestor position shift without resize does not leave a stale pointer baseline', () => {
  const e = setup(); e.move(); e.tick(); assert.equal(e.rangeCalls.length, 5)
  e.box.top += 30
  e.move(); e.tick(); assert.equal(e.rangeCalls.length, 10)
})

test('CSS changes paint only, keeps font/spacing/layout/copy and disabled/reduced fallback', () => {
  assert.match(css, /content:\s*attr\(data-title-glyph\)/)
  assert.match(css, /pointer-events:\s*none/); assert.match(css, /user-select:\s*text/)
  assert.match(css, /320ms/); assert.match(css, /prefers-reduced-motion:\s*reduce/)
  assert.match(css, /data-motion-enabled='true'/)
  assert.doesNotMatch(css, /font-size:|letter-spacing:|min-width:|overflow:\s*hidden|!important/)
  assert.doesNotMatch(source, /\.focus\(|useState|preventDefault|fetch\(|localStorage|sessionStorage/)
})
