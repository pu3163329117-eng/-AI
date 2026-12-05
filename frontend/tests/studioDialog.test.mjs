import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/studio/StudioDialog.tsx', import.meta.url), 'utf8')
const encode = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
const hooks = encode(['useState', 'useRef', 'useEffect', 'useId'].map(name => `export const ${name} = (...args) => globalThis.__inkDialogHooks.${name}(...args);`).join('\n'))
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace('from \'react\'', `from ${JSON.stringify(hooks)}`).replace('from "react/jsx-runtime"', `from ${JSON.stringify(import.meta.resolve('react/jsx-runtime'))}`)
const { StudioDialog } = await import(encode(js))

function fixture() {
  const previous = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement }
  class Element { isConnected = true; focusCount = 0; focus() { this.focusCount++; globalThis.document.activeElement = this } getClientRects() { return [1] } }
  globalThis.HTMLElement = Element
  const trigger = new Element()
  globalThis.document = { activeElement: trigger }
  let reduce = false, nextTimer = 0, changed = true, cursor = 0, tree, disposed = false, lateWrites = 0, closeRequests = 0
  const slots = [], effects = [], timers = new Map()
  globalThis.window = { matchMedia: () => ({ matches: reduce }), setTimeout: (fn, delay) => { assert.equal(delay, 180); timers.set(++nextTimer, fn); return nextTimer }, clearTimeout: id => timers.delete(id) }
  const first = new Element(), last = new Element()
  const dialog = { open: false, shows: 0, closes: 0, showModal() { this.open = true; this.shows++ }, close() { this.open = false; this.closes++ }, querySelectorAll() { return [first, last] } }
  let props = { open: false, onClose: () => { closeRequests++ }, title: '保留这份草稿？', description: '仅本地演示', children: '内容' }
  const host = {
    useState(initial) { const at = cursor++; if (!(at in slots)) slots[at] = initial; return [slots[at], value => { if (disposed) { lateWrites++; return }; const next = typeof value === 'function' ? value(slots[at]) : value; if (!Object.is(next, slots[at])) { slots[at] = next; changed = true } }] },
    useRef(initial) { return slots[cursor++] ??= { current: initial } },
    useId() { return slots[cursor++] ??= `dialog-${cursor}` },
    useEffect(fn, deps) { const at = cursor++, old = slots[at]; if (!old || deps.some((d, i) => !Object.is(d, old.deps[i]))) { const next = { deps, cleanup: old?.cleanup }; slots[at] = next; effects.push(() => { next.cleanup?.(); next.cleanup = fn() }) } },
  }
  function flush() { let count = 0; do { assert.ok(++count < 20); changed = false; cursor = 0; globalThis.__inkDialogHooks = host; tree = StudioDialog(props); tree.ref.current = dialog; while (effects.length) effects.shift()() } while (changed); return tree }
  function set(patch) { props = { ...props, ...patch }; return flush() }
  function finish() { for (const [id, fn] of [...timers]) { timers.delete(id); fn() }; return flush() }
  function dispose() { disposed = true; for (const slot of slots) slot?.cleanup?.(); Object.assign(globalThis, previous) }
  flush()
  return { dialog, trigger, first, last, timers, flush, set, finish, dispose, get tree() { return tree }, get lateWrites() { return lateWrites }, get closeRequests() { return closeRequests }, reduce() { reduce = true } }
}

test('dialog uses native modality, preserves it during exit, then restores its trigger without scrolling', () => {
  const ui = fixture()
  try {
    ui.set({ open: true }); assert.equal(ui.dialog.shows, 1); assert.equal(ui.tree.props['data-phase'], 'open')
    ui.set({ open: false }); assert.equal(ui.dialog.open, true); assert.equal(ui.tree.props['data-phase'], 'closing'); assert.equal(ui.timers.size, 1)
    ui.finish(); assert.equal(ui.dialog.open, false); assert.equal(ui.trigger.focusCount, 1); assert.equal(ui.tree.props['data-phase'], 'closed')
  } finally { ui.dispose() }
})

