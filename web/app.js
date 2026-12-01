import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController.js';
import 'monaco-editor/esm/vs/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/esm/vs/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/esm/vs/editor/contrib/clipboard/browser/clipboard.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {PDFPageView,EventBus,SimpleLinkService} from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import pdfWorkerURL from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import {invoke as nativeInvoke,Channel} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {open,save,confirm} from '@tauri-apps/plugin-dialog';
import {preparePDFView,prepareLoadedPDF,publishPDFView,capturePDFScrollAnchor} from './core/pdf-surface.js';
import {createCompileInvoke} from './core/compile-progress.js';
import {startPDFWorker} from './core/pdf-document.js';
import {PreliminaryPreview} from './core/preliminary-preview.js';
import {PreliminaryPDFSurface,renderPreliminaryPDF} from './core/preliminary-pdf.js';
import {acceptUnverifiedPreview} from './core/build-protocol.js';
import {CanvasController} from './core/canvas-controller.js';
import {bindPDFScrolling} from './core/pdf-scroll.js';
import {stageCandidate,sessionIdentity,StaleCandidate,CompilationFailure,CommittedPresentationFailure,CommitStatusUnknown,compileDiagnostic} from './core/transactions.js';
import {inside,intersects} from './core/geometry.js';
import {DocumentClient,editorText,sameSources} from './core/document-client.js';
import {TypingRecoveryController} from './core/typing-recovery.js';
import {CloseController} from './core/close-controller.js';
import draftRecoveryEnabled from './draft-recovery.json';
import {validateSelectionProbe} from './core/selection-proof.js';
import {buildInlineIndex} from './core/inline-text.js';
import {InlineSurface} from './core/inline-surface.js';
import {createWorkspaceInvoke} from './core/workspace-protocol.js';
import {ProjectControls,renderProjectRecents} from './core/project-controls.js';
import {HomeLauncher} from './core/home-launcher.js';
import {PDFSearch} from './core/pdf-search.js';
import {SetupHelp} from './core/setup-help.js';
import {installPerformanceDiagnostics,performanceOutcome} from './core/performance-diagnostics.js';
import {SourceHighlight,selectionSourceRange} from './core/source-highlight.js';
import {applyTextInputAppearance,renderProtectedCommands} from './core/text-input-appearance.js';
import {positionDialogNear,clearDialogPosition} from './core/dialog-anchor.js';

const pdfViewLibrary={...pdfjs,PDFPageView,EventBus,SimpleLinkService};
// Keep the experimental first-pass view available for development only.
// Normal compilation publishes a PDF after the build has settled.
const ENABLE_PRELIMINARY_PREVIEW = false;
const invoke=createWorkspaceInvoke(ENABLE_PRELIMINARY_PREVIEW?createCompileInvoke(nativeInvoke,callback=>new Channel(callback),{
  start:request=>preliminary.start({...request,client:state.client,epoch:state.buildEpoch,engine:state.engine}),
  message:(raw,ticket)=>preliminary.offer(ticket,acceptUnverifiedPreview(raw,ticket.request)),
  end:ticket=>preliminary.end(ticket)
}):nativeInvoke);
const diagnostics=installPerformanceDiagnostics();

self.MonacoEnvironment={getWorker:()=>new EditorWorker()};
pdfjs.GlobalWorkerOptions.workerSrc=pdfWorkerURL;
monaco.languages.register({id:'latex'});
monaco.languages.setMonarchTokensProvider('latex',{tokenizer:{root:[
  [/%.*$/,'comment'],[/\\[a-zA-Z@]+\*?|\\./,'keyword'],[/[{}\[\]]/,'delimiter'],[/\$[^$]*\$/,'string']
]}});
monaco.languages.setLanguageConfiguration('latex',{comments:{lineComment:'%'},brackets:[['{','}'],['[',']']],
  autoClosingPairs:[{open:'{',close:'}'},{open:'[',close:']'}]});
monaco.editor.defineTheme('texloom',{base:'vs',inherit:true,rules:[
  {token:'keyword',foreground:'426F4B'},{token:'comment',foreground:'89947C',fontStyle:'italic'},{token:'delimiter',foreground:'9C824D'}
],colors:{'editor.background':'#FCFCF8','editor.foreground':'#40543E','editorLineNumber.foreground':'#A7B398',
  'editor.selectionBackground':'#BCD5A880','editor.lineHighlightBackground':'#EEF4E6','editorCursor.foreground':'#365D3E'}});

const $=id=>document.getElementById(id);
const clone=value=>structuredClone(value);
const message=error=>typeof error==='string'?error:error?.message||String(error);
const PT_PER_MM=72/25.4;
const model=monaco.editor.createModel('','latex');
const editor=monaco.editor.create($('editor'),{model,theme:'texloom',automaticLayout:true,
  minimap:{enabled:false},fontFamily:'Consolas, monospace',fontSize:13,lineHeight:23,wordWrap:'on',
  scrollBeyondLastLine:false,renderWhitespace:'selection',padding:{top:18},
  unicodeHighlight:{ambiguousCharacters:false},accessibilitySupport:'auto'});
const state={
  project:null,sources:{},saved:{},savedProfile:null,file:'',engine:'auto',revision:0,compiled:-1,result:null,pdf:null,view:null,
  objectSelection:null,lastHistory:0,typingGroup:0,suppress:false,client:null,
  canUndo:false,canRedo:false,opening:false,mutating:false,composing:false,
  buildEpoch:0,cancelRequested:false,
  recovery:null,restoredDirty:false,
  busy:false,pending:false,previewZooming:false,zoom:0,mode:'inline',compileTimer:null,renderSerial:0,renderAbort:null,dialog:null,compileApproved:false
};
let inlineEditContext=null,inlineTransaction=null;
const inlineSessions=new Set();
let inlineCutPending=false;
const inlineStyleShortcuts=new Map([['b','bold'],['i','italic'],['u','underline']]);
// Dedicated keys follow native history even when setValue clears Monaco's stack.
const undoContext=editor.createContextKey('texloomCanUndo',false);
const redoContext=editor.createContextKey('texloomCanRedo',false);
const surfaceElements={pages:$('pages'),scroller:$('preview-scroll'),count:$('page-count'),empty:$('empty')};
const preliminarySurface=ENABLE_PRELIMINARY_PREVIEW?new PreliminaryPDFSurface({container:surfaceElements.scroller,pages:surfaceElements.pages,document,
  dismiss:()=>{preliminary?.clear();$('cancel-compile').focus()}}):null;
const preliminary=preliminarySurface?new PreliminaryPreview({
  current:request=>state.project?.id===request.projectId&&state.revision===request.revision&&state.client===request.client&&
    state.buildEpoch===request.epoch&&state.engine===request.engine&&state.busy&&!state.cancelRequested&&!state.opening&&
    !state.mutating&&!state.saving&&!state.composing&&!state.client?.pending&&!state.client?.error,
  render:(preview,{signal})=>renderPreliminaryPDF(pdfViewLibrary,preview,{document,signal,
    width:surfaceElements.scroller.clientWidth,page:Number(state.view?capturePDFScrollAnchor(surfaceElements)?.page:1)||1,
    resources:{cMapUrl:new URL('/pdfjs/cmaps/',location.href).href,cMapPacked:true,
      standardFontDataUrl:new URL('/pdfjs/standard_fonts/',location.href).href,wasmUrl:new URL('/pdfjs/wasm/',location.href).href}}),
  show:prepared=>{pdfSearch.reset();preliminarySurface.show(prepared)},hide:()=>preliminarySurface.hide()
}):null;
const pdfNavigation=bindPDFScrolling(surfaceElements.scroller,{
  getScale:()=>state.pdf&&state.result&&state.view&&!state.busy?(state.zoom||state.view.scale):null,
  onZoom:(scale,origin)=>zoomPDF(scale,origin),
  onNavigate:()=>canvas.cancelGesture?.(),
  renderZoom:()=>finishPDFZoom(),setTimer:(fn,delay)=>setTimeout(fn,delay),clearTimer:id=>clearTimeout(id)
});
const sourceHighlight=new SourceHighlight({editor,getState:()=>state,isCurrent:()=>fresh()&&state.mode==='select',activateFile:activateSourceFile});
const setupHelp=new SetupHelp({document});
const pdfSearch=new PDFSearch({document,getView:()=>preliminary?.visible?null:state.view,notify:toast});
const canvas=new CanvasController({
  diagnostics,
  getSession:()=>state,
  resolve:resolveSourceSelection,
  move:(selection,dx,dy,trace)=>moveText(selection,dx,dy,trace),
  reorder:(selection,destination)=>reorderText(selection,destination),
  edit:selection=>editText(selection),
  inlineEdit:openInlineEdit,
  revealSource:revealPDFSource,
  selected:selection=>showObjectInspector(selection),
  notify:text=>toast(text)
});
const typingRecovery=draftRecoveryEnabled?new TypingRecoveryController({invoke,document,getState:()=>state,isDirty:dirty,
  adopt:project=>openProject(null,project),notify:toast,confirm,saveCopy:saveProjectCopy,
  lock:()=>{state.saving=true;editorReadOnly();updateControls()},
  unlock:()=>{state.saving=false;editorReadOnly();updateControls()}}):null;
const projectControls=new ProjectControls({document,invoke,getState:()=>state,flush:()=>state.client?.flush(),isDirty:dirty,
  lock:()=>{state.saving=true;editorReadOnly();updateControls()},unlock:()=>{state.saving=false;editorReadOnly();updateControls()},
  confirm,open,save,adopt:(project,options)=>openProject(null,project,options),compile,notify:toast,
  cursor:()=>{const selection=editor.getSelection();return selection?{file:state.file,source:state.sources[state.file],selection:[model.getOffsetAt(selection.getEndPosition()),model.getOffsetAt(selection.getEndPosition())]}:null},
  insertImage:async(context,asset)=>{const request={sources:clone(state.sources),main:state.project.main,file:context.file,expected_source:context.source,control:null,selection:context.selection,key:'insert_image',value:asset};
    const identity=sessionIdentity(state),plan=await invoke('plan_adapter',{request});if(identity!==sessionIdentity(state))throw new StaleCandidate();
    if(!await commitSources(plan.sources,{file:context.file,operation:{kind:'adapter',request},expectedIdentity:identity}))toast('The image file is available at '+asset+'. Its source insertion was not accepted.');}});

const homeLauncher=new HomeLauncher({
  home:$('home-page'),editor:$('workspace-editor'),toolbar:$('workspace-toolbar'),
  homeButton:$('home-tab'),editorButton:$('editor-tab'),recentList:$('home-recents'),
  hasProject:()=>!!state.project,readRecents:()=>invoke('recent_projects',{}),
  renderRecents:(list,entries,openRecent)=>renderProjectRecents(document,list,entries,openRecent),
  openRecent:entry=>projectControls.run(()=>projectControls.openRecent(entry)),
  focusEditor:()=>editor.focus(),focusHome:()=>$('home-title').focus(),notify:toast
});
$('home-open').onclick=()=>projectControls.run(()=>projectControls.browse(false));
$('home-new').onclick=()=>projectControls.run(async()=>{
  const opening=projectControls.show();
  if($('project-dialog').open)$('project-new-name').focus();
  await opening;
});
$('home-example').onclick=()=>openProject();

