import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import postcss from 'postcss'

// PostCSS is already installed by the pinned Vite toolchain; no new package.
// These are CSS contract tests, not a substitute for browser geometry tests.
const css = await readFile(new URL('../src/waterinkStudy.css', import.meta.url), 'utf8')
const ast = postcss.parse(css)
const rules = []
ast.walkRules(rule => rules.push(rule))
const rule = selector => {
  const found = rules.find(item => item.selector === selector)
  assert.ok(found, selector)
  return Object.fromEntries(found.nodes.filter(node => node.type === 'decl').map(node => [node.prop,node.value]))
}
const prefix = '.waterink-theme.inkroom-formal '

test('all waterink study rules are learner-shell scoped and parse without important or remote imports', () => {
  assert.ok(rules.length > 90)
  for (const item of rules) {
    // Every comma-separated line has its own shell scope; :is() internal commas
    // deliberately remain part of the selector, not a naive split-on-comma.
    for (const line of item.selector.split(/,\s*\n/)) assert.ok(line.trim().startsWith(prefix), line)
  }
  ast.walkDecls(decl => assert.equal(decl.important, undefined, decl.toString()))
  assert.doesNotMatch(css, /@import|https?:|data:|!important/)
})

test('all requested study surfaces have explicit rules without concealing content or changing DOM order', () => {
  for (const surface of ['training-page','practice-page','review-page','skills-page','profile-page','learning-report-page','assessment-page','ability-profile-panel','recall-board','observation-report']) {
    assert.ok(rules.some(item => item.selector.includes(`.${surface}`)), surface)
  }
  ast.walkDecls(decl => {
    assert.notEqual(decl.prop,'order')
    assert.notEqual(decl.prop,'content')
    assert.notEqual(decl.prop,'pointer-events')
    if (['display','visibility','overflow','overflow-x','max-height'].includes(decl.prop)) {
      assert.doesNotMatch(decl.value,/^(none|hidden|clip|0(?:px)?)$/)
    }
  })
})

test('reading preserves natural glyph width, original punctuation and 44px inline height', () => {
  const glyph = rule(`${prefix}.training-page .text-token`)
  assert.equal(glyph['min-width'],'24px')
  assert.equal(glyph['min-height'],'44px')
  assert.equal(glyph['padding-inline'],'0')
  assert.equal(glyph['letter-spacing'],'0')
  assert.equal(rule(`${prefix}.training-page .reader-word`)['white-space'],'nowrap')
  const reading = rule(`${prefix}.training-page :is(.fulltext-paragraph,.training-task .passage)`)
  assert.equal(reading['font-size'],'24px')
  assert.equal(reading['line-height'],'2.05')
  assert.match(reading['font-family'],/Songti SC.*SimSun.*serif/)
})

test('standalone context, range and navigation targets retain 44px minimum and text inputs stay 16px', () => {
  for (const selector of ['.training-page .context-layers li > button','.training-page .reader-range-toggle','.practice-page .practice-controls button','.report-overview nav button']) {
    const values = rule(prefix + selector)
    assert.equal(values['min-height'],'44px')
    assert.equal(values['min-width'],'44px')
  }
  const controls = rules.find(item => item.selector.includes(':is(textarea,input:not('))
  const values = Object.fromEntries(controls.nodes.map(node => [node.prop,node.value]))
  assert.equal(values['font-size'],'16px')
  assert.equal(values['max-width'],'100%')
  assert.equal(values['min-width'],'0')
})

test('unsubmitted choices use neutral selection, never correctness-specific decoration or answer icons', () => {
  const selected = rule(`${prefix}.training-page .choice-option.selected`)
  assert.equal(selected.background,'#edeee8')
  assert.equal(selected.color,'var(--waterink-ink,#252624)')
  for (const item of rules.filter(item => /choice|assessment-options|assessment-option-index/.test(item.selector))) {
    assert.doesNotMatch(item.selector,/correct|incorrect|right-answer|wrong-answer|nth-child|nth-of-type|::before|::after/)
  }
})

test('assessment entry conflict fix, unknown-save guidance and progress remain visible without false grades', () => {
  assert.equal(rule(`${prefix}.assessment-page .assessment-start`).display,'block')
  assert.equal(rule(`${prefix}.assessment-page .assessment-start`)['min-width'],'0')
  assert.ok(rules.some(item => item.selector.includes('.assessment-save-state:not(:empty)')))
  assert.ok(rules.some(item => item.selector.includes('.command-recovery')))
  assert.ok(rules.some(item => item.selector.includes('.assessment-progress progress')))
  assert.ok(rules.some(item => item.selector.includes('.path-pilot-reference')))
  assert.doesNotMatch(css,/counter\(|counter-increment|content\s*:/)
})

test('recollection and report remove nested card chrome but preserve expanded hints and readable numeric values', () => {
  const recall = rule(`${prefix}.recall-board .recall-card`)
  assert.equal(recall.background,'transparent')
  assert.equal(recall['border-radius'],'0')
  const expanded = rule(`${prefix}.recall-board .recall-actions button[aria-expanded='true']`)
  assert.equal(expanded.color,'var(--waterink-ink,#252624)')
  assert.ok(rules.some(item => item.selector.includes('.activity-list li')))
  const number = rule(`${prefix}.skills-page .skill-row > b`)
  assert.equal(number['white-space'],'nowrap')
  assert.equal(number['font-variant-numeric'],'tabular-nums')
})

test('art is limited to heading backgrounds while responsive and reduced-motion paths exist', () => {
  const artRules = rules.filter(item => item.nodes.some(node => node.value?.includes('--waterink-art')))
  assert.equal(artRules.length,1)
  assert.equal(artRules[0].selector,`${prefix}.training-page:not(:has(.lesson-summary)) .lesson-meta`)
  assert.doesNotMatch(artRules[0].selector,/fulltext|passage|choice|options/)
  const media = []
  ast.walkAtRules('media',item => media.push(item))
  assert.ok(media.some(item => item.params === '(max-width: 42rem)'))
  const reduced = media.find(item => item.params === '(prefers-reduced-motion: reduce)')
  assert.ok(reduced)
  for (const prop of ['animation','transition','scroll-behavior']) assert.ok(reduced.nodes.some(item => item.nodes.some(node => node.prop === prop)))
  assert.doesNotMatch(css,/letter-spacing:\s*-/)
})

test('paper, muted text, ink selection and seal error accent have adequate static contrast', () => {
  function luminance(hex) {
    const channels = hex.match(/[\da-f]{2}/g).map(value => parseInt(value,16)/255).map(value => value <= .04045 ? value/12.92 : ((value+.055)/1.055)**2.4)
    return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722
  }
  const contrast = (a,b) => { const levels = [luminance(a),luminance(b)].sort((x,y) => y-x); return (levels[0]+.05)/(levels[1]+.05) }
  for (const [foreground,background] of [['62645f','f8f7f3'],['252624','fffefb'],['252624','edeee8'],['fffefb','252624'],['9e4439','fffefb']]) {
    assert.ok(contrast(foreground,background) >= 4.5,`${foreground}/${background}`)
  }
  // Input and action boundaries identify controls, unlike decorative dividers.
  for (const background of ['fffefb','f8f7f3','edeee8']) assert.ok(contrast('828779',background)>=3,`control border/${background}`)
  const controls = rules.find(item => item.selector.includes(':is(textarea,input:not('))
  assert.ok(controls.nodes.some(node=>node.prop==='border-color'&&node.value==='#828779'))
  assert.doesNotMatch(css,/#b4b9ae/)
})
