import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { restoreBeforeSupportInboxApp, restoreBeforeSupportInboxWorkbench } from './helpers/supportInboxBaseline.mjs'
const read = p => readFile(new URL('../src/' + p, import.meta.url), 'utf8')
const app = await read('App.tsx'), work = await read('components/KnowledgeWorkbench.tsx')
const sha = value => createHash('sha256').update(value).digest('hex')
test('new inbox app and tab wiring preserves exact prior source outside its declared additions', () => {
  assert.equal(sha(restoreBeforeSupportInboxApp(app)), '54af05b44e04f28fdcc4d71d6abe8b658665467e053f9cf8a7fdbf10b5c82f61')
  assert.equal(sha(restoreBeforeSupportInboxWorkbench(work)), 'b6b5d362d44caa087b5e5fcf4f5dc8dcac3d1c57cac07d1412c52c1ba417d693')
  assert.ok(app.includes("canManageSupport(auth) && !canManage(auth) ? <main className=\"content-admin-page\"><SupportInbox"))
  assert.ok(app.includes("adminAllowed ? <DualAdminWorkbench supportAllowed={canManageSupport(auth)}"))
})
test('restoration cannot mask business mutations or a duplicated/changed inbox authority guard', () => {
  assert.throws(() => restoreBeforeSupportInboxApp(app.replace('onCommand={command}', 'onCommand={undefined}')), /allowlisted fragment changed/)
  assert.throws(() => restoreBeforeSupportInboxApp(app.replace("canManageSupport(auth) && !canManage(auth)", "true")), /allowlisted/)
  assert.throws(() => restoreBeforeSupportInboxApp(app + "import { SupportInbox } from './components/SupportInbox'\n"), /allowlisted/)
  assert.notEqual(sha(restoreBeforeSupportInboxWorkbench(work.replace("risk.current === 'working') { setNotice", "false) { setNotice"))), 'b6b5d362d44caa087b5e5fcf4f5dc8dcac3d1c57cac07d1412c52c1ba417d693')
})
const ast = ts.createSourceFile('app.tsx', app, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const declaration = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'DualAdminWorkbench')
const url = value => 'data:text/javascript;base64,' + Buffer.from(value).toString('base64')
const compiled = ts.transpileModule('export ' + declaration.getText(ast).replace(/^export /, ''), { compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
const { DualAdminWorkbench } = await import(url('const useState=(...a)=>globalThis.__supportWiring.useState(...a),useRef=(...a)=>globalThis.__supportWiring.useRef(...a),useCallback=f=>f; const useConfirmationDialog=()=>({modal:null,ask:q=>{globalThis.__supportWiring.question=q}}); function SupportInbox(){return null};\n' + compiled.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')))))
function host(props) {
  const slots=[]; let cursor=0,tree
  const h={question:null,useState(initial){const at=cursor++; if(!(at in slots))slots[at]=initial;return[slots[at],v=>{slots[at]=typeof v==='function'?v(slots[at]):v}]},useRef(initial){return slots[cursor++]??={current:initial}},render(){cursor=0;globalThis.__supportWiring=h;tree=DualAdminWorkbench(props);return tree}}
  h.render();return h
}
function nodes(n){if(!n||typeof n!=='object')return[];return[n,...(Array.isArray(n.props?.children)?n.props.children.flat(Infinity):[n.props?.children]).flatMap(nodes)]}
function button(h,text){return nodes(h.render()).find(n=>n.type==='button'&&n.props.children===text)}
test('optional support slot forwards original risk callback and uses original dirty/working/uncertain tab gate', () => {
  const calls=[];let report
  const h=host({supportAllowed:true,onExitRiskChange:r=>calls.push(r),children:r=>{report=r;return null}})
  report('dirty');button(h,'用户反馈').props.onClick();assert.ok(h.question);assert.ok(!nodes(h.render()).some(n=>n.type?.name==='SupportInbox'))
  h.question.onConfirm();const inbox=nodes(h.render()).find(n=>n.type?.name==='SupportInbox');assert.ok(inbox);report=inbox.props.onRiskChange
  report('working');button(h,'教研工作台').props.onClick();assert.match(JSON.stringify(h.render()),/请等待当前操作完成/)
  report('uncertain');button(h,'教研工作台').props.onClick();assert.match(h.question.message,/不撤销服务端写入/)
})
test('without authorized support slot there is no inbox tab or invocation', () => {
  const h=host({onExitRiskChange(){},children(){return null}})
  assert.equal(button(h,'用户反馈'),undefined)
})