function toast(text){
  $('toast').textContent=text;$('toast').classList.remove('hidden');clearTimeout(toast.timer);
  toast.timer=setTimeout(()=>$('toast').classList.add('hidden'),5500);
}
function dirty(){return state.restoredDirty||!!state.client?.pending||!!state.client?.error||!sameSources(state.sources,state.saved)||!!state.savedProfile&&(state.project?.main!==state.savedProfile.main||state.engine!==state.savedProfile.engine)}
function status(text){$('status').textContent=text||(dirty()?'Unsaved changes':'All changes saved')}
function acceptDocument(snapshot){
  if(snapshot.revision!==state.revision||snapshot.engine!==state.engine||snapshot.main!==state.project?.main)preliminary?.clear();
  state.sources={...snapshot.sources};state.revision=snapshot.revision;
  state.project.main=snapshot.main;state.engine=snapshot.engine;
  state.canUndo=snapshot.can_undo;state.canRedo=snapshot.can_redo;
  state.recovery=snapshot.recovery??state.recovery;
  status();updateControls();
}
function editorReadOnly(){editor.updateOptions({readOnly:state.opening||state.mutating||state.saving||!!state.client?.error||!!inlineEditContext});}
function syncFailed(error){
  preliminary?.clear();
  editorReadOnly();
  $('banner').textContent='Source synchronization paused. Your editor text is retained; copy it before reopening the project. '+message(error);
  $('banner').classList.remove('hidden');updateControls();
}
function syncEditor(){
  sourceHighlight.clear();
  state.suppress=true;
  try{model.setValue(editorText(state.sources[state.file]||''));model.setEOL(monaco.editor.EndOfLineSequence.LF)}
  finally{state.suppress=false}
  $('active-file').textContent=state.file;renderFiles();
}
function activateSourceFile(file){
  if(!Object.hasOwn(state.sources,file))throw Error('This source file is no longer available.');
  const previous=state.file;
  if(file!==previous)state.lastHistory=0;
  try{state.file=file;syncEditor()}
  catch(error){
    state.file=previous;
    try{syncEditor()}catch{
      // Keep the replica stopped if editor/file correspondence cannot be restored.
      if(state.client)state.client.error=error instanceof Error?error:new Error(String(error));
      syncFailed(error);
    }
    throw error;
  }
}
function fresh(){return !!state.result&&state.result.verification_eligible!==false&&state.revision===state.compiled&&!state.previewZooming&&!state.busy&&!state.client?.pending&&!state.client?.error&&!state.mutating&&!state.saving&&!state.composing&&!state.opening}
function canExport(){return !!state.project&&!!state.client&&!state.busy&&!state.opening&&!state.mutating&&!state.composing&&!state.saving&&!state.client.error}
function canChangeBuildProfile(inlinePending=hasInlineDrafts()){
  return !!state.project&&!!state.client&&!state.opening&&!state.saving&&!state.mutating&&!state.client.error&&!inlinePending;
}
function canUseHistory(){
  return !!state.client&&!state.opening&&!state.mutating&&!state.saving&&!state.composing&&!state.client.error;
}
function updateControls(){
  typingRecovery?.renderProtection();
  const inlinePending=hasInlineDrafts();
  const ready=fresh()&&!inlinePending,object=ready&&!!state.objectSelection;
  for(const id of ['add-text','show-pdf'])$(id).disabled=!ready;
  for(const id of ['object-apply','object-edit','object-source'])$(id).disabled=!object;
  const destinations=object?canvas.reorderDestinations?.(state.objectSelection)||[]:[];
  $('object-before').disabled=!destinations.some(item=>item.before);
  $('object-after').disabled=!destinations.some(item=>!item.before);
  $('object-detach').disabled=!object||state.objectSelection?.kind!=='object';
  $('object-reset').disabled=!object||state.objectSelection?.kind!=='object'||(!state.objectSelection.dx&&!state.objectSelection.dy);
  $('compile').disabled=state.opening||state.busy||!!state.saving||!!state.client?.error;
  $('save').disabled=state.opening||!!state.saving||state.busy&&!inlineTransaction||state.composing||!!state.client?.error;
  $('export').disabled=!canExport()||inlinePending;
  $('open').disabled=!!state.saving||state.mutating||state.opening;
  for(const id of ['projects','layout-controls','import-image'])$(id).disabled=inlinePending||state.busy||state.composing||state.mutating||state.opening||!!state.saving;
  $('engine').disabled=$('main-file').disabled=!canChangeBuildProfile(inlinePending);
  $('cancel-compile').disabled=!state.busy||state.mutating;
  const canUseCurrentHistory=canUseHistory();
  $('undo').disabled=!state.canUndo||!canUseCurrentHistory;
  $('redo').disabled=!state.canRedo||!canUseCurrentHistory;
  undoContext.set(!$('undo').disabled);redoContext.set(!$('redo').disabled);
  $('compile-state').textContent=state.busy?'Compiling candidate…':'';
  const timing=$('last-compile-time'),seconds=state.result?.seconds;
  const label=Number.isFinite(seconds)&&seconds>=0?`Last compile ${seconds.toFixed(2)} s`:'';
  if(timing.textContent!==label)timing.textContent=label;
  $('pages').classList.toggle('stale',state.revision!==state.compiled||state.busy);
  $('selection-hint').textContent=inlineEditContext?.error||(inlinePending&&!$('auto').checked&&!state.busy?
    'PDF edits waiting for Compile or Save.':state.mode==='read'?'Drag over text to highlight and copy it.':
    state.mode==='inline'?'Click to type. Drag to select text.':
    state.result&&!state.result.objects?.length?
      'Click text to select it. Shift-click or draw a box for a group.':
      'Select text or an object. Drag its frame; double-click to edit.');
}
function sourceChanged(revision){
  state.revision=revision??state.revision+1;canvas.clear();status();scheduleCompile();updateControls();
}
let layoutContext=null;
function layoutFeedback(text){
  if($('controls-dialog').open)$('controls-message').textContent=text;
  else toast(text);
}
async function openLayoutControls(){
  if(!state.client||state.busy||state.composing||state.saving)return;
  try{
    await state.client.flush();
    const file=state.file,source=state.sources[file],selection=editor.getSelection?.();
    const context={identity:sessionIdentity(state),file,source,sources:clone(state.sources),main:state.project.main,
      selection:selection&&!selection.isEmpty()?[model.getOffsetAt(selection.getStartPosition()),model.getOffsetAt(selection.getEndPosition())]:null};
    const controls=await invoke('describe_adapters',{source});
    if(context.identity!==sessionIdentity(state))throw new StaleCandidate();
    if(!Array.isArray(controls))throw Error('Invalid layout controls');
    layoutContext=context;$('controls-list').replaceChildren();$('controls-message').textContent='';
    const choice=$('controls-choice');choice.replaceChildren();choice.disabled=!controls.length;
    for(const control of controls){const option=document.createElement('option');option.value=String(control.id);option.textContent=control.label+' · line '+control.line;choice.append(option)}
    const renderControl=control=>{
      $('controls-message').textContent='';
      $('controls-list').replaceChildren();if(!control)return;
      const group=document.createElement('fieldset'),legend=document.createElement('legend');
      legend.textContent=control.label+' · line '+control.line;group.append(legend);
      if(control.reason){const reason=document.createElement('p');reason.textContent=control.reason;group.append(reason)}
      for(const parameter of control.parameters){
        const row=document.createElement('label');row.className='parameter-row';const label=document.createElement('span');label.textContent=parameter.label;
        const input=document.createElement(parameter.key==='keepaspectratio'?'select':'input');
        if(parameter.key==='keepaspectratio')for(const value of ['true','false']){const option=document.createElement('option');option.value=value;option.textContent=value==='true'?'Keep proportions':'Allow both dimensions';input.append(option)}
        input.value=parameter.value;input.setAttribute('aria-label',control.label+' '+parameter.label);
        const apply=document.createElement('button');apply.type='button';apply.textContent='Apply';
        input.disabled=apply.disabled=!!(control.reason||parameter.reason);input.title=parameter.reason||(parameter.key==='factor'?'Line spacing multiplier between 0.5 and 3.':'Examples: 35mm, 2cm, 0.5\\linewidth');
        apply.onclick=()=>applyLayoutControl(context,{control:control.id,key:parameter.key,value:input.value,selection:null});
        row.append(label,input,apply);group.append(row);
      }
      const show=document.createElement('button');show.type='button';show.textContent='Show source';show.onclick=()=>{$('controls-dialog').close();editor.setPosition({lineNumber:control.line,column:1});editor.revealLineInCenter(control.line);editor.focus()};group.append(show);
      $('controls-list').append(group);
    };
    choice.onchange=()=>renderControl(controls.find(control=>String(control.id)===choice.value));choice.value=String(controls[0]?.id??'');renderControl(controls[0]);
    if(!controls.length)$('controls-message').textContent='No supported image, table, font or spacing parameters were found in this file.';
    $('controls-style-apply').disabled=!context.selection;$('controls-dialog').showModal();
  }catch(error){toast(message(error))}
}
async function applyLayoutControl(context,edit){
  $('controls-message').textContent='';
  if(!context||context.identity!==sessionIdentity(state))return layoutFeedback('The source changed. Reopen Layout controls.');
  if(!fresh())return layoutFeedback('Compile the current source before applying a layout change.');
  const request={sources:context.sources,main:context.main,file:context.file,expected_source:context.source,...edit};
  try{
    const plan=await invoke('plan_adapter',{request});
    if(context.identity!==sessionIdentity(state))throw new StaleCandidate();
    if(sameSources(plan.sources,context.sources)){layoutFeedback('No change.');return}
    $('controls-dialog').close();
    if(await commitSources(plan.sources,{file:context.file,operation:{kind:'adapter',request},expectedIdentity:context.identity}))layoutContext=null;
  }catch(error){layoutFeedback(message(error))}
}
function scheduleCompile(){
  clearTimeout(state.compileTimer);const client=state.client,epoch=state.buildEpoch;
  if($('auto').checked)state.compileTimer=setTimeout(()=>{
    if($('auto').checked&&state.client===client&&state.buildEpoch===epoch)compile('auto');
  },800);
}
function showFailure(error){
  if(error instanceof CommittedPresentationFailure||error instanceof CommitStatusUnknown){
    $('banner').textContent=error.message;$('banner').classList.remove('hidden');return;
  }
  if(state.cancelRequested){toast('Compilation cancelled.');return}
  if(error.name==='CompilationCancelled'){toast(error.message);return}
  if(error instanceof StaleCandidate){toast(error.message);if(state.pending!=='manual')state.pending=false;scheduleCompile();return}
  renderDiagnostics(error.diagnostics||[]);
  setupHelp.update(error);
  if(error.log)$('log').textContent=error.log;
  $('banner').textContent=message(error)+' Visual editing is paused until the current source compiles. Read text is still available.';
  $('banner').classList.remove('hidden');
}
function renderDiagnostics(diagnostics){
  const client=state.client;
  $('diagnostics').replaceChildren();
  for(const d of diagnostics){
    const el=document.createElement(d.file?'button':'p');
    el.className='diagnostic '+d.severity;el.textContent=(d.file?d.file+(d.line?':'+d.line:'')+' — ':'')+d.message;
    if(d.file)el.onclick=()=>navigateProjectSource(client,d.file,d.line||1);
    $('diagnostics').append(el);
  }
}
async function navigateProjectSource(client,file,line=null){
  if(!client||client!==state.client||state.opening)return;
  try{
    await client.flush();
    if(client!==state.client||state.opening||!Object.hasOwn(state.sources,file))return;
    state.lastHistory=0;activateSourceFile(file);
    if(line!==null){editor.setPosition({lineNumber:Math.min(line,model.getLineCount()),column:1});editor.focus()}
    sendSelection();
  }catch(error){if(client===state.client&&!state.opening)syncFailed(error)}
}
async function cancelCompile(){
  preliminary?.clear();
  state.cancelRequested=true;state.buildEpoch++;state.pending=false;clearTimeout(state.compileTimer);
  try{await state.client?.cancel()}catch(error){toast(message(error))}
}
function renderFiles(){
  if(!state.project)return;
  const client=state.client;
  $('file-list').replaceChildren();
  for(const name of Object.keys(state.sources).sort()){
    const button=document.createElement('button');button.textContent=name;button.title=name;
    button.classList.toggle('active',name===state.file);
    button.onclick=()=>navigateProjectSource(client,name);$('file-list').append(button);
  }
  $('main-file').replaceChildren();
  for(const name of Object.keys(state.sources).filter(n=>n.endsWith('.tex'))){
    const option=document.createElement('option');option.value=name;option.textContent=name;$('main-file').append(option);
  }
  $('main-file').value=state.project.main;$('engine').value=state.engine;
}
async function openProject(path=null,supplied=null,{compileOnOpen=false}={}){
  if(inlineEditContext&&!await finishInlineEdit())return;
  if(state.opening||(!supplied&&(state.busy||state.saving||state.mutating||state.composing)))return toast('Wait for the current operation before opening another project.');
  state.opening=true;editorReadOnly();updateControls();
  let client=null,project=null;
  try{
    if(state.client&&!state.client.error)await state.client.flush();
    if(!supplied&&state.project&&dirty()&&!await confirm('Discard the current unsaved edits before opening another project?',{title:'Unsaved source',kind:'warning'}))return;
    preliminary?.clear();state.pending=false;clearTimeout(state.compileTimer);
    project=supplied||await invoke('open_project',{path});
    const snapshot=await invoke('document_snapshot',{projectId:project.id});
    client=new DocumentClient(invoke,project.id,snapshot,{changed:next=>{if(state.client===client)acceptDocument(next)},failed:syncFailed});
    pdfNavigation.cancelZoom();state.previewZooming=false;surfaceElements.pages.classList.remove('zooming');state.renderAbort?.abort();state.view?.dispose?.();pdfSearch.reset();canvas.clear();const previous=state.pdf,previousProject=state.project?.id,previousRevision=state.client?.snapshot.revision;
    Object.assign(state,{project,sources:{...project.sources},saved:{...project.sources},file:project.main,
      revision:snapshot.revision,compiled:-1,result:null,pdf:null,view:null,lastHistory:0,canUndo:false,canRedo:false,
      recovery:snapshot.recovery,restoredDirty:!!project.restored});
    state.savedProfile={main:snapshot.main,engine:snapshot.engine};state.compileApproved=!path&&!supplied;
    state.client=client;acceptDocument(snapshot);homeLauncher.showEditor();
    setupHelp.update(null);
    $('project-name').textContent=project.name;$('pages').replaceChildren();$('empty').classList.remove('hidden');$('page-count').textContent='Not compiled';
    $('banner').classList.add('hidden');$('log-panel').classList.add('hidden');$('log').textContent='';
    renderDiagnostics([]);
    syncEditor();status();updateControls();
    // The new project is already adopted. An old renderer's cleanup failure
    // must not skip native close/recovery setup for that project.
    if(previous)try{await previous.destroy()}catch(error){toast(message(error))}
    if(previousProject)await invoke('close_document',{projectId:previousProject,revision:previousRevision,discardRecovery:true})
      .then(reply=>{if(reply?.warning)toast(reply.warning)}).catch(error=>toast(message(error)));
    renderSaveRecoveries();
    await typingRecovery?.refresh();
    if(project.restored)$('save-copy').classList.remove('hidden');
    if(project.source_only){
      $('banner').textContent='The original project folder is missing. Recovered source is editable. Save a copy writes source files; images and other missing assets must be restored separately.';
      $('banner').classList.remove('hidden');return;
    }
    if(!supplied&&(project.recoveries?.length||project.recovery_error)){
      $('save-copy').classList.remove('hidden');await showSaveRecovery();return;
    }
    if(!state.compileApproved){
      // Projects' explicit existing-path open compiles after its lock releases.
      if(!compileOnOpen){$('banner').textContent='Project source opened. Review it before choosing Compile. LaTeX runs locally and can access files using your account.';$('banner').classList.remove('hidden')}
      return;
    }
  }catch(error){
    if(!supplied&&project&&state.project?.id!==project.id){
      await invoke('close_document',{projectId:project.id}).catch(()=>{});
    }
    toast(message(error));
    if(!state.project){
      status('Could not open project');
      $('banner').textContent='Could not open a project: '+message(error)+'. Choose Open project to try again.';
      $('banner').classList.remove('hidden');
    }
    return;
  }finally{
    state.opening=false;editorReadOnly();updateControls();
    if(client&&state.client===client)sendSelection();
  }
  await compile('auto');
}
async function saveProject(){
  if(inlineEditContext&&!await finishInlineEdit({verify:true}))return;
  if(!state.project||state.saving||state.opening||state.mutating||state.composing)return;
  if(state.busy)return toast('Wait for the current compilation before saving.');
  state.saving=true;editorReadOnly();updateControls();
  try{await state.client.flush();const sources={...state.sources};
    await state.client.save();state.saved=sources;state.savedProfile={main:state.project.main,engine:state.engine};state.restoredDirty=false;state.project.draft_warning=null;status();toast('Project source saved.')}
  catch(error){toast(message(error));$('save-copy').classList.remove('hidden');await refreshSaveRecoveries().catch(()=>{})}
  finally{state.saving=false;editorReadOnly();updateControls()}
}
async function saveProjectCopy(){
  if(!state.project||state.saving||state.opening||state.mutating||state.composing)return;
  if(state.busy)return toast('Wait for the current compilation before saving a copy.');
  state.saving=true;editorReadOnly();updateControls();
  try{
    await state.client.flush();
    const parent=await open({directory:true,multiple:false,title:'Choose a folder outside this project for its copy'});
    if(!parent)return;
    const path=await invoke('copy_document',{projectId:state.project.id,revision:state.revision,parent});
    toast((state.project.source_only?'Recovered source files saved to ':'Project copy saved to ')+path+'. The original project remains open.');
  }catch(error){toast(message(error))}
  finally{state.saving=false;editorReadOnly();updateControls()}
}
function renderSaveRecoveries(){
  const saves=state.project?.recoveries||[];
  $('recover-save').classList.toggle('hidden',!saves.length&&!state.project?.recovery_error);
  $('recovery-choice').replaceChildren();
  saves.forEach((draft,index)=>{const option=document.createElement('option');option.value=draft.id;
    option.textContent='Save draft '+(index+1)+' · '+draft.files.length+' file'+(draft.files.length===1?'':'s');$('recovery-choice').append(option)});
  renderRecoveryFiles();
}
function renderRecoveryFiles(){
  const draft=state.project?.recoveries?.find(item=>item.id===$('recovery-choice').value);
  $('recovery-files').textContent=draft?.files.join('\n')||'';
  $('recovery-warning').textContent=dirty()?
    'Recovery reopens files from disk. Save a project copy first if you want to retain the current unsaved editor version.':
    'Choose whether to finish the previous Save or restore its earlier files. Your project will reopen afterward.';
}
async function refreshSaveRecoveries(){
  if(!state.project)return [];
  const client=state.client,project=state.project;
  try{
    const saves=await invoke('project_recoveries',{projectId:project.id});
    if(state.client!==client)return [];
    project.recoveries=saves;project.recovery_error=null;renderSaveRecoveries();return saves;
  }catch(error){
    if(state.client===client){project.recovery_error=message(error);renderSaveRecoveries();$('save-copy').classList.remove('hidden')}
    throw error;
  }
}
async function showSaveRecovery(){
  if(!state.project||state.saving)return;
  try{
    await state.client.flush();const saves=await refreshSaveRecoveries();
    if(!saves.length)return toast('No interrupted Save needs recovery.');
    renderRecoveryFiles();if(!$('recovery-dialog').open)$('recovery-dialog').showModal();
  }catch(error){toast('Save recovery could not be read. Your editor text is retained. '+message(error))}
}
function selectedSaveRecovery(){
  if(state.saving||state.opening||state.mutating||state.composing||state.busy)return null;
  return state.project?.recoveries?.find(item=>item.id===$('recovery-choice').value);
}
async function applySaveRecovery(finish){
  const draft=selectedSaveRecovery();if(!draft)return;
  const client=state.client,project=state.project;
  let reopened=null;state.saving=true;editorReadOnly();updateControls();
  try{
    if(dirty()&&!await confirm('Recovery will reopen files from disk and discard the current unsaved editor version. Save a project copy first to retain it. Continue?',{title:'Reopen recovered files',kind:'warning'}))return;
    await client.flush();
    reopened=await invoke('recover_document',{projectId:project.id,revision:state.revision,transactionId:draft.id,finish});
    if(state.client!==client)throw Error('The open project changed. Reopen the recovered project to review its files.');
    await openProject(null,reopened);
    if(state.project?.id!==reopened.id)throw Error('The recovered files could not be displayed. Reopen the project to review them.');
    $('recovery-dialog').close();
    const outcome=finish?'The interrupted Save was completed.':'Earlier files restored. The recovery draft is retained until you discard it.';
    toast(outcome+' Review the source and choose Compile to rebuild the PDF.');
  }catch(error){toast(message(error))}
  finally{
    if(reopened&&state.project?.id!==reopened.id)await invoke('close_document',{projectId:reopened.id}).catch(()=>{});
    state.saving=false;editorReadOnly();updateControls();
  }
}
async function discardSaveRecovery(){
  const draft=selectedSaveRecovery();if(!draft)return;
  state.saving=true;editorReadOnly();updateControls();
  try{
    if(!await confirm('Keep the current project files and discard this recovery draft? Edits stored only in the draft will be removed.',{title:'Discard save draft',kind:'warning'}))return;
    await state.client.flush();
    state.project.recoveries=await invoke('discard_document_recovery',{projectId:state.project.id,revision:state.revision,transactionId:draft.id});
    renderSaveRecoveries();if(!state.project.recoveries.length)$('recovery-dialog').close();
    toast('Save recovery draft discarded. Project files were kept.');
  }catch(error){toast(message(error))}
  finally{state.saving=false;editorReadOnly();updateControls()}
}
const selectionProofs=new WeakMap();
async function resolveSourceSelection({buildId,page,points,hits,trace=null}){
  if(!fresh()||buildId!==state.result.build_id)throw new StaleCandidate();
  const identity=sessionIdentity(state),baseline=state.view,scale=baseline.scale,dpr=globalThis.devicePixelRatio||1,client=state.client,seen=new Set();
  const assertCurrent=()=>{if(sessionIdentity(state)!==identity||state.view!==baseline||baseline.scale!==scale||(globalThis.devicePixelRatio||1)!==dpr||state.previewZooming)throw new StaleCandidate()};
  const variants=[points,...[0.5,0.85].map(fraction=>hits.map(h=>({x:h.x+h.width*fraction,y:h.baseline-h.height*0.35})))];
  state.busy=true;state.cancelRequested=false;clearTimeout(state.compileTimer);updateControls();
  try{
    let lastError=null;
    const samples=variants.map(sample=>({sample,candidate:0}));
    let attempts=0;
    for(let sampleIndex=0;sampleIndex<samples.length&&attempts<16;sampleIndex++){
      const {sample,candidate:ordinal}=samples[sampleIndex];
      let token=null,prepared=null;
      try{
        assertCurrent();
        const resolved=await client.resolve(buildId,page,sample,ordinal);
        trace?.mark('mapping-resolved');
        assertCurrent();
        if(resolved.schema!==1||resolved.build_id!==buildId||resolved.revision!==state.revision)throw new StaleCandidate();
        const key=JSON.stringify([resolved.file,resolved.start,resolved.end]);if(seen.has(key))continue;seen.add(key);
        attempts++;
        const cached=selectionProofs.get(baseline)?.get(key);
        if(cached&&hits.every(h=>h.runs.every(r=>cached.runs.includes(r)))){
          await client.verify(buildId);assertCurrent();return {...resolved,proof:cached};
        }
        const id='selection-'+crypto.randomUUID().slice(0,8);
        const action=resolved.kind==='paragraph'?'probe_paragraph':'wrap';
        const plan=await invoke('plan_text_object',{request:{sources:clone(state.sources),main:state.project.main,file:resolved.file,
          action,id,selection:[resolved.start,resolved.end],expected:resolved.content,dx:0,dy:0}});
        assertCurrent();
        await baseline.prepareSelectionProof();assertCurrent();
        const candidate=await client.prepare(plan.sources,buildId);token=candidate.token;
        trace?.mark('native-prepared');
        const staged=await stageCandidate({revision:candidate.revision,identity,getIdentity:()=>sessionIdentity(state),
          compile:()=>client.compile(token),prepare:result=>preparePDFView(pdfViewLibrary,result,{width:$('preview-scroll').clientWidth,zoom:baseline.scale,mode:state.mode}),
          requireVerified:true,verify:result=>client.verify(result.build_id),trace});
        prepared=staged.prepared;
        const proof=validateSelectionProbe(baseline,prepared,id,hits,page);
        await client.verify(buildId);assertCurrent();
        let cache=selectionProofs.get(baseline);if(!cache){cache=new Map();selectionProofs.set(baseline,cache)}
        if(cache.size>=64)cache.delete(cache.keys().next().value);cache.set(key,proof);
        return {...resolved,proof};
      }catch(error){
        if(error instanceof StaleCandidate||error.name==='CompilationCancelled')throw error;
        assertCurrent();lastError=error;
        // Only native hints are enumerated; every candidate still needs the
        // complete marker, glyph, geometry and exact-page appearance proof.
        if(ordinal<15&&/mapped source does not produce all the clicked text/u.test(error.message))samples.splice(sampleIndex+1,0,{sample,candidate:ordinal+1});
      }finally{
        if(prepared?.pdf)await prepared.pdf.destroy().catch(()=>{});
        if(token)await client.discard(token).catch(()=>{});
      }
    }
    throw lastError||new Error('This text could not be mapped safely. Use source editing.');
  }finally{finishJob()}
}
async function prepareResult(result,workerStartup,sources=state.sources,policy=null){
  // Prepare the character map alongside PDF painting, before the page accepts input.
  const projection=invoke('inline_flows',{main:state.project.main,sources}).catch(error=>({error:message(error)}));
  const view=await preparePDFView(pdfViewLibrary,result,{width:$('preview-scroll').clientWidth,zoom:state.zoom,mode:state.mode,lazy:true,inlineGeometry:true,workerStartup});
  const flows=await projection;
  view.inlineIndex=buildInlineIndex(view,Array.isArray(flows)?flows:[],sources,document.createElement('canvas').getContext?.('2d'));
  if(flows.error)view.inlineIndex.error=flows.error;
  if(view.lazy&&policy?.kind==='inline-text'){
    const target=view.inlineIndex.bySource.get(policy.file)?.get(policy.start);
    try{await view.ensurePage(target?.page??Math.min(policy.page,view.pageCount))}catch(error){
      view.dispose();await view.pdf.destroy();throw error;
    }
  }
  return view;
}
function publishPrepared(prepared,result,{preserveAnchor=false}={}){
  preliminary?.clear();
  const previous=state.pdf;
  state.renderSerial++;state.renderAbort?.abort();
  state.view?.dispose?.();pdfSearch.reset();
  state.pdf=prepared.pdf;state.result={...result,pdf:[]};state.compiled=state.revision;
  prepared.result=state.result;prepared.mode=state.mode;state.view=prepared;state.previewZooming=false;surfaceElements.pages.classList.remove('zooming');
  publishPDFView(prepared,surfaceElements,{preserveAnchor});canvas.bind(prepared);
  $('fit').textContent=state.zoom?Math.round(prepared.scale*100)+'%':'Fit';
  $('log').textContent=result.log;$('banner').classList.add('hidden');
  renderDiagnostics(result.diagnostics||[]);
  setupHelp.update(result.verification_eligible===false?new CompilationFailure(result.log,result.diagnostics):null);
  if(result.verification_eligible===false){$('banner').textContent='PDF compiled with unresolved diagnostics. Resolve them before visual editing or export.';$('banner').classList.remove('hidden')}
  status((dirty()?'Unsaved':'Saved')+' · '+result.engine);
  if(previous&&previous!==prepared.pdf){
    try{Promise.resolve(previous.destroy()).catch(error=>toast(message(error)))}catch(error){toast(message(error))}
  }
  state.client.pin(result.build_id).catch(error=>toast(message(error)));
}
async function compile(reason='manual'){
  if(!state.project)return;clearTimeout(state.compileTimer);
  if(state.composing||state.saving||state.opening||state.mutating)return;
  if(reason==='auto'&&!$('auto').checked)return;
  if(inlineEditContext){
    if(reason!=='manual')return;
    if(hasInlineDrafts()){
      await finishInlineEdit({verify:true,keepFocus:true});
      return;
    }
    for(const context of inlineSessions)closeInlineEdit(context);
  }
  if(!state.compileApproved&&reason!=='manual')return;
  if(reason==='manual')state.compileApproved=true;
  if(state.busy){if(reason==='manual'||!state.pending)state.pending=reason;return}
  const client=state.client,epoch=state.buildEpoch;
  const trace=diagnostics.begin(reason==='manual'?'compile-manual':'compile-auto');
  try{await client.flush();trace?.mark('sync-flushed')}catch(error){
    if(state.client!==client){trace?.finish('superseded');return}
    trace?.finish(performanceOutcome(error));return syncFailed(error);
  }
  // Flushing yields to project/trust, cancellation, history and save actions.
  // A request made for the old client must never compile the newly opened one.
  if(state.client!==client||state.buildEpoch!==epoch||state.opening||state.saving||state.mutating||state.composing||
    inlineEditContext||!state.compileApproved||reason==='auto'&&!$('auto').checked){trace?.finish('superseded');return}
  if(state.busy){trace?.finish('superseded');if(reason==='manual'||!state.pending)state.pending=reason;return}
  const identity=sessionIdentity(state),revision=state.revision;state.busy=true;state.cancelRequested=false;updateControls();
  let prepared=null,workerStartup=null;
  try{
    const candidate=await stageCandidate({revision,identity,getIdentity:()=>sessionIdentity(state),
        compile:()=>{
          const compilation=client.compile();
          workerStartup=startPDFWorker(pdfViewLibrary);
          return compilation;
        },
        prepare:result=>prepareResult(result,workerStartup),policy:null,previousPageCount:state.view?.pageCount,verify:result=>client.verify(result.build_id),trace});
    prepared=candidate.prepared;
    if(state.client!==client||sessionIdentity(state)!==identity)throw new StaleCandidate();
    publishPrepared(prepared,candidate.result);
    const view=state.view;trace?.mark('published');trace?.finish('published',{paint:!view.lazy,isCurrent:()=>state.view===view&&sessionIdentity(state)===identity});
  }catch(error){
    if(prepared?.pdf&&prepared.pdf===state.pdf){state.compiled=-1;try{canvas.clear()}catch{}}
    trace?.finish(performanceOutcome(error));showFailure(error);
  }finally{
    try{
      if(prepared?.pdf&&prepared.pdf!==state.pdf){
        try{prepared.dispose?.()}catch{}
        try{await prepared.pdf.destroy()}catch{}
      }
    }finally{
      try{workerStartup?.dispose()}catch{}
      preliminary?.clear();finishJob();
    }
  }
}
function finishJob(){
  state.busy=false;updateControls();
  if(state.pending){
    const reason=state.pending,client=state.client,epoch=state.buildEpoch;state.pending=false;
    if(reason==='manual')setTimeout(()=>{if(state.client===client&&state.buildEpoch===epoch)compile()},0);
    else scheduleCompile();
  }
}
async function commitSources(sources,{file=state.file,policy=null,operation=null,expectedIdentity=sessionIdentity(state),trace=null}={}){
  if(!fresh()||sessionIdentity(state)!==expectedIdentity)return toast('Compile the latest source before applying this edit.');
  const client=state.client,baseRevision=client.snapshot.revision;
  let nativeCandidate=null,prepared=null,committed=false,commitAttempted=false;
  state.busy=true;state.cancelRequested=false;clearTimeout(state.compileTimer);updateControls();
  try{
    nativeCandidate=await client.prepare(sources,state.result.build_id,operation);
    trace?.mark('native-prepared');
    const candidate=await stageCandidate({revision:nativeCandidate.revision,identity:expectedIdentity,getIdentity:()=>sessionIdentity(state),
      compile:()=>client.compile(nativeCandidate.token),prepare:result=>prepareResult(result,null,sources,policy),policy,previousPageCount:state.view.pageCount,requireVerified:true,verify:result=>client.verify(result.build_id),trace});
    prepared=candidate.prepared;
    if(sessionIdentity(state)!==expectedIdentity)throw new StaleCandidate();
    state.mutating=true;editorReadOnly();updateControls();
    commitAttempted=true;
    await client.commit(nativeCandidate.token,candidate.result.build_id);
    committed=true;
    trace?.mark('native-committed');
    state.file=file;state.lastHistory=0;syncEditor();
    publishPrepared(prepared,candidate.result,{preserveAnchor:policy?.kind==='inline-text'});prepared=null;
    trace?.mark('published');
    return true;
  }catch(error){
    // The validated replica can advance before its changed callback throws.
    const acknowledged=committed||commitAttempted&&nativeCandidate&&client.snapshot.revision>baseRevision&&
      client.snapshot.revision===nativeCandidate.revision&&sameSources(client.snapshot.sources,sources);
    if(acknowledged){
      if(!committed)trace?.mark('native-committed');
      try{acceptDocument(client.snapshot)}catch{}
      state.file=Object.hasOwn(state.sources,file)?file:state.project.main;state.lastHistory=0;
      state.compiled=-1;
      try{canvas.clear()}catch{}
      try{syncEditor()}catch{}
      const failure=new CommittedPresentationFailure(error);
      trace?.finish(performanceOutcome(failure));showFailure(failure);
      // Callers must not report a refused insertion or select an incomplete view.
      throw failure;
    }
    if(commitAttempted){
      // An unusable/missing acknowledgement is not proof that native source
      // stayed unchanged. Do not retry or send newer writes from this replica.
      const failure=new CommitStatusUnknown(error);client.error=failure;
      state.compiled=-1;
      try{canvas.clear()}catch{}
      trace?.finish(performanceOutcome(failure));showFailure(failure);
      throw failure;
    }
    trace?.finish(performanceOutcome(error));showFailure(error);return false;
  }
  finally{
    try{
      // A partially published PDF may already be the reading view. Keep it
      // alive, but stale, until the next successful compilation replaces it.
      if(prepared?.pdf&&prepared.pdf!==state.pdf){
        try{prepared.dispose?.()}catch{}
        try{await prepared.pdf.destroy()}catch{}
      }
      if(nativeCandidate)await client.discard(nativeCandidate.token).catch(()=>{});
    }finally{
      state.mutating=false;
      try{editorReadOnly()}finally{finishJob()}
    }
  }
}
async function textOperation(selection,{dx,dy,content,literalEdits,spacingEdits,plain=false,detach=false,inlinePolicy=null,inlineFormat=null}={},trace=diagnostics.begin('text-edit')){
  if(!fresh()){trace?.finish('refused');return toast('Compile the current source before changing the canvas.')}
  if(selection.kind==='source'&&state.sources[selection.file]!==selection.expected_source){trace?.finish('stale');return toast('That source selection changed. Select it again.')}
  const identity=sessionIdentity(state),id=selection.kind==='object'?selection.id:'text-'+crypto.randomUUID().slice(0,8);
  if((literalEdits||spacingEdits)&&!literalEdits?.length&&!spacingEdits?.length){trace?.finish('refused');return true}
  const isEdit=content!==undefined||literalEdits!==undefined||spacingEdits!==undefined||inlineFormat!==null;
  const direct=selection.kind==='source';
  const action=inlinePolicy?'edit_plain_flow':detach?'detach':direct?(isEdit?'replace_source':'move_source'):isEdit?'edit':'move';
  let accepted=false;
  try{
    const request={sources:clone(state.sources),main:state.project.main,file:selection.file,
      action,id,selection:selection.kind==='source'?[selection.start,selection.end]:null,
      expected:selection.content,
      inline_origin:inlinePolicy?{page:inlinePolicy.page,x:inlinePolicy.line.x,y:inlinePolicy.line.baseline-inlinePolicy.line.height*0.35,
        ...(selection.literalPunctuation?{literal_punctuation:true}:{})}:null,
      ...(inlineFormat?{inline_format:inlineFormat}:{}),
      dx:dx??selection.dx??0,dy:dy??selection.dy??0,content:content??null,literal_edits:literalEdits??null,spacing_edits:spacingEdits??null,plain};
    const plan=await invoke('plan_text_object',{request});
    trace?.mark('planned');
    if(sessionIdentity(state)!==identity){trace?.finish('stale');return toast('The source changed. Select the text again.')}
    const kind=detach?'detach':spacingEdits?.length?'spacing':isEdit?'edit':'move';
    let policy=inlinePolicy;
    if(!direct){
      policy={id,kind,unchangedRuns:null};
      if(kind==='move'){
        const selectedRuns=new Set(selection.kind==='object'?state.view.objects.get(id)?.runs:
          selection.baselineRuns||canvas.hits.flatMap(line=>line.runs));
        policy.unchangedRuns=state.view.pages.flatMap(page=>page.runs).filter(run=>!selectedRuns.has(run));
      }
    }
    const ok=await commitSources(plan.sources,{file:plan.file,expectedIdentity:identity,
      operation:{kind:'text',request},trace,policy});
    accepted=!!ok;
    if(ok&&!detach&&!direct)canvas.selectObject(id,{record:false});
    const view=state.view;trace?.finish(ok?'published':'refused',{paint:!!ok&&!view.lazy,isCurrent:()=>state.view===view&&fresh()});
    return ok;
  }catch(error){
    if(accepted){
      state.compiled=-1;
      try{canvas.clear()}catch{}
      error=new CommittedPresentationFailure(error);showFailure(error);
    }
    trace?.finish(performanceOutcome(error));toast(message(error));return false;
  }
}
async function reorderText(selection,{line,before,wholeParagraph=false}){
  if(!fresh()||selection.expected_source!==state.sources[selection.file])return toast('Compile the current source and select the paragraph again.');
  const identity=sessionIdentity(state),buildId=state.result.build_id;
  try{
    const neighbor=await resolveSourceSelection({buildId,page:selection.page,hits:[line],
      points:[{x:line.x+Math.min(line.width/2,15),y:line.baseline-line.height*.35}]});
    if(!fresh()||identity!==sessionIdentity(state)||state.result.build_id!==buildId)throw new StaleCandidate();
    const edge=before?neighbor.proof.lines[0]:neighbor.proof.lines.at(-1);
    if(neighbor.kind!=='paragraph'||neighbor.file!==selection.file||(!wholeParagraph&&edge!==line)){
      return toast('Reorder needs a drop at the edge of a neighboring paragraph in the same source file.');
    }
    const request={sources:clone(state.sources),main:state.project.main,file:selection.file,
      action:'reorder_paragraph',id:'reorder-'+crypto.randomUUID().slice(0,8),
      selection:[selection.start,selection.end],expected:selection.content,
      neighbor:[neighbor.start,neighbor.end],before_neighbor:before};
    const plan=await invoke('plan_text_object',{request});
    await commitSources(plan.sources,{file:plan.file,operation:{kind:'text',request},expectedIdentity:identity});
  }catch(error){toast(message(error))}
}
function moveText(selection,dx,dy,trace=diagnostics.begin('text-move')){
  if(!selection){trace?.finish('refused');return}
  if(selection.kind==='source'&&(selection.unitKind!=='group'&&(selection.baselineLines?.length??0)>1)){
    trace?.finish('refused');return toast('Free dragging supports single lines and groups with explicit line breaks.');
  }
  const proposed={...selection,x:selection.x+dx,y:selection.y+dy};
  if(!inside(proposed,state.view.pageSizes.get(selection.page))){trace?.finish('refused');return toast('Keep the selected text inside the page.')}
  return textOperation(selection,{dx:(selection.dx||0)+dx,dy:(selection.dy||0)+dy},trace);
}
async function editText(selection=state.objectSelection){
  if(!selection||!fresh())return;
  const identity=sessionIdentity(state);let textModel=null;
  try{textModel=await invoke('describe_text_edit',{content:selection.content,document:state.sources[state.project.main]})}catch{}
  if(identity!==sessionIdentity(state)||!fresh())return;
  state.dialog={kind:'text-object',selection:clone(selection),identity,literalInputs:[],spacingInputs:[]};
  const simple=typeof selection.plain_text==='string';
  showEditor('Edit selected text',simple?selection.plain_text:selection.content,simple,!simple);
  if(simple&&textModel?.runs?.length===1&&textModel.runs[0].text===selection.plain_text)
    applyTextInputAppearance($('edit-text'),{styles:textModel.runs[0].styles});
  if(textModel&&((!simple&&textModel.runs?.length)||textModel.spacing?.length)){
    state.dialog.literalMode=true;
    for(const run of textModel.runs){
      const label=document.createElement('label'),title=document.createElement('span'),input=document.createElement('textarea');
      title.textContent=run.styles.length?run.styles.join(' / '):'Text';input.value=run.text;input.rows=2;
      applyTextInputAppearance(input,{styles:run.styles});
      input.setAttribute('aria-label',title.textContent+' '+(run.id+1));label.className='literal-run-field';label.append(title,input);$('literal-fields').append(label);
      state.dialog.literalInputs.push({id:run.id,initial:run.text,input});
    }
    for(const gap of textModel.spacing||[]){
      const label=document.createElement('label'),title=document.createElement('span'),input=document.createElement('input');
      title.textContent='Extra line gap '+(gap.id+1)+(gap.value!==null?' ('+gap.unit+')':'');
      input.type=gap.value===null?'text':'number';input.step='any';input.value=gap.value===null?gap.source:String(gap.value);input.disabled=gap.value===null;
      input.setAttribute('aria-label',title.textContent);if(gap.reason)input.title=gap.reason;
      label.className='literal-run-field';label.append(title,input);$('spacing-fields').append(label);
      if(gap.value!==null)state.dialog.spacingInputs.push({id:gap.id,initial:String(gap.value),input});
    }
    $('spacing-fields').classList.toggle('hidden',!textModel.spacing?.length);
    $('literal-fields').classList.remove('hidden');$('edit-text').classList.add('hidden');$('plain-label').classList.add('hidden');$('edit-latex').classList.remove('hidden');
    renderProtectedCommands(document,$('protected-fields'),textModel.protected);
    $('edit-help').textContent='Edit the words below; listed commands stay unchanged. Line-gap changes may reflow following content. Check the PDF for exact appearance.';
    (state.dialog.literalInputs[0]||state.dialog.spacingInputs[0])?.input.focus();
  }
  positionTextEditor();
}
function literalChanges(context){return context.literalInputs.filter(run=>run.input.value!==run.initial).map(run=>({id:run.id,text:run.input.value}))}
function spacingChanges(context){return (context.spacingInputs||[]).filter(run=>!run.input.value.trim()||Number(run.input.value)!==Number(run.initial)).map(run=>({id:run.id,value:run.input.value}))}
function editInputs(context){return [...context.literalInputs,...context.spacingInputs||[]]}
function showObjectInspector(selection){
  state.objectSelection=selection;
  $('object-selection').classList.toggle('hidden',!selection);
  if(selection){
    $('object-title').textContent=selection.kind==='source'?'Selected '+selection.unitKind:'Movable text';
    $('object-summary').textContent='Source: '+selection.file+'. Movement keeps its normal layout space.';
    $('object-dx').value=((selection.dx||0)/PT_PER_MM).toFixed(2);
    $('object-dy').value=((selection.dy||0)/PT_PER_MM).toFixed(2);
    $('object-preview').textContent=selection.plain_text??selection.content;
  }
  sourceHighlight.update(selection);updateControls();
}
function showSource(selection){
  if(!selection)return;
  const target=selectionSourceRange(selection,state.sources);
  if(!fresh()||!target)return toast('Compile the current source and select the text again.');
  try{activateSourceFile(target.file)}catch(error){toast(message(error));return}
  const start=model.getPositionAt(target.start),end=model.getPositionAt(target.end);
  editor.setSelection(new monaco.Selection(start.lineNumber,start.column,end.lineNumber,end.column));
  editor.revealRangeInCenter(new monaco.Range(start.lineNumber,start.column,end.lineNumber,end.column));editor.focus();
}
function zoomPDF(scale,origin,fit=false){
  const view=state.view;if(!view?.zoomTo||state.busy||inlineEditContext)return;
  if(!state.previewZooming){canvas.clear();state.previewZooming=true;surfaceElements.pages.classList.add('zooming')}
  state.zoom=fit?0:scale;
  // PDF.js stretches its existing canvas synchronously; no compilation or view replacement.
  view.zoomTo(scale,surfaceElements,origin);
  $('fit').textContent=fit?'Fit':Math.round(scale*100)+'%';updateControls();
  return true;
}
async function finishPDFZoom(){
  const view=state.view;if(!view?.finishZoom)return;
  try{
    if(!await view.finishZoom()||state.view!==view)return;
    state.previewZooming=false;surfaceElements.pages.classList.remove('zooming');
    canvas.bind(view);updateControls();
  }catch(error){
    if(state.view!==view||/superseded|closed|Rendering cancelled/i.test(message(error)))return;
    // Keep layout commands fenced if the displayed geometry did not finish preparing.
    toast(message(error));
  }
}
function renderPDF(requestedZoom=state.zoom){
  if(!state.view||!state.pdf||!state.result||state.busy)return;
  const first=state.view.pageSizes.get(1);
  const scale=requestedZoom||Math.max(0.2,Math.min(1.5,(surfaceElements.scroller.clientWidth-48)/first.width));
  if(!zoomPDF(scale,undefined,!requestedZoom))return;
  pdfNavigation.cancelZoom();
  return finishPDFZoom();
}

