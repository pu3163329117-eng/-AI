import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { restoreBeforeInkMotionApp } from './helpers/inkMotionBaseline.mjs'
import { restoreBeforeBetaReadinessTypes } from './helpers/betaReadinessBaseline.mjs'
import { restoreGuidedEvidence } from './helpers/guidedEvidenceBaseline.mjs'

const current = restoreBeforeInkMotionApp(await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8'))
// Portable public-source guard: the checkout does not need ignored output copies.
const baseline = JSON.parse(await readFile(new URL('./fixtures/inkroomFormal.baseline.json', import.meta.url), 'utf8'))
const hash = value => createHash('sha256').update(value).digest('hex')
const parse = source => ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const newAst = parse(current)
const get = (ast, name) => ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
const print = (node, ast) => ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Unspecified, node, ast)
function beforeReturn(ast, name) { return get(ast, name).body.statements.filter(node => !ts.isReturnStatement(node)).map(node => print(node, ast)) }
function contracts(ast, name) {
  const result = []
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attributes = node.attributes.properties.filter(prop => !ts.isJsxAttribute(prop) || prop.name.getText(ast) !== 'className')
      if (attributes.length) result.push([node.tagName.getText(ast), attributes.map(attr => print(attr, ast))])
    }
    ts.forEachChild(node, visit)
  }
  visit(get(ast, name))
  return result.map(row => JSON.stringify(row)).sort()
}

test('formal training and app keep every pre-render state, command, recovery and navigation statement', () => {
  for (const name of ['TrainingPage', 'LearningApp']) assert.equal(hash(JSON.stringify(beforeReturn(newAst, name))), baseline.preRender[name], name)
})
test('training reorder keeps all callbacks payloads disabled conditions keys and semantic anchors', () => {
  assert.equal(hash(JSON.stringify(contracts(newAst, 'TrainingPage'))), baseline.trainingAttributes)
  const body = get(newAst, 'TrainingPage').getText(newAst)
  assert.ok(body.indexOf('<ContextReader') < body.indexOf('<section className="training-task"'))
  assert.equal((body.match(/<ContextReader\b/g) ?? []).length, 1)
  assert.match(body, /<main className="training-page inkroom-training"/)
  assert.ok(body.indexOf('<ReasoningHistory') < body.indexOf('aria-label="推理工具"'))
})
test('server contracts transport auth router draft and reading operations are byte-for-byte unchanged', async () => {
  for (const path of ['api.ts','http.ts','contracts.ts','types.ts','auth.ts','authBoundary.tsx','usePageRoute.ts','trainingDraft.ts','reader.ts','observations.ts','learningPathApi.ts','components/confirmation.ts']) {
    const now = await readFile(new URL(`../src/${path}`, import.meta.url))
    assert.equal(hash(path === 'types.ts' ? restoreBeforeBetaReadinessTypes(now.toString('utf8')) : restoreGuidedEvidence(path, now.toString('utf8'))), baseline.protectedFiles[path], path)
  }
})
test('reader disclosure preserves original command callbacks, assistance gates, text and source offsets', async () => {
  const now = restoreGuidedEvidence('components/ContextReader.tsx', await readFile(new URL('../src/components/ContextReader.tsx', import.meta.url), 'utf8'))
  const stripped = now.replace('  const disclosureRef = useRef<HTMLDetailsElement>(null)\n', '')
    .replace('    if (disclosureRef.current) disclosureRef.current.open = true\n', '')
    .replace('      <details className="context-disclosure" ref={disclosureRef} open={!!session.context_selection}>\n      <summary>五层语境与字词资料 <span>点字后展开，也可手动收起</span></summary>\n', '')
    .replace('      </aside>\n      </details>', '      </aside>')
  assert.equal(hash(stripped.replace(/\r\n/g, '\n')), baseline.copyOnly['ContextReader.tsx'])
})
test('reasoning components only change spatial guidance copy, not persistence or feedback gates', async () => {
  for (const [path, replacements] of [
    ['ReasoningEditor.tsx', [['在下方原文选择证据的起止字','在原文中选择证据的起止字'], ['去原文选择证据 ↓','返回原文选择证据']]],
    ['ReasonFeedback.tsx', [['回到原文核对 ↓','回到原文核对']]],
  ]) {
    const now = restoreGuidedEvidence('components/'+path, await readFile(new URL(`../src/components/${path}`, import.meta.url), 'utf8'))
    let restored = now
    for (const [from, to] of replacements) restored = restored.replace(to, from)
    assert.equal(hash(restored.replace(/\r\n/g, '\n')), baseline.copyOnly[path], path)
  }
})
test('migration has scoped readable responsive styles, no prototype dependency and isolated local validation', async () => {
  assert.doesNotMatch(current, /from ['"].*studio\//)
  const css = await readFile(new URL('../src/inkroomFormal.css', import.meta.url), 'utf8')
  assert.match(css, /\.inkroom-formal \.training-workspace/)
  assert.match(css, /prefers-reduced-motion/)
  assert.match(css, /\.reasoning-editor textarea \{ font-size: 16px/)
  assert.doesNotMatch(css, /letter-spacing:\s*-/)
  const config = await readFile(new URL('../vite.inkroom.config.ts', import.meta.url), 'utf8')
  assert.match(config, /envDir: false/); assert.match(config, /127\.0\.0\.1/)
  assert.doesNotMatch(config, /proxy:/)
})
