import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const bundle = await build({
  entryPoints:[fileURLToPath(new URL('../src/components/ReadingLibrary.tsx', import.meta.url))],
  bundle:true, write:false, format:'cjs', platform:'node', packages:'external', loader:{'.css':'empty'},
  jsx:'automatic', define:{'import.meta.env.VITE_API_ROOT':'""'},
})
const module = {exports:{}}
new Function('module','exports','require',bundle.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url))
const { LibraryEntries, filterEntries, readEntries } = module.exports
const filters = {source:'', genre:'', point:'', difficulty:'', query:''}
const first = {id:'lesson-a',title:'辨析词义',source:'《甲》',difficulty:'基础',estimated_minutes:8,summary:'根据人物行动选择依据。',
  reading_genre:'传记',opening_line:'甲自齐归。',opening_scope:'EXCERPT',study_points:['行动线索']}
const second = {...first,id:'lesson-b',title:'辨析语气',source:'《乙》',reading_genre:'书信',difficulty:'进阶',study_points:['语气'],opening_line:'乙闻之。'}
const entries = [first,second]

test('library searches opening and titles and intersects all four real filter values', () => {
  assert.deepEqual(filterEntries(entries,{...filters,query:'  自齐    辨析  ',source:'《甲》',genre:'传记',point:'行动线索',difficulty:'基础'}),[first])
  assert.deepEqual(filterEntries(entries,{...filters,query:'自齐',genre:'书信'}),[])
  assert.deepEqual(filterEntries(entries,{...filters,query:'语气'}),[second])
  assert.deepEqual(filterEntries(entries,filters),entries)
})

test('catalogue rejects invalid metadata, retains scope and uses real durations', () => {
  assert.deepEqual(readEntries({lessons:entries}),entries)
  assert.throws(()=>readEntries({lessons:[{...first,study_points:'wrong'}]}))
  assert.throws(()=>readEntries({lessons:[{...first,opening_scope:'made_up'}]}))
  const html = renderToStaticMarkup(h(LibraryEntries,{entries,starting:true,onStartLesson:()=>assert.fail('render must never create a lesson')}))
  for (const text of ['选段开篇','甲自齐归。','约 8 分钟','考点 · 行动线索','开始训练 · 《甲》 · 辨析词义','筛选篇目']) assert.ok(html.includes(text),text)
  assert.equal((html.match(/disabled=""/g)??[]).length,2)
})
