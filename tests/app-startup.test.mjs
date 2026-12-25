import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import * as transactions from '../web/core/transactions.js';
import {buildInlineIndex} from '../web/core/inline-text.js';
import {inlineLineItemAt,inlineLineItems} from '../web/core/inline-fragments.js';
import {DocumentClient,VisualCommitRefused,editorText,sameSources} from '../web/core/document-client.js';
import {TypingRecoveryController} from '../web/core/typing-recovery.js';
import {captureCloseEdits,CloseController} from '../web/core/close-controller.js';
import {createWorkspaceInvoke} from '../web/core/workspace-protocol.js';
import {ProjectControls,renderProjectRecents} from '../web/core/project-controls.js';
import {PictureEditor} from '../web/core/picture-editor.js';
import {HomeLauncher} from '../web/core/home-launcher.js';
import {canParkProject,ProjectSessions,workspaceShortcut} from '../web/core/project-sessions.js';
import {PDFEditMenu} from '../web/core/pdf-edit-menu.js';
import {PDFSearch} from '../web/core/pdf-search.js';
import {PDFPageActions} from '../web/core/pdf-page-actions.js';
import {bindPDFScrolling} from '../web/core/pdf-scroll.js';
import {SetupHelp} from '../web/core/setup-help.js';
import {installPerformanceDiagnostics,performanceOutcome} from '../web/core/performance-diagnostics.js';
import {SourceHighlight,selectionSourceRange} from '../web/core/source-highlight.js';
import {applyTextInputAppearance,renderProtectedCommands} from '../web/core/text-input-appearance.js';
import {positionDialogNear,clearDialogPosition} from '../web/core/dialog-anchor.js';
import {createCompileInvoke} from '../web/core/compile-progress.js';
import {startPDFWorker} from '../web/core/pdf-document.js';
import {PreliminaryPreview} from '../web/core/preliminary-preview.js';
import {PreliminaryPDFSurface,renderPreliminaryPDF} from '../web/core/preliminary-pdf.js';
import {acceptUnverifiedPreview} from '../web/core/build-protocol.js';

const [app,html]=await Promise.all(['app.js','index.html'].map(name=>readFile(new URL('../web/'+name,import.meta.url),'utf8')));
const tick=()=>new Promise(setImmediate);
const finalReply={ok:true,build_id:'settled',revision:0,pdf:[37,80,68,70,45],objects:[],log:'',engine:'pdflatex',
 seconds:1,verification_eligible:true,passes:2,diagnostics:[],job_id:1};
function sendPreliminary(t){
 const args=t.context.progressRequest;
 args.onPreview.onmessage({schema:1,phase:'first_pass',project_id:args.projectId,revision:args.revision,
  request_id:args.requestId,engine:'pdflatex',seconds:.1,diagnostics:[],pdf:[37,80,68,70,45]});
}
async function changeSource(t,transform){
 const original=t.model.value;
 t.model.value=transform(original);
 t.handlers.change({changes:[{rangeOffset:0,rangeLength:original.length,text:t.model.value}]});
 await t.context.shell.state.client.flush();
}

test('a normal launch shows Home and recent projects without starting TeX',async()=>{
 const t=boot({example:false});await t.context.startup;
 assert.deepEqual(t.calls.map(([name])=>name),['startup_project_path','recent_projects']);
 assert.equal(t.context.shell.state.project,null);
 assert.equal(t.context.shell.homeLauncher.onHome,true);
 assert.equal(t.elements.get('workspace-editor').inert,true);
 assert.equal(t.elements.get('home-recents').textContent,'Projects you open will appear here.');
});

test('a direct .tex launch opens the source and waits for Compile',async()=>{
 const path='C:/Documents/Draft folder/main.tex';
 const t=boot({example:false,startupPath:path});await t.context.startup;
 assert.deepEqual(t.calls.map(([name])=>name),['startup_project_path','open_project','document_snapshot']);
 assert.equal(t.calls[1][1].path,path);
 assert.equal(t.context.shell.state.project.id,'opened-path');
 assert.equal(t.context.shell.homeLauncher.onHome,false);
 assert.equal(t.elements.get('workspace-editor').inert,false);
 assert.equal(t.context.shell.state.compileApproved,false);
});

test('an unavailable startup path leaves Home ready for a different project',async()=>{
 const t=boot({example:false,startupPath:'C:/missing/main.tex',pathFailure:'Project moved'});
 await t.context.startup;
 assert.deepEqual(t.calls.map(([name])=>name),['startup_project_path','open_project','recent_projects']);
 assert.equal(t.context.shell.homeLauncher.onHome,true);
 assert.equal(t.context.shell.state.project,null);
 assert.equal(t.elements.get('toast').textContent,'Project moved');
});

test('a missing recent project leaves the previous project and view available',async()=>{
 const recent={name:'Missing Article',path:'missing/main.tex',main:'main.tex',engine:'auto',opened:100};
 const t=boot({recents:[recent],recentFailure:'Project moved'});await t.context.startup;
 const {state}=t.context.shell,client=state.client;
 await t.elements.get('home-tab').onclick();
 assert.equal(t.elements.get('workspace-editor').inert,true);
 const tools=t.elements.get('home-recents');
 assert.deepEqual(tools.children[0].children.map(child=>child.textContent),['Missing Article · main.tex',recent.path]);
 await tools.children[0].onclick();
 assert.equal(t.elements.get('toast').textContent,'Project moved');
 assert.equal(t.context.shell.homeLauncher.onHome,true);
 assert.equal(state.client,client);
 t.elements.get('editor-tab').onclick();
 assert.equal(t.elements.get('workspace-editor').inert,false);
 assert.equal(state.client,client);
});

test('the shipped shell requests and publishes only a settled PDF',async()=>{
 const t=boot({deferCompile:true});await tick();
 const state=t.context.shell.state;
 assert.equal(t.context.shell.preliminary,null);
 assert.equal(t.context.progressRequest.purpose,'preview');
 assert.equal(Object.hasOwn(t.context.progressRequest,'onPreview'),false);
 assert.equal(state.pdf,null);
 assert.equal(t.elements.get('pages').inert,false);
 assert.equal(t.context.workerStarts,1);
 assert.equal(t.context.finalPDFLoads,0);
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 assert.equal(state.result.build_id,'settled');
 assert.equal(state.compiled,0);
 assert.equal(t.context.temporaryRenders,0);
 assert.equal(t.context.finalPDFLoads,1);
 assert.equal(t.context.workerDisposals,0);
 assert.equal(t.calls.some(([name])=>name==='verify_build'),true);
});

test('returning from Home cannot resume a Find started in the earlier workspace',async()=>{
 const t=boot({deferCompile:true});await tick();
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 const {state}=t.context.shell,view=state.view;
 let release,scrolls=0;
 view.pdf.getPage=()=>new Promise(resolve=>{release=resolve});
 view.pages=[{shell:{
   isConnected:true,classList:{add(){}},scrollIntoView(){scrolls++},querySelectorAll:()=>[],
 }}];
 const query=t.elements.get('pdf-query'),next=t.elements.get('pdf-find-next'),count=t.elements.get('pdf-matches');
 query.value='target';
 const pending=next.onclick();
 assert.equal(count.textContent,'Searching…');
 await t.elements.get('home-tab').onclick();
 assert.equal(next.disabled,true);
 t.elements.get('editor-tab').onclick();
 assert.equal(state.view,view);
 assert.equal(next.disabled,false);
 release({getTextContent:async()=>({items:[{str:'target'}]})});
 await pending;
 assert.equal(scrolls,0);
 assert.equal(count.textContent,'');
 assert.equal(query.value,'target');
 await next.onclick();
 assert.equal(scrolls,1);
 assert.equal(count.textContent,'1 / 1');
});

