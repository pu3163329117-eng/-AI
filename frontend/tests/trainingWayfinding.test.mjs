import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { importSource } from './import-source.mjs'
import { restoreBeforeFeedbackActionApp,restoreBeforeFeedbackActionMain } from './helpers/feedbackActionBaseline.mjs'
const {trainingNextStep}=await importSource('trainingWayfinding.ts')
const session=extra=>({stage:'CORE',completed:false,transfer_ready:false,summary_ready:false,deferred:false,learning_trace:{stages:{CORE:{first_attempt:null}}},...extra})
test('initial orientation names actual choices instead of treating word clicks as answers',()=>{
  const v=trainingNextStep(session(),null,false,false,false)
  assert.equal(v.target,'training-question');assert.match(v.detail,/点字不等于作答/)
  assert.equal(trainingNextStep(session(),'合成选择',false,false,false).mode,'question')
})
test('dirty, mismatched and legacy judgments direct to evidence without saving or scoring',()=>{
  for(const s of [session({learning_trace:undefined}),session({learning_trace:{stages:{CORE:{first_attempt:{}}}}}),session({reasoning_graph:{conclusion:'另一个'}})]){
    assert.equal(trainingNextStep(s,'已选',true,false,false).target,'reasoning-title')
  }
  const v=trainingNextStep(session({learning_trace:undefined,reasoning_graph:{conclusion:'已选'}}),'已选',false,false,false)
  assert.equal(v.target,'training-question');assert.match(v.detail,/不等于推理已被审核/)
  const legacy = trainingNextStep(session({learning_trace:undefined}), '已选', false, false, false)
  assert.match(legacy.detail,/手写理由选填/);assert.doesNotMatch(legacy.detail,/至少5|必须填写/)
})
test('unknown operation dominates busy and progression; busy never recommends another command',()=>{
  const s=session({transfer_ready:true})
  assert.equal(trainingNextStep(s,'x',false,true,true).target,'command-recovery-title')
  assert.equal(trainingNextStep(s,'x',false,true,false).mode,'waiting')
})
test('ready, deferred, completed and transfer states remain service-owned',()=>{
  for(const ready of [{transfer_ready:true},{summary_ready:true,stage:'TRANSFER'}]){
    assert.equal(trainingNextStep(session(ready),'x',true,false,false).target,'reasoning-title')
    assert.match(trainingNextStep(session(ready),'x',true,false,false).detail,/不会替你保存或丢弃草稿/)
  }
  assert.equal(trainingNextStep(session({transfer_ready:true}),'x',false,false,false).target,'training-feedback')
  assert.match(trainingNextStep(session({summary_ready:true,stage:'TRANSFER'}),'x',false,false,false).title,/总结/)
  assert.equal(trainingNextStep(session({deferred:true}),null,false,false,false).target,'training-tools')
  assert.equal(trainingNextStep(session({completed:true}),null,false,true,true),null)
})
test('new UI additions undo exactly to original complete App and main without changing old fixtures',async()=>{
  const app=await readFile(new URL('../src/App.tsx',import.meta.url),'utf8')
  const hash=t=>createHash('sha256').update(t).digest('hex')
  assert.equal(hash(restoreBeforeFeedbackActionApp(app)),'10bb35999a12a8e365ba3f21e1e0fc657bffd8dc01165618465b67511f83eb86')
  assert.throws(()=>restoreBeforeFeedbackActionApp(app.replace('onCommand={command}','onCommand={undefined}')),/allowlisted fragment changed/)
  assert.throws(()=>restoreBeforeFeedbackActionApp(app.replace('renderSummary={summary =>','renderSummary={other =>')),/allowlist(?:ed fragment)? changed/)
  const main=await readFile(new URL('../src/main.tsx',import.meta.url),'utf8')
  assert.throws(()=>restoreBeforeFeedbackActionMain(main+"import './feedbackLayout.css'\n"),/allowlist changed/)
})
