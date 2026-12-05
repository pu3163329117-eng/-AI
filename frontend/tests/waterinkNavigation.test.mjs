import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/components/WaterinkNavigation.tsx', import.meta.url), 'utf8')
const css = await readFile(new URL('../src/waterink.css', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
const tabSource = await readFile(new URL('../src/learnerNavigation.ts', import.meta.url), 'utf8')
const tabs = {exports:{}}
new Function('exports', ts.transpileModule(tabSource,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(tabs.exports)
const module = { exports: {} }
const jsx = (type, props) => ({ type, props: props ?? {} })
new Function('require','exports',compiled)(name => {
  if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx }
  if (name === '../learnerNavigation') return tabs.exports
  if (name === '../navigation') return { routeHash: ({page}) => `#/${page}`, pageLabels: { skills: '能力地图', assessment: '能力试测', report: '学习报告', about: '关于我们', admin: '教研工作台' } }
  throw Error(name)
}, module.exports)
function nodes(node) { return !node || typeof node !== 'object' ? [] : [node,...[node.props?.children].flat(4).flatMap(nodes)] }
function render(page='home',hasProfile=true) {
  const navigated=[]
  const tree=module.exports.WaterinkMobileNavigation({page,hasProfile,onNavigate:target=>navigated.push(target)})
  return {tree,navigated,links:nodes(tree).filter(node=>node.type==='a')}
}
function click(link, patch={}) {
  const event={prevented:false,preventDefault(){this.prevented=true},...patch}
  link.props.onClick(event); return event
}
test('mobile four destinations preserve the existing route addresses',()=>{
  const e=render()
  assert.deepEqual(e.links.map(link=>link.props.children[1].props.children),['今日','选文','复习','我的'])
  assert.deepEqual(e.links.map(link=>link.props.href),['#/home','#/practice','#/review','#/profile'])
  assert.equal(click(e.links[2]).prevented,true)
  assert.deepEqual(e.navigated,['review'])
})
test('modified links retain browser semantics without bypassing normal guarded clicks',()=>{
  for (const modifier of ['ctrlKey','metaKey','shiftKey','altKey']) {
    const e=render(); assert.equal(click(e.links[1],{[modifier]:true}).prevented,false); assert.deepEqual(e.navigated,[])
  }
  assert.doesNotMatch(source,/location\.|history\.|localStorage|fetch\(|\.click\(/)
})
test('missing profile disables private primary entries without becoming a new permission gate',()=>{
  const e=render('onboarding',false)
  for(const link of e.links.slice(1)){assert.equal(link.props['aria-disabled'],true);assert.equal(link.props.tabIndex,-1);assert.equal(click(link).prevented,true)}
  assert.deepEqual(e.navigated,[])
  assert.equal(e.links[0].props['aria-current'],'location')
})
test('secondary destinations group under my; training and assessment retain the four learner tabs',()=>{
  for(const page of ['skills','report','about','admin']) assert.equal(render(page).links[3].props['aria-current'],'location')
  for(const page of ['training','assessment']) assert.equal(render(page).tree.props['data-focused'],'false')
  assert.match(css,/\.waterink-mobile-nav\[data-focused='true'\]/)
})
test('my hub exposes management only when already authorized',()=>{
  const targets=adminAllowed=>nodes(module.exports.WaterinkProfileLinks({adminAllowed,onNavigate(){}})).filter(n=>n.type==='a').map(n=>n.props.href)
  assert.deepEqual(targets(false),['#/skills','#/assessment','#/report','#/review','#/about'])
  assert.ok(targets(true).includes('#/admin'))
})
test('support-only label changes presentation, never grants entry or bypasses guarded navigation',()=>{
  const navigated=[]
  const renderHub=adminAllowed=>nodes(module.exports.WaterinkProfileLinks({adminAllowed,adminLabel:'用户反馈',onNavigate:page=>navigated.push(page)})).filter(n=>n.type==='a')
  assert.equal(renderHub(false).some(n=>n.props.href==='#/admin'),false)
  const link=renderHub(true).find(n=>n.props.href==='#/admin')
  assert.equal(link.props.children[0].props.children,'用户反馈')
  assert.equal(click(link).prevented,true)
  assert.deepEqual(navigated,['admin'])
  const normal=nodes(module.exports.WaterinkProfileLinks({adminAllowed:true,onNavigate(){}})).find(n=>n.type==='a'&&n.props.href==='#/admin')
  assert.equal(normal.props.children[0].props.children,'教研工作台')
})
test('new design keeps motion optional and fixed actions clear of typing and safe areas',()=>{
  assert.match(css,/prefers-reduced-motion:reduce/)
  assert.match(css,/safe-area-inset-bottom/)
  assert.match(css,/:has\(input/)
  assert.match(css,/:root:has\(\.waterink-root \.waterink-mobile-nav\[data-focused='false'\]\) \{ scroll-padding-block:/)
  assert.match(css,/scroll-margin-bottom: calc\(92px \+ env\(safe-area-inset-bottom,0px\)\)/)
  assert.doesNotMatch(css,/!important|backdrop-filter|animation:\s*[^;]+infinite/)
})
test('local art is budgeted below 50KB desktop and 15KB mobile',async()=>{
  assert.ok((await stat(new URL('../src/assets/waterink/landscape-1600.webp',import.meta.url))).size<=50000)
  assert.ok((await stat(new URL('../src/assets/waterink/landscape-800.webp',import.meta.url))).size<=15000)
})
