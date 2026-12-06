import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const bundle = await build({
  entryPoints:[fileURLToPath(new URL('../src/studyLibraryApi.ts',import.meta.url))],
  bundle:true, write:false, platform:'node', format:'cjs', define:{'import.meta.env.VITE_API_ROOT':'""'},
})
const module = {exports:{}}
new Function('module','exports','require',bundle.outputFiles[0].text)(module,module.exports,createRequire(import.meta.url))
const {readLibrary,readProfile,studyLibraryApi}=module.exports
const state={profile_id:'a',bookmarks:[{lesson_id:'lesson',title:'《岳阳楼记》',version:3}],deleted_bookmarks:{other:2},
  notes:[{id:'note',text:'“归”指归依。',lesson_id:null,title:null,version:1}]}
const profile={id:'a',display_name:'青禾',school_stage:'JUNIOR',total_points:0,completed_levels:0}

test('personal data responses must belong to the active profile',()=>{
  assert.equal(readLibrary(state,'a'),state)
  assert.equal(readProfile({profile},'a'),profile)
  assert.throws(()=>readLibrary(state,'b'),/INVALID_RESPONSE/)
  assert.throws(()=>readProfile({profile},'b'),/INVALID_RESPONSE/)
  assert.throws(()=>readLibrary({...state,deleted_bookmarks:{other:-1}},'a'),/INVALID_RESPONSE/)
  assert.throws(()=>readLibrary({...state,notes:[{...state.notes[0],version:0}]},'a'),/INVALID_RESPONSE/)
  assert.throws(()=>readLibrary({...state,notes:[{...state.notes[0],title:'错配的关联篇目'}]},'a'),/INVALID_RESPONSE/)
})

test('owned writes carry versions, stable note key and previous nickname',async t=>{
  const calls=[]
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    calls.push({url,method:init.method,body:init.body&&JSON.parse(init.body),credentials:init.credentials})
    return Response.json(init.method==='PATCH'?{profile}:state)
  })
  await studyLibraryApi.bookmark('a','lesson/a',2)
  await studyLibraryApi.removeBookmark('a','lesson/a',3)
  await studyLibraryApi.saveNote('a','note','草稿',null,0)
  await studyLibraryApi.saveNote('a','note','草稿',null,0)
  await studyLibraryApi.removeNote('a','note',1)
  await studyLibraryApi.rename('a','原昵称','青禾')
  assert.ok(calls.every(c=>c.credentials==='same-origin'))
  assert.equal(calls[0].url,'/api/v1/profiles/a/study-library/bookmarks/lesson%2Fa')
  assert.deepEqual(calls[0].body,{expected_version:2})
  assert.match(calls[1].url,/expected_version=3$/)
  assert.deepEqual(calls[2],calls[3])
  assert.deepEqual(calls[2].body,{text:'草稿',lesson_id:null,expected_version:0})
  assert.match(calls[4].url,/expected_version=1$/)
  assert.deepEqual(calls[5].body,{display_name:'青禾',expected_display_name:'原昵称'})
})


test('offline-compatible browser crypto generates the canonical RFC 4122 v4 note key',()=>{
  const {newNoteId}=module.exports
  const fallback={getRandomValues:bytes=>bytes.fill(255)}
  assert.equal(newNoteId(fallback),'ffffffff-ffff-4fff-bfff-ffffffffffff')
  assert.equal(newNoteId({randomUUID:()=>'12345678-1234-4567-a890-123456789012'}),'12345678-1234-4567-a890-123456789012')
})