let pdfSourceJump=null;
async function revealPDFSource(line,page,x){
  pdfSourceJump?.abort();
  if(inlineEditContext?.composing||hasInlineDrafts())return toast('Finish the PDF draft before jumping to its source.');
  if(!fresh())return toast('Compile the current source before jumping from the PDF.');
  const identity=sessionIdentity(state),client=state.client,view=state.view;
  const focus=document.activeElement,file=state.file;
  const attempt=new AbortController(),{signal}=attempt;
  pdfSourceJump=attempt;
  const cancel=()=>attempt.abort();
  // A lookup should never take focus from a later click or keystroke.
  document.addEventListener('pointerdown',cancel,{capture:true,signal});
  document.addEventListener('keydown',cancel,{capture:true,signal});
  window.addEventListener('blur',cancel,{signal});
  const current=()=>!signal.aborted&&fresh()&&state.mode==='inline'&&
    identity===sessionIdentity(state)&&state.client===client&&state.view===view&&
    state.file===file&&document.activeElement===focus&&!inlineEditContext?.composing&&!hasInlineDrafts();
  try{
    const target=await client.inverse(state.result.build_id,page.number,x,line.baseline-line.height*0.35);
    if(!current())return;
    if(target.file!==state.file)activateSourceFile(target.file);
    editor.setPosition({lineNumber:target.line,column:1});
    editor.revealLineInCenter(target.line);
    editor.focus();
  }catch(error){if(current())toast(message(error))}
  finally{
    attempt.abort();
    if(pdfSourceJump===attempt)pdfSourceJump=null;
  }
}

