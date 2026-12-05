import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const read=name=>readFile(new URL(`../src/${name}`,import.meta.url),'utf8')
const data=value=>`data:text/javascript;base64,${Buffer.from(value).toString('base64')}`
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
const hooksUrl=data(['useState','useEffect','useLayoutEffect','useRef','useCallback','useId'].map(name=>`export const ${name}=(...args)=>globalThis.__waterinkContentHost.${name}(...args)`).join(';'))
const jsxUrl=data('export const jsx=(type,props)=>({type,props});export const jsxs=jsx;export const Fragment="fragment";')
const controllerUrl=data(compile(await read('components/confirmation.ts')))
let dialogCode=compile(await read('components/ConfirmationDialog.tsx')).replace(/import ['"][^'"]+\.css['"];?/g,'')
for(const[from,to]of [['react',hooksUrl],['react/jsx-runtime',jsxUrl],['./confirmation',controllerUrl]])dialogCode=dialogCode.replaceAll(`'${from}'`,JSON.stringify(to)).replaceAll(`"${from}"`,JSON.stringify(to))
const dialogUrl=data(dialogCode)
const original=await read('App.tsx')
const ast=ts.createSourceFile('App.tsx',original,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
const required=['emptyContentForm','lines','contentFormFromLesson','parseEditorialContent','uncertainEditorialWrite','ContentAdminPage']
const selected=ast.statements.filter(node=>ts.isFunctionDeclaration(node)?required.includes(node.name?.text):ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>required.includes(item.name.getText(ast))))
assert.equal(selected.length,required.length,'extract actual component and exact public helpers, not rewritten behavior')
const extracted=selected.map(node=>node.getText(ast)).join('\n')
let componentCode=compile(`import {useState,useEffect,useLayoutEffect,useRef,useCallback} from 'react';
import {useConfirmationDialog} from './ConfirmationDialog';
const adminLessonApi=new Proxy({},{get:(_,name)=>(...args)=>globalThis.__waterinkContentApi[name](...args)});
const authResponseCheckpoint=()=>()=>{}, validateResponse=()=>true, uncertainWrite=()=>false, RequestError=Error; const errorMessage=value=>String(value);const EditorialSources=()=>null;
${extracted}\nexport {ContentAdminPage};`)
for(const[from,to]of [['react',hooksUrl],['react/jsx-runtime',jsxUrl],['./ConfirmationDialog',dialogUrl]])componentCode=componentCode.replaceAll(`'${from}'`,JSON.stringify(to)).replaceAll(`"${from}"`,JSON.stringify(to))
const {ContentAdminPage}=await import(data(componentCode))
const all=node=>Array.isArray(node)?node.flatMap(all):!node||typeof node!=='object'?[]:[node,...all(node.props?.children)]
const text=node=>Array.isArray(node)?node.map(text).join(''):node==null||typeof node==='boolean'?'':typeof node!=='object'?String(node):text(node.props?.children)
const find=(tree,predicate)=>all(tree).find(predicate)
const button=(tree,label)=>{const node=find(tree,node=>node.type==='button'&&text(node).trim().startsWith(label));assert.ok(node,label);return node}
const input=(tree,placeholder)=>{const node=find(tree,node=>['input','textarea'].includes(node.type)&&node.props.placeholder===placeholder);assert.ok(node,placeholder);return node}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const deferred=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return {promise,resolve}}
const hosts=[]
const globals=Object.fromEntries(['window','document','HTMLElement'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]))

