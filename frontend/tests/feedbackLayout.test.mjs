import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import postcss from 'postcss'

// CSS contracts supplement, rather than replace, rendered geometry checks.
const css = await readFile(new URL('../src/feedbackLayout.css', import.meta.url), 'utf8')
const ast = postcss.parse(css)
const rules = []
ast.walkRules(rule => rules.push(rule))
const declarations = rule => Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(node => [node.prop, node.value]))
const find = selector => { const result = rules.find(rule => rule.selector === selector); assert.ok(result, selector); return declarations(result) }
const scope = '.waterink-theme.inkroom-formal'

test('feedback density rules stay in the learner theme without auth/admin or global DOM overrides', () => {
  for (const rule of rules) assert.ok(rule.selector.startsWith(scope), rule.selector)
  assert.doesNotMatch(css, /\.auth-|\.support-inbox|\.admin-|\.content-admin|:root|\bbody\b|#root/)
  ast.walkDecls(decl => {
    assert.equal(decl.important, undefined)
    assert.ok(!['order', 'content', 'position', 'z-index', 'pointer-events'].includes(decl.prop), decl.toString())
    if (['display', 'visibility', 'overflow', 'overflow-x', 'max-height'].includes(decl.prop)) assert.doesNotMatch(decl.value, /^(none|hidden|clip|0(?:px)?)$/)
  })
})

test('the density layer adds no artwork, remote dependency, animation or compressed Chinese spacing', () => {
  assert.doesNotMatch(css, /@import|url\(|https?:|data:|!important|letter-spacing|@keyframes|animation\s*:|transition\s*:/)
  const media = []
  ast.walkAtRules('media', rule => media.push(rule.params))
  assert.deepEqual(media, ['(min-width: 60rem)', '(max-width: 44rem)'])
})

test('desktop work area expands modestly but retains a readable original-text measure', () => {
  assert.equal(find(scope)['--feedback-work-width'], '1280px')
  assert.equal(find(`${scope}.app-shell`)['max-width'], '1560px')
  assert.equal(find(`${scope} .training-shell`)['max-width'], '1360px')
  assert.equal(find(`${scope} .training-page .fulltext-paragraph`)['max-width'], '34em')
  assert.doesNotMatch(css, /\.text-token\s*\{|\.fulltext-canvas\s*\{|font-family/)
})

test('standalone controls preserve 44px targets and editable fields never shrink below 16px', () => {
  const control = rules.find(rule => rule.selector.includes(':is(.button,.text-button'))
  const values = declarations(control)
  assert.equal(values['min-width'], '44px')
  assert.equal(values['min-height'], '44px')
  assert.equal(values['font-size'], '16px')
  assert.equal(values['white-space'], 'normal')
  const primary = rules.find(rule => rule.selector.endsWith(' .button'))
  assert.equal(declarations(primary)['min-height'], '48px')
  const fields = rules.find(rule => rule.selector.includes(':is(input:not('))
  assert.equal(declarations(fields)['font-size'], '16px')
  assert.equal(declarations(fields)['min-width'], '0')
  assert.equal(declarations(fields)['max-width'], '100%')
})

test('three-column containers use zero intrinsic minima and collapse to one mobile column', () => {
  const grids = rules.filter(rule => rule.selector === `${scope} :is(.profile-stats,.report-totals)`)
  assert.equal(grids.length, 2)
  assert.equal(declarations(grids[0])['grid-template-columns'], 'repeat(3,minmax(0,1fr))')
  assert.equal(declarations(grids[1])['grid-template-columns'], 'minmax(0,1fr)')
  assert.equal(grids[1].parent.params, '(max-width: 44rem)')
  assert.match(css, /\.reading-home-courses \{ grid-template-columns: repeat\(3,minmax\(0,1fr\)\)/)
})

test('mobile outer and inner gutters recover usable width without hiding content or overriding the dock', () => {
  const mobile = ast.nodes.find(node => node.type === 'atrule' && node.params === '(max-width: 44rem)')
  const values = selector => declarations(mobile.nodes.find(rule => rule.selector === selector))
  assert.equal(values(`${scope} .reading-home`).padding, '20px 16px 40px')
  assert.equal(values(`${scope} .training-page .fulltext-reader`).padding, '20px 16px')
  assert.doesNotMatch(css, /waterink-mobile-nav|reading-shortcuts|safe-area|display\s*:\s*none/)
})