test('a source edit between verification and publication retains the earlier PDF',async()=>{
 const t=boot({deferCompile:true});await tick();
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 const state=t.context.shell.state,previous=state.pdf;
 const stage=t.context.stageCandidate;
 t.context.stageCandidate=async options=>{
   const candidate=await stage(options);
   await changeSource(t,source=>source.replace('shell fixture','newer source'));
   return candidate;
 };
 const compiling=t.elements.get('compile').onclick();await tick();
 t.context.finishCompile({...structuredClone(finalReply),build_id:'stale-preview'});
 await compiling;
 assert.equal(state.revision,1);assert.match(state.sources['main.tex'],/newer source/);
 assert.equal(state.pdf,previous);assert.equal(state.result.build_id,'settled');
 assert.equal(state.compiled,0);assert.equal(state.busy,false);
 assert.equal(t.calls.some(([name,args])=>name==='pin_displayed_build'&&args.buildId==='stale-preview'),false);
 assert.equal(t.context.workerDisposals,1);
});

test('after a source error the shipped shell keeps the last PDF and publishes the corrected source',async()=>{
 const t=boot({deferCompile:true});await tick();
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 const state=t.context.shell.state,previous=state.pdf;
 const original=state.sources['main.tex'];
 await changeSource(t,source=>source.replace('Native shell fixture','\\MissingFixtureCommand'));
 const failed=t.elements.get('compile').onclick();await tick();
 assert.equal(t.context.progressRequest.revision,1);
 t.context.finishCompile({...structuredClone(finalReply),ok:false,pdf:[],verification_eligible:false,
   revision:1,build_id:'failed',log:'! Undefined control sequence.'});
 await failed;
 assert.equal(state.pdf,previous);assert.equal(state.compiled,0);
 assert.match(t.elements.get('banner').textContent,/Undefined control sequence/);
 assert.equal(t.elements.get('banner').classList.contains('hidden'),false);

 await changeSource(t,()=>original.replace('Native shell fixture','Corrected source'));
 const corrected=t.elements.get('compile').onclick();await tick();
 assert.equal(t.context.progressRequest.revision,2);
 t.context.finishCompile({...structuredClone(finalReply),revision:2,build_id:'corrected'});await corrected;
 assert.notEqual(state.pdf,previous);assert.equal(state.result.build_id,'corrected');
 assert.equal(state.compiled,2);assert.equal(state.busy,false);
 assert.equal(t.elements.get('banner').classList.contains('hidden'),true);
 assert.equal(t.calls.some(([name,args])=>name==='pin_displayed_build'&&args.buildId==='failed'),false);
 assert.equal(t.calls.some(([name,args])=>name==='pin_displayed_build'&&args.buildId==='corrected'),true);
});

test('the experimental shell keeps preliminary bytes out of settled state, pinning and verification until final publication',async()=>{
 const t=boot({deferCompile:true,enablePreliminary:true});await tick();sendPreliminary(t);await tick();
 const state=t.context.shell.state;
 assert.equal(t.context.shell.preliminary.visible,true);assert.equal(state.result,null);assert.equal(state.pdf,null);assert.equal(state.compiled,-1);
 assert.equal(t.elements.get('pages').inert,true);assert.equal(t.elements.get('export').disabled,true);
 assert.equal(t.calls.some(([name])=>['verify_build','pin_displayed_build'].includes(name)),false);
 const late=t.context.progressRequest.onPreview.onmessage;
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 assert.equal(state.result.build_id,'settled');assert.equal(state.compiled,0);assert.equal(t.context.shell.preliminary.visible,false);
 assert.equal(t.context.temporaryDisposals,1);assert.equal(t.elements.get('pages').inert,false);
 assert.equal(t.calls.some(([name])=>name==='verify_build'),true);
 late({});await tick();assert.equal(t.context.temporaryRenders,1);
});

test('a later compiler failure clears the preliminary view and retains the earlier PDF and source',async()=>{
 const t=boot({deferCompile:true,enablePreliminary:true});await tick();const state=t.context.shell.state;
 const previous={destroy(){throw Error('The earlier PDF must remain alive')}};
 state.pdf=previous;state.result={...finalReply,build_id:'earlier'};state.compiled=0;
 const sources={...state.sources};sendPreliminary(t);await tick();
 assert.equal(t.context.shell.preliminary.visible,true);
 t.context.failCompile(Error('Synthetic later pass failed'));await t.context.startup;
 assert.equal(state.pdf,previous);assert.equal(state.result.build_id,'earlier');assert.deepEqual({...state.sources},sources);
 assert.equal(t.context.temporaryDisposals,1);assert.equal(t.elements.get('pages').inert,false);
 assert.equal(t.context.finalPDFLoads,0);
 assert.equal(t.context.workerDisposals,1);
 assert.match(t.elements.get('banner').textContent,/Synthetic later pass failed/);
});

