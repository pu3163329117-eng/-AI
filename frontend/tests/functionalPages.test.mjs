import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

// Exercise the actual App callbacks, without mounting unrelated API clients or
// ever reading environment configuration, cookies or a real learner database.
const source = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const app = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'LearningApp')
const variable = name => app.body.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => declaration.name.getText(ast) === name)).getText(ast)
const compile = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
const load = async text => import(`data:text/javascript;base64,${Buffer.from(compile(text)).toString('base64')}`)
const { setupStart } = await load(`export function setupStart(context) {
  const { profile, operationLock, exitRisk, startConfirmation, trainingApi, window, setPage, setBusy, setError, setSessionId, setSession } = context;
  const useCallback = fn => fn, errorMessage = error => error.message;
  const mounted={current:true}, commandContext={current:{profileId:profile.id}}, createPendingRef={current:null}, profilePendingRef={current:null};
  const privateWritesAreSuspended=()=>false, authResponseCheckpoint=()=>()=>{}, setCreationWritesBlocked=()=>{}, setCreatePending=()=>{}, setCreateSessions=()=>{}, setCreateReadError=()=>{};
  const RequestError=context.RequestError, uncertainWrite=err => err.message==='NETWORK_ERROR';
  ${variable('start')}
  return start;
}`)
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b }); return { promise, resolve, reject } }
class RequestError extends Error { constructor(code,status){super(code);this.status=status} }
function startFixture(risk = null) {
  const request = deferred(), events = [], context = { RequestError,
    profile: { id: 'synthetic-profile' }, operationLock: { current: false }, exitRisk: { current: risk },
    startConfirmation: { ask(next) { context.confirmation = next } },
    trainingApi: { createSession(...args) { events.push(['create', ...args]); return request.promise } },
    window: { localStorage: { setItem(...args) { events.push(['storage', ...args]) } } },
    setPage(...args) { events.push(['navigate', ...args]) }, setBusy(value) { events.push(['busy', value]) },
    setError(value) { events.push(['error', value]) }, setSessionId() {}, setSession() {},
  }
  return { context, events, request, start: setupStart(context) }
}
test('starting an existing course waits for explicit station confirmation and cancel never submits', async () => {
  const e = startFixture('dirty')
  await e.start('lesson')
  assert.equal(e.events.length, 0)
  assert.match(e.context.confirmation.message, /不会自动重试/)
  assert.equal(e.context.exitRisk.current, 'dirty')
  // A real operation starting while the confirmation is open must still block.
  e.context.exitRisk.current = 'working'
  e.context.confirmation.onConfirm()
  assert.equal(e.events.length, 0)
  assert.match(e.context.confirmation.title, /仍在进行/)
})
test('a confirmed course start locks duplicates and only successful completion commits navigation', async () => {
  const e = startFixture()
  const running = e.start('lesson')
  assert.equal(e.context.operationLock.current, true)
  assert.equal(e.context.exitRisk.current, 'working')
  await e.start('other-lesson')
  assert.equal(e.events.filter(event => event[0] === 'create').length, 1)
  assert.equal(e.events.some(event => event[0] === 'navigate'), false)
  e.request.resolve({ session_id: 'synthetic-session', session: {profile_id:'synthetic-profile', lesson:{id:'lesson'}} }); await running
  assert.deepEqual(e.events.find(event => event[0] === 'navigate'), ['navigate', 'training', 'synthetic-session', true])
  assert.equal(e.context.exitRisk.current, null)
  assert.equal(e.context.operationLock.current, false)
})
test('failed course creation restores the previous unsaved risk and leaves the page usable', async () => {
  const e = startFixture('dirty')
  const running = e.start('lesson', true)
  e.request.reject(new RequestError('LESSON_NOT_FOUND',404)); await running
  assert.equal(e.context.exitRisk.current, 'dirty')
  assert.equal(e.context.operationLock.current, false)
  assert.equal(e.events.some(event => event[0] === 'navigate'), false)
  assert.ok(e.events.some(event => event[0] === 'error' && event[1] === 'LESSON_NOT_FOUND'))
})
test('accepting dirty start confirmation creates the requested course once and then navigates', async () => {
  const e = startFixture('dirty')
  await e.start('chosen-lesson')
  assert.equal(e.events.some(event => event[0] === 'create'), false)
  e.context.confirmation.onConfirm()
  assert.deepEqual(e.events.filter(event => event[0] === 'create'), [['create', 'synthetic-profile', 'chosen-lesson']])
  e.request.resolve({ session_id: 'confirmed-session', session: {profile_id:'synthetic-profile', lesson:{id:'chosen-lesson'}} })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(e.events.find(event => event[0] === 'navigate'), ['navigate', 'training', 'confirmed-session', true])
  assert.equal(e.context.exitRisk.current, null)
})