async function showCurrentSourceInPDF(){
  if(!fresh())return;
  const identity=sessionIdentity(state),client=state.client,view=state.view;
  const file=state.file,line=editor.getPosition()?.lineNumber;
  if(!line||!file.endsWith('.tex'))return toast('Place the cursor on a typeset source line.');
  const current=()=>identity===sessionIdentity(state)&&state.view===view&&state.file===file&&editor.getPosition()?.lineNumber===line;
  try{
    const mapped=await client.forward(state.result.build_id,file,line);
    if(!current())return;
    const page=view.pages[mapped.page-1];
    if(!page)throw Error('Could not locate that source line in the PDF.');
    const scroller=surfaceElements.scroller;
    const offset=page.shell.getBoundingClientRect().top-scroller.getBoundingClientRect().top
      +mapped.y*view.scale-scroller.clientHeight/2;
    scroller.scrollTop+=offset;
  }catch(error){if(current())toast(message(error))}
}
async function appendParagraph(context,content){
  if(!fresh()||context.identity!==sessionIdentity(state))return toast('Compile the current source before adding a paragraph.');
  const file=state.project.main,id='text-'+crypto.randomUUID().slice(0,8);
  const request={sources:clone(state.sources),main:file,file,action:'append_paragraph',id,content,plain:true};
  try{
    const plan=await invoke('plan_text_object',{request});
    await commitSources(plan.sources,{file,operation:{kind:'text',request},expectedIdentity:context.identity});
  }catch(error){toast(message(error))}
}
function positionTextEditor(){
  const dialog=$('edit-dialog');if(!dialog.open)return;
  const selected=state.dialog?.selection;
  const page=selected&&state.view?.pages.find(page=>page.number===selected.page);
  let target=null;
  if(page&&[selected.x,selected.y,selected.width,selected.height,state.view.scale].every(Number.isFinite)){
    const box=page.shell.getBoundingClientRect(),scale=state.view.scale;
    target={left:box.left+selected.x*scale,top:box.top+selected.y*scale,
      right:box.left+(selected.x+selected.width)*scale,bottom:box.top+(selected.y+selected.height)*scale};
  }
  positionDialogNear(dialog,target);
}
function showEditor(title,value,plain,locked=false){
  clearDialogPosition($('edit-dialog'));
  $('protected-fields').replaceChildren();$('protected-fields').classList.add('hidden');
  $('spacing-fields').replaceChildren();$('spacing-fields').classList.add('hidden');
  $('literal-fields').replaceChildren();$('literal-fields').classList.add('hidden');$('edit-latex').classList.add('hidden');$('edit-text').classList.remove('hidden');$('plain-label').classList.remove('hidden');
  $('edit-help').textContent=plain?'Edit the visible text. Supported formatting is retained; the PDF shows the typeset result.':'Edit the selected LaTeX fragment. Keep the commands needed for its formatting.';
  applyTextInputAppearance($('edit-text'),{plain});
  $('edit-title').textContent=title;$('edit-text').value=value;$('plain').checked=plain;$('plain').disabled=locked;$('edit-dialog').showModal();$('edit-text').focus();
  positionTextEditor();
}
async function undo(redo=false){
  if(inlineEditContext&&!await finishInlineEdit())return;
  if(!canUseHistory())return;
  preliminary?.clear();
  state.mutating=true;editorReadOnly();updateControls();
  try{
    await state.client.flush();if(!(redo?state.canRedo:state.canUndo))return;
    const before=clone(state.sources),snapshot=await state.client.history(redo);
    const changed=Object.keys(snapshot.sources).find(name=>snapshot.sources[name]!==before[name]);
    state.file=snapshot.selection?.file||changed|| (snapshot.sources[state.file]!==undefined?state.file:snapshot.main);
    state.lastHistory=0;syncEditor();sourceChanged(snapshot.revision);
    if(snapshot.selection){
      const selections=[snapshot.selection,...(snapshot.selection.secondary||[])].map(range=>{
        const anchor=model.getPositionAt(range.anchor),head=model.getPositionAt(range.head);
        return {selectionStartLineNumber:anchor.lineNumber,selectionStartColumn:anchor.column,
          positionLineNumber:head.lineNumber,positionColumn:head.column};
      });
      state.suppress=true;editor.setSelections(selections);state.suppress=false;
      editor.revealPositionInCenter(model.getPositionAt(snapshot.selection.head));
    }
  }catch(error){syncFailed(error)}finally{state.mutating=false;editorReadOnly();updateControls()}
}
function hasInlineDrafts(){
  return !!inlineTransaction||[...inlineSessions].some(c=>c.surface.value!==c.entry.text);
}
document.addEventListener('selectionchange',()=>inlineEditContext?.surface.drawSelection());

