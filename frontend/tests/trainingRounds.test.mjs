import test from 'node:test'
import assert from 'node:assert/strict'
import { importSource } from './import-source.mjs'

const { validTrainingRound, roundSessionQuestion, roundError } = await importSource('trainingRounds.ts')
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const round = () => ({ id: id(1), profile_id: id(2), status: 'IN_PROGRESS', question_count: 6,
  completed_questions: 0, current_question: 1, current_session_id: id(10), selection_policy_version: 'synthetic-v1',
  articles: Array.from({ length: 6 }, (_, n) => ({ source: `原文${n}`, canonical_work_id: `work-${n}` })),
  sessions: [1, 2, 3].map((ordinal, n) => ({ session_id: id(10+n), ordinal, completed: false })) })
test('six unique works and three opaque sessions, no answer material', () => assert.equal(validTrainingRound(round()), true))
test('same work with different article label is not six articles', () => {
  const value = round(); value.articles[5].canonical_work_id = value.articles[0].canonical_work_id
  assert.equal(validTrainingRound(value), false)
})
test('a repeated or wrongly ordered session cannot fake progress', () => {
  const value = round(); value.sessions[1].session_id = value.sessions[0].session_id
  assert.equal(validTrainingRound(value), false)
  value.sessions[1].session_id = id(11); value.sessions[1].ordinal = 3
  assert.equal(validTrainingRound(value), false)
})
test('next question and active session must agree with completed prefix', () => {
  const value = round(); value.completed_questions = 2; value.current_question = 3; value.current_session_id = id(11); value.sessions[0].completed = true
  assert.equal(validTrainingRound(value), true)
  value.current_session_id = id(12); assert.equal(validTrainingRound(value), false)
  value.current_session_id = id(11); value.sessions[2].completed = true; assert.equal(validTrainingRound(value), false)
})
test('verified CORE and TRANSFER remain readable before advancement is confirmed', () => {
  const value = round(); value.completed_questions = 1
  assert.equal(validTrainingRound(value), true)
  value.completed_questions = 2; value.current_question = 2
  assert.equal(validTrainingRound(value), true)
  value.completed_questions = 3; assert.equal(validTrainingRound(value), false)
})
test('completion needs six real completions and no future current session', () => {
  const value = round(); value.status = 'COMPLETED'; value.completed_questions = 6; value.current_question = null; value.current_session_id = null
  assert.equal(validTrainingRound(value), false)
  value.sessions.forEach(s => { s.completed = true }); assert.equal(validTrainingRound(value), true)
  value.completed_questions = 5; assert.equal(validTrainingRound(value), false)
})
test('both stages are six separate positions; unknown sessions never count', () => {
  const value = round()
  assert.deepEqual(value.sessions.flatMap(s => ['CORE', 'TRANSFER'].map(stage => roundSessionQuestion(value, s.session_id, stage))), [1, 2, 3, 4, 5, 6])
  assert.equal(roundSessionQuestion(value, id(999), 'CORE'), null)
})
test('invalid counts and foreign payload types fail closed', () => {
  for (const value of [null, [], {}, { ...round(), question_count: 2 }, { ...round(), completed_questions: NaN }, { ...round(), current_question: 0 }, { ...round(), profile_id: 'owner' }]) assert.equal(validTrainingRound(value), false)
})
test('insufficient corpus explains no duplicate padding', () => assert.match(roundError(new Error('ROUND_MATERIAL_INSUFFICIENT')), /不会用重复文章凑数/))