// Run the complete production shell. IDs come only from the shipped HTML;
// looking up a missing control returns null, as it does in the actual WebView.
function boot({markup=html,openFailure=null,pathFailure=null,badSnapshot=false,adapterFailure=null,deferCompile=false,enablePreliminary=false,pendingSave=null,badRecoverySnapshot=false,withChapter=false,example=true,startupPath=null,recents=[],recentFailure=null,preferences=new Map()}={}){
  const calls=[],compileStates=[],elements=new Map(),options={},handlers={};
  function element(id=''){
    const classes=new Set(),attributes=new Map();
    return {id,value:'',textContent:'',disabled:false,checked:false,open:false,isConnected:true,children:[],style:{setProperty(){},removeProperty(){}},dataset:{},inert:false,clientWidth:640,clientHeight:900,scrollTop:0,
      classList:{add:n=>classes.add(n),remove:n=>classes.delete(n),contains:n=>classes.has(n),
        toggle(n,force){const enabled=force??!classes.has(n);if(enabled)classes.add(n);else classes.delete(n);return enabled}},
      setAttribute(k,v){attributes.set(k,v)},getAttribute:k=>attributes.get(k)??null,removeAttribute:k=>attributes.delete(k),
      listeners:{},addEventListener(name,fn){this.listeners[name]=fn},removeEventListener(){},before(){},after(){},matches(){return false},closest(){return null},replaceChildren(...children){this.children=children},
      append(...children){for(const child of children)child.parentElement=this;this.children.push(...children)},
      remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(x=>x!==this)},
      contains(node){for(let current=node;current;current=current.parentElement)if(current===this)return true;return false},
      getClientRects(){return [{}]},focus(){context.document.activeElement=this;this.onfocus?.()},showModal(){this.open=true},close(){this.open=false}};
  }
  for(const match of markup.matchAll(/\bid="([^"]+)"/g)){
    assert.ok(!elements.has(match[1]),'Duplicate HTML ID: '+match[1]);
    elements.set(match[1],element(match[1]));
  }
  if(elements.has('auto'))elements.get('auto').checked=true;
  const source='\\documentclass{article}\n\\begin{document}\nNative shell fixture\n\\end{document}\n';
  const project={id:'fixture',name:'Fixture',main:'main.tex',sources:{'main.tex':source},recoveries:pendingSave?[pendingSave]:[],recovery_error:null,restored:false,draft_warning:null,source_only:false};
  if(withChapter)project.sources['chapter.tex']='Fixture chapter.\n';
  const snapshot={revision:0,sources:project.sources,main:project.main,engine:'auto',can_undo:false,can_redo:false,selection:null,recovery:{draft_id:null,protected_revision:null,error:null}};
  const model={value:'',setValue(v){this.value=v},setEOL(){},getValue(){return this.value},getLineCount(){return this.value.split('\n').length}};
  const editor={createContextKey:()=>({set(){}}),updateOptions:o=>Object.assign(options,o),
    onDidChangeModelContent(fn){handlers.change=fn},onDidChangeCursorPosition(){},onDidChangeCursorSelection(){return {dispose(){}}},
    addAction(){},addCommand(){},onDidCompositionStart(){},onDidCompositionEnd(){},getSelections:()=>[],hasTextFocus:()=>false,
    saveViewState:()=>({}),restoreViewState(){},setPosition(position){handlers.lastPosition=position},focus(){}};
  let nativeSource=source;
  const autoTimers=new Map();let nextTimer=0;
  const context={buildInlineIndex,inlineLineItemAt,inlineLineItems,draftRecoveryEnabled:false,...transactions,bindPDFScrolling,SourceHighlight,selectionSourceRange,applyTextInputAppearance,renderProtectedCommands,positionDialogNear,clearDialogPosition,DocumentClient,VisualCommitRefused,editorText,sameSources,TypingRecoveryController,CloseController,createWorkspaceInvoke,ProjectControls,renderProjectRecents,HomeLauncher,canParkProject,ProjectSessions,PDFEditMenu,PDFSearch,PDFPageActions,SetupHelp,installPerformanceDiagnostics,performanceOutcome,AbortController,structuredClone,console,
    captureCloseEdits,workspaceShortcut,
    createCompileInvoke,startPDFWorker,PreliminaryPreview,PreliminaryPDFSurface,renderPreliminaryPDF,acceptUnverifiedPreview,
    capturePDFScrollAnchor:()=>null,parkPDFView:()=>({top:0,left:0}),returnPDFView(){},
    Channel:class{constructor(callback){this.onmessage=callback}},
    PDFPageView:class{},EventBus:class{},SimpleLinkService:class{},self:{},pdfjs:{GlobalWorkerOptions:{},PDFWorker:{create(){
      context.workerStarts++;return {promise:Promise.resolve(),destroy(){context.workerDisposals++}};
    }}},pdfWorkerURL:'test-worker',EditorWorker:class{},
    monaco:{languages:{register(){},setMonarchTokensProvider(){},setLanguageConfiguration(){}},
      editor:{defineTheme(){},createModel:()=>model,create:()=>editor,EndOfLineSequence:{LF:0}},
      KeyMod:{CtrlCmd:1,Shift:2},KeyCode:{KeyS:3,Enter:4,KeyZ:5,KeyY:6}},
    PictureEditor,CanvasController:class{clear(){}bind(){}unbindPages(){}alignZoomFocus(){}},
    document:{getElementById:id=>elements.get(id)||null,createElement:()=>element(),createDocumentFragment:()=>element(),
      querySelectorAll:selector=>selector==='dialog[open]'?[...elements.values()].filter(e=>e.open):[],
      querySelector(selector){return this.querySelectorAll(selector)[0]??null},
      addEventListener:(name,fn)=>{handlers[name]=fn}},
    navigator:{clipboard:{}},window:{addEventListener(){}},
    setTimeout(fn,delay){const id=++nextTimer;if(delay===800)autoTimers.set(id,fn);return id},
    clearTimeout:id=>autoTimers.delete(id),
    localStorage:{getItem:key=>preferences.get(key)??null,setItem:(key,value)=>preferences.set(key,value)},
    getCurrentWindow:()=>({onCloseRequested:fn=>{handlers.close=fn}}),
    open:async()=>null,save:async()=>null,confirm:async()=>true,
    nativeInvoke:async(name,args)=>{
      calls.push([name,args]);
      const reply=context.nativeReply?.(name,args);if(reply!==undefined)return reply;
      if(name==='startup_project_path')return startupPath;
      if(name==='recent_projects')return recents;
      if(name==='open_recent'){
        if(recentFailure)throw Error(recentFailure);
        return project;
      }
      if(name==='open_project'){
        if(openFailure)throw Error(openFailure);
        if(args.path&&pathFailure)throw Error(pathFailure);
        return args.path?{...project,id:'opened-path',name:'Opened path'}:project;
      }
      if(name==='document_snapshot')return badSnapshot||badRecoverySnapshot&&args.projectId==='recovered-save'?{...snapshot,sources:null}:snapshot;
      if(name==='project_recoveries')return project.recoveries;
      if(name==='recover_document')return {...project,id:'recovered-save',recoveries:[]};
      if(name==='discard_document_recovery')return [];
      if(name==='document_edit'){
        const [{offset,length,text}]=args.changes;
        nativeSource=nativeSource.slice(0,offset)+text+nativeSource.slice(offset+length);
        return {...snapshot,kind:'source_delta',base_revision:args.revision,revision:args.revision+1,
          can_undo:true,sources:{'main.tex':nativeSource}};
      }
      if(name==='typing_drafts')return {drafts:[],errors:[]};
      if(name==='close_document')return {warning:null};
      if(name==='compile_document')compileStates.push({saving:context.shell.state.saving,opening:context.shell.state.opening,projectId:context.shell.state.project.id});
      if(name==='compile_document'&&deferCompile){context.progressRequest=args;return new Promise((resolve,reject)=>{context.finishCompile=resolve;context.failCompile=reject})}
      if(deferCompile&&['verify_build','pin_displayed_build','cancel_compilation','export_document_build'].includes(name))return null;
      if(name==='describe_adapters')return [];
      if(name==='plan_adapter'&&adapterFailure)throw Error(adapterFailure);
      throw Error('Test compiler unavailable');
    }};
  context.document.body=element("body");context.document.activeElement=context.document.body;
  context.workerStarts=0;context.workerDisposals=0;context.finalPDFLoads=0;
  if(deferCompile){
    context.temporaryDisposals=0;context.temporaryRenders=0;
    context.location={href:'http://localhost/'};context.URL=URL;
    context.renderPreliminaryPDF=async()=>{context.temporaryRenders++;return {canvas:element(),page:1,pageCount:1,dispose(){context.temporaryDisposals++}}};
    context.preparePDFView=async(_library,_result,{workerStartup})=>{
      const worker=await workerStartup?.take();context.finalPDFLoads++;
      return {pdf:{destroy:async()=>worker?.destroy()},fragment:element(),pageCount:1,scale:1,pages:[],dispose(){}};
    };
    context.publishPDFView=()=>{};
  }
  const startup=example?"$('home-example').onclick()":'launchApp()';
  let script=app.replace(/^import .*;\r?$/gm,'').replace(/void launchApp\(\);\s*$/,'globalThis.startup = '+startup+';');
  if(enablePreliminary)script=script.replace('const ENABLE_PRELIMINARY_PREVIEW = false;','const ENABLE_PRELIMINARY_PREVIEW = true;');
  vm.runInNewContext(script+'\nglobalThis.shell={state,preliminary,updateControls,applyLayoutControl,getLayoutContext:()=>layoutContext,showFailure,projectControls,homeLauncher,projectSessions,openProject,switchProjectTab,compile,commitSources,setLayoutContext:context=>{layoutContext=context}};',context,{filename:'web/app.js'});
  return {context,calls,compileStates,elements,options,model,handlers,autoTimers};
}

test('disabling Auto compile survives relaunch and leaves typing and manual Compile available',async()=>{
  const preferences=new Map();
  const first=boot({preferences});await first.context.startup;
  const checkbox=first.elements.get('auto');
  await changeSource(first,source=>source.replace('Native shell fixture','Pending edit'));
  assert.equal(first.autoTimers.size,1);
  checkbox.checked=false;checkbox.onchange();
  assert.equal(first.autoTimers.size,0);

  const relaunched=boot({preferences});await relaunched.context.startup;
  assert.equal(relaunched.elements.get('auto').checked,false);
  assert.equal(relaunched.compileStates.length,0);
  await changeSource(relaunched,source=>source.replace('Native shell fixture','Edited text'));
  assert.match(relaunched.context.shell.state.sources['main.tex'],/Edited text/);
  assert.equal(relaunched.compileStates.length,0);
  assert.equal(relaunched.autoTimers.size,0);
  await relaunched.elements.get('compile').onclick();
  assert.equal(relaunched.compileStates.length,1);
});

test('opening the example enables source editing',async()=>{
  const t=boot();await t.context.startup;
  assert.equal(t.calls[0][0],'open_project');assert.equal(t.calls[0][1].path,null);
  assert.equal(t.context.shell.state.project.name,'Fixture');
  assert.match(t.model.value,/Native shell fixture/);assert.equal(t.options.readOnly,false);
  assert.equal(t.elements.get('project-name').textContent,'Fixture');
  assert.notEqual(t.elements.get('status').textContent,'Starting…');
  assert.equal(typeof t.elements.get('open').onclick,'function');
  assert.equal(typeof t.handlers.close,'function');
  assert.equal(t.elements.get('cancel-compile').disabled,true);
});