function closeInlineEdit(context){
  if(!inlineSessions.delete(context))return;
  clearTimeout(context.timer);
  const node=context.surface.element;
  node.onblur=node.onfocus=node.oninput=node.onkeydown=node.oncompositionstart=node.oncompositionend=null;
  node.oncopy=node.oncut=node.onpaste=null;
  context.surface.dispose();
  if(node.id==='inline-text'){node.hidden=true;node.replaceChildren()}else node.remove();
  if(inlineEditContext===context)inlineEditContext=[...inlineSessions].at(-1)||null;
  editorReadOnly();updateControls();
}

function openInlineEdit(line,page,x,{extend=false,drag=false,word=false,verticalX=null}={}){
  if(!(fresh()||inlineTransaction&&state.revision===state.compiled)||state.mode!=='inline')return;
  const index=state.view.inlineIndex,mapped=index?.byLine.get(line.originalLine||line);
  if(!mapped)return toast(index?.error||'This text is read-only in the PDF. Ctrl+click to find its source line.');
  const {entry,row}=mapped;
  if(!Number.isFinite(x))return;
  if(verticalX===null&&row.line.originalLine&&x<row.line.x){
    if(row.line.prefixLength)return toast('This text is read-only in the PDF. Ctrl+click to find its source line.');
    return toast(entry.listItem
      ? 'Ctrl+click to find the list item in the source.'
      : 'Ctrl+click to find the heading source.');
  }
  let context=[...inlineSessions].find(c=>c.entry===entry);
  if(!context){
    const template=$('inline-text'),node=template.hidden?template:template.cloneNode(false);
    if(node!==template){node.removeAttribute('id');surfaceElements.scroller.append(node)}
    node.hidden=false;
    const surface=new InlineSurface(node);
    context={entry,surface,error:'',composing:false};
    inlineSessions.add(context);
    surface.initialize(entry,state.view.scale);
    surface.position(page,entry,state.view.scale,surfaceElements.scroller);
    node.oninput=event=>{
      surface.verticalX=null;
      surface.refresh();
      if(!event.isComposing&&!context.composing)queueInlineEdit(context);
    };
    node.oncompositionstart=()=>{context.composing=true;clearTimeout(context.timer)};
    node.oncompositionend=()=>{context.composing=false;surface.refresh();queueInlineEdit(context)};
    node.onfocus=()=>{inlineEditContext=context;updateControls()};
    node.onblur=()=>{
      surface.clearSelection();
      // Pointer focus can move to another passage while verification is pending.
      setTimeout(()=>{
        if(!inlineSessions.has(context)||node.contains(document.activeElement))return;
        if(!context.composing&&context.surface.value===context.entry.text&&!context.inFlight)closeInlineEdit(context);
        else if(!context.composing)queueInlineEdit(context);
      },0);
    };
    node.onkeydown=event=>inlineKeydown(event,context);
    node.oncopy=event=>copyInlineText(event,context);
    node.oncut=event=>cutInlineText(event,context);
    node.onpaste=event=>pasteInlineText(event,context);
  }
  inlineEditContext=context;
  const offset=context.surface.offsetAt(row,x);
  if(offset===null)return;
  const {surface}=context;
  if(word&&context.composing)return;
  const range=word?surface.wordAt(row,x):null;
  const head=range?.end??Math.min(offset,surface.value.length);
  const anchor=range?.start??(extend&&document.activeElement===surface.element?surface.selection?.anchor:undefined)??head;
  surface.select(head,row,anchor,verticalX);
  surface.drawSelection();
  editorReadOnly();updateControls();
  if(!drag)return true;
  const initialView=state.view,initialRevision=state.revision;
  let lastHead=head,lastRow=row;
  return (x,y)=>{
    if(state.view!==initialView||!inlineSessions.has(context)||context.entry!==entry||
        state.revision!==initialRevision||state.opening||state.mode!=='inline'||
        state.previewZooming||document.activeElement!==surface.element)return false;
    const rows=surface.draftRows||entry.rows;
    const distance=row=>Math.abs(y-(row.line.y+row.line.height/2));
    const target=rows.reduce((nearest,row)=>distance(row)<distance(nearest)?row:nearest);
    const offset=surface.offsetAt(target,x);
    if(offset!==null){
      const next=Math.min(offset,surface.value.length);
      if(next!==lastHead||target!==lastRow){
        lastHead=next;lastRow=target;
        surface.select(next,target,anchor);
        surface.drawSelection();
      }
    }
    return true;
  };
}

