import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const read = name => readFile(new URL(`../src/${name}`,import.meta.url),'utf8')
const data = value => `data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const compile = source => ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
const hookUrl = data(['useState','useEffect','useRef','useCallback','useId'].map(name => `export const ${name}=(...args)=>globalThis.__waterinkAdminHost.${name}(...args)`).join(';'))
const jsxUrl = data('export const jsx=(type,props)=>({type,props});export const jsxs=jsx;export const Fragment="fragment";')
const controllerUrl = data(compile(await read('components/confirmation.ts')))
let dialogSource = compile(await read('components/ConfirmationDialog.tsx')).replace(/import ['"][^'"]+\.css['"];?/g,'')
for (const [from,to] of [['react',hookUrl],['react/jsx-runtime',jsxUrl],['./confirmation',controllerUrl]]) dialogSource = dialogSource.replaceAll(`'${from}'`,JSON.stringify(to)).replaceAll(`"${from}"`,JSON.stringify(to))
const dialogUrl = data(dialogSource)
const realHttpUrl = data(compile(await read('http.ts')))
const { RequestError } = await import(realHttpUrl)
const httpUrl = data(`export {RequestError,errorMessage,uncertainWrite,authResponseCheckpoint} from ${JSON.stringify(realHttpUrl)};export const requestJson=(...args)=>globalThis.__waterinkCourseRead(...args);`)
const apiUrl = data('export const adminLessonApi={list:(...args)=>globalThis.__waterinkApis.course.list(...args)}')
const editorialApiUrl = data('export const assessmentEditorialApi=new Proxy({},{get:(_,key)=>(...args)=>globalThis.__waterinkApis.question[key](...args)});export const editorialRequestId=()=>"waterink-operation-"+(++globalThis.__waterinkKey)')
const aiApiUrl = data('export const aiReasonReviewApi=new Proxy({},{get:(_,key)=>(...args)=>globalThis.__waterinkApis.ai[key](...args)})')
const domainUrls = Object.fromEntries(await Promise.all(['courseAbility','assessmentEditorial','aiReasonReview'].map(async name => [`../${name}`,data(compile(await read(`${name}.ts`)))])))
const bundleUrl = data('export const downloadReviewBundle=()=>{throw Error("unexpected download")};export const reviewBundleCounts=()=>({})')
const components = {}, sources = {}
for (const name of ['CourseAbilityWorkbench','AssessmentQuestionWorkbench','AIReasonReviewWorkbench']) {
  sources[name] = await read(`components/${name}.tsx`)
  let js = compile(sources[name]).replace(/import ['"][^'"]+\.css['"];?/g,'').replaceAll("import.meta.env.VITE_API_ROOT ?? ''","''")
  for (const [from,to] of Object.entries({'react':hookUrl,'react/jsx-runtime':jsxUrl,'./ConfirmationDialog':dialogUrl,'../http':httpUrl,'../api':apiUrl,'../assessmentEditorialApi':editorialApiUrl,'../aiReasonReviewApi':aiApiUrl,'../aiReasonReviewExport':bundleUrl,...domainUrls})) js = js.replaceAll(`'${from}'`,JSON.stringify(to)).replaceAll(`"${from}"`,JSON.stringify(to))
  components[name] = (await import(data(js)))[name]
}
const all = node => Array.isArray(node) ? node.flatMap(all) : !node || typeof node !== 'object' ? [] : [node,...all(node.props?.children)]
const text = node => Array.isArray(node) ? node.map(text).join('') : node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : text(node.props?.children)
const find = (tree,predicate) => all(tree).find(predicate)
const button = (tree,label) => { const node=find(tree,node=>node.type==='button'&&text(node).trim()===label);assert.ok(node,label);return node }
const input = (tree,tag,placeholder) => {const node=find(tree,node=>node.type===tag&&(placeholder===undefined||node.props.placeholder===placeholder));assert.ok(node,`${tag}/${placeholder}`);return node}
const tick = () => new Promise(resolve=>setImmediate(resolve))
const defer = () => {let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
const hosts = []
const globals = Object.fromEntries(['window','document','HTMLElement','sessionStorage','requestAnimationFrame'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))

// Real three components + real confirmation hook/controller, with deterministic
// React lifecycle/DOM adapters. This is not browser geometry/native-event proof.
function host(name) {
  const slots=[],effects=[],events=[],timers=new Map();let cursor=0,changed=true,tree,disposed=false,nextId=0,lateWrites=0
  class Element {isConnected=true;focus(){document.activeElement=this}getClientRects(){return [{}]}}
  const cancel=new Element(),accept=new Element(),body=new Element(),trigger=new Element()
  const dialog=Object.assign(new Element(),{open:false,
    showModal(){this.open=true},close(){this.open=false;events.push(()=>find(tree,n=>n.type==='dialog')?.props.onClose())},
    contains(node){return node===cancel||node===accept},querySelectorAll(){return [cancel,accept].filter(node=>!node.disabled)}})
  globalThis.HTMLElement=Element
  globalThis.document={body,activeElement:trigger,querySelector:()=>dialog.open?dialog:null}
  globalThis.window={matchMedia:query=>({matches:query.includes('prefers-reduced-motion')}),
    setTimeout(fn){timers.set(++nextId,fn);return nextId},clearTimeout(id){timers.delete(id)}}
  globalThis.requestAnimationFrame=fn=>{fn();return 1}
  const h={dialog,
    useState(initial){const at=cursor++;if(!(at in slots))slots[at]={value:typeof initial==='function'?initial():initial};return [slots[at].value,value=>{if(disposed){lateWrites++;return}const next=typeof value==='function'?value(slots[at].value):value;if(!Object.is(next,slots[at].value)){slots[at].value=next;changed=true}}]},
    useRef(value){return slots[cursor++]??={current:value}},
    useCallback(fn,deps){const at=cursor++,old=slots[at];if(!old||deps.some((v,i)=>!Object.is(v,old.deps[i])))slots[at]={fn,deps};return slots[at].fn},
    useId(){return 'waterink-admin-'+cursor++},
    useEffect(fn,deps){const at=cursor++,old=slots[at];if(!old||deps.some((v,i)=>!Object.is(v,old.deps[i]))){slots[at]={deps};effects.push(()=>{old?.cleanup?.();slots[at].cleanup=fn()})}},
    renderNoEffects(){cursor=0;globalThis.__waterinkAdminHost=h;tree=components[name]({onExitRiskChange(){}});const modal=find(tree,n=>n.type==='dialog');if(modal){modal.props.ref.current=dialog;const controls=all(modal).filter(n=>n.type==='button');controls[0].props.ref.current=cancel;cancel.disabled=controls[0].props.disabled;accept.disabled=controls[1].props.disabled}return tree},
    flush(){let count=0;do{assert.ok(++count<25);changed=false;h.renderNoEffects();while(effects.length)effects.shift()();while(events.length)events.shift()()}while(changed);return tree},
    async settle(){await tick();return h.flush()},
    dispose(){if(disposed)return;disposed=true;for(const slot of slots)slot?.cleanup?.();while(events.length)events.shift()()},
    get tree(){return tree},
    get lateWrites(){return lateWrites},
    accept(view=tree){all(find(view,n=>n.type==='dialog')).filter(n=>n.type==='button')[1].props.onClick();return disposed?tree:h.flush()},
    cancel(){all(find(tree,n=>n.type==='dialog')).filter(n=>n.type==='button')[0].props.onClick();return h.flush()},
  };hosts.push(h);h.flush();return h
}
function storage(){const items=new Map();return {getItem:key=>items.get(key)??null,setItem:(key,value)=>items.set(key,value),removeItem:key=>items.delete(key)}}
const lesson=id=>({id,title:`课程${id}`,source:'合成原典',status:'PUBLISHED'})
const ability=id=>({lesson_id:id,ability_level:null,dimension_tags:[],version:0,actor:null,note:'',updated_at:null,content_version:null,current_content_version:'abcdef012345',valid_for_content:false})
const question=id=>({id,version:'synthetic-v1',dimension:'vocabulary',difficulty:'L1',type:'choice',stem:`合成题${id}`,source:'合成原典',source_url:'https://example.com',passage:'学不可以已。',text_version:'synthetic-v1',material_extent:'EXCERPT',passage_extent:'EXCERPT',paragraph_index:0,start:0,end:6,full_text_start:0,full_text_end:6,options:[{id:'one',text:'停止'},{id:'two',text:'已经'}],answer_id:'one',explanation:'合成解析',tags:[],review_status:'DRAFT',reviewer:null,reviewed_at:null})
const detail=id=>({question:question(id),version:0,revision_version:'synthetic-v1',validation_valid:true,history:[]})
const aiDetail=id=>({case_id:id,source:'合成原典',revision:0,suite_digest:'a'.repeat(64),input_digest:'b'.repeat(64),historical_note_count:0,notes:[],payload:{stage:'CORE',target:'已',visible_evidence:[],rubric:[],student_conclusion:'停止',student_reason:'合成理由'},development_expectation:{labels:[],required_evidence:[],required_criteria:[],note:'合成说明'}})
test.beforeEach(()=>{
  globalThis.sessionStorage=storage();globalThis.__waterinkKey=0
  globalThis.__waterinkApis={course:{list:async()=>({lessons:[lesson('one'),lesson('two')]})},question:{list:async()=>({items:[detail('one'),detail('two')],total:2,disclaimer:'合成队列'}),get:async id=>detail(id)},ai:{list:async()=>({items:['one','two'].map(case_id=>({case_id,target:'已',stage:'CORE',source:'合成原典',revision:0,decision:null})),recorded_cases:0,total:2,notes_total:0}),get:async id=>aiDetail(id)}}
  globalThis.__waterinkCourseRead=async url=>({ability:ability(decodeURIComponent(url.split('/').at(-2)))})
})
test.afterEach(()=>{while(hosts.length)hosts.pop().dispose();for(const [key,descriptor]of Object.entries(globals)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key]}for(const key of ['__waterinkApis','__waterinkCourseRead','__waterinkKey','__waterinkAdminHost'])delete globalThis[key]})
async function openInitial(name){const h=host(name);await h.settle();const queue=find(h.tree,n=>['annotation-list','ai-review-case-list'].includes(n.props?.className));all(queue).find(n=>n.type==='button').props.onClick();await h.settle();return h}
const queueButton=(h,index)=>all(find(h.tree,n=>['annotation-list','ai-review-case-list'].includes(n.props?.className))).filter(n=>n.type==='button')[index]
function fillQuestionReview(h){input(h.tree,'input','填写实际核对者，不填系统代审').props.onChange({target:{value:'合成核对人'}});input(h.tree,'textarea','填写实际核对的注本、页码、链接和判断依据；退回时说明具体问题').props.onChange({target:{value:'合成核验依据'}});return h.flush()}
function fillAi(h){input(h.tree,'input').props.onChange({target:{value:'合成核对人'}});input(h.tree,'textarea','填写所用注本、页码、解释版本和依据；不要填写个人联系方式').props.onChange({target:{value:'合成原典依据'}});input(h.tree,'textarea','哪条原文线索支持或反驳这份理由？是否存在施受倒置或缺失语境？').props.onChange({target:{value:'合成关系判断理由'}});return h.flush()}

test('three workbenches mount the existing dialog and bind confirmation reset to current draft and working state',()=>{
  for(const [name,source]of Object.entries(sources)){assert.doesNotMatch(source,/window\.confirm/);assert.equal((source.match(/\{confirmation\.modal\}/g)??[]).length,1);assert.match(source,/useConfirmationDialog\(JSON\.stringify\(/);assert.match(source,/busy/);assert.match(source,/confirmed = false/)}
})
test('invite-beta AI review disabled response explains the unchanged boundary instead of showing a bare code',async()=>{
  let writes=0
  globalThis.__waterinkApis.ai.list=async()=>{throw new RequestError('BETA_FEATURE_DISABLED',404)}
  globalThis.__waterinkApis.ai.write=async()=>writes++
  const h=host('AIReasonReviewWorkbench');await h.settle()
  assert.match(text(find(h.tree,n=>n.props?.role==='alert')),/当前内测未开放 AI 样例核对，仅限本机教研环境使用。/)
  assert.ok(button(h.tree,'重新读取队列'));assert.equal(writes,0)
  assert.equal(find(h.tree,n=>n.type==='form'),undefined)
})
test('course dirty switch cancel preserves draft; acceptance reads original target once only',async()=>{
  let reads=0;globalThis.__waterinkCourseRead=async url=>{reads++;return {ability:ability(url.split('/').at(-2))}}
  const h=await openInitial('CourseAbilityWorkbench');assert.equal(reads,1)
  input(h.tree,'textarea').props.onChange({target:{value:'未保存标定'}});h.flush();queueButton(h,1).props.onClick();h.flush()
  assert.equal(h.dialog.open,true);assert.equal(reads,1);h.cancel();assert.equal(input(h.tree,'textarea').props.value,'未保存标定')
  queueButton(h,1).props.onClick();h.flush();const old=h.tree;h.accept();h.accept(old);await h.settle()
  assert.equal(reads,2);assert.match(text(h.tree),/课程two/);assert.equal(h.dialog.open,false)
})
test('course confirmation becomes invalid before passive effects when its draft changes',async()=>{
  let reads=0;globalThis.__waterinkCourseRead=async url=>{reads++;return {ability:ability(url.split('/').at(-2))}}
  const h=await openInitial('CourseAbilityWorkbench');input(h.tree,'textarea').props.onChange({target:{value:'草稿一'}});h.flush();queueButton(h,1).props.onClick();h.flush();const old=h.tree
  input(h.tree,'textarea').props.onChange({target:{value:'草稿二'}});h.renderNoEffects();h.accept(old);await h.settle()
  assert.equal(reads,1);assert.equal(input(h.tree,'textarea').props.value,'草稿二');assert.equal(h.dialog.open,false)
})
test('question dirty reread cancellation preserves actor and evidence; accepted get occurs once',async()=>{
  let reads=0;globalThis.__waterinkApis.question.get=async id=>{reads++;return detail(id)}
  const h=await openInitial('AssessmentQuestionWorkbench');fillQuestionReview(h);button(h.tree,'重新读取当前题目').props.onClick();h.flush();assert.equal(reads,1);h.cancel()
  assert.equal(input(h.tree,'input','填写实际核对者，不填系统代审').props.value,'合成核对人')
  button(h.tree,'重新读取当前题目').props.onClick();h.flush();const old=h.tree;h.accept();h.accept(old);await h.settle();assert.equal(reads,2)
})
test('approval waits for explicit consent then sends original actor/version exactly once with no early key',async()=>{
  const calls=[];globalThis.__waterinkApis.question.write=async operation=>{calls.push(operation);return {...detail(operation.id),version:1}}
  const h=await openInitial('AssessmentQuestionWorkbench');fillQuestionReview(h);button(h.tree,'审核通过当前版本').props.onClick();h.flush()
  assert.equal(globalThis.__waterinkKey,0);assert.equal(calls.length,0);h.cancel();assert.equal(calls.length,0)
  button(h.tree,'审核通过当前版本').props.onClick();h.flush();const old=h.tree;h.accept();h.accept(old);await h.settle()
  assert.equal(calls.length,1);assert.deepEqual(calls[0],{id:'one',key:'waterink-operation-1',method:'POST',body:{expected_version:0,actor:'合成核对人',note:'合成核验依据',decision:'APPROVE'}})
})
test('reject keeps invalid-source rejection path while approval remains disabled',async()=>{
  const calls=[];globalThis.__waterinkApis.question.get=async id=>({...detail(id),validation_valid:false,validation_error:'synthetic-source-invalid'});globalThis.__waterinkApis.question.write=async op=>{calls.push(op);return detail(op.id)}
  const h=await openInitial('AssessmentQuestionWorkbench');fillQuestionReview(h);assert.equal(button(h.tree,'审核通过当前版本').props.disabled,true)
  button(h.tree,'退回当前版本').props.onClick();h.flush();assert.equal(calls.length,0);h.accept();await h.settle();assert.equal(calls[0].body.decision,'REJECT')
})
test('changed actor invalidates a review confirmation rather than attributing old consent to new text',async()=>{
  let writes=0;globalThis.__waterinkApis.question.write=async()=>writes++
  const h=await openInitial('AssessmentQuestionWorkbench');fillQuestionReview(h);button(h.tree,'审核通过当前版本').props.onClick();h.flush();const old=h.tree
  input(h.tree,'input','填写实际核对者，不填系统代审').props.onChange({target:{value:'另一个合成署名'}});h.renderNoEffects();h.accept(old);await h.settle();assert.equal(writes,0);assert.equal(globalThis.__waterinkKey,0)
})
test('unknown review submit remains blocked and only explicit recovery reuses original operation',async()=>{
  const calls=[];globalThis.__waterinkApis.question.write=async op=>{calls.push(op);if(calls.length===1)throw new RequestError('REQUEST_TIMEOUT');return {...detail(op.id),version:1}}
  const h=await openInitial('AssessmentQuestionWorkbench');fillQuestionReview(h);button(h.tree,'审核通过当前版本').props.onClick();h.flush();h.accept();await h.settle()
  assert.equal(calls.length,1);assert.equal(button(h.tree,'审核通过当前版本').props.disabled,true);h.flush();await h.settle();assert.equal(calls.length,1)
  button(h.tree,'使用原提交标识恢复结果').props.onClick();await h.settle();assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.equal(globalThis.__waterinkKey,1)
})
test('review CAS conflict neither retries nor erases the original attribution draft',async()=>{
  let calls=0;globalThis.__waterinkApis.question.write=async()=>{calls++;throw new RequestError('ASSESSMENT_QUESTION_VERSION_CONFLICT',409)}
  const h=await openInitial('AssessmentQuestionWorkbench');fillQuestionReview(h);button(h.tree,'退回当前版本').props.onClick();h.flush();h.accept();await h.settle()
  assert.equal(calls,1);assert.match(text(h.tree),/本次没有覆盖/);assert.equal(input(h.tree,'input','填写实际核对者，不填系统代审').props.value,'合成核对人')
})
test('AI dirty switch cancellation keeps opinion, acceptance only reads selected case once',async()=>{
  let reads=0;globalThis.__waterinkApis.ai.get=async id=>{reads++;return aiDetail(id)}
  const h=await openInitial('AIReasonReviewWorkbench');fillAi(h);queueButton(h,1).props.onClick();h.flush();assert.equal(reads,1);h.cancel();assert.equal(input(h.tree,'input').props.value,'合成核对人')
  queueButton(h,1).props.onClick();h.flush();const old=h.tree;h.accept();h.accept(old);await h.settle();assert.equal(reads,2);assert.match(text(h.tree),/two · 当前 0 条意见/)
})
test('AI export working lock invalidates stale discard consent before any read',async()=>{
  let reads=0;globalThis.__waterinkApis.ai.get=async id=>{reads++;return aiDetail(id)}
  const h=await openInitial('AIReasonReviewWorkbench');fillAi(h);queueButton(h,1).props.onClick();h.flush();const old=h.tree
  const exporter=find(h.tree,n=>typeof n.type==='function'&&n.props.onWorkingChange);exporter.props.onWorkingChange(true);h.renderNoEffects();h.accept(old);await h.settle();assert.equal(reads,1)
})
test('AI unknown opinion retains the original recovery key and does not submit when opening another case',async()=>{
  const calls=[];let reads=0
  globalThis.__waterinkApis.ai.get=async id=>{reads++;return aiDetail(id)}
  globalThis.__waterinkApis.ai.write=async op=>{calls.push(op);if(calls.length===1)throw new RequestError('REQUEST_TIMEOUT');return {saved:{revision:1},replayed:true}}
  const h=await openInitial('AIReasonReviewWorkbench');fillAi(h);find(h.tree,n=>n.type==='form').props.onSubmit({preventDefault(){}});await h.settle()
  assert.equal(calls.length,1);assert.equal(queueButton(h,1).props.disabled,true)
  // Calling an obsolete handler as well as the disabled UI must fail closed.
  queueButton(h,1).props.onClick();await h.settle();assert.equal(reads,1);assert.equal(h.dialog.open,false);assert.equal(calls.length,1)
  button(h.tree,'按原标识确认保存').props.onClick();await h.settle();assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.equal(globalThis.__waterinkKey,1)
})
for(const name of ['AssessmentQuestionWorkbench','AIReasonReviewWorkbench'])test(`${name} unmount aborts the accepted read and ignores its late response`,async()=>{
  const next=defer();let signal
  const api=globalThis.__waterinkApis[name==='AssessmentQuestionWorkbench'?'question':'ai']
  const original=api.get;api.get=(id,abort)=>{if(id==='one')return original(id,abort);signal=abort;return next.promise}
  const h=await openInitial(name);queueButton(h,1).props.onClick();h.flush();assert.equal(signal.aborted,false);h.dispose();assert.equal(signal.aborted,true)
  next.resolve(name==='AssessmentQuestionWorkbench'?detail('two'):aiDetail('two'));await tick();assert.equal(h.lateWrites,0)
})
for(const name of ['CourseAbilityWorkbench','AssessmentQuestionWorkbench','AIReasonReviewWorkbench'])test(`${name} unmount cancels pending consent; stale accept cannot read or write`,async()=>{
  let reads=0
  if(name==='CourseAbilityWorkbench')globalThis.__waterinkCourseRead=async url=>{reads++;return {ability:ability(url.split('/').at(-2))}}
  else globalThis.__waterinkApis[name==='AssessmentQuestionWorkbench'?'question':'ai'].get=async id=>{reads++;return name==='AssessmentQuestionWorkbench'?detail(id):aiDetail(id)}
  const h=await openInitial(name)
  if(name==='CourseAbilityWorkbench'){input(h.tree,'textarea').props.onChange({target:{value:'未保存'}});h.flush()}else if(name==='AssessmentQuestionWorkbench')fillQuestionReview(h);else fillAi(h)
  queueButton(h,1).props.onClick();h.flush();assert.equal(h.dialog.open,true);const old=h.tree;h.dispose();h.accept(old);await tick();assert.equal(reads,1);assert.equal(globalThis.__waterinkKey,0)
})