test('Projects open path requests exactly one compile after adopting and unlocking, even with Auto off',async()=>{
  const t=boot();await t.context.startup;
  const before=t.compileStates.length;t.elements.get('auto').checked=false;
  t.elements.get('project-path').value='C:/synthetic/main.tex';
  await t.context.shell.projectControls.openPath();
  assert.equal(t.compileStates.length,before+1);
  assert.deepEqual(t.compileStates.at(-1),{saving:false,opening:false,projectId:'opened-path'});
  const request=t.calls.filter(([name])=>name==='compile_document').at(-1)[1];
  assert.equal(request.projectId,'opened-path');assert.equal(request.purpose,'preview');
  assert.equal(t.context.shell.state.compileApproved,true);
  assert.equal(t.context.shell.state.busy,false);assert.equal(t.context.shell.state.saving,false);
  assert.equal(t.context.shell.state.project.id,'opened-path');
  // The deliberately unavailable compiler must show its error, not the old
  // review-before-Compile prompt. This does not claim a real renderer pass.
  assert.equal(t.elements.get('banner').classList.contains('hidden'),false);
  assert.match(t.elements.get('banner').textContent,/Test compiler unavailable/);
  assert.doesNotMatch(t.elements.get('banner').textContent,/Review it before choosing Compile/);
  assert.equal(t.context.shell.state.canUndo,false);assert.equal(t.context.shell.state.canRedo,false);
});

test('a missing Projects path retains the displayed source and never requests another compile',async()=>{
  const t=boot({pathFailure:'Project path does not exist'});await t.context.startup;
  const before=t.compileStates.length,source=t.model.value,client=t.context.shell.state.client;
  t.elements.get('project-path').value='C:/missing/main.tex';
  await t.elements.get('project-open-path').onclick();
  assert.equal(t.compileStates.length,before);assert.equal(t.context.shell.state.client,client);
  assert.equal(t.model.value,source);assert.equal(t.context.shell.state.saving,false);
  assert.match(t.elements.get('toast').textContent,/does not exist/);
});

test('toolbar Open parks unsaved source and serializes a competing project request',{timeout:5000},async()=>{
  const t=boot();await t.context.startup;
  const shell=t.context.shell,state=shell.state,client=state.client;
  await changeSource(t,text=>text.replace('Native shell fixture','Unsaved original project'));
  const original=state.sources['main.tex'];
  t.context.open=async()=> 'C:/first/main.tex';
  const flush=client.flush.bind(client);
  let release,observeFlush;
  const waiting=new Promise(resolve=>{observeFlush=resolve});
  const pending=new Promise(resolve=>{release=resolve});
  client.flush=()=>{
    client.flush=flush;
    observeFlush();
    return pending.then(flush);
  };
  const first=t.elements.get('open').onclick();
  await waiting;
  assert.equal(t.options.readOnly,true);
  t.elements.get('project-path').value='C:/second/main.tex';
  const second=t.elements.get('project-open-path').onclick();
  try{
    await second;
    assert.equal(state.client,client);
    assert.match(t.elements.get('toast').textContent,/Wait for the current operation/);
  }finally{release()}
  await first;
  assert.equal(t.calls.filter(([name])=>name==='open_project').length,2);
  assert.equal(state.project.id,'opened-path');
  assert.equal(shell.projectSessions.items.size,2);
  assert.equal(t.calls.some(([name])=>name==='close_document'),false);
  await shell.switchProjectTab('fixture',{schedule:false});
  assert.equal(state.client,client);
  assert.equal(state.sources['main.tex'],original);
  assert.equal(t.model.value,original);
  assert.equal(state.opening,false);assert.ok(!state.saving);
  assert.equal(t.options.readOnly,false);
});

test('a file click waiting on the previous project cannot navigate its replacement',async()=>{
  const t=boot({withChapter:true});await t.context.startup;
  const state=t.context.shell.state,old=state.client,flush=old.flush.bind(old);
  const chapter=t.elements.get('file-list').children.find(child=>child.textContent==='chapter.tex');
  let release;
  const pending=new Promise(resolve=>{release=resolve});
  old.flush=()=>{old.flush=flush;return pending};
  const navigating=chapter.onclick();
  t.context.open=async()=> 'C:/other/main.tex';
  await t.elements.get('open').onclick();
  release(old.snapshot);await navigating;
  assert.equal(state.project.id,'opened-path');assert.equal(state.file,'main.tex');
});

test('a diagnostic retains its project identity and still opens its file within that project',async()=>{
  const t=boot({withChapter:true});await t.context.startup;
  const state=t.context.shell.state,diagnostic={file:'chapter.tex',line:1,message:'Fixture problem',severity:'error'};
  t.context.shell.showFailure(Object.assign(Error('Fixture error'),{diagnostics:[diagnostic]}));
  const action=t.elements.get('diagnostics').children[0].onclick;
  await action();
  assert.equal(state.file,'chapter.tex');assert.equal(t.handlers.lastPosition.lineNumber,1);

  t.context.open=async()=> 'C:/other/main.tex';
  await t.elements.get('open').onclick();
  await action();
  assert.equal(state.project.id,'opened-path');assert.equal(state.file,'main.tex');
});

test('a previous project navigation failure cannot replace the current editor banner',async()=>{
  const t=boot({withChapter:true});await t.context.startup;
  const state=t.context.shell.state,old=state.client,flush=old.flush.bind(old);
  const chapter=t.elements.get('file-list').children.find(child=>child.textContent==='chapter.tex');
  let fail;
  const pending=new Promise((_,reject)=>{fail=reject});
  old.flush=()=>{old.flush=flush;return pending};
  const navigating=chapter.onclick();
  t.context.open=async()=> 'C:/other/main.tex';
  await t.elements.get('open').onclick();
  const banner=t.elements.get('banner'),current=banner.textContent;
  fail(Error('Previous source disconnected'));await navigating;
  assert.equal(state.project.id,'opened-path');assert.equal(state.file,'main.tex');
  assert.equal(banner.textContent,current);assert.equal(t.options.readOnly,false);
});

test(
  "preview startup yields to close-all and can compile again after cancellation",
  { timeout: 5000 },
  async () => {
    const t = boot({ deferCompile: true });
    await tick();
    t.context.finishCompile(structuredClone(finalReply));
    await t.context.startup;
    t.context.open = async () => "C:/other/main.tex";
    await t.elements.get("open").onclick();
    const { state, projectSessions } = t.context.shell;
    t.elements.get("auto").checked = false;
    await changeSource(t, (source) =>
      source.replace("shell fixture", "unsaved source"),
    );
    const client = state.client;
    const flush = client.flush.bind(client);
    const pending = Promise.withResolvers();
    client.flush = () => {
      client.flush = flush;
      return pending.promise;
    };

    const closePrompt = t.elements.get("unsaved-close-dialog");
    let settleClose;
    closePrompt.addEventListener = (name, listener) => {
      assert.equal(name, "close");
      settleClose = listener;
    };
    const compile = t.elements.get("compile").onclick;
    const priorCalls = t.calls.length;
    const obsolete = compile();
    let prevented = false;
    t.handlers.close({
      preventDefault() {
        prevented = true;
      },
    });
    await tick();
    assert.equal(prevented, true);
    assert.equal(closePrompt.open, true);
    pending.resolve(client.snapshot);
    await tick();
    const premature = t.calls
      .slice(priorCalls)
      .filter(([name]) => name === "compile_document");
    if (premature.length) {
      t.context.finishCompile({
        ...structuredClone(finalReply),
        revision: state.revision,
      });
    }
    await obsolete;

    closePrompt.returnValue = "cancel";
    closePrompt.close();
    settleClose();
    await tick();
    assert.equal(projectSessions.items.size, 2);
    assert.equal(state.client, client);
    assert.equal(t.options.readOnly, false);
    assert.equal(premature.length, 0);

    const resumed = compile();
    await tick();
    assert.equal(t.context.progressRequest.revision, state.revision);
    t.context.finishCompile({
      ...structuredClone(finalReply),
      revision: state.revision,
      build_id: "after-close-cancel",
    });
    await resumed;
    assert.equal(state.result.build_id, "after-close-cancel");
  },
);

