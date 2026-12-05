import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
const dataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
// Test router control flow with a deterministic history and hook lifecycle.
// This does not replace real-browser focus or HTML dialog verification.
const reactUrl = dataModule(`
let effects=[];
export function reset(){effects=[]}
export function useRef(value){return {current:value}}
export function useState(value){return [typeof value==='function'?value():value,()=>{}]}
export function useCallback(fn){return fn}
export function useEffect(fn){effects.push(fn)}
export function mount(){return effects.map(fn=>fn()).filter(Boolean)}
`)
const dialogUrl = dataModule(`
let pending=null;
export function reset(){pending=null}
export function current(){return pending}
export function finish(accepted){const request=pending;pending=null;if(accepted)request?.onConfirm()}
export function useConfirmationDialog(){return {ask(next){if(!pending)pending=next},modal:'test-modal'}}
`)
const navigationUrl = dataModule(compile(await readFile(new URL('../src/navigation.ts', import.meta.url), 'utf8')))
const source = await readFile(new URL('../src/usePageRoute.ts', import.meta.url), 'utf8')
const hookUrl = dataModule(compile(source).replace("'react'", JSON.stringify(reactUrl)).replace("'./navigation'", JSON.stringify(navigationUrl)).replace("'./components/ConfirmationDialog'", JSON.stringify(dialogUrl)))
const { usePageRoute } = await import(hookUrl)
const lifecycle = await import(reactUrl), dialog = await import(dialogUrl)
const previous = Object.fromEntries(['window','location','history'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))
function setup(hash='#/home') {
  lifecycle.reset();dialog.reset()
  const listeners = new Map(), queue = [], emitted = [], entries = [{hash,state:{wenyanIndex:0}}]
  let position=0
  const location = {hash,href:`http://synthetic.local/${hash}`}
  const history = {
    get state(){return entries[position].state},
    replaceState(state,_title,next){entries[position]={state,hash:next.startsWith('#')?next:hash};location.hash=entries[position].hash},
    pushState(state,_title,next){entries.splice(position+1);entries.push({state,hash:next});position++;location.hash=next},
    go(delta){const target=position+delta;if(target<0||target>=entries.length)return;position=target;location.hash=entries[position].hash;queue.push('popstate','hashchange')},
  }
  globalThis.window={addEventListener(name,fn){listeners.set(name,fn)},removeEventListener(name){listeners.delete(name)},dispatchEvent(event){emitted.push(event.type);listeners.get(event.type)?.(event);return true}}
  globalThis.location=location;globalThis.history=history
  const risk={current:null}, router=usePageRoute(risk), cleanup=lifecycle.mount()
  function flush(){let cap=20;while(queue.length){assert.ok(cap-->0,'history must settle');listeners.get(queue.shift())?.()}}
  return {risk,router,history,location,flush,listeners,emitted,cleanup:()=>cleanup.forEach(fn=>fn())}
}
test.afterEach(()=>{for(const key of Object.keys(previous)){if(previous[key])Object.defineProperty(globalThis,key,previous[key]);else delete globalThis[key]}})
test('dirty navigation waits for explicit confirmation and cancellation retains the route',()=>{
  const e=setup();e.risk.current='dirty'
  assert.equal(e.router.setPage('review'),false)
  assert.equal(e.location.hash,'#/home');assert.match(dialog.current().message,/当前选项或理由/)
  dialog.finish(false);assert.equal(e.location.hash,'#/home')
  e.router.setPage('review');dialog.finish(true);assert.equal(e.location.hash,'#/review')
  dialog.finish(true);assert.equal(e.history.state.wenyanIndex,1)
})
test('working state never navigates, and an operation starting during confirmation also blocks departure',()=>{
  const e=setup();e.risk.current='working';e.router.setPage('review');dialog.finish(true)
  assert.equal(e.location.hash,'#/home')
  e.risk.current='dirty';e.router.setPage('review');e.risk.current='working';dialog.finish(true)
  assert.equal(e.location.hash,'#/home')
})
test('only accepted internal commits notify ancillary route consumers',()=>{
  const e=setup()
  e.risk.current='dirty';e.router.setPage('review')
  assert.deepEqual(e.emitted,[])
  dialog.finish(false);assert.deepEqual(e.emitted,[])
  e.router.setPage('review');dialog.finish(true)
  assert.deepEqual(e.emitted,['wenyan:route-change'])
  e.risk.current=null;e.router.setPage('profile',undefined,true)
  assert.deepEqual(e.emitted,['wenyan:route-change','wenyan:route-change'])
  e.router.setPage('profile');assert.equal(e.emitted.length,2)
})
test('uncertain navigation explains recovery and never resends a command',()=>{
  const e=setup();e.risk.current='uncertain';e.router.setPage('profile')
  assert.match(dialog.current().message,/不会自动重试/)
  dialog.finish(true);assert.equal(e.location.hash,'#/profile')
})
test('browser back restores the draft route on cancel and travels once after confirmation',()=>{
  const e=setup();e.router.setPage('review');e.router.setPage('profile');e.risk.current='dirty'
  e.history.go(-1);e.flush();assert.equal(e.location.hash,'#/profile')
  dialog.finish(false);assert.equal(e.location.hash,'#/profile')
  e.history.go(-1);e.flush();dialog.finish(true);e.flush()
  assert.equal(e.location.hash,'#/review');assert.equal(dialog.current(),null)
  e.risk.current=null;e.history.go(1);e.flush();assert.equal(e.location.hash,'#/profile')
})
test('an immediate history confirmation waits for restoration before traveling',()=>{
  const e=setup();e.router.setPage('review');e.router.setPage('profile');e.risk.current='dirty'
  e.history.go(-1);e.listeners.get('popstate')();dialog.finish(true);e.flush()
  assert.equal(e.location.hash,'#/review');assert.equal(dialog.current(),null)
})
test('refresh protection remains native beforeunload but in-app navigation has no blocking JS dialogs',()=>{
  const e=setup();let blocked=false;e.risk.current='dirty'
  e.listeners.get('beforeunload')({preventDefault(){blocked=true},returnValue:null});assert.equal(blocked,true)
  assert.doesNotMatch(source,/window\.(confirm|alert)\(/)
  e.cleanup();assert.equal(e.listeners.size,0)
})

test('about navigation obeys dirty, working and unknown-write guards',()=>{
  const e=setup('#/practice')
  e.risk.current='dirty';assert.equal(e.router.setPage('about'),false)
  dialog.finish(false);assert.equal(e.location.hash,'#/practice')
  e.risk.current='working';e.router.setPage('about');dialog.finish(true)
  assert.equal(e.location.hash,'#/practice')
  e.risk.current='uncertain';e.router.setPage('about')
  assert.match(dialog.current().message,/不会自动重试/)
  dialog.finish(true);assert.equal(e.location.hash,'#/about')
  e.risk.current=null;e.router.setPage('home');assert.equal(e.location.hash,'#/home')
})
