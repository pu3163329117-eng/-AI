import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
const read = name => readFile(new URL(`../src/${name}`,import.meta.url),'utf8')
const css = await read('waterinkAdmin.css')
test('operational theme targets actual editor hooks and preserves readable compact controls',async()=>{
  const app=await read('App.tsx'), workbench=await read('components/KnowledgeWorkbench.tsx')
  assert.match(app,/className="content-admin-page"/)
  assert.match(workbench,/className="editor-tabs"/)
  assert.match(css,/\.content-admin-page/)
  assert.match(css,/\.editor-tabs/)
  assert.match(css,/:is\(button,summary\) \{ min-width: 44px/)
  assert.match(css,/:is\(input,select,textarea\).*border-color: #818a7c.*font-size: 16px/)
  assert.doesNotMatch(css,/!important|url\(|display:\s*none/)
})
