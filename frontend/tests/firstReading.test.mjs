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
  'const learningPathApi = globalThis.guidePlans;').replace(/import \{ startFirstReading \} from ['"].*?['"];/,
  'const startFirstReading = globalThis.guideTraining.firstReading;')
const active = () => true
async function fixture(t, tour = {}, plans = {}, training = {}) {
  const records = new Map()
  t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network') })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
    getItem:key => records.get(key) ?? null, setItem:(key,value) => records.set(key,value), removeItem:key => records.delete(key),
  }})
  globalThis.guideTour = tour
  globalThis.guidePlans = plans
  globalThis.guideTraining = training
  t.after(() => {
    if(previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
    delete globalThis.guideTour; delete globalThis.guidePlans; delete globalThis.guideTraining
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

test('a fresh guide needs no recommendation and a lost response resumes the same canonical first reading', async t => {
  let count = 0
  const guide = await fixture(t, {}, {}, {firstReading: async profile => {
    assert.equal(profile,'A')
    if (++count === 1) throw Error('response lost')
    return 'session'
  }})
  await assert.rejects(guide.launchGuide('A', [], active), /response lost/)
  assert.deepEqual(guide.loadGuideRecord('A'), {phase:'start'})
  assert.equal(await guide.launchGuide('A', [], active),'session')
  assert.equal(await guide.launchGuide('A', [], active),'session')
  assert.equal(count,2)
})

test('legacy unconfirmed task resumes with its original receipt, never starting another lesson', async t => {
  const keys = []
  const guide = await fixture(t, {}, {start:async (profile,task,key) => {
    keys.push(key)
    if(keys.length === 1) throw Error('response lost')
    return {session_id:'session',session:{profile_id:profile},task:{id:task,lesson_id:'lesson'}}
  }})
  guide.storeGuideRecord('A', {phase:'task',id:'T1'})
  const lessons=[{id:'lesson'}]
  await assert.rejects(guide.launchGuide('A',lessons,active), /response lost/)
  assert.equal(await guide.launchGuide('A',lessons,active),'session')
  assert.deepEqual(keys,['first-reading-v1-start-T1','first-reading-v1-start-T1'])
})

test('genuine stage exhaustion leaves the guide available for retry, never completing or skipping it',async t=>{
  let calls=0
  const guide=await fixture(t, {}, {}, {firstReading:async()=>{
    if (++calls===1) throw Error('NEXT_LESSON_NOT_FOUND')
    return 'later'
  }})
  assert.equal(await guide.launchGuide('A',[],active),null)
  assert.equal(guide.loadGuideRecord('A'),null)
  assert.equal(await guide.launchGuide('A',[],active),'later')
})

test('the guide API uses the real training contract and refuses a receipt from a different profile',async t=>{
  const api = await readFile(new URL('../src/firstReadingApi.ts', import.meta.url),'utf8')
  const fixture = ts.transpileModule(api,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText
    .replace(/import \{ validateResponse \} from .*?;/,'const validateResponse = globalThis.guideCheck;')
    .replace(/import \{ RequestError, requestJson \} from .*?;/,'const RequestError=Error, requestJson=globalThis.guideRequest;')
    .replace('import.meta.env.VITE_API_ROOT','undefined')
  let owner='B'
  globalThis.guideRequest=async (path,init)=>{
    assert.equal(path,'/api/v1/training/sessions');assert.equal(init.method,'POST')
    assert.deepEqual(JSON.parse(init.body),{profile_id:'A',entry:'FIRST_READING'})
    return {session_id:'real-id',session:{profile_id:owner}}
  }
  globalThis.guideCheck=(path,data,method)=>method==='POST' && path==='/api/v1/training/sessions' && data.session_id==='real-id'
  t.after(()=>{delete globalThis.guideRequest;delete globalThis.guideCheck})
  const {startFirstReading}=await import('data:text/javascript;base64,'+Buffer.from(fixture).toString('base64'))
  await assert.rejects(startFirstReading('A'),/INVALID_RESPONSE/)
  owner='A'
  assert.equal(await startFirstReading('A'),'real-id')
})
