import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/components/ConfirmationDialog.tsx', import.meta.url), 'utf8')
const controllerSource = await readFile(new URL('../src/components/confirmation.ts', import.meta.url), 'utf8')
const css = await readFile(new URL('../src/components/confirmationDialog.css', import.meta.url), 'utf8')
const moduleUrl = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const compile = value => ts.transpileModule(value, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText
// Real controller logic is retained; the wrapper records its public operations.
const originalControllerUrl = moduleUrl(compile(controllerSource))
const controllerUrl = moduleUrl(`import {createConfirmationController as original} from ${JSON.stringify(originalControllerUrl)};
export let resolutions=[];export function reset(){resolutions=[]}
export function createConfirmationController(){const c=original();return {request:r=>c.request(r),resolve:a=>{resolutions.push(a);return c.resolve(a)}}}`)
const hooksUrl = moduleUrl(`
let slots=[],cursor=0,pending=[];
export function reset(){slots=[];cursor=0;pending=[]}
export function begin(){cursor=0;pending=[]}
export function useRef(value){const i=cursor++;if(!slots[i])slots[i]={current:value};return slots[i]}
export function useState(initial){const i=cursor++;if(!slots[i])slots[i]={value:typeof initial==='function'?initial():initial};return [slots[i].value,v=>{slots[i].value=typeof v==='function'?v(slots[i].value):v}]}
export function useCallback(fn,deps){const i=cursor++;if(!slots[i]||deps.some((v,n)=>!Object.is(v,slots[i].deps[n])))slots[i]={fn,deps};return slots[i].fn}
export function useId(){const i=cursor++;return 'test-id-'+i}
export function useEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((v,n)=>!Object.is(v,old.deps[n])))pending.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:fn()}})}
export function effects(){const queue=pending;pending=[];queue.forEach(fn=>fn())}
export function unmount(){slots.forEach(slot=>slot?.cleanup?.());slots=[];pending=[]}
`)
const jsxUrl = moduleUrl('export const jsx=(type,props)=>({type,props});export const jsxs=jsx;')
const componentUrl = moduleUrl(compile(source)
  .replace("'react'", JSON.stringify(hooksUrl))
  .replace('"react/jsx-runtime"', JSON.stringify(jsxUrl))
  .replace("'./confirmation'", JSON.stringify(controllerUrl))
  .replace("import './confirmationDialog.css';", ''))
const { useConfirmationDialog } = await import(componentUrl)
const hooks = await import(hooksUrl), controller = await import(controllerUrl)
const globals = Object.fromEntries(['window', 'document', 'HTMLElement'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
const nodes = (node, type) => Array.isArray(node) ? node.flatMap(n => nodes(n, type)) : node && typeof node === 'object'
  ? [...(node.type === type ? [node] : []), ...nodes(node.props.children, type)] : []
const text = node => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object'
  ? text(node.props.children) : node == null || typeof node === 'boolean' ? '' : String(node)

// Deterministic React-hook lifecycle and DOM adapter, not a browser rendering test.
function setup({ reduced = false } = {}) {
  hooks.reset(); controller.reset()
  let next = 0, key = 'person-a', latest, otherModal = false
  const timers = new Map(), cleared = [], events = []
  class Element {
    isConnected = true; visible = true; disabled = false; focusCount = 0
    focus() { this.focusCount++; document.activeElement = this }
    getClientRects() { return this.visible ? [{}] : [] }
  }
  globalThis.HTMLElement = Element
  const trigger = new Element(), body = new Element(), cancel = new Element(), accept = new Element()
  const dialog = Object.assign(new Element(), {
    open: false, shown: 0, closed: 0, controls: [cancel, accept],
    showModal() { this.open = true; this.shown++ },
    close() { this.open = false; this.closed++; events.push(() => latest.modal.props.onClose()) },
    contains(element) { return element === cancel || element === accept },
    querySelectorAll() { return this.controls.filter(element => !element.disabled) },
  })
  globalThis.document = { activeElement: trigger, body,
    querySelector: () => otherModal || dialog.open ? dialog : null }
  globalThis.window = {
    setTimeout(callback, delay) { timers.set(++next, { callback, delay }); return next },
    clearTimeout(id) { if (timers.has(id)) cleared.push(timers.get(id)); timers.delete(id) },
    matchMedia: () => ({ matches: reduced }),
  }
  function render(effects = true) {
    hooks.begin(); latest = useConfirmationDialog(key)
    latest.modal.props.ref.current = dialog
    const buttons = nodes(latest.modal, 'button')
    buttons[0].props.ref.current = cancel
    cancel.disabled = buttons[0].props.disabled; accept.disabled = buttons[1].props.disabled
    if (effects) hooks.effects()
    return latest
  }
  render(); render()
  return { render, dialog, trigger, cancel, accept, timers, cleared, events, Element,
    get current() { return latest }, get resolutions() { return controller.resolutions },
    setKey(value, effects = true) { key = value; return render(effects) },
    otherModal(value) { otherModal = value },
    flushEffects() { hooks.effects() },
    flushClose() { while (events.length) events.shift()() },
    tick() { const [id, item] = timers.entries().next().value; timers.delete(id); item.callback(); return render() },
    open(onConfirm = () => {}, title = '退出训练？') {
      latest.ask({ title, message: '尚有未提交的内容。', confirmLabel: '确认退出', onConfirm }); return render()
    },
    click(index, view = latest) { nodes(view.modal, 'button')[index].props.onClick() },
  }
}
test.afterEach(() => {
  hooks.unmount()
  for (const [key, descriptor] of Object.entries(globals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else delete globalThis[key]
  }
})
function keyboard(view, key, shiftKey = false) {
  const event = { key, shiftKey, prevented: false, preventDefault() { this.prevented = true } }
  view.modal.props.onKeyDown(event); return event
}

test('ask opens native modal with initial cancel focus and rejects overlapping requests', () => {
  const e = setup(); e.open()
  assert.equal(e.dialog.open, true); assert.equal(document.activeElement, e.cancel)
  assert.equal(e.current.ask({ title: 'rejected', onConfirm() {} }), undefined)
  assert.match(text(e.render().modal), /退出训练？/); assert.doesNotMatch(text(e.current.modal), /rejected/)
  assert.equal(e.dialog.shown, 1); assert.deepEqual(e.resolutions, [])
})

test('accept closes and restores focus before synchronous business callback, exactly once', () => {
  const e = setup(); let calls = 0
  const original = e.open(() => {
    calls++; assert.equal(e.dialog.open, false); assert.equal(document.activeElement, e.trigger)
  })
  e.click(1); assert.equal(calls, 1); assert.deepEqual(e.resolutions, [true])
  e.click(1, original); e.flushClose(); e.render()
  assert.equal(calls, 1); assert.equal(e.timers.size, 0); assert.deepEqual(e.resolutions, [true])
})

test('cancel consumes false immediately but preserves presentation and native modality for exit', () => {
  const e = setup(); let calls = 0; const view = e.open(() => calls++)
  e.click(0); e.click(0, view)
  const closing = e.render()
  assert.deepEqual(e.resolutions, [false]); assert.equal(calls, 0)
  assert.equal(e.dialog.open, true); assert.equal(closing.modal.props['data-phase'], 'closing')
  assert.match(text(closing.modal), /退出训练？/)
  assert.ok(nodes(closing.modal, 'button').every(b => b.props.disabled))
  assert.equal(e.timers.size, 1); assert.equal([...e.timers.values()][0].delay, 180)
  e.current.ask({ title: 'must not reenter while closing', onConfirm() {} }); e.render()
  assert.doesNotMatch(text(e.current.modal), /must not reenter/)
  e.tick(); e.flushClose()
  assert.equal(e.dialog.open, false); assert.equal(document.activeElement, e.trigger)
  assert.deepEqual(e.resolutions, [false]); e.open(() => {}, 'new request')
  assert.match(text(e.current.modal), /new request/)
})

test('reentrant acceptance and delayed native-close event cannot cancel the new request', () => {
  const e = setup(); let second = 0
  const first = e.open(() => e.current.ask({ title: 'second', message: 'new', confirmLabel: 'yes', onConfirm: () => second++ }))
  e.click(1); e.render(); assert.equal(e.dialog.open, true)
  e.flushClose(); e.render(); assert.match(text(e.current.modal), /second/)
  e.click(1, first); assert.equal(second, 0)
  e.click(1); assert.equal(second, 1); assert.deepEqual(e.resolutions, [true, true])
})

test('identity reset immediately invalidates open request and stale handlers before passive effects', () => {
  const e = setup(); let calls = 0; const old = e.open(() => calls++)
  e.setKey('person-b', false); e.click(1, old); e.flushEffects(); e.render(); e.flushClose()
  assert.equal(calls, 0); assert.equal(e.dialog.open, false); assert.deepEqual(e.resolutions, [false])
  e.open(() => calls++, 'new identity'); e.click(1, old); assert.equal(calls, 0)
  e.click(1); assert.equal(calls, 1)
})

test('reset cancels visual exit timer and even an obsolete fired callback cannot touch new request', () => {
  const e = setup(); let calls = 0; e.open(() => calls++); e.click(0); e.render()
  const obsolete = [...e.timers.values()][0].callback
  e.setKey('person-b'); e.render(); e.flushClose()
  assert.equal(e.timers.size, 0); assert.equal(e.cleared.length, 1)
  e.open(() => calls++, 'new identity'); obsolete(); e.render()
  assert.equal(e.dialog.open, true); assert.match(text(e.current.modal), /new identity/)
  assert.deepEqual(e.resolutions, [false]); e.click(1); assert.equal(calls, 1)
})

test('unmount immediately cancels pending request, prevents stale ask and never confirms', () => {
  const e = setup(); let calls = 0; const view = e.open(() => calls++)
  hooks.unmount(); assert.equal(e.dialog.open, false); assert.deepEqual(e.resolutions, [false])
  e.click(1, view); view.ask({ title: 'late', onConfirm: () => calls++ })
  assert.equal(calls, 0); assert.equal(e.dialog.open, false); assert.equal(e.timers.size, 0)
})

test('unmount during cancellation resolves only once and clears its timer', () => {
  const e = setup(); e.open(); e.click(0)
  const obsolete = [...e.timers.values()][0].callback
  hooks.unmount(); obsolete()
  assert.deepEqual(e.resolutions, [false]); assert.equal(e.timers.size, 0); assert.equal(e.dialog.open, false)
})

test('reduced motion cancels immediately without a timer; accept stays synchronous', () => {
  const e = setup({ reduced: true }); let calls = 0
  e.open(() => calls++); e.click(0); e.render(); e.flushClose()
  assert.equal(e.dialog.open, false); assert.equal(e.timers.size, 0)
  e.open(() => calls++); e.click(1)
  assert.equal(calls, 1); assert.deepEqual(e.resolutions, [false, true])
})

test('Escape cancels once and closing state blocks all keyboard input', () => {
  const e = setup(); let prevented = 0; const view = e.open()
  view.modal.props.onCancel({ preventDefault() { prevented++ } }); e.render()
  view.modal.props.onCancel({ preventDefault() { prevented++ } })
  assert.equal(prevented, 2); assert.deepEqual(e.resolutions, [false]); assert.equal(e.timers.size, 1)
  for (const key of ['Tab', 'Enter', 'Escape']) assert.equal(keyboard(e.current, key).prevented, true)
})

test('explicit Tab trap wraps both ends and handles focus outside or no visible controls', () => {
  const e = setup(); e.open()
  e.accept.focus(); assert.equal(keyboard(e.current, 'Tab').prevented, true); assert.equal(document.activeElement, e.cancel)
  assert.equal(keyboard(e.current, 'Tab', true).prevented, true); assert.equal(document.activeElement, e.accept)
  e.trigger.focus(); keyboard(e.current, 'Tab'); assert.equal(document.activeElement, e.cancel)
  e.trigger.focus(); keyboard(e.current, 'Tab', true); assert.equal(document.activeElement, e.accept)
  e.cancel.focus(); assert.equal(keyboard(e.current, 'Tab').prevented, false)
  e.cancel.visible = false; e.accept.visible = false
  assert.equal(keyboard(e.current, 'Tab').prevented, true)
})

test('focus restoration does not steal focus from another dialog, field or disconnected trigger', () => {
  for (const kind of ['dialog', 'field', 'disconnected']) {
    const e = setup(); e.open(); e.click(0); e.render()
    const external = new e.Element()
    if (kind === 'dialog') e.otherModal(true)
    if (kind === 'field') external.focus()
    if (kind === 'disconnected') e.trigger.isConnected = false
    e.tick(); assert.equal(e.trigger.focusCount, 0)
    if (kind === 'field') assert.equal(document.activeElement, external)
    hooks.unmount()
  }
})

test('unexpected native close cancels immediately and cannot confirm or leave a timer', () => {
  const e = setup(); let calls = 0; const view = e.open(() => calls++)
  e.dialog.open = false; view.modal.props.onClose(); e.render(); e.click(1, view)
  assert.equal(calls, 0); assert.deepEqual(e.resolutions, [false]); assert.equal(e.timers.size, 0)
})

test('scoped visual contract includes motion preference, minimum targets and readable copy', () => {
  assert.match(css, /220ms/); assert.match(css, /180ms/)
  assert.match(css, /prefers-reduced-motion/); assert.match(css, /min-height:\s*48px/)
  assert.match(css, /min-width:\s*44px/); assert.match(css, /font-size:\s*16px/)
  assert.doesNotMatch(source, /fetch\s*\(|localStorage|sessionStorage/)
})