const readSpecs = [
  ['loadMistakes', 'mistakes', 'listMistakes', 'mistakes', 'setMistakes', 'setMistakesLoading', 'setMistakesError'],
  ['loadLearningSummary', 'summary', 'getLearningSummary', 'summary', 'setLearningSummary', 'setSummaryLoading', 'setSummaryError'],
  ['loadAchievements', 'achievements', 'getAchievements', null, 'setAchievements', 'setAchievementsLoading', 'setAchievementsError'],
  ['loadDailyMission', 'mission', 'getDailyMission', 'mission', 'setDailyMission', 'setMissionLoading', 'setMissionError'],
  ['loadLessons', 'lessons', 'list', 'lessons', 'setLessons', 'setLessonsLoading', 'setLessonsError'],
]
for (const [name, key, method, field, dataSetter, busySetter, errorSetter] of readSpecs) {
  const { setup } = await load(`export function setup(context) {
    const {latestReads, mounted, profileApi, lessonApi, ${dataSetter}, ${busySetter}, ${errorSetter}}=context;
    const useCallback=fn=>fn;
    ${variable(name)}
    return ${name};
  }`)
  test(`${name} rejects stale responses and unmounted writes`, async () => {
    const calls = [], writes = [], context = {
      latestReads: { current: { [key]: 0 } }, mounted: { current: true },
      [dataSetter]: data => writes.push(['data', data]), [busySetter]: busy => writes.push(['busy', busy]), [errorSetter]: error => writes.push(['error', error]),
    }
    context.profileApi = context.lessonApi = { [method]() { const request = deferred(); calls.push(request); return request.promise } }
    const read = setup(context), first = read('synthetic'), second = read('synthetic')
    const result = value => field ? { [field]: value } : value
    calls[1].resolve(result('newer')); await second
    const count = writes.length
    calls[0].resolve(result('older')); await first
    assert.equal(writes.length, count)
    assert.deepEqual(writes.filter(write => write[0] === 'data'), [['data', 'newer']])
    const third = read('synthetic'); context.mounted.current = false
    const before = writes.length
    calls[2].reject(new Error('old error')); await third
    assert.equal(writes.length, before)
  })
}
test('functional page entry actions cannot silently depend on an unloaded first lesson', () => {
  for (const page of ['skills', 'report']) {
    const line = page === 'report' ? source.slice(source.indexOf("{page === 'report' && profile &&"), source.indexOf("{page === 'admin' && (adminAllowed")) : source.split('\n').find(line => line.includes(`page === '${page}' && profile &&`))
    assert.match(line, /onStart=\{\(\) => navigate\('home'\)\}/)
    assert.doesNotMatch(line, /lessons\[0\]/)
  }
  const profileRoute = source.slice(source.indexOf("{page === 'profile' && profile &&"), source.indexOf("{page === 'report' && profile &&"))
  assert.match(profileRoute, /onStartLesson=\{start\}/)
  assert.match(profileRoute, /onOpenSession=\{id => setPage\('training', id\)\}/)
  assert.doesNotMatch(profileRoute, /lessons\[0\]/)
  assert.match(source, /onRetrySessions=\{\(\) => setReviewReadAttempt/)
  assert.doesNotMatch(source.slice(source.indexOf('function LearningApp')), /window\.(confirm|alert)/)
  for (const section of ['report-ability', 'report-observations', 'report-progress']) assert.ok(source.includes(`jumpTo('${section}')`))
})