test(
  "a rejected preview startup after a project round trip leaves the restored banner intact",
  { timeout: 5000 },
  async () => {
    const t = boot();
    await t.context.startup;
    const { state, switchProjectTab } = t.context.shell;
    const original = state.client;
    t.elements.get("auto").checked = false;
    t.context.open = async () => "C:/other/main.tex";
    await t.elements.get("open").onclick();
    const otherId = state.project.id;
    await switchProjectTab("fixture", { schedule: false });
    const banner = t.elements.get("banner");
    banner.textContent = "Previously displayed compiler feedback";

    const flush = original.flush.bind(original);
    const pending = Promise.withResolvers();
    original.flush = () => {
      original.flush = flush;
      return pending.promise;
    };
    const obsolete = t.elements.get("compile").onclick();
    await switchProjectTab(otherId, { schedule: false });
    await switchProjectTab("fixture", { schedule: false });
    assert.equal(state.client, original);
    pending.reject(Error("Previous preview startup disconnected"));
    await obsolete;
    assert.equal(banner.textContent, "Previously displayed compiler feedback");
  },
);

test("an owned preview startup failure reports that source synchronization paused", async () => {
  const t = boot();
  await t.context.startup;
  const { client } = t.context.shell.state;
  const priorCalls = t.calls.length;
  client.flush = async () => {
    throw Error("Current source disconnected");
  };
  await t.elements.get("compile").onclick();
  assert.equal(
    t.calls.slice(priorCalls).some(([name]) => name === "compile_document"),
    false,
  );
  assert.match(
    t.elements.get("banner").textContent,
    /Source synchronization paused.*Current source disconnected/,
  );
});

test('an export whose destination arrives after a project switch cannot export the replacement',async()=>{
  const t=boot({deferCompile:true});await tick();
  t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
  let selectPath;
  t.context.save=()=>new Promise(resolve=>{selectPath=resolve});
  const exporting=t.elements.get('export').onclick();
  t.context.open=async()=> 'C:/other/main.tex';
  await t.elements.get('open').onclick();
  assert.equal(t.context.shell.state.project.id,'opened-path');
  const replacementToast = t.elements.get('toast').textContent;

  selectPath('C:/fixture/first-project.pdf');await tick();
  const builds=t.calls.filter(([name,args])=>name==='compile_document'&&args.purpose==='export');
  if(builds.length)t.context.finishCompile({...structuredClone(finalReply),build_id:'wrong-project'});
  await exporting;

  assert.deepEqual(builds,[]);
  assert.equal(t.calls.some(([name])=>name==='export_document_build'),false);
  assert.equal(t.elements.get('toast').textContent, replacementToast);
});

test('an export cannot start when its source flush overlaps a project switch',async()=>{
  const t=boot({deferCompile:true});await tick();
  t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
  const client=t.context.shell.state.client;
  let acknowledgeSource;
  client.tail=new Promise(resolve=>{acknowledgeSource=resolve});
  t.context.save=async()=> 'C:/fixture/first-project.pdf';
  const exporting=t.elements.get('export').onclick();await tick();
  t.context.open=async()=> 'C:/other/main.tex';
  const opening=t.elements.get('open').onclick();await tick();
  assert.equal(t.context.shell.state.opening,true);

  acknowledgeSource();await tick();
  const builds=t.calls.filter(([name,args])=>name==='compile_document'&&args.purpose==='export');
  if(builds.length)t.context.finishCompile({...structuredClone(finalReply),build_id:'overlapping-export'});
  await Promise.all([opening,exporting]);

  assert.deepEqual(builds,[]);
  assert.equal(t.calls.some(([name])=>name==='export_document_build'),false);
  assert.equal(t.context.shell.state.project.id,'opened-path');
  assert.match(t.elements.get('toast').textContent,/Wait for the current operation before exporting/i);
});

test('an export for the active project builds and writes its requested destination',async()=>{
  const t=boot({deferCompile:true});await tick();
  t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
  t.context.save=async()=> 'C:/fixture/export.pdf';
  const exporting=t.elements.get('export').onclick();await tick();
  assert.equal(t.context.progressRequest.purpose,'export');
  t.context.finishCompile({...structuredClone(finalReply),build_id:'exported'});
  await exporting;
  const command=t.calls.find(([name])=>name==='export_document_build');
  assert.equal(command[1].projectId,'fixture');assert.equal(command[1].buildId,'exported');
  assert.equal(command[1].path,'C:/fixture/export.pdf');
  assert.equal(t.context.shell.state.result.build_id,'settled');
  assert.equal(t.context.shell.state.busy,false);
});

for (const boundary of ["picker", "source flush"]) {
  test(`export ownership refuses newer source while awaiting the ${boundary}`, async () => {
    const t = boot();
    await t.context.startup;
    const handle = Promise.withResolvers();
    const client = t.context.shell.state.client;
    const path = "C:/fixture/obsolete-export.pdf";
    const start = t.calls.length;
    if (boundary === "picker") {
      t.context.save = () => handle.promise;
    } else {
      const flush = client.flush.bind(client);
      client.flush = () => {
        client.flush = flush;
        return handle.promise.then(flush);
      };
      t.context.save = async () => path;
    }

    const exporting = t.elements.get("export").onclick();
    await tick();
    await changeSource(t, (text) =>
      text.replace("Native shell fixture", "A newer source revision"),
    );
    assert.equal(t.context.shell.state.revision, 1);
    handle.resolve(path);
    await exporting;

    const requests = t.calls.slice(start);
    assert.deepEqual(
      requests.filter(
        ([name, args]) =>
          name === "compile_document" && args.purpose === "export",
      ),
      [],
    );
    assert.equal(
      requests.some(([name]) => name === "export_document_build"),
      false,
    );
    assert.equal(t.context.shell.state.busy, false);
  });
}

test("export ownership abandons a picker after Home and return to the same project", async () => {
  const t = boot();
  await t.context.startup;
  const handle = Promise.withResolvers();
  const { state, homeLauncher } = t.context.shell;
  const client = state.client;
  t.context.save = () => handle.promise;
  const start = t.calls.length;
  const exporting = t.elements.get("export").onclick();
  await tick();
  await homeLauncher.show();
  assert.equal(homeLauncher.showEditor(), true);
  assert.equal(state.client, client);
  handle.resolve("C:/fixture/obsolete-export.pdf");
  await exporting;
  assert.deepEqual(
    t.calls
      .slice(start)
      .filter(
        ([name, args]) =>
          name === "compile_document" && args.purpose === "export",
      ),
    [],
  );
  assert.equal(state.busy, false);
});

test("export ownership lets a dispatched write finish without publishing feedback after Home", async () => {
  const t = boot({ deferCompile: true });
  await tick();
  t.context.finishCompile(structuredClone(finalReply));
  await t.context.startup;
  const { state, homeLauncher } = t.context.shell;
  const atDispatch = Promise.withResolvers();
  const write = Promise.withResolvers();
  const path = "C:/fixture/dispatched.pdf";
  t.context.save = async () => path;
  state.client.exportBuild = (buildId, destination) => {
    atDispatch.resolve({ buildId, destination });
    return write.promise;
  };
  const exporting = t.elements.get("export").onclick();
  await tick();
  t.context.finishCompile({
    ...structuredClone(finalReply),
    build_id: "dispatched",
  });
  assert.deepEqual(await atDispatch.promise, {
    buildId: "dispatched",
    destination: path,
  });
  assert.equal(state.mutating, true);
  await homeLauncher.show();
  assert.equal(homeLauncher.showEditor(), true);
  const returnToast = t.elements.get("toast").textContent;
  write.resolve();
  await exporting;
  assert.equal(t.elements.get("toast").textContent, returnToast);
  assert.equal(state.mutating, false);
  assert.equal(state.busy, false);
});

