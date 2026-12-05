import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { restoreBeforeWaterinkApp } from './helpers/waterinkBaseline.mjs'

const app = await readFile(new URL('../src/App.tsx',import.meta.url),'utf8')
const hash = text => createHash('sha256').update(text).digest('hex')
const restoredHash = hash(restoreBeforeWaterinkApp(app))
test('exact confirmation allowlist rejects a changed state invalidation guard',()=>{
  assert.throws(()=>restoreBeforeWaterinkApp(app.replace('if (working || operationLock.current || pendingRef.current) return\n    if (!dirty)', 'if (false) return\n    if (!dirty)')), /allowlisted fragment changed/)
})
test('business mutations outside the allowlist still alter the protected baseline',()=>{
  for (const [before,after] of [
    ["adminLessonApi.update(activeId, payload, selectedLesson!.review!.content_version)","adminLessonApi.update(activeId, payload, 'wrong-version')"],
    ['function displayActivityDate(', 'function changedActivityDate('],
    ['onCommand={command}', 'onCommand={undefined}'],
    ['const working = saving || reviewing || publishing || detailLoading','const working = saving'],
  ]) {
    assert.ok(app.includes(before), before)
    if (before !== 'function displayActivityDate(') assert.throws(() => restoreBeforeWaterinkApp(app.replace(before,after)), /allowlisted fragment changed/)
    else assert.notEqual(hash(restoreBeforeWaterinkApp(app.replace(before,after))),restoredHash,before)
  }
})