function revealInlineRow(page,line){
  const scroller=surfaceElements.scroller, viewport=scroller.getBoundingClientRect();
  const top=page.shell.getBoundingClientRect().top+line.y*state.view.scale;
  const bottom=top+line.height*state.view.scale;
  if(top<viewport.top)scroller.scrollTop+=Math.floor(top-viewport.top);
  else if(bottom>viewport.bottom)scroller.scrollTop+=Math.ceil(bottom-viewport.bottom);
}

function selectedInlineText(context){
  const selection=context.surface.selection;
  if(!selection||selection.anchor===selection.head)return null;
  const value=context.surface.value;
  const start=Math.min(selection.anchor,selection.head),end=Math.max(selection.anchor,selection.head);
  if(start<0||end>value.length)return null;
  const boundaries=context.surface.caretBoundaries;
  if(boundaries&&(!boundaries.has(start)||!boundaries.has(end)))return null;
  return {...selection,value,text:value.slice(start,end)};
}

function copyInlineText(event,context){
  const selected=selectedInlineText(context);
  if(!selected||!event.clipboardData)return;
  event.clipboardData.setData('text/plain',selected.text);
  event.preventDefault();
}

async function cutInlineText(event,context){
  event.preventDefault();
  if(!event.isTrusted||context.composing)return;
  const selected=selectedInlineText(context);
  if(!selected)return;
  if(inlineCutPending){toast('A clipboard write is still running. Try Cut again.');return}
  const {entry,surface}=context,identity=sessionIdentity(state);
  inlineCutPending=true;
  try{
    await navigator.clipboard.writeText(selected.text);
  }catch{
    toast('Clipboard write failed. Use Copy and Delete separately.');
    return;
  }finally{inlineCutPending=false}
  const current=surface.selection;
  if(!inlineSessions.has(context)||context.composing||context.entry!==entry||sessionIdentity(state)!==identity||
    document.activeElement!==surface.element||surface.value!==selected.value||
    current?.anchor!==selected.anchor||current?.head!==selected.head){
    toast('Text copied. The selection changed before it could be cut.');
    return;
  }
  if(!surface.deleteSelection()||surface.value===selected.value){
    toast('Text copied. The draft text could not be cut.');
    return;
  }
  context.cutDraft=surface.value;
}