test('reopening cancels a stale exit and keeps the original trigger; repeated close events do not invent confirmation', () => {
  const ui = fixture()
  try {
    ui.set({ open: true }); ui.set({ open: false }); ui.set({ open: true })
    assert.equal(ui.timers.size, 0); ui.finish(); assert.equal(ui.dialog.open, true); assert.equal(ui.dialog.shows, 1)
    const event = { prevented: false, preventDefault() { this.prevented = true } }
    ui.tree.props.onCancel(event); assert.equal(event.prevented, true); assert.equal(ui.closeRequests, 1)
    ui.set({ open: false }); ui.finish(); assert.equal(ui.trigger.focusCount, 1)
  } finally { ui.dispose() }
})

test('reduced motion closes immediately and unmount closes without late state writes', () => {
  const ui = fixture()
  ui.set({ open: true }); ui.reduce(); ui.set({ open: false })
  assert.equal(ui.dialog.open, false); assert.equal(ui.timers.size, 0); assert.equal(ui.trigger.focusCount, 1)
  ui.set({ open: true }); ui.dispose()
  assert.equal(ui.dialog.open, false); assert.equal(ui.lateWrites, 0)
})

test('unmount during animated exit cancels its timer and restores focus once', () => {
  const ui = fixture()
  ui.set({ open: true }); ui.set({ open: false }); assert.equal(ui.timers.size, 1)
  ui.dispose(); assert.equal(ui.timers.size, 0); assert.equal(ui.dialog.open, false)
  assert.equal(ui.trigger.focusCount, 1); assert.equal(ui.lateWrites, 0)
})

test('Tab and Shift Tab wrap within modal controls; exiting phase rejects keyboard activation', () => {
  const ui = fixture()
  try {
    ui.set({ open: true }); ui.last.focus()
    const tab = { key: 'Tab', shiftKey: false, prevented: false, preventDefault() { this.prevented = true } }
    ui.tree.props.onKeyDown(tab); assert.equal(tab.prevented, true); assert.equal(globalThis.document.activeElement, ui.first)
    const back = { ...tab, shiftKey: true, prevented: false }
    ui.tree.props.onKeyDown(back); assert.equal(back.prevented, true); assert.equal(globalThis.document.activeElement, ui.last)
    ui.set({ open: false }); const enter = { ...tab, key: 'Enter', prevented: false }; ui.tree.props.onKeyDown(enter); assert.equal(enter.prevented, true)
  } finally { ui.dispose() }
})

test('prototype entry stays separate from real app and does not import transports, secrets or persistence', async () => {
  const paths = ['main.tsx', 'StudioApp.tsx', 'StudioDialog.tsx', 'StudyHome.tsx']
  for (const path of paths) {
    const text = await readFile(new URL(`../src/studio/${path}`, import.meta.url), 'utf8')
    assert.doesNotMatch(text, /fetch\(|axios|localStorage|sessionStorage|document\.cookie|from ['"]\.\.\/.*(?:api|auth)|https?:\/\//)
  }
  const config = await readFile(new URL('../vite.studio.config.ts', import.meta.url), 'utf8')
  assert.match(config, /envDir: false/); assert.match(config, /127\.0\.0\.1/); assert.match(config, /input: 'studio.html'/); assert.doesNotMatch(config, /proxy:/)
  const css = await readFile(new URL('../src/studio/studio.css', import.meta.url), 'utf8')
  assert.match(css, /prefers-reduced-motion/); assert.match(css, /ink-dialog-exit/); assert.match(css, /ink-sheet-exit/); assert.match(css, /scrollbar-gutter: stable/)
  assert.match(css, /\.studio-dialog--sheet, \.studio-dialog--context \{[^}]*width: 100vw; max-width: none;/)
  assert.match(css, /html:has\(\.studio-dialog--sheet\[open\], \.studio-dialog--context\[open\]\) \{ scrollbar-gutter: auto;/)
})