test('cancelling at the verified export boundary prevents the destination write',async()=>{
  const t=boot({deferCompile:true});await tick();
  t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
  const stage=t.context.stageCandidate;
  t.context.stageCandidate=async options=>{
    const prepared=await stage(options);
    await t.elements.get('cancel-compile').onclick();
    return prepared;
  };
  t.context.save=async()=> 'C:/fixture/export.pdf';
  const exporting=t.elements.get('export').onclick();await tick();
  t.context.finishCompile({...structuredClone(finalReply),build_id:'cancelled-export'});
  await exporting;

  assert.equal(t.calls.some(([name,args])=>name==='verify_build'&&args.buildId==='cancelled-export'),true);
  assert.equal(t.calls.some(([name])=>name==='export_document_build'),false);
  assert.equal(t.context.shell.state.result.build_id,'settled');
  assert.equal(t.context.shell.state.busy,false);
});

test('removing the cancel control reproduces the native startup regression',()=>{
  const markup=html.replace(/<button id="cancel-compile"[^>]*>.*?<\/button>/,'');
  assert.notEqual(markup,html);
  assert.throws(()=>boot({markup}),/Cannot set properties of null/);
});

test('the visible cancel control fences the active job through the production handler',async()=>{
  const t=boot();await t.context.startup;
  const {state,updateControls}=t.context.shell;let cancelled=0;
  state.client={cancel:async()=>{cancelled++}};state.busy=true;state.pending='auto';
  const epoch=state.buildEpoch;updateControls();
  assert.equal(t.elements.get('cancel-compile').disabled,false);
  await t.elements.get('cancel-compile').onclick();
  assert.equal(cancelled,1);assert.equal(state.cancelRequested,true);
  assert.equal(state.buildEpoch,epoch+1);assert.equal(state.pending,false);
  state.mutating=true;updateControls();assert.equal(t.elements.get('cancel-compile').disabled,true);
});

test('an initial native open failure leaves a visible explanation and working retry control',async()=>{
  const t=boot({openFailure:'Project folder is unavailable'});await t.context.startup;
  assert.equal(t.context.shell.state.project,null);assert.equal(t.options.readOnly,false);
  assert.equal(t.elements.get('status').textContent,'Could not open project');
  assert.match(t.elements.get('banner').textContent,/Project folder is unavailable.*Open project/);
  assert.equal(t.elements.get('banner').classList.contains('hidden'),false);
  assert.equal(t.elements.get('open').disabled,false);
  assert.equal(typeof t.elements.get('open').onclick,'function');
});

test('the shipped setup help explains a known failure without invoking native operations',async()=>{
  const t=boot();await t.context.startup;
  const calls=t.calls.length,before=structuredClone(t.context.shell.state.sources);
  t.context.shell.showFailure(Error('xelatex was not found. Install MiKTeX or TeX Live, then reopen Texloom.'));
  assert.equal(t.elements.get('setup-error-help').classList.contains('hidden'),false);
  const errorHelp=t.elements.get('setup-error-help');
  errorHelp.onclick({currentTarget:errorHelp});
  assert.equal(t.elements.get('setup-dialog').open,true);
  assert.equal(t.elements.get('setup-context').textContent,'LaTeX compiler not found');
  assert.match(t.elements.get('setup-steps').children.map(c=>c.textContent).join(' '),/reopen Texloom/i);
  assert.equal(t.calls.length,calls);assert.deepEqual({...t.context.shell.state.sources},before);
  t.handlers.keydown({ctrlKey:true,key:'s',target:{closest:()=>null},preventDefault(){assert.fail('A setup dialog must retain its own keyboard input')}});
  t.elements.get('setup-close').onclick();assert.equal(t.elements.get('setup-dialog').open,false);
  t.context.shell.showFailure(Error('Unsupported transformation'));
  assert.equal(t.elements.get('setup-error-help').classList.contains('hidden'),true);
  const setupHelp=t.elements.get('setup-help');
  setupHelp.onclick({currentTarget:setupHelp});assert.equal(t.elements.get('setup-context').textContent,'Set up LaTeX for Texloom');
});

test('an invalid native snapshot cannot replace the existing editor or destroy its displayed PDF',async()=>{
  const t=boot({badSnapshot:true});let destroyed=0,aborted=0;
  const previous={id:'accepted',name:'Accepted'};
  Object.assign(t.context.shell.state,{project:previous,sources:{'main.tex':'Unsaved accepted text'},
    pdf:{destroy(){destroyed++}},renderAbort:{abort(){aborted++}}});
  t.model.value='Unsaved accepted text';
  await t.context.startup;
  assert.equal(t.context.shell.state.project,previous);
  assert.equal(t.context.shell.state.sources['main.tex'],'Unsaved accepted text');
  assert.equal(t.model.value,'Unsaved accepted text');assert.equal(destroyed,0);assert.equal(aborted,0);
  assert.deepEqual(t.calls.filter(([name])=>name==='close_document').map(([,args])=>args.projectId),['fixture']);
});

const pendingSave={id:'pending-save',state:'prepared',files:['main.tex']};

test('the interrupted Save confirmation excludes a competing recovery action',async()=>{
  const t=boot({pendingSave});await t.context.startup;
  const state=t.context.shell.state;
  state.saved={'main.tex':'Earlier saved text'};
  t.elements.get('recovery-choice').value=pendingSave.id;
  let resolveConfirm,confirmations=0;
  const decision=new Promise(resolve=>{resolveConfirm=resolve});
  t.context.confirm=()=>{confirmations++;return decision};
  const applying=t.elements.get('recovery-finish').onclick();
  const discarding=t.elements.get('recovery-discard').onclick();
  resolveConfirm(true);await Promise.all([applying,discarding]);
  assert.equal(confirmations,1);
  assert.equal(t.calls.filter(([name])=>name==='recover_document').length,1);
  assert.equal(t.calls.some(([name])=>name==='discard_document_recovery'),false);
  assert.equal(state.project.id,'recovered-save');assert.equal(state.saving,false);
});

test('a recovered Save with an invalid snapshot releases the rejected session',async()=>{
  const t=boot({pendingSave,badRecoverySnapshot:true});await t.context.startup;
  const state=t.context.shell.state,client=state.client;
  t.elements.get('recovery-choice').value=pendingSave.id;
  await t.elements.get('recovery-finish').onclick();
  assert.equal(state.client,client);assert.equal(state.project.id,'fixture');
  assert.deepEqual(t.calls.filter(([name])=>name==='close_document').map(([,args])=>args.projectId),['recovered-save']);
  assert.match(t.elements.get('toast').textContent,/could not be displayed/i);
  assert.equal(state.saving,false);
});

test('a refused layout value stays readable inside the open modal and cannot change source or history',async()=>{
  const explanation='Unsupported parameter value; use a simple bounded numeric value';
  const t=boot({adapterFailure:explanation});await t.context.startup;
  const {state,applyLayoutControl}=t.context.shell;
  state.result={verification_eligible:true};state.compiled=state.revision;
  const before=structuredClone(state.sources),revision=state.revision,callCount=t.calls.length;
  await t.elements.get('layout-controls').onclick();
  const context=t.context.shell.getLayoutContext();
  assert.equal(context.file,state.file);
  await applyLayoutControl(context,{control:0,key:'factor',value:'4',selection:null});
  assert.equal(t.elements.get('controls-dialog').open,true);
  assert.equal(t.elements.get('controls-message').textContent,explanation);
  assert.notEqual(t.elements.get('toast').textContent,explanation);
  assert.deepEqual({...state.sources},before);assert.equal(state.revision,revision);
  assert.equal(state.canUndo,false);assert.equal(state.canRedo,false);
  assert.deepEqual(t.calls.slice(callCount).map(([name])=>name),['describe_adapters','plan_adapter']);
});

test('stale layout controls explain the refusal in the modal before asking native code to plan',async()=>{
  const t=boot();await t.context.startup;
  await t.elements.get('layout-controls').onclick();
  const context = t.context.shell.getLayoutContext();
  assert.ok(context);
  await changeSource(t, source => source + ' revised');
  await t.context.shell.applyLayoutControl(context,{key:'factor',value:'1.15'});
  assert.match(t.elements.get('controls-message').textContent,/source changed.*Reopen Layout controls/);
  assert.equal(t.elements.get('controls-dialog').open,true);
  assert.equal(t.calls.some(([name])=>name==='plan_adapter'),false);
});

