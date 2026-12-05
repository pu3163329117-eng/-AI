import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import postcss from 'postcss'

const read = path => readFile(new URL(`../src/${path}`, import.meta.url), 'utf8')
const entry = await read('waterinkEntry.css')
const shared = await read('waterink.css')
const home = await read('components/readingHomePage.css')
const skin = home.slice(home.indexOf('/* Water-ink skin:'))
const rules = css => { const result = []; postcss.parse(css).walkRules(rule => result.push(rule)); return result }
const declarations = rule => Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(node => [node.prop, node.value]))
const matching = (css, selector) => rules(css).filter(rule => rule.selector === selector).map(declarations)

test('entry and new home skin parse and every selector is scoped to the approved water-ink wrapper', () => {
  for (const css of [entry, skin]) {
    assert.ok(rules(css).length > 25)
    for (const rule of rules(css)) for (const selector of postcss.list.comma(rule.selector)) assert.ok(selector.trim().startsWith('.waterink-theme '), selector)
    assert.doesNotMatch(css, /@import|https?:|url\(|position:\s*fixed|letter-spacing:\s*-/)
  }
})

test('decoration is optional CSS art with empty pseudo content and no pointer interception', () => {
  for (const css of [entry, skin]) {
    const decorations = rules(css).filter(rule => rule.selector.includes('::') && rule.nodes.some(node => node.prop === 'background-image'))
    assert.equal(decorations.length, css === entry ? 2 : 1, 'one scene per entry heading; homepage scene is not repeated on every course')
    for (const rule of decorations) {
      const value = declarations(rule)
      assert.equal(value.content, "''"); assert.equal(value['pointer-events'], 'none')
      assert.match(value['background-image'], /var\(--waterink-art, none\)/)
    }
  }
  assert.match(skin, /background: var\(--waterink-paper, #f8f7f3\)/)
  assert.match(skin, /rgba\(248,247,243,\.99\)/)
  assert.doesNotMatch(skin, /waterink-bamboo|reading-home-course::before/)
  assert.match(shared, /\.tour-copy,\.onboarding-copy/)
})

test('all entry families get the skin without altering their data or failure-state visibility', () => {
  for (const selector of ['.auth-page', '.auth-state', '.product-tour', '.tour-loading', '.onboarding-page', '.about-page', '.beta-support']) assert.ok(entry.includes(selector), selector)
  for (const selector of ['.auth-error', '.auth-notice', '.tour-save-error', '.request-error', '.beta-support-notice', '.beta-support-warning', '.feedback-detail-state']) assert.ok(entry.includes(selector), selector)
  for (const rule of rules(entry)) {
    const values = declarations(rule)
    assert.notEqual(values.display, 'none', rule.selector)
    assert.notEqual(values.visibility, 'hidden', rule.selector)
    if (values['pointer-events'] === 'none') assert.match(rule.selector, /::(?:before|after)/)
  }
})

test('touch inputs and controls retain readable sizing, focus and reduced-motion behavior', () => {
  assert.match(entry, /min-height: 48px; font-size: 16px/)
  const inputRule = rules(entry).find(rule => rule.selector.includes('input:not('))
  assert.match(declarations(inputRule).border, /#818a7c/)
  assert.match(entry, /:is\(button,summary\) \{ min-width: 44px; min-height: 44px;/)
  assert.match(entry, /:focus-visible \{ outline: 2px solid/)
  for (const css of [entry, home]) {
    assert.match(css, /prefers-reduced-motion: reduce/)
    assert.match(css, /transition: none !important/)
  }
  assert.match(entry, /@media \(max-width: 48rem\)/)
  assert.match(entry, /@media \(max-width: 24rem\)/)
  assert.match(entry, /\.tour-context-layers button \{ min-width: 44px/)
  assert.match(entry, /\.tour-context-layers \{ grid-template-columns: repeat\(3,minmax\(0,1fr\)\)/)
  assert.match(skin, /@media \(max-width: 46rem\)/)
  assert.match(skin, /grid-template-columns: minmax\(0,1fr\)/)
  assert.match(skin, /font-size: 26px/)
})

test('secondary and primary hover pairs specify both foreground and background, avoiding white on paper', () => {
  const secondary = matching(skin, '.waterink-theme .reading-home :is(.button-secondary,.text-button):not(:disabled):hover')
  assert.equal(secondary.length, 1); assert.match(secondary[0].color, /--waterink-ink/); assert.equal(secondary[0].background, '#eeefe7')
  const primary = matching(skin, '.waterink-theme .reading-home .button-primary:not(:disabled):hover')
  assert.equal(primary[0].color, '#fffefb'); assert.equal(primary[0].background, '#3c4039')
  const hover = rules(entry).filter(rule => rule.selector.includes(':hover'))
  assert.ok(hover.length >= 3)
  for (const rule of hover) {
    const value = declarations(rule)
    assert.ok(value.color, rule.selector); assert.ok(value.background, rule.selector)
  }
})

test('home composition keeps server selected content, callbacks and no new effects or persistence', async () => {
  const source = await read('components/ReadingHomePage.tsx')
  assert.match(source, /mission\?\.recommended_lesson \?\? lessons\[0\]/)
  assert.match(source, /<TrainingRoundEntry profileId=\{profile.id\}/)
  assert.match(source, /mission\.completed_sessions_today/)
  assert.match(source, /busy=\{isStarting \|\|/)
  assert.doesNotMatch(source, /useEffect|localStorage|sessionStorage|fetch\(|window\.|waterink-art|君子生非异也/)
})
