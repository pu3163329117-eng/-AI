import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

// Run the actual orchestration against isolated in-memory receipts, a tour API
// with the server's one-step limit, and two independent learner profiles.
const source = await readFile(new URL('../src/firstReading.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {compilerOptions: {
  module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
}}).outputText.replace(/import \{ experienceTourApi \} from ['"].*?['"];/,
  'const experienceTourApi = globalThis.guideTour;').replace(/import \{ learningPathApi \} from ['"].*?['"];/,
  'const learningPathApi = globalThis.guidePlans;')
const active = () => true
async function fixture(t, tour = {}, plans = {}) {
  const records = new Map()
  t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network') })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
    getItem:key => records.get(key) ?? null, setItem:(key,value) => records.set(key,value), removeItem:key => records.delete(key),
  }})
  globalThis.guideTour = tour
  globalThis.guidePlans = plans
  t.after(() => {
    if(previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
    delete globalThis.guideTour; delete globalThis.guidePlans
  })
  return import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64') + '#' + encodeURIComponent(t.name))
}

test('skip writes only tour progress, reconciles a lost response and leaves the other learner untouched', async t => {
  let step = 0, done = false, lose = true
  const writes = []
  const guide = await fixture(t, {
    get:async () => ({step,completed:done}),
    save:async (next,complete) => {
      assert.ok(next <= step+1)
      if(complete) assert.equal(step,3)
      step=next; done=complete; writes.push([step,done])
      if(lose) { lose=false; throw Error('response lost') }
      return {step,completed:done}
    },
  })
  await assert.rejects(guide.completeGuide('A',true,active), /response lost/)
  assert.equal(guide.loadGuideRecord('A').phase, 'finish')
  await guide.completeGuide('A',true,active)
  assert.deepEqual(writes, [[1,false],[2,false],[3,false],[3,true]])
  assert.equal(guide.loadGuideRecord('A').phase,'done')
  assert.equal(guide.loadGuideRecord('B'), null)
})

test('first task is selected from this stage and an unknown start uses its original receipt key', async t => {
  const keys = []
  let plan = null
  const guide = await fixture(t, {}, {
    recommendations:async () => plan,
    generate:async (profile,level,key,sameStageOnly) => {
      assert.equal(sameStageOnly,true)
      plan = {tasks:[{id:'T0',lesson_id:'other',status:'READY'},{id:'T1',lesson_id:'lesson',status:'READY'}]}
      return plan
    },
    start:async (profile,task,key) => {
      assert.equal(task,'T1'); keys.push(key)
      if(keys.length===1) throw Error('response lost')
      return {session_id:'session',session:{profile_id:profile},task:{id:task,lesson_id:'lesson'}}
    },
  })
  const lessons = [{id:'lesson'}]
  await assert.rejects(guide.launchGuide('A',lessons,active), /response lost/)
  assert.equal(await guide.launchGuide('A',lessons,active),'session')
  assert.equal(await guide.launchGuide('A',lessons,active),'session')
  assert.equal(keys.length,2); assert.equal(keys[0],keys[1])
})

test('an existing plan with no usable task starts no session and is never regenerated', async t => {
  const guide = await fixture(t, {}, {recommendations:async () => ({tasks:[]})})
  assert.equal(await guide.launchGuide('A',[],active),null)
  assert.equal(await guide.completeGuide('A',false,active),true)
  assert.equal(guide.loadGuideRecord('A').phase,'done')
})