function pasteInlineText(event,context){
  event.preventDefault();
  if(!event.isTrusted||context.composing)return;
  const text=event.clipboardData?.getData('text/plain');
  if(text&&context.surface.insert(text.replace(/\r\n?/gu,'\n'))===false)
    toast('Texloom could not paste into this PDF passage.');
}

function inlineKeydown(event,context){
  const vertical=event.key==='ArrowUp'||event.key==='ArrowDown';
  if(!vertical||event.shiftKey||event.altKey||event.ctrlKey||event.metaKey)
    context.surface.verticalX=null;
  if(event.isComposing||context.composing)return;
  const shortcut=(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey;
  const key=event.key.toLowerCase();
  const style=shortcut?inlineStyleShortcuts.get(key):undefined;
  if(style){
    event.preventDefault();
    const {surface}=context,selection=surface.selection;
    if(!selection||selection.anchor===selection.head)return toast('Select the PDF text to format.');
    if(hasInlineDrafts())return toast('Let the current PDF edit finish before formatting.');
    const start=Math.min(selection.anchor,selection.head),end=Math.max(selection.anchor,selection.head);
    if(surface.caretBoundaries&&(!surface.caretBoundaries.has(start)||!surface.caretBoundaries.has(end))){
      return toast('Select complete characters to format.');
    }
    void flushInlineEdit(context,{start,end,style});
    return;
  }
  if(event.key==='Enter'&&context.entry.listItem&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
    event.preventDefault();
    if(event.shiftKey){
      const {surface}=context,{selection,value}=surface;
      if(!selection)return;
      let start=Math.min(selection.anchor,selection.head),end=Math.max(selection.anchor,selection.head);
      while(start>0&&value[start-1]===' ')start--;
      while(value[end]===' ')end++;
      const before=value.slice(0,start).split('\n').at(-1),after=value.slice(end).split('\n')[0];
      if(!before.trim()||!after.trim())return toast('A line break needs text on both sides.');
      surface.select(end,surface.rowAt(end),start);
      surface.insert('\n');
      return;
    }
    return toast('Use Shift+Enter for a line break. Edit the source to add a list item.');
  }
  if(event.key==='Tab'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
    event.preventDefault();
    if(!event.shiftKey)context.surface.insert('\t');
    return;
  }
  if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){
    event.preventDefault();void compile();return;
  }
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){
    event.preventDefault();void saveProject();return;
  }
  if((event.ctrlKey||event.metaKey)&&['z','y'].includes(event.key.toLowerCase())&&!hasInlineDrafts()){
    event.preventDefault();void undo(event.key.toLowerCase()==='y'||event.shiftKey);return;
  }
  if(event.key==='Escape'&&!context.inFlight){
    event.preventDefault();closeInlineEdit(context);return;
  }
  const plainNavigation=!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey;
  const lineEdge=!event.ctrlKey&&!event.metaKey&&!event.altKey&&['Home','End'].includes(event.key);
  const transition=lineEdge||(plainNavigation&&vertical)
    ? context.surface.navigate(event.key,event.shiftKey) : false;
  if(transition===true){
    event.preventDefault();
    if(vertical)revealInlineRow(context.surface.page,context.surface.preferredRow.line);
    return;
  }
  if(!plainNavigation)return;
  const backwards=event.key==='ArrowLeft'||event.key==='ArrowUp';
  if(vertical){
    if(!Number.isFinite(transition?.edgeX))return;
  }else{
    if(!backwards&&event.key!=='ArrowRight')return;
    const selection=context.surface.selection;
    if(!selection||selection.anchor!==selection.head||
       selection.head!==(backwards?0:context.surface.value.length))return;
  }
  const entries=state.view.inlineIndex?.entries;
  const i=entries?.indexOf(context.entry)??-1;
  if(i===-1)return;
  const neighbor=entries[i+(backwards?-1:1)];
  if(!neighbor||(vertical&&Math.abs(neighbor.page-context.entry.page)>1))return;
  const row=backwards?neighbor.rows.at(-1):neighbor.rows[0];
  if(!vertical&&(backwards?context.entry.rows[0].line.prefixLength:row.line.prefixLength))return;
  const page=state.view.pages.find(p=>p.number===neighbor.page);
  if(!page)return;
  const x=vertical?Math.max(row.line.x,transition.edgeX):row.line.x+(backwards?row.line.width:0);
  if(openInlineEdit(row.line,page,x,{verticalX:vertical?transition.edgeX:null})){
    event.preventDefault();
    if(vertical)revealInlineRow(page,row.line);
  }
}

function queueInlineEdit(context){
  if(!inlineSessions.has(context))return;
  context.error='';updateControls();
  clearTimeout(context.timer);
  context.timer=null;
  // Keep an empty insertion point available for replacement typing until the user leaves.
  if($('auto').checked&&(context.surface.value.trim()||document.activeElement!==context.surface.element)){
    const timer=setTimeout(()=>{
      if(context.timer===timer)return flushInlineEdit(context,null,{automatic:true});
    },650);
    context.timer=timer;
  }
}
async function flushInlineEdit(context,format=null,{automatic=false}={}){
  clearTimeout(context.timer);
  context.timer=null;
  // Serialize source transactions. All active surfaces remain editable while
  // older drafts are being compiled and independently verified.
  while(inlineTransaction)await inlineTransaction;
  if(!inlineSessions.has(context))return true;
  if(context.composing)return false;
  const entry=context.entry,text=context.surface.value;
  if(format&&text!==entry.text)return false;
  if(!format&&text===entry.text)return true;
  if(automatic&&!$('auto').checked)return false;
  if(!fresh()||state.sources[entry.file]!==entry.expected_source){
    context.error='The source changed. Your draft is still on the page.';updateControls();return false;
  }
  const cut=context.cutDraft===text;
  const line=entry.rows[0].line;
  const policy={kind:'inline-text',file:entry.file,page:entry.page,
    line:line.prefixLength?line:(line.originalLine||line),start:entry.start,text};
  context.inFlight=true;
  inlineTransaction=(async()=>{
    if(!await textOperation(entry,{content:format?undefined:text,plain:true,inlinePolicy:policy,inlineFormat:format})){
      if(!format)context.error=cut?'Text copied. The cut could not be verified. Your draft is still on the page.':
        'Texloom could not verify this edit. Your draft is still on the page.';
      return false;
    }
    if(context.cutDraft===text)context.cutDraft=null;
    const source=state.sources[entry.file],delta=editorText(source).length-editorText(entry.expected_source).length;
    for(const other of inlineSessions){
      const old=other.entry;
      if(other===context&&!text.trim()){
        closeInlineEdit(other);continue;
      }
      const start=old.file===entry.file&&old.start>entry.start?old.start+delta:old.start;
      const next=state.view.inlineIndex?.bySource.get(old.file)?.get(start);
      if(!next||next.text!==(other===context?text:old.text)){
        other.error='The edited passage moved outside its mapped page. Your draft is still available.';
        continue;
      }
      const surface=other.surface,page=state.view.pages.find(p=>p.number===next.page);
      if(format&&other===context&&surface.value===text){
        const selection=document.activeElement===surface.element?surface.selection:null;
        other.entry=next;
        surface.initialize(next,state.view.scale);
        surface.position(page,next,state.view.scale,surfaceElements.scroller);
        if(selection){
          surface.select(selection.head,surface.rowAt(selection.head),selection.anchor);
          surface.drawSelection();
        }
        continue;
      }
      const oldFonts=old.rows.flatMap(r=>r.line.runs),newFonts=next.rows.flatMap(r=>r.line.runs);
      const fonts=new Map(oldFonts.map((run,i)=>[run.font,newFonts[i]?.font]));
      for(const span of surface.element.querySelectorAll?.('span')||[]){
        const oldFont=span.style.fontFamily.split(',')[0].replaceAll('"','').trim(),font=fonts.get(oldFont);
        if(font)span.style.fontFamily=JSON.stringify(font)+', serif';
      }
      other.entry=next;
      other.surface.position(page,next,state.view.scale,surfaceElements.scroller);
    }
    return !inlineSessions.has(context)||context.entry!==entry;
  })().catch(error=>{context.error=message(error);return false}).finally(()=>{
    inlineTransaction=null;context.inFlight=false;updateControls();
    if(!inlineSessions.has(context))return;
    const draft=context.surface.value;
    if(draft!==context.entry.text&&(!context.error||draft!==text))queueInlineEdit(context);
    else if(!context.error&&document.activeElement!==context.surface.element)closeInlineEdit(context);
  });
  return inlineTransaction;
}

async function finishInlineEdit({verify=false,keepFocus=false}={}){
  if(!verify&&hasInlineDrafts()&&!$('auto').checked){
    toast('Choose Compile or Save to apply the pending PDF edits.');
    return false;
  }
  for(const context of [...inlineSessions]){
    while(inlineSessions.has(context)){
      if(!await flushInlineEdit(context,null,{automatic:!verify}))return false;
      if(context.surface.value===context.entry.text){
        if(!keepFocus||document.activeElement!==context.surface.element)closeInlineEdit(context);
        break;
      }
    }
  }
  return true;
}

function setMode(value){
  const changed=state.mode!==value;
  state.mode=value;
  if(changed)canvas.clear();
  $('pages').classList.toggle('read-mode',value==='read');
  $('pages').classList.toggle('inline-mode',value==='inline');
  if(value==='select')sourceHighlight.update(state.objectSelection);else sourceHighlight.clear();
  for(const mode of ['select','inline','read']){
    $(mode+'-mode').classList.toggle('active',value===mode);
    $(mode+'-mode').setAttribute('aria-pressed',String(value===mode));
  }
  updateControls();
}

