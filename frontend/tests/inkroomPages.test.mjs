import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { restoreBeforeWaterinkApp, restoreBeforeWaterinkMain } from './helpers/waterinkBaseline.mjs'
import { restoreBeforeInkMotionHome } from './helpers/inkMotionBaseline.mjs'
import { restoreBeforeBetaReadinessTypes } from './helpers/betaReadinessBaseline.mjs'
import { restoreGuidedEvidence } from './helpers/guidedEvidenceBaseline.mjs'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')
const baseline = JSON.parse(await read('./fixtures/inkroomPages.baseline.json'))
const hash = text => createHash('sha256').update(text).digest('hex')
const app = await read('../src/App.tsx')
const css = await read('../src/inkroomPages.css')

// WATERINK-COVERAGE adds only these four semantic wrappers. Restore their
// complete lines before the older, separately tested allowlist restoration;
// keep the historical fixture/hash exact rather than blessing a new baseline.
function restoreBeforeCoverageHeaders(text) {
  const source=ts.createSourceFile('App.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
  const cuts=[]
  const lineRange=node=>{
    const start=text.lastIndexOf('\n',node.getStart(source)-1)+1
    const newline=text.indexOf('\n',node.end)
    assert.match(text.slice(start,node.getStart(source)),/^\s*$/)
    assert.match(text.slice(node.end,newline<0?text.length:newline),/^\s*$/)
    return [start,newline<0?text.length:newline+1]
  }
  function visit(node){
    if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(source)==='header'){
      const attr=node.openingElement.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(source)==='className')
      if(attr?.initializer&&ts.isStringLiteral(attr.initializer)&&/^waterink-page-heading(?: waterink-summary-heading)?$/.test(attr.initializer.text))cuts.push(lineRange(node.openingElement),lineRange(node.closingElement))
    }
    ts.forEachChild(node,visit)
  }
  visit(source);assert.equal(cuts.length,8)
  for(const[start,end]of cuts.sort((a,b)=>b[0]-a[0]))text=text.slice(0,start)+text.slice(end)
  return text
}

test('historical page baseline stays exact outside declared waterink presentation and separately tested admin dialogs', () => {
  const oldScope = "page === 'home' || page === 'training' ? ' inkroom-formal' : ''"
  const newScope = "page !== 'admin' ? ' inkroom-formal' : ''}${!['home', 'training', 'admin'].includes(page) ? ' inkroom-pages' : ''"
  assert.ok(app.includes(newScope))
  assert.equal(hash(restoreBeforeCoverageHeaders(restoreBeforeWaterinkApp(app)).replace(newScope, oldScope)), baseline['App.tsx'])
})
test('entry adds only the local learner stylesheet, without changing providers or identity', async () => {
  const main = await read('../src/main.tsx')
  assert.equal(hash(restoreBeforeWaterinkMain(main).replace("import './inkroomPages.css'\n", '')), baseline['main.tsx'])
})
test('API contracts auth route draft training home dialog and feedback sources remain byte-identical', async () => {
  for (const [path, digest] of Object.entries(baseline)) {
    if (['App.tsx', 'main.tsx'].includes(path)) continue
    const content = await read('../src/' + path)
    assert.equal(hash(path === 'components/ReadingHomePage.tsx' ? restoreBeforeInkMotionHome(content) : path === 'types.ts' ? restoreBeforeBetaReadinessTypes(content) : restoreGuidedEvidence(path,content)), digest, path)
  }
})
test('learner styling is scoped and uses no remote assets or condensed character spacing', () => {
  assert.doesNotMatch(css, /url\(|@import|!important|letter-spacing:\s*-/)
  for (const line of css.split('\n')) {
    if (line.includes('{') && !/^\s*(\/\*|@|\.|\*)/.test(line)) assert.fail('Unexpected unscoped selector: ' + line)
    if (line.trim().startsWith('.')) assert.ok(line.trim().startsWith('.inkroom-pages'), line)
  }
  assert.match(css, /prefers-reduced-motion: reduce/)
})
test('learner pages define paper groups and responsive actions without hiding content', () => {
  assert.match(css, /\.inkroom-pages \.practice-controls button.*min-height: 44px/)
  assert.match(css, /\.inkroom-pages \.profile-form input\[type="text"\].*font-size: 16px/)
  assert.match(css, /\.inkroom-pages \.report-totals \{ grid-template-columns: minmax\(0,1fr\)/)
  assert.doesNotMatch(css, /display:\s*none|visibility:\s*hidden|max-height:\s*0/)
})
test('local QA configuration excludes private env proxies public hosts and remote deployment', async () => {
  const config = await read('../vite.inkroom.pages.config.ts')
  assert.match(config, /envDir: false/)
  assert.match(config, /host: '127\.0\.0\.1', port: 5182, strictPort: true, hmr: false/)
  assert.doesNotMatch(config, /proxy:|0\.0\.0\.0|https?:\/\//)
})
test('numeric skill rates and catalogue indices cannot wrap digits into misleading values', () => {
  assert.match(css, /\.skill-row > b \{[^}]*white-space: nowrap/)
  assert.match(css, /\.practice-plan-index \{[^}]*white-space: nowrap/)
  assert.match(css, /grid-template-columns: minmax\(140px,1fr\) minmax\(120px,260px\) max-content/)
  assert.match(css, /\.inkroom-pages \.skill-row \{ grid-template-columns: minmax\(0,1fr\) max-content/)
})
test('secondary hover keeps ink text when the old global hover sets white on a new paper background', () => {
  assert.match(css, /\.inkroom-pages \.button-secondary:not\(:disabled\):hover \{ color: var\(--inkroom-ink\); background: #ecefe7/)
})