// Actual extracted ContentAdminPage and real confirmation/controller, using a
// deterministic lifecycle/native-element adapter, not a browser layout test.
function host(){
  const slots=[],effects=[],events=[];let cursor=0,changed=true,tree,disposed=false
  class Element{isConnected=true;focus(){document.activeElement=this}getClientRects(){return [{}]}}
  const cancel=new Element(),accept=new Element(),body=new Element(),trigger=new Element()
  const dialog=Object.assign(new Element(),{open:false,showModal(){this.open=true},close(){this.open=false;events.push(()=>find(tree,n=>n.type==='dialog')?.props.onClose())},contains(node){return node===cancel||node===accept},querySelectorAll(){return[cancel,accept]}})
  globalThis.HTMLElement=Element;globalThis.document={body,activeElement:trigger,querySelector:()=>dialog.open?dialog:null}
  globalThis.window={matchMedia:()=>({matches:true}),clearTimeout(){},setTimeout(){throw Error('reduced motion should avoid timer')}}
  const h={dialog,
    useState(initial){const at=cursor++;if(!(at in slots))slots[at]={value:typeof initial==='function'?initial():initial};return[slots[at].value,value=>{if(disposed)return;const next=typeof value==='function'?value(slots[at].value):value;if(!Object.is(next,slots[at].value)){slots[at].value=next;changed=true}}]},
    useRef(initial){return slots[cursor++]??={current:initial}},
    useId(){return 'waterink-content-'+cursor++},
    useCallback(fn,deps){const at=cursor++,old=slots[at];if(!old||deps.some((value,index)=>!Object.is(value,old.deps[index])))slots[at]={fn,deps};return slots[at].fn},
    useEffect(fn,deps){const at=cursor++,old=slots[at];if(!old||deps.some((value,index)=>!Object.is(value,old.deps[index]))){slots[at]={deps};effects.push(()=>{old?.cleanup?.();slots[at].cleanup=fn()})}},
    useLayoutEffect(fn,deps){return h.useEffect(fn,deps)},
    renderNoEffects(){cursor=0;globalThis.__waterinkContentHost=h;tree=ContentAdminPage({onExitRiskChange(){}});const modal=find(tree,n=>n.type==='dialog');modal.props.ref.current=dialog;const controls=all(modal).filter(n=>n.type==='button');controls[0].props.ref.current=cancel;return tree},
    flush(){let passes=0;do{assert.ok(++passes<25);changed=false;h.renderNoEffects();while(effects.length)effects.shift()();while(events.length)events.shift()()}while(changed);return tree},
    async settle(){await tick();return h.flush()},
    dispose(){if(disposed)return;disposed=true;for(const slot of slots)slot?.cleanup?.();while(events.length)events.shift()()},
    accept(view=tree){all(find(view,n=>n.type==='dialog')).filter(n=>n.type==='button')[1].props.onClick();return disposed?tree:h.flush()},
    cancel(){all(find(tree,n=>n.type==='dialog')).filter(n=>n.type==='button')[0].props.onClick();return h.flush()},
    get tree(){return tree},
  };hosts.push(h);h.flush();return h
}
const lesson=id=>({id,title:`合成课程${id}`,source:'合成原典',school_stage:'JUNIOR',difficulty:'基础',estimated_minutes:10,summary:'合成课程说明',status:'DRAFT',review:{status:'PENDING',content_version:'abcdef012345',issues:[]}})
const titlePlaceholder='例如：从人物关系推断词义'
test.beforeEach(()=>{globalThis.__waterinkContentApi={list:async()=>({lessons:[lesson('one'),lesson('two')]}),get:async id=>({lesson:lesson(id)})}})
test.afterEach(()=>{while(hosts.length)hosts.pop().dispose();for(const[key,descriptor]of Object.entries(globals)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key]}delete globalThis.__waterinkContentApi;delete globalThis.__waterinkContentHost})
async function opened(){const h=host();await h.settle();queue(h,0).props.onClick();await h.settle();return h}
const queue=(h,index)=>all(find(h.tree,n=>n.props?.className==='admin-lesson-list')).filter(n=>n.type==='button')[index]
function dirty(h){input(h.tree,titlePlaceholder).props.onChange({target:{value:'需要保留的合成草稿'}});return h.flush()}