editor.onDidChangeModelContent(event=>{
  if(state.suppress||!state.project)return;
  preliminary?.clear();
  const trace=diagnostics.begin('source-feedback');
  if(Date.now()-state.lastHistory>650)state.typingGroup++;
  state.lastHistory=Date.now();
  const changes=event.changes.map(c=>({offset:c.rangeOffset,length:c.rangeLength,text:c.text}));
  state.client.edit(state.file,changes,state.typingGroup).catch(()=>{});sourceChanged();
  trace?.mark('feedback-updated');const revision=state.revision,client=state.client;
  trace?.finish('feedback',{paint:true,isCurrent:()=>state.client===client&&state.revision===revision});
});
// Monaco's context-menu and accessibility undo paths reach the model methods.
// Route those through the same native history as keyboard and toolbar actions.
model.undo=()=>undo();model.redo=()=>undo(true);
editor.addAction({id:'texloom.undo',label:'Undo',precondition:'texloomCanUndo',contextMenuGroupId:'1_modification',contextMenuOrder:1,run:()=>undo()});
editor.addAction({id:'texloom.redo',label:'Redo',precondition:'texloomCanRedo',contextMenuGroupId:'1_modification',contextMenuOrder:2,run:()=>undo(true)});
editor.getDomNode()?.addEventListener('compositionstart',()=>{preliminary?.clear();state.composing=true;state.lastHistory=0;canvas.clear();updateControls()});
editor.getDomNode()?.addEventListener('compositionend',()=>{state.composing=false;state.lastHistory=0;scheduleCompile();updateControls()});
editor.onDidChangeCursorPosition(()=>{const position=editor.getPosition();$('cursor').textContent='Ln '+position.lineNumber+', Col '+position.column});
function sendSelection(selections=editor.getSelections()){
  if(state.suppress||!state.client||state.opening||state.mutating||state.client.error)return;
  const ranges=(selections||[]).map(s=>({
    anchor:model.getOffsetAt({lineNumber:s.selectionStartLineNumber,column:s.selectionStartColumn}),
    head:model.getOffsetAt({lineNumber:s.positionLineNumber,column:s.positionColumn})}));
  if(ranges.length)state.client.selection(state.file,ranges[0].anchor,ranges[0].head,ranges.slice(1)).catch(()=>{});
}
editor.onDidChangeCursorSelection(event=>{
  // Explicit cursor movement breaks a typing group; content-driven movement does not.
  if(event.reason===3)state.lastHistory=0;
  sendSelection([event.selection,...event.secondarySelections]);
});
editor.addCommand(monaco.KeyMod.CtrlCmd|monaco.KeyCode.KeyS,()=>saveProject());
editor.addCommand(monaco.KeyMod.CtrlCmd|monaco.KeyCode.Enter,()=>compile());
editor.addCommand(monaco.KeyMod.CtrlCmd|monaco.KeyCode.KeyZ,()=>undo());
editor.addCommand(monaco.KeyMod.CtrlCmd|monaco.KeyMod.Shift|monaco.KeyCode.KeyZ,()=>undo(true));
editor.addCommand(monaco.KeyMod.CtrlCmd|monaco.KeyCode.KeyY,()=>undo(true));
$('edit-form').onsubmit=async event=>{
  event.preventDefault();const context=state.dialog;if(context?.switching)return;
  const text=$('edit-text').value,plain=$('plain').checked;$('edit-dialog').close();
  if(context?.kind==='paragraph')return appendParagraph(context,text);
  if(context?.kind==='text-object'){
    if(context.identity!==sessionIdentity(state))return toast('The source changed. Reopen the text editor.');
    if(context.literalMode)return textOperation(context.selection,{literalEdits:literalChanges(context),spacingEdits:spacingChanges(context)});
    return textOperation(context.selection,{content:text,plain});
  }

};
$('cancel-edit').onclick=()=>$('edit-dialog').close();
$('edit-dialog').addEventListener('close',()=>clearDialogPosition($('edit-dialog')));
window.addEventListener('resize',positionTextEditor);
if(globalThis.ResizeObserver)new ResizeObserver(positionTextEditor).observe($('edit-dialog'));
$('plain').onchange=()=>{
  const plain=$('plain').checked;applyTextInputAppearance($('edit-text'),{plain});
  $('edit-help').textContent=plain?'Special LaTeX characters are inserted as visible text. Check the PDF for the typeset result.':'Edit the LaTeX fragment, including its formatting commands.';
};
$('edit-latex').onclick=async()=>{
  const context=state.dialog;if(!context?.literalMode)return;$('edit-latex').disabled=true;
  context.switching=true;for(const run of editInputs(context))run.input.disabled=true;
  try{
    const content=await invoke('preview_text_edit',{content:context.selection.content,document:state.sources[state.project.main],edits:literalChanges(context),spacingEdits:spacingChanges(context)});
    if(context!==state.dialog||context.identity!==sessionIdentity(state))throw new StaleCandidate();
    context.literalMode=false;$('edit-text').value=content;$('edit-text').classList.remove('hidden');$('literal-fields').classList.add('hidden');$('spacing-fields').classList.add('hidden');$('edit-latex').classList.add('hidden');
    $('protected-fields').classList.add('hidden');applyTextInputAppearance($('edit-text'),{plain:false});
    positionTextEditor();
    $('plain-label').classList.remove('hidden');$('plain').checked=false;$('plain').disabled=true;$('edit-help').textContent='LaTeX mode: edit commands carefully. Changes are compiled before acceptance.';$('edit-text').focus();
  }catch(error){toast(message(error))}finally{context.switching=false;for(const run of editInputs(context))run.input.disabled=false;$('edit-latex').disabled=false}
};
$('compile').onclick=()=>compile();$('save').onclick=saveProject;$('save-copy').onclick=saveProjectCopy;$('recover-save').onclick=showSaveRecovery;$('undo').onclick=()=>undo();$('redo').onclick=()=>undo(true);$('show-pdf').onclick=showCurrentSourceInPDF;
$('cancel-compile').onclick=cancelCompile;
$('open').onclick=async()=>{try{const path=await open({multiple:false,filters:[{name:'LaTeX document',extensions:['tex']}]});if(typeof path==='string')await openProject(path)}catch(error){toast(message(error))}};
$('export').onclick=async()=>{
  const client=state.client;
  const ready=()=>{
    if(state.client!==client){toast('The project changed. Choose Export again.');return false}
    if(!canExport()){toast('Wait for the current operation before exporting.');return false}
    return true;
  };
  if(!ready())return;
  let prepared=null,ownsJob=false;
  try{
    const path=await save({defaultPath:'document.pdf',filters:[{name:'PDF document',extensions:['pdf']}]});
    if(!path||!ready())return;
    await client.flush();if(!ready())return;
    state.busy=true;state.cancelRequested=false;ownsJob=true;clearTimeout(state.compileTimer);updateControls();
    const identity=sessionIdentity(state),revision=state.revision;
    const candidate=await stageCandidate({revision,identity,getIdentity:()=>sessionIdentity(state),
      compile:()=>client.compile(null,'export'),prepare:prepareResult,policy:null,requireVerified:true,verify:result=>client.verify(result.build_id)});
    prepared=candidate.prepared;
    if(sessionIdentity(state)!==identity)throw new StaleCandidate();
    state.mutating=true;editorReadOnly();updateControls();
    await client.exportBuild(candidate.result.build_id,path);
    toast('PDF exported from a clean build of this source revision.');
  }catch(error){
    if(state.client===client)showFailure(error);
    else toast('The project changed. Choose Export again.');
  }finally{
    try{
      try{prepared?.dispose?.()}catch{}
      try{if(prepared?.pdf)await prepared.pdf.destroy()}catch{}
    }finally{if(ownsJob){state.mutating=false;try{editorReadOnly()}finally{finishJob()}}}
  }
};
function changeBuildProfile(main,engine){
  if(!canChangeBuildProfile()){
    $('main-file').value=state.project?.main??'';
    $('engine').value=state.engine;
    return;
  }
  state.project.main=main;
  state.engine=engine;
  state.client.profile(main,engine).catch(()=>{});
  sourceChanged();
}
$('engine').onchange=()=>changeBuildProfile(state.project?.main,$('engine').value);
$('main-file').onchange=()=>changeBuildProfile($('main-file').value,state.engine);
const autoCompilePreference='texloom.autoCompile';
try{
  const saved=localStorage.getItem(autoCompilePreference);
  if(saved==='on'||saved==='off')$('auto').checked=saved==='on';
}catch{}
$('auto').onchange=()=>{
  const enabled=$('auto').checked;
  try{localStorage.setItem(autoCompilePreference,enabled?'on':'off')}catch{}
  if(!enabled){
    clearTimeout(state.compileTimer);
    if(state.pending==='auto')state.pending=false;
    for(const context of inlineSessions){clearTimeout(context.timer);context.timer=null}
  }else if(hasInlineDrafts()){
    for(const context of inlineSessions){
      if(context.surface.value!==context.entry.text)queueInlineEdit(context);
    }
  }else if(state.compiled!==state.revision)void compile('auto');
  updateControls();
};
$('add-text').onclick=()=>{
  if(!fresh())return;
  state.dialog={kind:'paragraph',identity:sessionIdentity(state)};
  showEditor('Add paragraph at end of document','',true,true);
  $('plain-label').classList.add('hidden');
  $('edit-help').textContent='Enter one paragraph of plain text.';
};
$('object-before').onclick=()=>canvas.reorderNearby(true);
$('object-after').onclick=()=>canvas.reorderNearby(false);
$('object-edit').onclick=()=>editText();
$('object-source').onclick=()=>showSource(state.objectSelection);
$('object-detach').onclick=()=>textOperation(state.objectSelection,{detach:true});
$('object-reset').onclick=()=>{const selection=state.objectSelection;if(selection?.kind==='object')moveText(selection,-selection.dx,-selection.dy)};
$('object-apply').onclick=()=>{const selection=state.objectSelection;if(!selection)return;
  moveText(selection,Number($('object-dx').value)*PT_PER_MM-(selection.dx||0),Number($('object-dy').value)*PT_PER_MM-(selection.dy||0))};
for(const mode of ['select','inline','read']){
  $(mode+'-mode').onclick=async()=>{if(await finishInlineEdit())setMode(mode)};
}
$('zoom-in').onclick=()=>renderPDF(Math.min(2.5,(state.zoom||state.view?.scale||1)+0.1));
$('zoom-out').onclick=()=>renderPDF(Math.max(0.2,(state.zoom||state.view?.scale||1)-0.1));
$('fit').onclick=()=>renderPDF(0);
let resizeTimer;window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(!state.zoom)renderPDF()},180)});
$('log-toggle').onclick=()=>$('log-panel').classList.toggle('hidden');$('close-log').onclick=()=>$('log-panel').classList.add('hidden');
$('banner').onclick=()=>$('log-panel').classList.remove('hidden');
function chooseUnsavedAction(){
  const dialog=$('unsaved-close-dialog');
  dialog.returnValue='';
  return new Promise(resolve=>{
    dialog.showModal();
    dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true});
  });
}
const closeController=new CloseController({getState:()=>state,isDirty:()=>dirty()||hasInlineDrafts(),confirm,invoke,notify:toast,
  chooseUnsavedAction:draftRecoveryEnabled?null:chooseUnsavedAction,saveProject,
  closeWindow:()=>getCurrentWindow().close(),
  lock:()=>{state.saving=true;editorReadOnly();updateControls()},
  unlock:()=>{state.saving=false;editorReadOnly();updateControls()}});
getCurrentWindow().onCloseRequested(event=>{
  if(inlineEditContext){
    if(hasInlineDrafts()){
      if(!$('auto').checked&&!inlineTransaction&&!draftRecoveryEnabled)return closeController.handle(event);
      event.preventDefault();
      if($('auto').checked)void finishInlineEdit();
      toast(inlineTransaction?'Let the current PDF edit finish before closing.':
        'Choose Compile or Save to apply the pending PDF edits before closing.');
      return;
    }
    closeInlineEdit(inlineEditContext);
  }
  return closeController.handle(event);
});
document.addEventListener('keydown',event=>{
  if(homeLauncher.onHome||editor.hasTextFocus()||document.querySelectorAll('dialog[open]').length||event.target.closest('input,textarea,select,[contenteditable]'))return;
  if(event.ctrlKey||event.metaKey){
    if(event.key.toLowerCase()==='s'){event.preventDefault();saveProject()}
    else if(event.key==='Enter'){event.preventDefault();compile()}
    else if(event.key.toLowerCase()==='z'){event.preventDefault();undo(event.shiftKey)}
    else if(event.key.toLowerCase()==='y'){event.preventDefault();undo(true)}
  }
});
$('recovery-choice').onchange=renderRecoveryFiles;
$('layout-controls').onclick=openLayoutControls;
$('controls-close').onclick=()=>{$('controls-dialog').close();layoutContext=null};
$('controls-style-apply').onclick=()=>applyLayoutControl(layoutContext,{control:null,selection:layoutContext?.selection,key:'style',value:$('controls-style').value});
$('recovery-finish').onclick=()=>applySaveRecovery(true);
$('recovery-rollback').onclick=()=>applySaveRecovery(false);
$('recovery-copy').onclick=saveProjectCopy;
$('recovery-discard').onclick=discardSaveRecovery;
$('recovery-close').onclick=()=>{if(!state.saving)$('recovery-dialog').close()};
$('recovery-dialog').addEventListener('cancel',event=>{if(state.saving)event.preventDefault()});
setMode('inline');
async function launchApp() {
  try {
    const path=await invoke('startup_project_path',{});
    if(path)await openProject(path);
  }catch(error){toast(message(error))}
  finally {
    for(const id of ['home-open','home-new','home-example'])$(id).disabled=false;
  }
  if(!state.project)await homeLauncher.show();
}
void launchApp();
