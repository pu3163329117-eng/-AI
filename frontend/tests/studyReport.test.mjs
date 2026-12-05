import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

async function modelFrom(file, name) {
  const source = await readFile(new URL('../src/components/' + file, import.meta.url), 'utf8')
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const method = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name)
  const { outputText } = ts.transpileModule(method.getText(ast), {compilerOptions: {module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022}})
  return (await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64')))[name]
}
const rank = await modelFrom('WeakVocabularyReport.tsx','frequentMistakes')
const parse = await modelFrom('QuestionReview.tsx','parseQuestionReceipts')
test('frequent words sum distinct mistake rows, keep real sources and stop at five', () => {
  const rows = ['归','假','归','乃','观','为','之'].map((variable, i) => ({
    variable, source: i === 2 ? '乙篇' : '甲篇', wrong_attempts: i === 1 ? 3 : 2,
  }))
  const output = rank(rows)
  assert.equal(output.length,5)
  assert.deepEqual(output[0],{variable:'归',attempts:4,sources:['甲篇','乙篇']})
  assert.deepEqual(output[1],{variable:'假',attempts:3,sources:['甲篇']})
  assert.deepEqual(rank([]),[])
  assert.deepEqual(rank([{variable:'目标词未记录',source:'甲',wrong_attempts:9},
    {variable:'归',source:'历史错答语境未完整保存',wrong_attempts:1}]),[{variable:'归',attempts:1,sources:[]}])
})
test('confirmed feedback can be empty, missing first choice stays unknown and duplicate stage is rejected', () => {
  const row = {stage:'CORE',source:'甲',variable:'假',first_correct:null,evidence:'借力',due_on:null,other_sources:[]}
  assert.deepEqual(parse({question_review:[]}),[])
  assert.equal(parse({question_review:[row]})[0].first_correct,null)
  assert.throws(()=>parse({question_review:[row,row]}))
  assert.throws(()=>parse({question_review:[{...row,due_on:'tomorrow'}]}))
})