test('uses the exact App component helpers and one existing station dialog without window.confirm',()=>{assert.match(extracted,/requestContentChange/);assert.match(extracted,/contentConfirmation\.modal/);assert.match(extracted,/useConfirmationDialog\(JSON\.stringify\(/);assert.doesNotMatch(extracted,/window\.confirm/);assert.match(extracted,/if \(working \|\| operationLock.current \|\| pendingRef.current\) return/)})
test('dirty new-course cancel preserves current title; explicit acceptance clears only local draft',async()=>{let writes=0;globalThis.__waterinkContentApi.create=async()=>writes++;const h=await opened();dirty(h);button(h.tree,'创建新关卡').props.onClick();h.flush();assert.equal(h.dialog.open,true);h.cancel();assert.equal(input(h.tree,titlePlaceholder).props.value,'需要保留的合成草稿');button(h.tree,'创建新关卡').props.onClick();h.flush();h.accept();assert.equal(input(h.tree,titlePlaceholder).props.value,'');assert.match(text(h.tree),/建立课程骨架/);assert.equal(writes,0)})
test('dirty lesson switch has no read before consent, cancel preserves, repeat accept reads once',async()=>{let reads=0;globalThis.__waterinkContentApi.get=async id=>{reads++;return{lesson:lesson(id)}};const h=await opened();dirty(h);queue(h,1).props.onClick();h.flush();assert.equal(reads,1);h.cancel();assert.equal(reads,1);assert.equal(input(h.tree,titlePlaceholder).props.value,'需要保留的合成草稿');queue(h,1).props.onClick();h.flush();const old=h.tree;h.accept();h.accept(old);await h.settle();assert.equal(reads,2);assert.equal(input(h.tree,titlePlaceholder).props.value,'合成课程two')})
test('draft change before passive effects invalidates old switch acceptance',async()=>{let reads=0;globalThis.__waterinkContentApi.get=async id=>{reads++;return{lesson:lesson(id)}};const h=await opened();dirty(h);queue(h,1).props.onClick();h.flush();const old=h.tree;input(h.tree,titlePlaceholder).props.onChange({target:{value:'更新的合成草稿'}});h.renderNoEffects();h.accept(old);await h.settle();assert.equal(reads,1);assert.equal(input(h.tree,titlePlaceholder).props.value,'更新的合成草稿')})
test('reviewer change before passive effects invalidates old discard consent',async()=>{let reads=0;globalThis.__waterinkContentApi.get=async id=>{reads++;return{lesson:lesson(id)}};const h=await opened();dirty(h);queue(h,1).props.onClick();h.flush();const old=h.tree;input(h.tree,'填写实际审核人的署名').props.onChange({target:{value:'新合成核对员'}});h.renderNoEffects();h.accept(old);await h.settle();assert.equal(reads,1);assert.equal(input(h.tree,'填写实际审核人的署名').props.value,'新合成核对员')})
test('busy save invalidates open discard consent and blocks current new/switch handlers',async()=>{let reads=0;const save=deferred();globalThis.__waterinkContentApi.get=async id=>{reads++;return{lesson:lesson(id)}};globalThis.__waterinkContentApi.update=()=>save.promise;const h=await opened();dirty(h);queue(h,1).props.onClick();h.flush();const old=h.tree;find(h.tree,n=>n.type==='form').props.onSubmit({preventDefault(){}});h.renderNoEffects();h.accept(old);h.flush();assert.equal(button(h.tree,'创建新关卡').props.disabled,true);button(h.tree,'创建新关卡').props.onClick();queue(h,1).props.onClick();h.flush();assert.equal(reads,1);assert.equal(h.dialog.open,false);save.resolve({lesson:lesson('one')});await h.settle()})
test('unmount cancels a pending switch so a stale modal event never reads',async()=>{let reads=0;globalThis.__waterinkContentApi.get=async id=>{reads++;return{lesson:lesson(id)}};const h=await opened();dirty(h);queue(h,1).props.onClick();h.flush();const old=h.tree;h.dispose();h.accept(old);await tick();assert.equal(reads,1);assert.equal(h.dialog.open,false)})