test('a detached layout action cannot replace feedback in a newly opened dialog', async () => {
  const t = boot();
  await t.context.startup;
  const open = t.elements.get('layout-controls').onclick;
  await open();
  const previous = t.context.shell.getLayoutContext();
  t.elements.get('controls-close').onclick();
  await open();
  assert.notEqual(t.context.shell.getLayoutContext(), previous);
  const message = t.elements.get('controls-message');
  message.textContent = 'Current dialog';
  await t.context.shell.applyLayoutControl(previous, {key: 'factor', value: '1.15'});
  assert.equal(message.textContent, 'Current dialog');
  assert.equal(t.elements.get('controls-dialog').open, true);
  assert.equal(t.calls.some(([name]) => name === 'plan_adapter'), false);
});

test('a compile that finishes after a tab switch updates only its originating project',async()=>{
 const t=boot({example:false,deferCompile:true});
 await t.context.startup;
 const shell=t.context.shell;
 await shell.openProject('C:/alpha/main.tex');
 assert.equal(shell.state.project.id,'opened-path');
 const original=shell.projectSessions.active;
 // Open a second native session without changing the first project's source.
 const second={...shell.state.project,id:'other-tab',name:'Other tab'};
 await shell.openProject(null,second);
 assert.equal(shell.state.project.id,second.id);
 await shell.switchProjectTab(original.project.id,{schedule:false});
 const build=shell.compile('manual');
 await tick();
 assert.equal(shell.state.busy,true);
 const settle=t.context.finishCompile;
 await shell.switchProjectTab(second.id,{schedule:false});
 assert.equal(shell.state.busy,false);
 assert.equal(shell.state.result,null);
 settle({...structuredClone(finalReply),build_id:'alpha-preview'});
 await build;
 assert.equal(shell.state.result,null);
 assert.equal(shell.state.project.id,second.id);
 await shell.switchProjectTab(original.project.id,{schedule:false});
 assert.equal(shell.state.result.build_id,'alpha-preview');
 assert.equal(shell.state.busy,false);
});

test('compiler output opens with keyboard focus and is parked while Home is visible',async()=>{
 const t=boot();await t.context.startup;
 const toggle=t.elements.get('log-toggle'),panel=t.elements.get('log-panel'),close=t.elements.get('close-log');
 assert.equal(toggle.getAttribute('aria-expanded'),'false');
 toggle.onclick();
 assert.equal(toggle.getAttribute('aria-expanded'),'true');
 assert.equal(t.context.document.activeElement,close);
 await t.elements.get('home-tab').onclick();
 assert.equal(panel.inert,true);
 assert.equal(panel.classList.contains('home-parked'),true);
 assert.equal(toggle.getAttribute('aria-expanded'),'false');
 t.elements.get('editor-tab').onclick();
 assert.equal(panel.inert,false);
 assert.equal(panel.classList.contains('hidden'),false);
 assert.equal(toggle.getAttribute('aria-expanded'),'true');
 let prevented=false,stopped=false;
 close.focus();panel.onkeydown({key:'Escape',preventDefault(){prevented=true},stopPropagation(){stopped=true}});
 assert.equal(prevented,true);
 assert.equal(stopped,true);
 assert.equal(panel.classList.contains('hidden'),true);
 assert.equal(toggle.getAttribute('aria-expanded'),'false');
 assert.equal(t.context.document.activeElement,toggle);
});

test('compiler announces the settled outcome and retains the prior PDF on failure or cancellation',async()=>{
 const t=boot({deferCompile:true});await tick();
 const announcement=t.elements.get('compile-announcement'),visible=t.elements.get('compile-state');
 const state=t.context.shell.state;
 const compile=()=>t.elements.get('compile').onclick();
 assert.equal(announcement.textContent,'Compiling candidate…');
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 assert.equal(announcement.textContent,'PDF compiled. 1 page.');
 assert.equal(visible.textContent,'');
 const previous=state.view;
 const failing=compile();await tick();
 t.context.failCompile(Error('Synthetic compiler failure'));await failing;
 assert.equal(state.view,previous);
 assert.equal(visible.textContent,'Compile failed');
 assert.equal(announcement.textContent,'Compilation failed. The previous PDF is still visible. Open Compiler output for details.');
 const canceled=compile();await tick();
 await t.elements.get('cancel-compile').onclick();
 t.context.finishCompile(structuredClone(finalReply));await canceled;
 assert.equal(state.view,previous);
 assert.equal(visible.textContent,'Compile canceled');
 assert.equal(announcement.textContent,'Compilation canceled.');
});

// Starts a visual edit whose native compile stays unanswered, as a frozen TeX process would.
async function startVisualEdit(){
 const t=boot({deferCompile:true});await tick();
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 const {state,commitSources}=t.context.shell;
 t.context.nativeReply=(name,args)=>{
  if(name==='document_prepare')return {token:'typed-edit',revision:args.revision+1};
  if(name==='document_discard')return null;
 };
 const before={sources:structuredClone(state.sources),revision:state.revision,view:state.view};
 const edited={'main.tex':state.sources['main.tex'].replace('Native shell fixture','Typed words')};
 const editing=commitSources(edited,{operation:{kind:'edit'},baselineBuildId:'settled'});
 await tick();
 assert.equal(t.calls.at(-1)[0],'compile_document');
 assert.equal(t.calls.at(-1)[1].token,'typed-edit');
 return {t,state,before,editing,async checkUnchanged(){
  assert.equal(await editing,false);
  assert.deepEqual({...state.sources},{...before.sources});assert.equal(state.revision,before.revision);
  assert.equal(state.canUndo,false);assert.equal(state.view,before.view);
  assert.equal(t.calls.some(([name])=>name==='document_commit'),false);
  assert.equal(state.busy,false);assert.equal(state.mutating,false);
  // The app stays usable: the next compile starts and publishes.
  assert.equal(t.elements.get('compile').disabled,false);
  const again=t.elements.get('compile').onclick();await tick();
  t.context.finishCompile({...structuredClone(finalReply),build_id:'after'});await again;
  assert.equal(state.result.build_id,'after');
 }};
}

test('a compile frozen during a visual edit can be canceled without changing source or history',async()=>{
 const {t,state,checkUnchanged}=await startVisualEdit();
 assert.equal(state.busy,true);assert.equal(state.mutating,false);
 assert.equal(t.elements.get('cancel-compile').disabled,false);
 await t.elements.get('cancel-compile').onclick();
 const [name,args]=t.calls.at(-1);
 assert.equal(name,'cancel_compilation');assert.equal(args.token,'typed-edit');
 t.context.failCompile(Error('Compilation cancelled or superseded'));
 await checkUnchanged();
});

test('a visual edit whose compiler froze explains it and leaves source and history unchanged',async()=>{
 const {t,checkUnchanged}=await startVisualEdit();
 const message='pdflatex stopped responding, so Texloom ended it. Your source was not changed. Try again.';
 t.context.finishCompile({...structuredClone(finalReply),ok:false,verification_eligible:false,build_id:'stalled',
  revision:1,pdf:[],log:'! Partial output',diagnostics:[{code:'compiler_stalled',severity:'error',message,file:null,line:null}]});
 await tick();
 assert.ok(t.elements.get('banner').textContent.startsWith(message),t.elements.get('banner').textContent);
 await checkUnchanged();
});

