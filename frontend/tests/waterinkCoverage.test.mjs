import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import postcss from 'postcss'
import { restoreBeforeInkMotionApp } from './helpers/inkMotionBaseline.mjs'

const read = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8')
const [shared,entry,study,admin,app] = await Promise.all(['waterink.css','waterinkEntry.css','waterinkStudy.css','waterinkAdmin.css','App.tsx'].map(read))
const rules = css => { const result=[]; postcss.parse(css).walkRules(rule=>result.push(rule)); return result }
const values = rule => Object.fromEntries(rule.nodes.filter(n=>n.type==='decl').map(n=>[n.prop,n.value]))
const scene = rules(shared).find(rule=>rule.selector.includes('.waterink-page-heading') && rule.selector.endsWith('::before'))

test('common title scenes actually paint the supplied landscape and leave interaction unobstructed',()=>{
  const v=values(scene)
  assert.equal(v.content,"''"); assert.equal(v['pointer-events'],'none')
  assert.match(v['background-image'],/var\(--waterink-heading-wash\),var\(--waterink-art,none\)/)
  assert.equal(v['background-repeat'],'no-repeat')
  for(const name of ['waterink-page-heading','practice-heading','assessment-heading','report-overview','tour-copy','onboarding-copy','beta-support-heading']) assert.ok(scene.selector.includes(`.${name}`),name)
  assert.doesNotMatch(scene.selector,/fulltext|choice|options|textarea|annotation-editor/)
  const wash=rules(shared).find(r=>r.selector==='.waterink-theme')
  assert.match(values(wash)['--waterink-heading-wash'],/\.98.*\.94.*\.70/)
})

// The original public App byte SHA is 1a7c438aa3dc453e2dabd3057fccfbf0b901bc790de0f596b86a693cad6a386d.
// Pin its whitespace-normalized whole-file digest, not an output/ build artifact.
// Thus a fresh checkout can run the same guard without generated QA packages.
const baselineAppDigest='17b0fdb9b8711a530801e4796080ba1d27577b7c9c50fe7282261a9806d816a8'
function restoredAppDigest(input){
  input=restoreBeforeInkMotionApp(input)
  const source=ts.createSourceFile('App.tsx',input,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
  const cuts=[]
  function visit(node){
    if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(source)==='header'){
      const attr=node.openingElement.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(source)==='className')
      if(attr?.initializer&&ts.isStringLiteral(attr.initializer)&&/^waterink-page-heading(?: waterink-summary-heading)?$/.test(attr.initializer.text)){
        cuts.push([node.openingElement.getStart(source),node.openingElement.end],[node.closingElement.getStart(source),node.closingElement.end])
      }
    }
    ts.forEachChild(node,visit)
  }
  visit(source); assert.equal(cuts.length,8)
  let restored=input
  for(const [start,end] of cuts.sort((a,b)=>b[0]-a[0])) restored=restored.slice(0,start)+restored.slice(end)
  return createHash('sha256').update(restored.replace(/\s/g,'')).digest('hex')
}
test('App changes are exactly four semantic title wrappers, not behavior or data changes',()=>{
  assert.equal(restoredAppDigest(app),baselineAppDigest)
})
test('portable App baseline rejects a real handler mutation and an extra display wrapper',()=>{
  assert.ok(app.includes('onCommand={command}'))
  assert.throws(()=>restoredAppDigest(app.replace('onCommand={command}','onCommand={undefined}')),/allowlisted fragment changed/)
  const reviewPage = '<main className="review-page">'
  assert.ok(app.includes(reviewPage))
  assert.throws(()=>restoredAppDigest(app.replace(reviewPage, reviewPage + '<header className="waterink-page-heading"></header>')),/10 !== 8/)
})

test('early return, recovery and both confirmation families get real scene declarations without data-surface dependency',()=>{
  const state=rules(shared).find(r=>r.selector.includes('.auth-forbidden')&&values(r)['background-image'])
  for(const name of ['auth-state','loading-page','tour-loading','route-state','render-recovery','empty-page']) assert.ok(state.selector.includes(`.${name}`))
  assert.doesNotMatch(state.selector,/data-surface/)
  assert.match(values(state)['background-image'],/--waterink-art/)
  const dialog=rules(shared).find(r=>r.selector.includes(".path-confirmation[role='dialog']")&&r.selector.includes('.confirmation-dialog')&&values(r)['background-image'])
  assert.ok(dialog)
  assert.equal(values(dialog)['background-repeat'],'no-repeat')
  // A later shorthand would silently erase the early-state scene.
  for(const rule of rules(shared).filter(r=>r.selector.includes('.auth-state'))) assert.equal(values(rule).background,undefined)
  assert.equal(values(rules(entry).find(r=>r.selector==='.waterink-theme .auth-state')).background,undefined)
})

test('entry scenes do not double-paint auth/about and reading/answer/editor surfaces explicitly stay image-free',()=>{
  assert.doesNotMatch(scene.selector,/auth-intro|about-intro/)
  for(const name of ['auth-intro','about-intro']){
    const own=rules(entry).filter(r=>r.selector===`.waterink-theme .${name}::${name==='about-intro'?'after':'before'}`&&values(r)['background-image'])
    assert.equal(own.length,1); assert.match(values(own[0])['background-image'],/--waterink-heading-wash/)
  }
  const paper=rules(study).find(r=>r.selector.includes('.fulltext-reader')&&values(r)['background-image']==='none')
  for(const name of ['context-layers','choice-option','reasoning-editor','assessment-passage','assessment-options','assessment-survey','recall-board']) assert.ok(paper.selector.includes(`.${name}`),name)
  const adminPaper=rules(admin).find(r=>r.selector.includes('.annotation-packet')&&values(r)['background-image']==='none')
  assert.ok(adminPaper.selector.includes('.knowledge-evidence'))
  assert.doesNotMatch(study,/path-section-heading[^}]*background-image/)
})

test('all five management headings get one scene but nested previews and revision tables do not',()=>{
  const heading=rules(admin).find(r=>r.selector.includes('> header')&&values(r)['background-image'])
  assert.match(heading.selector,/content-admin-page.*knowledge-workbench.*ai-review-workbench/)
  assert.ok(heading.selector.endsWith('> header'))
  assert.doesNotMatch(heading.selector,/annotation-packet|comparison|quality|evidence/)
  assert.match(values(heading)['background-image'],/--waterink-heading-wash/)
  const form=rules(admin).find(r=>r.selector.includes('table,textarea,input,select')&&values(r)['background-image']==='none')
  assert.ok(form)
})

test('no new external media, moving scenery, hidden states, answer geometry or artificial grade styling',()=>{
  for(const css of [shared,entry,study,admin]){
    assert.doesNotMatch(css,/@import|https?:|background-attachment\s*:\s*fixed|parallax|letter-spacing\s*:\s*-/)
    assert.match(css,/\.waterink-theme/)
  }
  assert.match(shared,/prefers-reduced-motion:reduce/)
  assert.match(shared,/safe-area-inset-bottom/)
  assert.match(study,/\.text-token \{[^}]*min-width: 24px;[^}]*min-height: 44px/)
  assert.match(entry,/min-height: 48px; font-size: 16px/)
  assert.match(entry,/\.beta-support a \{ display: inline-flex; align-items: center; min-height: 44px/)
  assert.match(admin,/font-size: 16px/)
})