test('closing Layout controls cancels the change it is still compiling',async()=>{
 const t=boot({deferCompile:true});await tick();
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 const {state,homeLauncher,setLayoutContext,getLayoutContext,applyLayoutControl}=t.context.shell;
 const source=state.sources['main.tex'],edited=source.replace('Native shell fixture','Spaced words');
 t.context.nativeReply=(name,args)=>{
  if(name==='plan_adapter')return {sources:{'main.tex':edited},file:'main.tex'};
  if(name==='document_prepare')return {token:'layout-edit',revision:args.revision+1};
  if(name==='document_discard')return null;
 };
 const dialog=t.elements.get('controls-dialog');dialog.showModal();
 setLayoutContext({client:state.client,file:'main.tex',source,sources:{...state.sources},main:'main.tex',
  identity:transactions.sessionIdentity(state),generation:homeLauncher.generation,origin:t.elements.get('layout-controls')});
 const applying=applyLayoutControl(getLayoutContext(),{control:0,key:'factor',value:'1.2',selection:null});
 await tick();
 assert.equal(t.calls.at(-1)[0],'compile_document');
 assert.match(t.elements.get('controls-message').textContent,/Close this window to cancel/);
 dialog.close();dialog.listeners.close();
 const [name,args]=t.calls.at(-1);
 assert.equal(name,'cancel_compilation');assert.equal(args.token,'layout-edit');
 t.context.failCompile(Error('Compilation cancelled or superseded'));await applying;
 assert.equal(state.sources['main.tex'],source);assert.equal(state.revision,0);
 assert.equal(state.canUndo,false);assert.equal(state.busy,false);
 assert.equal(t.calls.some(([name])=>name==='document_commit'),false);
 // Closing the window again must not cancel a later, unrelated compile.
 const again=t.elements.get('compile').onclick();await tick();
 dialog.listeners.close();
 assert.equal(t.calls.at(-1)[0],'compile_document');
 t.context.finishCompile(structuredClone(finalReply));await again;
});

test('an old compiler failure does not announce failure for a newer source draft',async()=>{
 const t=boot({deferCompile:true});await tick();
 t.context.finishCompile(structuredClone(finalReply));await t.context.startup;
 const compile=t.elements.get('compile').onclick();await tick();
 await changeSource(t,source=>source.replace('Native shell fixture','newer draft'));
 t.context.failCompile(Error('Stale compiler result'));await compile;
 assert.equal(t.elements.get('compile-state').textContent,'');
 assert.equal(t.elements.get('compile-announcement').textContent,'');
 assert.doesNotMatch(t.elements.get('banner').textContent,/Stale compiler result/);
});

test('the plus button opens the launcher tab once and each tab holds its own close button',async()=>{
 const t=boot();await t.context.startup;
 const plus=t.elements.get('new-tab'),launcher=t.elements.get('new-project-tab');
 const closes=()=>t.elements.get('project-tabs').children.map(tab=>tab.children.at(-1).getAttribute('aria-label'));
 assert.deepEqual(closes(),['Close Fixture']);
 assert.equal(plus.disabled,false);
 await plus.onclick();
 assert.equal(launcher.classList.contains('hidden'),false);
 assert.equal(plus.disabled,true);
 t.elements.get('close-new-tab').onclick();
 assert.equal(launcher.classList.contains('hidden'),true);
 assert.equal(plus.disabled,false);
 assert.deepEqual(closes(),['Close Fixture']);
});

test('project tabs show unsaved changes for the owning project without replacing the active button',async()=>{
 const t=boot();await t.context.startup;
 const {state,updateControls,openProject,switchProjectTab}=t.context.shell;
 const button=id=>t.elements.get('project-tabs').children.flatMap(tab=>tab.children).find(control=>control.dataset.projectTab===id);
 const first=button('fixture');
 assert.equal(first.dataset.unsaved,'false');
 first.focus();
 const original=state.sources['main.tex'];
 state.sources['main.tex']=original+'Unsaved change';
 updateControls();
 assert.equal(button('fixture'),first);
 assert.equal(t.context.document.activeElement,first);
 assert.equal(first.dataset.unsaved,'true');
 assert.equal(first.getAttribute('aria-label'),'Fixture, unsaved changes');
 await openProject('C:/other/main.tex');
 assert.equal(button('fixture').dataset.unsaved,'true');
 assert.equal(button('opened-path').dataset.unsaved,'false');
 assert.equal(await switchProjectTab('fixture',{schedule:false}),true);
 state.saved={'main.tex':state.sources['main.tex']};
 updateControls();
 assert.equal(button('fixture').dataset.unsaved,'false');
 assert.equal(button('fixture').getAttribute('aria-label'),'Fixture');
});

test('Home distinguishes recent projects with identical names and opens the selected path',async()=>{
 const entries=['Alpha','Beta'].map(folder=>({
   name:'Article',main:'main.tex',path:'C:/Synthetic/'+folder+'/Article/main.tex',engine:'auto',opened:100,
 }));
 const t=boot({example:false,recents:entries});await t.context.startup;
 const buttons=t.elements.get('home-recents').children;
 assert.equal(buttons.length,2);
 for(const [index,entry] of entries.entries()){
   assert.deepEqual(buttons[index].children.map(el=>el.textContent),['Article · main.tex',entry.path]);
   assert.equal(buttons[index].title,entry.path);
 }
 await buttons[1].onclick();
 assert.deepEqual(t.calls.filter(([command])=>command==='open_recent').map(([,args])=>args.path),[entries[1].path]);
});

test('the split control adjusts both by keyboard and pointer without compiling the project',async()=>{
 const t=boot();await t.context.startup;
 const divider=t.elements.get('pane-divider'),panes=t.elements.get('workspace-panes');
 const updates=[],compileCount=t.compileStates.length;
 panes.style.setProperty=(name,value)=>updates.push([name,value]);
 panes.getBoundingClientRect=()=>({width:800});
 divider.setPointerCapture=pointer=>{divider.pointer=pointer};
 divider.hasPointerCapture=pointer=>divider.pointer===pointer;
 divider.releasePointerCapture=()=>{divider.pointer=null};
 function key(key,modifiers={}){
  const event={key,preventDefault(){this.handled=true},...modifiers};
  divider.onkeydown(event);return !!event.handled;
 }
 assert.equal(key('ArrowRight'),true);
 assert.equal(divider.getAttribute('aria-valuenow'),'49');
 assert.equal(key('End'),true);
 assert.equal(divider.getAttribute('aria-valuenow'),'70');
 assert.equal(key('ArrowLeft',{ctrlKey:true}),false);
 divider.ondblclick();
 assert.equal(divider.getAttribute('aria-valuenow'),'44');
 divider.onpointerdown({button:0,isPrimary:true,pointerId:2,clientX:420,preventDefault(){}});
 divider.onpointermove({pointerId:3,clientX:900});
 assert.equal(divider.getAttribute('aria-valuenow'),'44');
 divider.onpointermove({pointerId:2,clientX:500});
 assert.equal(divider.getAttribute('aria-valuenow'),'54');
 divider.onpointercancel({pointerId:2});
 assert.equal(divider.getAttribute('aria-valuenow'),'44');
 assert.deepEqual(updates.at(-1),['--source-pane-share','44%']);
 assert.equal(t.compileStates.length,compileCount);
});

test('Pane widths shares the accessible divider value and applies only on submit',async()=>{
 const t=boot();await t.context.startup;
 const trigger=t.elements.get('pane-widths'),dialog=t.elements.get('pane-width-dialog');
 const slider=t.elements.get('source-width'),divider=t.elements.get('pane-divider');
 const value=t.elements.get('source-width-value'),form=t.elements.get('pane-width-form');
 const compiles=t.compileStates.length;
 const open=()=>trigger.onclick({currentTarget:trigger});
 function setWidth(width){
   slider.value=String(width);
   slider.valueAsNumber=width;
   slider.oninput();
 }
 divider.onkeydown({key:'ArrowRight',preventDefault(){}});
 open();
 assert.equal(dialog.open,true);
 assert.equal(slider.min,'30');assert.equal(slider.max,'70');
 assert.equal(slider.value,'49');
 setWidth(64);
 assert.equal(value.textContent,'64%');
 assert.equal(slider.getAttribute('aria-valuetext'),'64%');
 assert.equal(divider.getAttribute('aria-valuenow'),'49');
 t.elements.get('pane-width-cancel').onclick();
 assert.equal(dialog.open,false);
 assert.equal(divider.getAttribute('aria-valuenow'),'49');
 for(const width of [30,57,70]){
   open();
   assert.equal(slider.value,divider.getAttribute('aria-valuenow'));
   setWidth(width);
   form.onsubmit({preventDefault(){}});
   assert.equal(dialog.open,false);
   assert.equal(divider.getAttribute('aria-valuenow'),String(width));
 }
 assert.equal(t.compileStates.length,compiles);
});
