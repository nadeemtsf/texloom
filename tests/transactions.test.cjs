const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path = require('node:path');
const inlineGroup=(primary,file='main.tex',paragraphs=[])=>({file,primary,paragraphs});

// Reuse only the script text and bytecode. Each case gets its own shell,
// canvas controller, DOM events, project activation and native double.
const appSource = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
const canvasSource = fs.readFileSync(path.join(__dirname, '../web/core/canvas-controller.js'), 'utf8');
const imports = /^import .*;\r?$/gm;
const canvasScript = new vm.Script(
  canvasSource.replace(imports, '').replace('export class CanvasController', 'class CanvasController'),
  {filename: 'web/core/canvas-controller.js'},
);
const appScript = new vm.Script(
  appSource.replace(imports, '').replace(/\nvoid launchApp\(\);\s*$/, '\n'),
  {filename: 'web/app.js'},
);
const rangeNames = appSource.match(/^import \{([^}]+)\} from '\.\/core\/inline-range\.js';$/m)[1].split(',');

async function setup({tracing=false,presentation=false,includedSources={}}={}){
 const transactions=await import('../web/core/transactions.js');
 const {bindPDFScrolling}=await import('../web/core/pdf-scroll.js');
 const {PDFEditMenu}=await import('../web/core/pdf-edit-menu.js');
 const selectionProof=await import('../web/core/selection-proof.js');
 const inlineText=await import('../web/core/inline-text.js');
 const inlineRange=await import('../web/core/inline-range.js');
 const inlineFragments=await import('../web/core/inline-fragments.js');
 const {intersects, normalizedRectangle} = await import('../web/core/geometry.js');
 const rangeBindings=Object.fromEntries(rangeNames.map(name=>[name.trim(),inlineRange[name.trim()]]));
 const {inlineSelectionMark}=await import('../web/core/inline-surface.js');
 const bidiGeometry=await import('../web/core/bidi-geometry.js');
 const {DocumentClient,editorText,sameSources,VisualCommitRefused}=await import('../web/core/document-client.js');
 const {TypingRecoveryController}=await import('../web/core/typing-recovery.js');
 const {captureCloseEdits,CloseController}=await import('../web/core/close-controller.js');
 const {createWorkspaceInvoke}=await import('../web/core/workspace-protocol.js');
 const {createCompileInvoke}=await import('../web/core/compile-progress.js');
 const {startPDFWorker}=await import('../web/core/pdf-document.js');
 const {PreliminaryPreview}=await import('../web/core/preliminary-preview.js');
 const {PreliminaryPDFSurface,renderPreliminaryPDF}=await import('../web/core/preliminary-pdf.js');
 const {acceptUnverifiedPreview}=await import('../web/core/build-protocol.js');
 const {ProjectControls,renderProjectRecents}=await import('../web/core/project-controls.js');
 const {PictureEditor}=await import('../web/core/picture-editor.js');
 const {HomeLauncher}=await import('../web/core/home-launcher.js');
 const {canParkProject,ProjectSessions,workspaceShortcut}=await import('../web/core/project-sessions.js');
 const {PDFSearch}=await import('../web/core/pdf-search.js');
 const {PDFPageActions}=await import('../web/core/pdf-page-actions.js');
 const {reflowReadingAnchor}=await import('../web/core/reading-anchor.js');
 const {SetupHelp}=await import('../web/core/setup-help.js');
 const {installPerformanceDiagnostics,performanceOutcome}=await import('../web/core/performance-diagnostics.js');
 const {SourceHighlight,selectionSourceRange}=await import('../web/core/source-highlight.js');
 const {applyTextInputAppearance,renderProtectedCommands}=await import('../web/core/text-input-appearance.js');
 const {positionDialogNear,clearDialogPosition}=await import('../web/core/dialog-anchor.js');
 const elements=new Map();
 function element(id){if(!elements.has(id))elements.set(id,{id,get ownerDocument(){return context.document},value:'',checked:false,disabled:false,open:false,textContent:'',style:{},dataset:{},children:[],childNodes:[],classList:{add(){},remove(){},toggle(){},contains(){return false}},attributes:new Map(),setAttribute(name,value){this.attributes.set(name,String(value))},getAttribute(name){return this.attributes.get(name)??null},removeAttribute(name){this.attributes.delete(name)},replaceChildren(...children){this.children=children},append(...children){this.children.push(...children)},before(){},after(){},remove(){},matches(){return false},closest(){return null},scrollIntoView(){},listeners:new Map(),addEventListener(name,fn){this.listeners.set(name,fn)},removeEventListener(name,fn){if(this.listeners.get(name)===fn)this.listeners.delete(name)},contains(){return false},focus(){context.document.activeElement=this},showModal(){this.open=true},close(){this.open=false}});return elements.get(id)}
 const model={setValue(){},setEOL(){},getValue:()=>'',getVersionId:()=>1,getOffsetAt:p=>p.column-1};
 const composition={};
 const editor={getModel:()=>model,onDidChangeModelContent(fn){control.onEdit=fn},onDidChangeCursorPosition(){},onDidChangeCursorSelection(fn){control.onSelection=fn;return {dispose(){}}},getSelections(){const selection=this.getSelection?.();return selection?[selection]:[]},addCommand(){},
  createContextKey(name,value){const key={value,set(next){this.value=next}};(control.contextKeys??=new Map()).set(name,key);return key},
  addAction(action){(control.actions??=[]).push(action)},hasTextFocus:()=>false,updateOptions(){},onDidCompositionStart(fn){composition.compositionstart=fn},onDidCompositionEnd(fn){composition.compositionend=fn}};
 const control={frames:new Map(),frameId:0,compile:async()=>({ok:true,log:'',seconds:0,engine:'pdflatex',build_id:'new-pdf',objects:[]}),prepare:async result=>({result,pdf:{destroy:async()=>{}},pageCount:1,objects:new Map(),unclosed:new Set(),pageSizes:new Map()})};
 const {NativeDocumentDouble}=require('./native-document-double.cjs');const native=new NativeDocumentDouble(control);
 Object.assign(native.sources,includedSources);
 const context=vm.createContext({
  createCompileInvoke,startPDFWorker,PreliminaryPreview,PreliminaryPDFSurface,renderPreliminaryPDF,acceptUnverifiedPreview,
  reflowReadingAnchor,capturePDFScrollAnchor:()=>null,Channel:class{constructor(callback){this.onmessage=callback}},
  InlineSurface:class { constructor(element){this.element=element}get value(){return this.element.value}
   initialize(entry){this.entry=entry;this.element.value=entry.text}
   rowAt(offset){return this.entry?.rows.find(row=>row.start<=offset&&offset<=row.end)}
   affinityAt(){return null}
   position(){}adoptPage(){}drawSelection(){}clearSelection(){}refresh(){}dispose(){}offsetAt(row,x){return row.offsets[inlineText.caretOffset(row.stops,x)]}select(i){this.element.range=[i,i]}insert(s){const el=this.element,pos=el.range[0];el.value=el.value.slice(0,pos)+s+el.value.slice(el.range[1]);this.select(pos+s.length);el.oninput({})}},
  ...transactions,...selectionProof,...inlineText,...inlineFragments,...rangeBindings,...bidiGeometry,inlineSelectionMark,bindPDFScrolling,PDFEditMenu,SourceHighlight,selectionSourceRange,applyTextInputAppearance,renderProtectedCommands,positionDialogNear,clearDialogPosition,validateSelectionProbe:(...args)=>control.prove?control.prove(...args):selectionProof.validateSelectionProbe(...args),DocumentClient,editorText,sameSources,VisualCommitRefused,TypingRecoveryController,CloseController,createWorkspaceInvoke,ProjectControls,renderProjectRecents,HomeLauncher,canParkProject,ProjectSessions,PDFSearch,PDFPageActions,SetupHelp,installPerformanceDiagnostics,performanceOutcome,initialSnapshot:native.snapshot(),inside:()=>true,PDFPageView:class{},EventBus:class{},SimpleLinkService:class{},self:{},EditorWorker:class{},pdfWorkerURL:'test-worker',
  captureCloseEdits,workspaceShortcut,intersects,normalizedRectangle,
  PictureEditor,
  monaco:{languages:{register(){},setMonarchTokensProvider(){},setLanguageConfiguration(){}},editor:{defineTheme(){},createModel:()=>model,create:()=>editor,EndOfLineSequence:{LF:0}},KeyMod:{CtrlCmd:1,Shift:2},KeyCode:{KeyS:1,Enter:2,KeyZ:3,KeyY:4}},
  pdfjs:{GlobalWorkerOptions:{}},navigator:{clipboard:{}},structuredClone,AbortController,crypto:require('node:crypto').webcrypto,
  document:{get activeElement(){return this.focused},set activeElement(node){if(node){node.matches??=()=>false;node.closest??=()=>null}this.focused=node},getElementById:element,createElement:()=>element('generated-'+Math.random()),getSelection:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},removeEventListener(){}},window:{addEventListener(){},removeEventListener(){}},
  draftRecoveryEnabled:false,getCurrentWindow:()=>({onCloseRequested(fn){control.onClose=fn}}),open:async()=>null,save:async()=>control.save?.()??null,confirm:async()=>false,
  installPerformanceDiagnostics:()=>installPerformanceDiagnostics({enabled:tracing,document:{visibilityState:'visible'},
    ...(presentation?{requestFrame:fn=>{control.frames.set(++control.frameId,fn);return control.frameId},cancelFrame:id=>control.frames.delete(id)}:{})}),
  nativeInvoke:(name,args)=>native.invoke(name,args),
  setTimeout:(fn,ms)=>{const t=setTimeout(fn,ms);t.unref();return t},clearTimeout,console,
  preparePDFView:async(_pdfjs,result)=>control.prepare(result)
 });
 context.document.body=element("body");
 canvasScript.runInContext(context);
 appScript.runInContext(context);
 const run=s=>vm.runInContext(s,context);
 context.performance=performance;context.document.defaultView=context.window;
 run('self.realPublishPrepared=publishPrepared');
 run("state.project={id:'test',main:'main.tex'};homeLauncher.onHome=false;state.compileApproved=true;state.sources=structuredClone(initialSnapshot.sources);state.saved=structuredClone(state.sources);state.file='main.tex';state.revision=0;state.compiled=0;state.result={build_id:'last-good'};state.view={pageCount:1,pages:[],scale:1,prepareSelectionProof:async()=>{}};syncEditor=()=>{};publishPrepared=(prepared,result)=>{state.pdf=prepared.pdf;state.result=result;state.compiled=state.revision};");
 run("state.client=new DocumentClient(invoke,'test',initialSnapshot,{changed:acceptDocument,failed:syncFailed});projectSessions.remember(state.project,state.client);");
 run(`
   state.view.objects = new Map();
   state.view.result = state.result;
   homeLauncher.showEditor();
   canvas.bind(state.view);
   globalThis.selectTarget = selection => {
     state.mode = 'select';
     canvas.selection = selection;
     return selection;
   };
 `);
 run("globalThis.commitCurrentBuild = (sources, options) => commitSources(sources, { baselineBuildId: state.result?.build_id, operation: { kind: 'append_paragraph', content: sources[state.file] }, ...options });");
 return {run,control,native,model,composition,elements};
}

function focusEditablePassage(test, context) {
 test.run(`context=>{
  const {entry,surface}=context;
  entry.file='main.tex';
  entry.start=0;
  entry.text??=surface.value;
  entry.content??=entry.text;
  entry.end??=entry.content.length;
  entry.rows??=[{line:{page:1},start:0,end:entry.text.length}];
  entry.expected_source=state.sources[entry.file];
  surface.element=$('inline-text');
  state.view.inlineIndex={entries:[entry],bySource:new Map([[entry.file,new Map([[entry.start,entry]])]])};
  inlineSessions.add(context);
  inlineEditContext=context;
  document.activeElement=surface.element;
 }`)(context);
}

for (const command of ["image", "layout", "append", "text"]) {
  test(
    `a newer PDF build at the same source revision supersedes a pending ${command} plan`,
    { timeout: 5000 },
    async () => {
      const t = await setup();
      const native = t.native.invoke.bind(t.native);
      const planning = Promise.withResolvers();
      const release = Promise.withResolvers();
      const prepares = [];
      t.native.invoke = async (name, args) => {
        if (name === "document_prepare") prepares.push(args);
        if (name !== "plan_adapter" && name !== "plan_text_object")
          return native(name, args);
        const { request } = args;
        planning.resolve();
        await release.promise;
        return {
          file: request.file,
          sources: { ...request.sources, [request.file]: "Candidate source" },
          ...(name === "plan_text_object"
            ? { object_id: request.id, operation: request.action }
            : {}),
        };
      };
      const entry = {
        image:
          "projectControls.insertImage({ file: 'main.tex', source: state.sources['main.tex'], selection: [0, 0] }, 'images/test.png')",
        layout: `(() => {
        layoutContext = { client: state.client, generation: homeLauncher.generation, origin: $('layout-controls'),
          identity: sessionIdentity(state), sources: state.sources, main: state.project.main,
          file: 'main.tex', source: state.sources['main.tex'], applying: false };
        $('controls-dialog').showModal();
        return applyLayoutControl(layoutContext, { control: 'gap', key: 'value', value: '4', selection: null });
      })()`,
        append:
          "appendParagraph({ identity: sessionIdentity(state), view: state.view }, 'New paragraph.')",
        text: `textOperation(selectTarget({
        kind: 'source', file: 'main.tex', expected_source: state.sources['main.tex'],
        start: 0, end: state.sources['main.tex'].length, content: state.sources['main.tex'],
      }), { content: 'Replacement' })`,
      }[command];
      const revision = t.run("state.revision");
      const editing = t.run(entry);
      await planning.promise;
      t.run("state.result = { ...state.result, build_id: 'newer-pdf' }");
      release.resolve();
      await editing;
      assert.equal(t.run("state.revision"), revision);
      assert.equal(t.run("state.result.build_id"), "newer-pdf");
      assert.equal(prepares.length, 0);
      assert.equal(t.native.pending.size, 0);
      assert.equal(t.native.history.length, 0);
      assert.equal(t.native.sources["main.tex"], "Original source");
    },
  );
}

test('a canceled background tab close restores the starting project and Home',async()=>{
 const t=await setup(), switched=[];
 t.run("homeLauncher.onHome=true; homeLauncher.show=async()=>{homeLauncher.onHome=true};");
 t.run(`{
   const background={project:{id:'background'},client:{projectId:'background'}};
   projectSessions.items.set('background',background);
   closeSelectedProjectTab=async(id,duringClose,decision,returnTo)=>{
     if(returnTo!=='test')throw Error('the starting project was not passed');
     projectSessions.active=background;
     homeLauncher.onHome=false;
     return false;
   };
 }`);
 t.run('seen=>{switchProjectTab=async id=>{seen.push(id);projectSessions.active=projectSessions.items.get(id);return true}}')(switched);
 assert.equal(await t.run("closeProjectTab('background')"),false);
 assert.deepEqual(switched,['test']);
 assert.equal(t.run('homeLauncher.onHome'),true);
 assert.equal(t.run('projectSessions.items.has("background")'),true);
});

test('a successful background close restores the previous tab instead of the newest tab',async()=>{
 const t=await setup(), restored=[];
 t.run(`{
   const previous={project:{id:'previous'}},last={project:{id:'newest'}};
   projectSessions.items.set('previous',previous);
   projectSessions.items.set('newest',last);
   state.view=null;state.pdf=null;
   parkCurrentProject=()=>{projectSessions.active=null;projectSessions.items.get('test').snapshot={}};
   sendSelection=()=>{};
   resumeProjectCompile=()=>{};
 }`);
 t.run('seen=>{restoreProjectTab=id=>seen.push(id)}')(restored);
 assert.equal(await t.run("closeSelectedProjectTab('test',false,captureCurrentEdits(),'previous')"),true);
 assert.deepEqual(restored,['previous']);
 assert.equal(t.run('projectSessions.items.has("test")'),false);
 assert.deepEqual(t.control.closedRequests.map(request=>request.projectId),['test']);
});

test('a second tab close cannot open a competing close prompt',async()=>{
 const t=await setup(),closed=[];
 t.run(`seen=>{
   projectSessions.items.set('other',{project:{id:'other'}});
   stopTabPreview=()=>new Promise(resolve=>{self.finishStop=resolve});
   closeSelectedProjectTab=async id=>{seen.push(id);return true};
 }`)(closed);
 const first=t.run("closeProjectTab('test')");
 assert.equal(await t.run("closeProjectTab('other')"),false);
 let closePrevented=false;
 t.control.onClose({preventDefault(){closePrevented=true}});
 assert.equal(closePrevented,true);
 t.run('self.finishStop()');
 assert.equal(await first,true);
 assert.deepEqual(closed,['test']);
 assert.equal(t.run('closingProjectTab'),false);
});


test('Save cannot follow a different project after PDF draft verification',async()=>{
 const t=await setup();
 const release=Promise.withResolvers();
 const saveCalls=[];
 t.run(`(finish, calls) => {
   state.saving=false;
   inlineEditContext={};
   finishInlineEdit=async()=>{
     const verified=await finish;
     inlineEditContext=null;
     return verified;
   };
   self.saveCalls=calls;
 }`)(release.promise,saveCalls);
 const saving=t.run('saveProject()');
 t.run(`{
   state.client={flush:async()=>{},save:async()=>{
     self.saveCalls.push('replacement');
     return initialSnapshot;
   }};
   state.project={id:'replacement',main:'main.tex'};
 }`);
 release.resolve(true);
 await saving;
 assert.deepEqual(saveCalls,[]);
 assert.equal(t.run('state.saving'),false);
});

test('Save revisits a focused passage edited during sibling verification', async () => {
  const t = await setup();
  const events = [];
  t.run(`events => {
    const focused = { entry: { text: 'Original' }, surface: { value: 'First draft' } };
    inlineSessions.add(focused);
    inlineEditContext = focused;
    let pass = 0;
    finishInlineEdit = async ({ verify, keepFocus }) => {
      events.push({ verify, keepFocus, draft: focused.surface.value });
      focused.entry.text = focused.surface.value;
      state.sources['main.tex'] = focused.entry.text;
      if (pass++ === 0) {
        focused.surface.value = 'Newer draft';
      }
      return true;
    };
    state.client.flush = async () => events.push('flush');
    state.client.save = async () => {
      events.push('save');
      return { sources: { ...state.sources }, main: 'main.tex', engine: state.engine };
    };
  }`)(events);

  await t.run('saveProject()');
  assert.deepEqual(structuredClone(events), [
    { verify: true, keepFocus: true, draft: 'First draft' },
    { verify: true, keepFocus: true, draft: 'Newer draft' },
    'flush',
    'save',
  ]);
  assert.equal(t.run('state.saved["main.tex"]'), 'Newer draft');
  assert.equal(t.run('inlineEditContext.saving'), false);
});

for (const outcome of ['accepted', 'refused', 'superseded']) test(
  'Save waits for a committing PDF edit when the transaction is ' + outcome,
  async () => {
    const t = await setup();
    const transaction = Promise.withResolvers();
    const events = [];
    t.run(`(pending, events) => {
      const original = state.sources['main.tex'];
      state.busy = true;
      state.mutating = true;
      inlineEditContext = { entry: { text: 'Original' }, surface: { value: 'Edited' } };
      inlineSessions.add(inlineEditContext);
      inlineTransaction = pending.then(accepted => {
        inlineSessions.clear();
        inlineEditContext = null;
        inlineTransaction = null;
        state.busy = false;
        state.mutating = false;
        if (accepted) state.sources['main.tex'] = original + '\\n% Committed PDF edit';
        return accepted;
      });
      state.client.flush = async () => events.push('flush');
      state.client.save = async () => {
        events.push('save');
        return { sources: { ...state.sources }, main: 'main.tex', engine: 'auto' };
      };
    }`)(transaction.promise, events);

    const saving = t.run('saveProject()');
    const repeated = t.run('saveProject()');
    await Promise.resolve();
    assert.deepEqual(events, []);
    if (outcome === 'superseded') t.run('state.buildEpoch++');
    transaction.resolve(outcome !== 'refused');
    await Promise.all([saving, repeated]);

    if (outcome === 'accepted') {
      assert.deepEqual(events, ['flush', 'save']);
      assert.match(t.run('state.saved["main.tex"]'), /% Committed PDF edit$/u);
    } else {
      assert.deepEqual(events, []);
      assert.doesNotMatch(t.run('state.saved["main.tex"]'), /% Committed PDF edit$/u);
    }
  });

for (const transition of ['active tab', 'Home and back']) {
  test('Save queued behind an edit follows the original workspace after ' + transition, async () => {
    const t = await setup();
    const release = Promise.withResolvers();
    const writes = [];
    t.run(`(release, writes) => {
      state.mutating = state.busy = true;
      homeLauncher.readRecents = async () => [];
      inlineTransaction = release.then(() => {
        inlineTransaction = null;
        state.busy = state.mutating = false;
        state.sources['main.tex'] = 'Accepted edit';
        updateControls();
        return true;
      });
      state.client.save = async () => {
        writes.push(state.sources['main.tex']);
        return {sources: {...state.sources}, main: state.project.main, engine: state.engine};
      };
      updateControls();
    }`)(release.promise, writes);
    const button = t.elements.get('save');
    assert.equal(button.disabled, false);
    const pending = button.onclick();
    assert.equal(t.elements.get('status').textContent, 'Save queued for PDF edits');
    await t.run("commands.run('save')");
    if (transition === 'Home and back') await t.run('homeLauncher.show()');
    await t.run("switchProjectTab('test')");
    assert.deepEqual(writes, []);
    release.resolve();
    const acknowledged = await pending;
    const sameWorkspace = transition === 'active tab';
    assert.equal(acknowledged === true, sameWorkspace);
    assert.deepEqual(writes, sameWorkspace ? ['Accepted edit'] : []);
    assert.equal(t.run('dirty()'), !sameWorkspace);
    assert.equal(t.run('waitingSave'), null);
    assert.equal(t.run('!!state.saving'), false);
  });
}

test('Save a copy refuses when the source revision changes in the folder picker',async()=>{
 const t=await setup();
 const picker=Promise.withResolvers(),release=Promise.withResolvers(),copies=[];
 t.run('(opened, result)=>{open=()=>{opened();return result}}')(picker.resolve,release.promise);
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=async(name,args)=>{
   if(name==='copy_document'){copies.push(args);return 'test-copy'}
   return invoke(name,args);
 };
 const copying=t.run('saveProjectCopy()');
 await picker.promise;
 t.run("state.client.snapshot={...state.client.snapshot,revision:1};state.revision=1");
 release.resolve('test-folder');
 await copying;
 assert.deepEqual(copies,[]);
 assert.equal(t.run('state.saving'),false);
 assert.match(t.elements.get('toast').textContent,/source changed/i);
});

test('PDF wheel scrolling and Ctrl zoom never compile or mutate native document history',async()=>{
 const t=await setup();let compiles=0;t.control.compile=async()=>{compiles++;throw Error('unexpected compile')};
 t.run('state.pdf={};state.view={scale:1,pages:[],zoomTo(scale){this.scale=scale},finishZoom:async()=>true};state.busy=false');
 const before=JSON.stringify(t.native.snapshot()),viewport=t.elements.get('preview-scroll');
 Object.assign(viewport,{clientWidth:400,clientHeight:600,scrollWidth:1000,scrollHeight:3000,scrollLeft:0,scrollTop:0});
 const wheel=values=>{const event={deltaY:40,deltaX:0,deltaMode:0,cancelable:true,preventDefault(){this.prevented=true},...values};viewport.listeners.get('wheel')(event);return event};
 assert.equal(wheel({}).prevented,true);assert.equal(viewport.scrollTop,40);
 assert.equal(wheel({ctrlKey:true,deltaY:-50}).prevented,true);assert.ok(t.run('state.zoom')>1);
 t.run('pdfNavigation.cancelZoom()');
 assert.equal(viewport.scrollTop,40);assert.equal(compiles,0);
 assert.equal(JSON.stringify(t.native.snapshot()),before);assert.equal(t.native.history.length,0);
});

test('the timer next to Auto compile follows the displayed build for this project',async()=>{
 const t=await setup();
 t.run("$('auto').checked=false;updateControls();");
 const timer=t.elements.get('last-compile-time');
 assert.equal(timer.textContent,'');
 t.control.compile=async()=>({ok:true,log:'',seconds:1.28,engine:'pdflatex',build_id:'timed-pdf',objects:[]});
 await t.run("compile('manual')");
 assert.equal(timer.textContent,'Last compile 1.28 s');
 t.control.compile=async()=>{throw Error('Candidate compilation failed')};
 await t.run("compile('manual')");
 assert.equal(timer.textContent,'Last compile 1.28 s');
 t.run('state.result=null;updateControls();');
 assert.equal(timer.textContent,'');
});

for(const failure of ['prepare','compile'])test(`paragraph insertion keeps the accepted source and PDF after ${failure} rejection`,async()=>{
 const t=await setup();
 t.control.plan=async request=>{
  assert.equal(request.action,'append_paragraph');
  assert.equal(request.plain,true);
  assert.equal(request.content,'New text');
  return {sources:{...request.sources,'main.tex':'New source'},file:'main.tex',object_id:request.id,operation:request.action};
 };
 const submitted=[];
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=(name,args)=>{
  if(name==='document_prepare')submitted.push(structuredClone(args.operation));
  return invoke(name,args);
 };
 if(failure==='prepare')t.control.prepareFailure='Native preparation refused';
 else t.control.compile=async()=>({ok:false,log:'Compilation failed'});
 await t.run("appendParagraph({identity:sessionIdentity(state),view:state.view},'New text')");
 assert.deepEqual(submitted,[{kind:'append_paragraph',content:'New text'}]);
 assert.equal(t.run("state.sources['main.tex']"),'Original source');assert.equal(t.run('state.result.build_id'),'last-good');
 assert.equal(t.native.history.length,0);assert.equal(t.native.pending.size,0);
});

test('editing ordinary PDF text commits only the source file and keeps shared undo and redo',async()=>{
 const t=await setup();
 let plans=0;
 const submitted=[];
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=(name,args)=>{
  if(name==='document_prepare')submitted.push(structuredClone(args.operation));
  return invoke(name,args);
 };
 t.control.plan=async request=>{
  plans++;
  assert.equal(request.action,'replace_source');
  assert.equal(request.content,'Edited & saved');
  assert.equal(request.expected,'Original source');
  return {sources:{...request.sources,'main.tex':'Edited & saved'},file:'main.tex'};
 };
 const selection="{kind:'source',file:'main.tex',start:0,end:15,content:'Original source',expected_source:'Original source'}";
 const accepted = await t.run("textOperation(selectTarget("+selection+"),{content:'Edited & saved',plain:true})");
 assert.equal(accepted, true, t.elements.get('toast')?.textContent);
 assert.equal(t.run('state.compiled'), t.run('state.revision'));
 assert.deepEqual(submitted,[{kind:'edit_text',file:'main.tex',expected:'Original source',
  target:{kind:'source',selection:[0,15]},change:{kind:'replacement',content:'Edited & saved',plain:true}}]);
 assert.equal(plans,1);assert.equal(t.native.history.length,1);
 assert.deepEqual(t.native.sources,{'main.tex':'Edited & saved','custom.sty':'Style source'});
 await t.run("commands.run('undo')");assert.equal(t.native.sources['main.tex'],'Original source');
 await t.run("commands.run('redo')");assert.equal(t.native.sources['main.tex'],'Edited & saved');
});

test('a native commit followed by publication failure remains a commit and preserves an adopted PDF',async()=>{
 const t=await setup({tracing:true});let destroyed=0;
 t.control.prepare=async result=>({result,pdf:{destroy:async()=>{destroyed++}},pageCount:1,objects:new Map(),unclosed:new Set()});
 t.run("publishPrepared=prepared=>{state.pdf=prepared.pdf;throw Error('Synthetic presentation failure')}");
 await assert.rejects(t.run("commitCurrentBuild({...state.sources,'main.tex':'Changed source'})"),{name:'CommittedPresentationFailure'});
 assert.equal(t.native.history.length,1);assert.equal(t.native.sources['main.tex'],'Changed source');
 assert.equal(t.run("state.sources['main.tex']"),'Changed source');assert.equal(t.run('state.compiled'),-1);
 assert.equal(t.run('state.busy||state.mutating'),false);assert.equal(destroyed,0);
});

for(const duringBinding of [false,true])test(duringBinding
 ?'a failed canvas bind restores the previous reading view after native commit'
 :'a failed replacement mount preserves the previous reading view after native commit',async()=>{
 const t=await setup();
 let candidateDestroyed=0;
 t.control.prepare=async result=>({result,pdf:{destroy:async()=>{candidateDestroyed++}},
   pageCount:1,objects:new Map(),unclosed:new Set()});
 t.run(`duringBinding=>{
   publishPrepared=self.realPublishPrepared;
   self.previousView=state.view;
   self.previousPdf=state.pdf={destroy(){self.previousPdfDestroyed=true}};
   state.view.dispose=()=>{self.previousViewDisposed=true};
   globalThis.publishPDFView=()=>{
     if(!duringBinding)throw Error('Synthetic viewport mount failure');
     self.candidateMounted=true;
   };
   globalThis.returnPDFView=view=>{self.restoredView=view};
   canvas.bind=view=>{
     if(view!==self.previousView)throw Error('Synthetic canvas binding failure');
     self.restoredBinding=view;
   };
 }`)(duringBinding);
 await assert.rejects(t.run("commitCurrentBuild({...state.sources,'main.tex':'Changed source'})"),{name:'CommittedPresentationFailure'});
 assert.equal(t.run('state.view===self.previousView&&state.pdf===self.previousPdf'),true);
 assert.equal(t.run('self.restoredView===self.previousView'),true);
 assert.equal(t.run('self.candidateMounted===true'),duringBinding);
 assert.equal(t.run('self.restoredBinding===self.previousView'),duringBinding);
 assert.equal(t.run('self.previousViewDisposed||self.previousPdfDestroyed'),undefined);
 assert.equal(t.run('state.result.build_id'),'last-good');
 assert.equal(t.run('fresh()'),false);
 assert.equal(candidateDestroyed,1);
 assert.equal(t.native.history.length,1);
 assert.equal(t.native.sources['main.tex'],'Changed source');
});

for(const duringBinding of [false,true])test(duringBinding
 ?'a failed first canvas bind resets the uncompiled preview'
 :'a failed first mount resets the uncompiled preview',async()=>{
 const t=await setup();
 let disposed=0,destroyed=0;
 t.control.prepare=async result=>({result,pageCount:1,pages:[],scale:1,dispose(){disposed++},
   pdf:{destroy:async()=>{destroyed++}}});
 t.run(`duringBinding=>{
   state.view=state.pdf=state.result=null;
   state.compiled=-1;
   publishPrepared=self.realPublishPrepared;
   $('pages').replaceChildren=(...nodes)=>{self.pageNodes=nodes.length};
   $('empty').classList.add=()=>{self.placeholderHidden=true};
   $('empty').classList.remove=()=>{self.placeholderHidden=false};
   globalThis.publishPDFView=(view,{pages,count,empty})=>{
     pages.replaceChildren('candidate page');count.textContent='1 page';
     empty.classList.add('hidden');
     if(!duringBinding)throw Error('Synthetic first mount failure');
   };
   canvas.bind=view=>{
     if(view)throw Error('Synthetic first canvas bind failure');
     self.canvasReset=true;
   };
 }`)(duringBinding);
 await t.run('compile()');
 assert.equal(t.run('state.view'),null);
 assert.equal(t.run('state.pdf'),null);
 assert.equal(t.run('state.compiled'),-1);
 assert.equal(t.run('self.pageNodes'),0);
 assert.equal(t.run('self.placeholderHidden'),false);
 assert.equal(t.run('self.canvasReset===true'),duringBinding);
 assert.equal(t.elements.get('page-count').textContent,'Not compiled');
 assert.equal(disposed,1);
 assert.equal(destroyed,1);
 assert.equal(t.native.history.length,0);
});

test('a post-mount UI failure retires the old PDF and retains the pinned new reading view',async()=>{
 const t=await setup();
 let candidateDestroyed=0;
 const pdf={destroy:async()=>{candidateDestroyed++}};
 t.control.prepare=async result=>({result,pdf,pageCount:1,objects:new Map(),unclosed:new Set()});
 t.run(`{
   publishPrepared=self.realPublishPrepared;
   self.oldPdfDestroyCount=0;
   self.oldViewDisposeCount=0;
   state.pdf={destroy(){self.oldPdfDestroyCount++}};
   state.view.dispose=()=>{self.oldViewDisposeCount++};
   globalThis.publishPDFView=view=>{self.mountedView=view};
   canvas.bind=()=>{};
   state.client.pin=async build=>{self.pinnedBuild=build};
   pdfSearch.reset=()=>{throw Error('Synthetic search UI update failure')};
 }`);
 await assert.rejects(t.run("commitCurrentBuild({...state.sources,'main.tex':'Changed source'})"),{name:'CommittedPresentationFailure'});
 assert.equal(t.run('state.view===self.mountedView'),true);
 assert.equal(t.run('state.pdf'),pdf);
 assert.equal(t.run('self.pinnedBuild===state.result.build_id'),true);
 assert.equal(t.run('self.oldPdfDestroyCount'),1);
 assert.equal(t.run('self.oldViewDisposeCount'),1);
 assert.equal(t.run('fresh()'),false);
 assert.equal(candidateDestroyed,0);
 assert.equal(t.native.history.length,1);
});

test('an exact native receipt recovers a lost visual commit acknowledgement without replaying the edit',async()=>{
 const t=await setup(),original=t.native.invoke.bind(t.native),operations=[];
 t.native.invoke=async(name,args)=>{
  if(name==='document_commit_status'){
   operations.push({name,...args});
   return {status:'committed',token:args.token,build_id:args.buildId,from_revision:0,revision:1,snapshot:t.native.snapshot()};
  }
  const result=await original(name,args);
  if(name==='document_commit'){operations.push({name,...args});throw Error('Synthetic acknowledgement loss')}
  return result;
 };
 assert.equal(await t.run("commitCurrentBuild({...state.sources,'main.tex':'Changed source'},{historySelection:{file:'main.tex',anchor:8,head:0}})"),true);
 assert.deepEqual(operations.map(op=>op.name),['document_commit','document_commit_status']);
 const [commit,lookup]=operations;
 assert.deepEqual(structuredClone(commit.historySelection.before),{file:'main.tex',anchor:8,head:0,secondary:[]});
 assert.deepEqual(lookup,{name:'document_commit_status',projectId:commit.projectId,token:commit.token,buildId:commit.buildId});
 assert.equal(t.native.history.length,1);
 assert.equal(t.run("state.sources['main.tex']"),'Changed source');
 assert.equal(t.run('state.client.error'),null);
 await t.run("commands.run('undo')");
 assert.equal(t.native.sources['main.tex'],'Original source');
 assert.deepEqual(t.native.snapshot().selection,{file:'main.tex',anchor:8,head:0,secondary:[]});
});

for(const status of ['unknown','wrong-build','newer-source'])test(`a lost visual commit acknowledgement stops writes when lookup returns ${status}`,async()=>{
 const t=await setup(),original=t.native.invoke.bind(t.native);let commits=0,lookups=0;
 t.native.invoke=async(name,args)=>{
  if(name==='document_commit_status'){
   lookups++;
   if(status==='unknown')return {status:'unknown'};
   const snapshot=t.native.snapshot();
   if(status==='newer-source')snapshot.revision++;
   return {status:'committed',token:args.token,build_id:status==='wrong-build'?'other':args.buildId,from_revision:0,revision:1,snapshot};
  }
  const result=await original(name,args);
  if(name==='document_commit'){commits++;throw Error('Synthetic acknowledgement loss')}
  return result;
 };
 await assert.rejects(t.run("commitCurrentBuild({...state.sources,'main.tex':'Changed source'})"),{name:'CommitStatusUnknown'});
 assert.equal(commits,1);assert.equal(lookups,1);assert.equal(t.native.history.length,1);assert.equal(t.native.sources['main.tex'],'Changed source');
 assert.equal(t.run("state.sources['main.tex']"),'Original source');
 assert.equal(t.run('state.client.error.name'),'CommitStatusUnknown');assert.equal(t.run('state.busy||state.mutating'),false);
 await assert.rejects(t.run("state.client.edit('main.tex',[{offset:0,length:0,text:'Must not apply'}])"));
 assert.equal(t.native.sources['main.tex'],'Changed source');
});

test('an ordinary compile waiting for an old client never compiles a newly opened unapproved project',async()=>{
 const t=await setup();let calls=0;
 t.control.compile=async()=>{calls++;throw Error('Obsolete request reached compilation')};
 t.run('state.client.flush=()=>new Promise(resolve=>{self.releaseCompileFlush=resolve})');
 const pending=t.run('compile()');
 t.run("state.client={error:null,compile(){throw Error('New unapproved client was compiled')}};state.compileApproved=false;self.releaseCompileFlush()");
 await pending;assert.equal(calls,0);assert.equal(t.run('state.busy'),false);
});

test('a manual preview that returns during source composition resumes after the composition settles',async()=>{
 const t=await setup();
 t.run("$('auto').checked=false");
 let start,release,calls=0;
 const building=new Promise(resolve=>{start=resolve});
 t.control.compile=async()=>{
  calls++;
  if(calls===1){
   await new Promise(resolve=>{release=resolve;start()});
   return {ok:true,build_id:'during-source-composition'};
  }
  return {ok:true,build_id:'after-source-composition'};
 };
 const compiling=t.run("compile('manual')");
 await building;
 t.composition.compositionstart();
 release();
 await compiling;
 assert.equal(t.run('state.result.build_id'),'last-good');
 assert.equal(t.run('state.composing'),true);
 assert.equal(t.run('fresh()'),false);
 assert.equal(t.run('state.pending'),'manual');
 assert.equal(calls,1);
 t.composition.compositionend();
 for(let i=0;i<25&&t.run('state.result.build_id')!=='after-source-composition';i++)
  await new Promise(resolve=>setTimeout(resolve,4));
 assert.equal(t.run('state.result.build_id'),'after-source-composition');
 assert.equal(t.run('state.busy||state.composing||!!state.pending'),false);
 assert.equal(calls,2);
 assert.equal(t.native.history.length,0);
});

test('source composition that starts during a manual compile flush defers work until it settles',async()=>{
 const t=await setup();
 t.run("$('auto').checked=false");
 t.run(`
  const originalFlush=state.client.flush.bind(state.client);
  state.client.flush=()=>new Promise(resolve=>{
    self.releaseSourceFlush=()=>{state.client.flush=originalFlush;resolve()};
  });
 `);
 let calls=0;
 t.control.compile=async()=>{
  calls++;
  return {ok:true,build_id:'after-deferred-flush'};
 };
 const compiling=t.run("compile('manual')");
 t.composition.compositionstart();
 t.run('self.releaseSourceFlush()');
 await compiling;
 assert.equal(calls,0);
 assert.equal(t.run('state.pending'),'manual');
 t.composition.compositionend();
 for(let i=0;i<25&&t.run('state.result.build_id')!=='after-deferred-flush';i++)
  await new Promise(resolve=>setTimeout(resolve,4));
 assert.equal(t.run('state.result.build_id'),'after-deferred-flush');
 assert.equal(calls,1);
});

test('manual Compile pressed during source composition builds the settled source once with Auto compile off',async()=>{
 const t=await setup(),requests=[];
 t.run("$('auto').checked=false;state.compileApproved=false");
 t.control.compile=async request=>{
  requests.push(request);
  return {ok:true,build_id:'settled-source'};
 };
 t.composition.compositionstart();
 assert.equal(t.elements.get('compile').disabled,false);
 await t.elements.get('compile').onclick();
 await t.elements.get('compile').onclick();
 assert.equal(t.run('state.pending'),'manual');
 assert.equal(t.elements.get('cancel-compile').disabled,false);
 assert.equal(t.elements.get('compile-state').textContent,'Compile queued');
 assert.equal(t.run('state.compileApproved'),false);
 assert.equal(t.run('state.result.build_id'),'last-good');
 assert.equal(t.run('fresh()'),false);
 assert.equal(requests.length,0);

 t.composition.compositionend();
 t.control.onEdit({changes:[{rangeOffset:0,rangeLength:0,text:'Committed '}]});
 for(let i=0;i<25&&t.run('state.result.build_id')!=='settled-source';i++)
  await new Promise(resolve=>setTimeout(resolve,4));
 assert.equal(t.run('state.result.build_id'),'settled-source');
 assert.equal(t.run('state.compiled'),1);
 assert.equal(t.run('state.busy||state.composing||!!state.pending'),false);
 assert.equal(t.elements.get('cancel-compile').disabled,true);
 assert.deepEqual(requests.map(({sources,revision})=>[sources['main.tex'],revision]),[['Committed Original source',1]]);
});

for(const beforeSettlement of [false,true])test(beforeSettlement
 ?'Cancel compile removes a queued source request without interrupting composition'
 :'Cancel compile remains available before a settled source callback runs',async()=>{
 const t=await setup(),cancel=t.elements.get('cancel-compile');
 let calls=0;
 t.run(`$('auto').checked=false;
   state.client.cancel=async()=>{self.cancelledNative=true};updateControls()`);
 assert.equal(cancel.disabled,true);
 t.control.compile=async()=>{calls++;return {ok:true,build_id:'retried-request'}};
 t.composition.compositionstart();
 await t.elements.get('compile').onclick();
 assert.equal(t.run('state.pending'),'manual');
 if(!beforeSettlement)t.composition.compositionend();
 assert.equal(cancel.disabled,false);
 await cancel.onclick();
 assert.equal(cancel.disabled,true);
 assert.equal(t.run('state.composing'),beforeSettlement);
 if(beforeSettlement)t.composition.compositionend();
 t.control.onEdit({changes:[{rangeOffset:0,rangeLength:0,text:'Committed '}]});
 await new Promise(resolve=>setTimeout(resolve,4));
 assert.equal(calls,0);
 assert.equal(t.run('self.cancelledNative'),undefined);
 assert.equal(t.run('state.pending'),false);
 assert.equal(t.run('state.result.build_id'),'last-good');
 assert.equal(t.run('state.sources["main.tex"]'),'Committed Original source');
 await t.elements.get('compile').onclick();
 assert.equal(calls,1);
 assert.equal(t.run('state.result.build_id'),'retried-request');
});

for(const malformedAcknowledgement of [false,true])test(malformedAcknowledgement
 ?'a preview cannot publish after a newer edit fails source synchronization'
 :'a preview cannot publish while a newer source write still awaits acknowledgement',async()=>{
 const t=await setup();
 t.run("$('auto').checked=false");
 let startVerify,finishVerify,finishEdit;
 const verifying=new Promise(resolve=>{startVerify=resolve});
 const waitingForEdit=new Promise(resolve=>{finishEdit=resolve});
 t.control.verify=async()=>{
  startVerify();
  await new Promise(resolve=>{finishVerify=resolve});
 };
 const nativeInvoke=t.native.invoke.bind(t.native);
 t.native.invoke=async(name,args)=>{
  if(name==='document_edit'){
   if(malformedAcknowledgement)return {revision:99};
   await waitingForEdit;
  }
  return nativeInvoke(name,args);
 };
 const compiling=t.run("compile('manual')");
 await verifying;
 const editing=t.run("state.client.edit('main.tex',[{offset:0,length:0,text:'New '}])");
 if(malformedAcknowledgement)await assert.rejects(editing);
 else assert.equal(t.run('state.client.pending'),1);
 finishVerify();
 await compiling;
 assert.equal(t.run('state.result.build_id'),'last-good');
 assert.equal(t.run('state.busy'),false);
 if(malformedAcknowledgement){
  assert.equal(t.run('state.client.error.name'),'DocumentProtocolError');
  assert.match(t.elements.get('banner').textContent,/Source synchronization paused/);
 }else{
  finishEdit();
  await editing;
  assert.equal(t.run("state.sources['main.tex']"),'New Original source');
 }
});

test('clean close marks the cache and canceling a dirty close keeps the editor open',async()=>{
 const saved=await setup();let prevented=false;
 await saved.control.onClose({preventDefault(){prevented=true}});
 assert.equal(saved.control.cleanExits,1);assert.equal(prevented,false);
 const t=await setup();
 t.run("state.sources['main.tex']='Unsaved edit'");
 const closing=t.control.onClose({preventDefault(){prevented=true}});
 const dialog=t.elements.get('unsaved-close-dialog');
 assert.equal(dialog.open,true);
 dialog.returnValue='cancel';dialog.listeners.get('close')();
 await closing;
 assert.equal(prevented,true);assert.equal(t.control.cleanExits,undefined);
 assert.equal(t.run("state.sources['main.tex']"),'Unsaved edit');
});

test('restored work remains unsaved until explicitly saved even if buffers match the initial view',async()=>{
 const t=await setup();t.run('state.restoredDirty=true');let prevented=false;
 const closing=t.control.onClose({preventDefault(){prevented=true}});
 const dialog=t.elements.get('unsaved-close-dialog');
 assert.equal(dialog.open,true);
 dialog.returnValue='cancel';dialog.listeners.get('close')();
 await closing;
 assert.equal(prevented,true);assert.equal(t.control.cleanExits,undefined);assert.equal(t.control.closedRequests,undefined);
});
test('changing only the main document or engine still marks the project unsaved',async()=>{
 const t=await setup();t.run("state.savedProfile={main:'main.tex',engine:'auto'}");assert.equal(t.run('dirty()'),false);
 t.run("state.engine='xelatex'");assert.equal(t.run('dirty()'),true);t.run("state.engine='auto';state.project.main='part.tex'");assert.equal(t.run('dirty()'),true);
});

test('a stale native close refusal keeps the editor available and does not mark a clean exit',async()=>{
 const t=await setup();t.control.close=async()=>{throw Error('The source changed before closing')};let prevented=false;
 await t.control.onClose({preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(t.run('state.saving'),false);assert.equal(t.control.cleanExits,undefined);
 assert.equal(t.run("state.sources['main.tex']"),'Original source');
});

test('an unsynchronized editor cannot close while claiming the latest text is protected',async()=>{
 const t=await setup();
 t.run(`
   state.client.error = new Error('Acknowledgement failed');
   state.sources['main.tex'] = 'Unsynchronized local edit';
   closeController.closeWindow = async () => { self.requestedClose = true };
 `);
 let prevented = false;
 const first = t.control.onClose({preventDefault(){prevented=true}});
 const prompt = t.elements.get('unsaved-close-dialog');
 assert.equal(prompt.open, true);
 prompt.returnValue = 'discard';
 prompt.close();
 prompt.listeners.get('close')();
 await first;
 assert.equal(prevented, true);
 assert.equal(t.run('self.requestedClose'), true);
 prevented = false;
 await t.control.onClose({preventDefault(){prevented=true}});
 assert.equal(prevented,true);assert.equal(t.control.cleanExits,undefined);assert.equal(t.control.closedRequests,undefined);
 assert.equal(t.run('state.saving'), false);
 assert.match(t.elements.get('toast').textContent, /Acknowledgement failed/);
 assert.equal(t.run("state.sources['main.tex']"),'Unsynchronized local edit');
});

test('compiler failure leaves source, history, revision and last good PDF intact',async()=>{
 const t=await setup();t.control.compile=async()=>({ok:false,log:'main.tex:8: Undefined control sequence.'});
 assert.equal(await t.run("commitCurrentBuild({...state.sources,'main.tex':'Broken candidate'})"),false);
 assert.equal(t.run("state.sources['main.tex']"),'Original source');assert.equal(t.run('state.revision'),0);
 assert.equal(t.native.history.length,0);assert.equal(t.run('state.result.build_id'),'last-good');
});
test('source commits after PDF preparation and retains other files and undo snapshot',async()=>{
 const t=await setup();let finish;t.control.prepare=()=>new Promise(r=>finish=r);
 const pending=t.run("commitCurrentBuild({...state.sources,'main.tex':'Moved source'})");await new Promise(setImmediate);
 assert.equal(t.run("state.sources['main.tex']"),'Original source');assert.equal(t.native.history.length,0);
 finish({pageCount:1,pdf:{}});assert.equal(await pending,true);
 assert.equal(t.run("state.sources['main.tex']"),'Moved source');assert.equal(t.run("state.sources['custom.sty']"),'Style source');
 assert.equal(t.native.history[0].sources['main.tex'],'Original source');assert.equal(t.run('state.revision'),1);
});

test('enabled tracing records a failed visual candidate without publication or history changes',async()=>{
 const t=await setup({tracing:true});t.control.compile=async()=>({ok:false,log:'! Synthetic compilation failure'});
 const before=structuredClone(t.native.sources);
 assert.equal(await t.run("commitCurrentBuild({'main.tex':'Candidate','custom.sty':'Style source'},{trace:diagnostics.begin('text-move')})"),false);
 assert.deepEqual(t.native.sources,before);assert.equal(t.native.history.length,0);assert.equal(t.run('state.result.build_id'),'last-good');
 const record=t.run('diagnostics.snapshot().records[0]');assert.equal(record.outcome,'compile-failed');assert.equal(record.frame_proxy_ms,null);
 assert.deepEqual(Array.from(record.phases,p=>p.name),['native-prepared','build-returned']);
});

test('enabled tracing observes the production compile and source-feedback boundaries',async()=>{
 const t=await setup({tracing:true});await t.run('compile()');
 const record=t.run('diagnostics.snapshot().records[0]');assert.equal(record.kind,'compile-manual');assert.equal(record.outcome,'published');
 assert.deepEqual(Array.from(record.phases,p=>p.name),['sync-flushed','build-returned','pdf-prepared','frontend-validated','build-rechecked','published']);
 // Node has no presentation surface. Passing the wiring test must not invent a displayed frame.
 assert.equal(record.frame_status,'unavailable');assert.equal(record.frame_proxy_ms,null);assert.equal(t.native.history.length,0);
 t.control.onEdit({changes:[{rangeOffset:0,rangeLength:15,text:'Typed source'}]});await t.run('state.client.flush()');
 const feedback=t.run('diagnostics.snapshot().records[1]');assert.equal(feedback.kind,'source-feedback');assert.equal(feedback.outcome,'feedback');
 assert.equal(feedback.frame_proxy_ms,null);assert.equal(t.native.sources['main.tex'],'Typed source');
});

test('a published compile schedules its frame proxy before the busy flag is released',async()=>{
 const t=await setup({tracing:true,presentation:true});await t.run('homeLauncher.showEditor(); compile()');
 assert.equal(t.run('diagnostics.snapshot().records.length'),0);assert.equal(t.control.frames.size,1);
 for(let n=0;n<2;n++){const [id,callback]=t.control.frames.entries().next().value;t.control.frames.delete(id);callback()}
 const record=t.run('diagnostics.snapshot().records[0]');assert.equal(record.frame_status,'observed');
 assert.equal(record.outcome,'published');assert.ok(Number.isFinite(record.frame_proxy_ms));
 // Synthetic animation callbacks test scheduling only, never measured Windows presentation.
 assert.equal(t.run('state.busy'),false);assert.equal(t.native.history.length,0);
});
test('leaving the editor after PDF publication supersedes its pending frame observation', async()=>{
 const t=await setup({tracing:true,presentation:true});
 await t.run('homeLauncher.showEditor(); compile()');
 const [id, callback] = t.control.frames.entries().next().value;
 t.control.frames.delete(id);
 await t.run('homeLauncher.show()');
 callback();
 const [record]=t.run('diagnostics.snapshot().records');
 assert.equal(record.outcome,'published');
 assert.equal(record.frame_status,'superseded');
 assert.equal(record.frame_proxy_ms,null);
 assert.equal(t.control.frames.size,0);
});
for(const fail of [false, true]) test(fail
 ? 'a failed long-PDF catch-up draw retains the accepted preview'
 : 'a long-PDF refresh draws one catch-up page and publishes at the latest reading position', async()=>{
 const t = await setup();
 t.run(`fail => {
   state.view.lazy = true;
   self.reading = { page: '25', fraction: 0.5 };
   self.draws = [];
   globalThis.capturePDFScrollAnchor = () => self.reading;
   prepareResult = async (result, _worker, _sources, _policy, configuration) => {
     const first = configuration.initialPage(100);
     self.draws.push(first);
     self.reading = { page: '70', fraction: 0.4 };
     return { pdf: { destroy() { self.failedPdfDisposed = true; } }, pageCount: 100,
       lazy: true, initialPaintPage: first, objects: new Map(), unclosed: new Set(),
       async ensurePage(page) {
         self.draws.push(page);
         self.reading = { page: '82', fraction: 0.2 };
         if (fail) throw Error('Synthetic catch-up paint error');
       } };
   };
   const publish = publishPrepared;
   publishPrepared = (prepared, result, options) => {
     self.publishedReading = options.readingAnchor;
     publish(prepared, result, options);
   };
 }`)(fail);
 await t.run('compile()');
 assert.deepEqual(Array.from(t.run('self.draws')), [25, 70]);
 assert.equal(t.run('state.result.build_id'), fail ? 'last-good' : 'new-pdf');
 if (fail) {
   assert.equal(t.run('self.failedPdfDisposed'), true);
   assert.equal(t.run('self.publishedReading'), undefined);
 } else {
   assert.equal(t.run('self.publishedReading.page'), '82');
   assert.equal(t.run('self.publishedReading.fraction'), 0.2);
 }
});

test('typing during compile prevents the older candidate from committing',async()=>{
 const t=await setup();let finish;t.control.compile=()=>new Promise(r=>finish=r);
 const pending=t.run("commitCurrentBuild({...state.sources,'main.tex':'Older move'})");
 await new Promise(setImmediate);
 t.run("state.sources['main.tex']='Newer typed source';state.revision++");finish({ok:true,build_id:'old-pdf'});await pending;
 assert.equal(t.run("state.sources['main.tex']"),'Newer typed source');assert.equal(t.run('state.result.build_id'),'last-good');
});
test('late PDF preparation is destroyed when source changes',async()=>{
 const t=await setup();let finish,destroyed=false;t.control.prepare=()=>new Promise(r=>finish=r);
 const pending=t.run("commitCurrentBuild({...state.sources,'main.tex':'Older move'})");await new Promise(setImmediate);
 t.run('state.revision++');finish({pdf:{destroy:async()=>{destroyed=true}}});await pending;
 assert.equal(destroyed,true);assert.equal(t.run('state.result.build_id'),'last-good');assert.equal(t.native.history.length,0);
});
test('PDF parse/render failure preserves the entire accepted document',async()=>{
 const t=await setup();t.control.prepare=async()=>{throw new Error('PDF render failed')};
 await t.run("commitCurrentBuild({...state.sources,'main.tex':'Candidate'})");assert.equal(t.run("state.sources['main.tex']"),'Original source');
 assert.equal(t.run('state.compiled'),0);assert.equal(t.run('state.result.build_id'),'last-good');
});
test('layout validation rejection destroys prepared PDF and does not add undo history',async()=>{
 const t=await setup();let destroyed=false;
 t.control.prepare=async()=>({pdf:{destroy:async()=>{destroyed=true}},pageCount:2,objects:new Map()});
 await t.run("commitCurrentBuild({'main.tex':'Candidate'},{policy:{id:'name',kind:'move'}})");
 assert.equal(destroyed,true);assert.equal(t.native.history.length,0);assert.equal(t.run('state.revision'),0);
});
test('shared undo and redo restore source, main file and engine',async()=>{
 const t=await setup();await t.run("commitCurrentBuild({...state.sources,'main.tex':'Moved source'})");
 await t.run("commands.run('undo')");assert.equal(t.run("state.sources['main.tex']"),'Original source');
 await t.run("commands.run('redo')");assert.equal(t.run("state.sources['main.tex']"),'Moved source');
});

test('Monaco source events and model undo/redo reach the same native history',async()=>{
 const t=await setup();
 t.control.onEdit({changes:[{rangeOffset:0,rangeLength:15,text:'Typed source'}]});
 await t.run('state.client.flush()');
 assert.equal(t.native.sources['main.tex'],'Typed source');assert.equal(t.run("state.sources['main.tex']"),'Typed source');
 await t.model.undo();assert.equal(t.native.sources['main.tex'],'Original source');
 await t.model.redo();assert.equal(t.native.sources['main.tex'],'Typed source');
 assert.equal(t.run('state.revision'),3);
});

test('an editor no-op reconciles its optimistic revision without losing unrelated buffers',async()=>{
 const t=await setup();t.control.onEdit({changes:[]});
 await t.run('state.client.flush()');
 assert.equal(t.native.revision,0);assert.equal(t.run('state.revision'),0);
 assert.equal(t.run("state.sources['custom.sty']"),'Style source');assert.equal(t.native.history.length,0);
});

test('a successful compiler result for the wrong revision cannot publish or commit',async()=>{
 const t=await setup();t.control.compile=async()=>({ok:true,build_id:'wrong-revision',revision:999});
 assert.equal(await t.run("commitCurrentBuild({...state.sources,'main.tex':'Candidate'})"),false);
 assert.equal(t.native.history.length,0);assert.equal(t.run('state.result.build_id'),'last-good');
});

test('primary and secondary Monaco cursors reach the ordered native metadata protocol',async()=>{
 const t=await setup();
 t.control.onSelection({reason:3,selection:{selectionStartLineNumber:1,selectionStartColumn:2,positionLineNumber:1,positionColumn:4},secondarySelections:[{selectionStartLineNumber:1,selectionStartColumn:8,positionLineNumber:1,positionColumn:9}]});
 await t.run('state.client.flush()');
 const s=t.run('state.client.snapshot.selection');assert.equal(s.anchor,1);assert.equal(s.head,3);
 assert.equal(s.secondary[0].anchor,7);assert.equal(s.secondary[0].head,8);assert.equal(t.run('state.revision'),0);
});

test('composition pauses canvas actions, compilation and history until it ends',async()=>{
 const t=await setup();let builds=0;t.control.compile=async()=>{builds++;throw new Error('Not expected');};
 t.run("$('auto').checked=true");
 t.composition.compositionstart();assert.equal(t.run('fresh()'),false);
 await t.run("compile('auto')");await t.model.undo();assert.equal(builds,0);
 assert.equal(t.run('state.pending'),false);
 t.run("$('auto').checked=false");
 t.composition.compositionend();assert.equal(t.run('state.composing'),false);
});

test('context menu history follows native canvas commits after Monaco resets',async()=>{
 const t=await setup();const undoKey=t.control.contextKeys.get('texloomCanUndo'),redoKey=t.control.contextKeys.get('texloomCanRedo');
 assert.equal(undoKey.value,false);await t.run("commitCurrentBuild({...state.sources,'main.tex':'Moved source'})");
 assert.equal(undoKey.value,true);assert.equal(redoKey.value,false);
 await t.control.actions.find(a=>a.id==='texloom.undo').run();
 assert.equal(t.native.sources['main.tex'],'Original source');assert.equal(undoKey.value,false);assert.equal(redoKey.value,true);
 await t.control.actions.find(a=>a.id==='texloom.redo').run();assert.equal(t.native.sources['main.tex'],'Moved source');
 t.composition.compositionstart();assert.equal(undoKey.value,false);assert.equal(redoKey.value,false);
});

test('dependencies changing during PDF preparation reject the candidate and destroy its view',async()=>{
 const t=await setup();let destroyed=false;
 t.control.prepare=async()=>({pageCount:1,pdf:{destroy:async()=>{destroyed=true}}});
 t.control.verify=async()=>{throw new Error('Build dependency changed')};
 assert.equal(await t.run("commitCurrentBuild({...state.sources,'main.tex':'Candidate'})"),false);
 assert.equal(destroyed,true);assert.equal(t.native.history.length,0);assert.equal(t.run('state.result.build_id'),'last-good');
});

test('unresolved compiler diagnostics cannot commit visual source',async()=>{
 const t=await setup();t.control.compile=async()=>({ok:true,build_id:'unresolved',verification_eligible:false,log:'Unresolved references',
  diagnostics:[{code:'unresolved_reference',severity:'error',message:'Reference missing',file:null,line:null}]});
 assert.equal(await t.run("commitCurrentBuild({...state.sources,'main.tex':'Candidate'})"),false);assert.equal(t.native.history.length,0);
});

test('a malformed successful compiler reply cannot render, publish or commit and does not block later typing',async()=>{
 const t=await setup();let renders=0;t.control.prepare=async()=>{renders++;throw Error('Must not render malformed bytes')};
 t.control.compile=async()=>({ok:true,build_id:'malformed',pdf:[37,80,68,70,45,256]});
 assert.equal(await t.run("commitCurrentBuild({...state.sources,'main.tex':'Candidate'})"),false);
 assert.equal(renders,0);assert.equal(t.native.history.length,0);assert.equal(t.native.pending.size,0);
 assert.equal(t.run('state.result.build_id'),'last-good');assert.equal(t.run('state.client.error'),null);
 await t.run("state.client.edit('main.tex',[{offset:0,length:15,text:'Later typed text'}])");
 assert.equal(t.native.sources['main.tex'],'Later typed text');
});

test('a malformed verification acknowledgement destroys the candidate PDF and cannot authorize a commit',async()=>{
 const t=await setup();let destroyed=0;
 t.control.verify=async()=>({ok:true});
 t.control.prepare=async()=>({pageCount:1,pdf:{destroy:async()=>{destroyed++}}});
 assert.equal(await t.run("commitCurrentBuild({...state.sources,'main.tex':'Candidate'})"),false);
 assert.equal(destroyed,1);assert.equal(t.native.history.length,0);assert.equal(t.native.pending.size,0);
 assert.equal(t.run("state.sources['main.tex']"),'Original source');assert.equal(t.run('state.result.build_id'),'last-good');
});

test('cancellation after the compiler finishes still prevents PDF/source publication',async()=>{
 const t=await setup();let finish,destroyed=false;
 t.control.prepare=()=>new Promise(r=>finish=r);
 const pending=t.run("commitCurrentBuild({...state.sources,'main.tex':'Candidate'})");await new Promise(setImmediate);
 await t.run('cancelCompile()');finish({pageCount:1,pdf:{destroy:async()=>{destroyed=true}}});
 assert.equal(await pending,false);assert.equal(destroyed,true);assert.equal(t.native.history.length,0);
 assert.equal(t.run('state.pending'),false);assert.equal(t.run('state.result.build_id'),'last-good');
});

test("dismissing export dialog cannot finish a different compile job", async () => {
  const t = await setup();
  assert.equal(t.run("homeLauncher.showEditor()"), true);
  const picker = Promise.withResolvers();
  let opened = false;
  t.control.save = () => {
    opened = true;
    return picker.promise;
  };
  const exporting = t.run("$('export').onclick()");
  await new Promise(setImmediate);
  assert.equal(opened, true);
  t.run("state.busy = true");
  picker.resolve(null);
  await exporting;
  assert.equal(t.run("state.busy"), true);
});

test('superseded auto builds wait for idle typing instead of restarting on each edit',async()=>{
 const t=await setup();let finish,calls=0;t.control.compile=()=>{calls++;return new Promise(r=>finish=r)};
 t.run("$('auto').checked=true");
 const old=t.run("compile('auto')");await new Promise(setImmediate);
 t.control.onEdit({changes:[{rangeOffset:0,rangeLength:15,text:'New source'}]});await t.run('state.client.flush()');
 finish({ok:true,build_id:'old-pdf'});await old;await new Promise(r=>setTimeout(r,30));
 assert.equal(calls,1);assert.equal(t.run('state.busy'),false);assert.equal(t.run('state.result.build_id'),'last-good');
 t.run("clearTimeout(state.compileTimer);$('auto').checked=false");
});

async function probeSetup(){
 const t=await setup();t.control.resolve=async()=>({schema:1,build_id:'last-good',revision:0,file:'main.tex',expected_source:'Original source',content:'Original source',start:0,end:15,kind:'paragraph'});
 t.control.plan=async()=>({sources:{'main.tex':'Private probe','custom.sty':'Style source'},file:'main.tex'});
 t.control.prove=()=>({schema:1,build_id:'last-good',page:1,x:20,y:30,width:100,height:12,runs:[],lines:[]});
 return t;
}
test('typing directly on a proved PDF line retains newer keystrokes across verification',async()=>{
 const t=await probeSetup();
 const original='Original source';
 const line={text:original,x:20,y:32,width:150,height:12,baseline:42,runs:[{size:12}]};
 const viewport=t.elements.get('preview-scroll');
 viewport.getBoundingClientRect=()=>({top:0,left:0,bottom:600,right:550,width:550});
 viewport.scrollTop=viewport.scrollLeft=0;
 let compiles=0;
 t.control.compile=async()=>{compiles++;throw Error('Clicking the PDF must not run TeX')};
 t.run('state.view').pages=[{number:1,lines:[line]}];
 const input=t.run("$('inline-text')");input.hidden=true;
 const shell={getBoundingClientRect:()=>({left:0,top:0,width:550,height:700})};
 line.page=1;
 const page={number:1,shell,lines:[line]};
 t.run('state.view').pages=[page];
 const {buildInlineIndex}=await import('../web/core/inline-text.js');
 t.control.flows=source=>[{range:[0,source.length],text:source,expected:source}];
 t.run('state.view').inlineIndex=buildInlineIndex(t.run('state.view'),t.control.flows(original).map(flow=>inlineGroup(flow)),{'main.tex':original});
 t.run('openInlineEdit')(line,page,105);
 assert.equal(compiles,0);
 assert.deepEqual(input.range,[8,8]);
 assert.equal(input.value,original);
 assert.equal(input.hidden,false);
 t.run('document').activeElement=input;
 t.run("publishPrepared=(prepared,result)=>{state.pdf=prepared.pdf;state.result=result;state.view=prepared;state.compiled=state.revision}");
 let candidateText,holdBuild,completeBuild;
 t.control.plan=async request=>{
   assert.equal(request.action,'edit_plain_flow');
   assert.equal(request.plain,true);
   assert.equal(request.inline_origin.page,1);
   assert.deepEqual(Array.from(request.selection),[0,request.expected.length]);
   candidateText=request.content;
   return {sources:{'main.tex':candidateText,'custom.sty':'Style source'},file:'main.tex'};
 };
 t.control.compile=async()=>{
   if(candidateText==='Original text')await new Promise(resolve=>{completeBuild=resolve;holdBuild()});
   return {ok:true,build_id:'updated-pdf'};
 };
 t.control.prepare=async result=>({
   result,pdf:{destroy:async()=>{}},scale:1,pageCount:1,pages:[{number:1,shell,lines:[{...line,text:candidateText}]}]
 });
 const compiling=new Promise(resolve=>{holdBuild=resolve});
 input.value='Original text';
 t.run('queueInlineEdit(inlineEditContext)');
 assert.equal(t.native.sources['main.tex'],original);
 const first=t.run('flushInlineEdit(inlineEditContext)');
 await compiling;
 input.value='Original texts';input.range=[14,14];
 t.run('queueInlineEdit(inlineEditContext)');
 completeBuild();
 assert.equal(await first,true);
 assert.equal(input.value,'Original texts');
 assert.deepEqual(input.range,[14,14]);
 assert.equal(input.hidden,false);
 assert.equal(t.native.sources['main.tex'],'Original text');

 assert.equal(await t.run('flushInlineEdit(inlineEditContext)'),true);
 assert.equal(t.native.sources['main.tex'],'Original texts');
 assert.equal(t.native.sources['custom.sty'],'Style source');
 assert.equal(input.hidden,false);
 assert.equal(t.native.history.length,2);

 input.value='This line now wraps';
 t.control.prepare=async result=>({result,pdf:{destroy:async()=>{}},scale:1,pageCount:1,pages:[{number:1,shell,lines:[line]}]});
 assert.equal(await t.run('flushInlineEdit(inlineEditContext)'),false);
 assert.equal(t.native.sources['main.tex'],'Original texts');
 assert.equal(input.value,'This line now wraps');
 t.run('closeInlineEdit(inlineEditContext)');
 assert.equal(input.hidden,true);
});

test('Shift+Enter inserts a line break inside a PDF list item', async()=>{
 const t=await setup(),inserted=[],ranges=[];
 const context={entry:{listItem:true},surface:{
   value:'Quiet here.',selection:{anchor:5,head:5},
   rowAt(){return 0;},affinityAt(){return null;},select(end,row,start){ranges.push([end,row,start]);},
   insert(value){inserted.push(value);}
 }};
 focusEditablePassage(t,context);
 const keydown=t.run('inlineKeydown');
 let prevented=0;
 for(const modifiers of [{shiftKey:true},{shiftKey:false}]){
   keydown({key:'Enter',...modifiers,preventDefault(){prevented++}},context);
 }
 assert.equal(prevented,2);
 assert.deepEqual(inserted,['\n']);
 assert.deepEqual(ranges,[[6,0,5]]);
});

test('Enter previews a bullet split before any compile and checks grapheme boundaries',async()=>{
 const t=await setup(), forwarded=[];
 const literal='A short bullet.';
 const context={entry:{listItem:true,ordinaryBullet:true,text:literal},surface:{
   value:literal,selection:{anchor:7,head:7},caretBoundaries:null,
   insert(text){this.value=this.value.slice(0,7)+text+this.value.slice(7);}
 }};
 focusEditablePassage(t,context);
 t.run(`context=>{
   inlineSessions.add(context);$('auto').checked=true;
   self.timers=[];setTimeout=(fn,delay)=>{self.timers.push({fn,delay});return self.timers.length};
   clearTimeout=()=>{};
 }`)(context);
 t.run('(spy)=>{flushInlineEdit=spy;}')((target,format,options)=>{
   assert.equal(target,context);
   forwarded.push({options,at:target.pendingSplit.at});
 });
 const keydown=t.run('inlineKeydown'),event={key:'Enter',preventDefault(){}};
 context.surface.caretBoundaries=new Set([0,1,2,4,5,6,8,9,10,11,12]);
 keydown(event,context);
 assert.equal(context.pendingSplit,undefined);
 context.surface.caretBoundaries=null;
 context.surface.selection={anchor:2,head:7};
 keydown(event,context);
 assert.equal(context.pendingSplit,undefined);
 context.surface.selection={anchor:7,head:7};
 keydown(event,context);
 assert.equal(context.surface.value,'A short\n bullet.');
 assert.equal(context.pendingSplit.at,7);
 assert.deepEqual(forwarded,[]);
 t.run('self.timers.find(timer=>timer.delay===650).fn()');
 assert.equal(forwarded.length,1);
 assert.equal(forwarded[0].at,7);
 assert.equal(forwarded[0].options.automatic,true);
});

test('Backspace queues a bullet join without compiling and Ctrl+Z cancels the pending join',async()=>{
 const t=await setup(),join={first:{text:'First.'},selection:{}};
 const context={entry:{listItem:true,ordinaryBullet:true,text:'Second.'},surface:{
   value:'Second.',selection:{anchor:0,head:0}
 }};
 focusEditablePassage(t,context);
 t.run(`(candidate,context)=>{
  candidate.second=context.entry;
  Object.assign(candidate.first,{file:context.entry.file,start:20});
  state.view.inlineIndex.bySource.get(context.entry.file).set(candidate.first.start,candidate.first);
  adjacentBulletJoin=()=>candidate;
 }`)(
   join,context);
 t.run("$('auto').checked=false;flushInlineEdit=()=>{throw Error('unexpected compile')}");
 const keydown=t.run('inlineKeydown');
 keydown({key:'Backspace',preventDefault(){}},context);
 assert.equal(context.pendingJoin,join);
 assert.equal(t.run('hasInlineDrafts()'),true);
 keydown({key:'z',ctrlKey:true,preventDefault(){}},context);
 assert.equal(context.pendingJoin,null);
 assert.equal(t.run('hasInlineDrafts()'),false);
});

test('Shift+Enter leaves an explicit line break pending with Auto compile off', async()=>{
 const t=await setup(), inserted=[],ranges=[];
 t.run("$('auto').checked=false");
 t.run('flushInlineEdit=()=>{throw Error("unexpected compile");}');
 const context={entry:{listItem:false},surface:{
   value:'Quiet prose.',selection:{anchor:5,head:5},
   rowAt(){return 0;},affinityAt(){return null;},select(end,row,start){ranges.push([end,row,start]);},
   insert(value){inserted.push(value);}
 }};
 focusEditablePassage(t,context);
 const keydown=t.run('inlineKeydown');
 keydown({key:'Enter',shiftKey:true,preventDefault(){}},context);
 assert.deepEqual(ranges,[[6,0,5]]);
 assert.deepEqual(inserted,['\n']);
 assert.equal(context.pendingSoftBreak,true);
});

test('inline style shortcuts send complete selected ranges through the shared draft lane',async()=>{
 const t=await setup(),requests=[];
 const context={entry:{text:'Original source'},surface:{
   value:'Original source',selection:{anchor:8,head:0},caretBoundaries:new Set([0,8,15])
 }};
 focusEditablePassage(t,context);
 const intercept=t.run('(spy) => { flushInlineEdit = spy; }');
 intercept((target,format)=>{assert.equal(target,context);requests.push({...format})});
 const keydown=t.run('inlineKeydown');
 const press=(key,modifiers={})=>{
   let prevented=false;
   keydown({key,ctrlKey:true,...modifiers,preventDefault(){prevented=true}},context);
   return prevented;
 };

 for(const [key,style] of [['U','underline'],['b','bold'],['i','italic']]){
   assert.equal(press(key),true);
   assert.deepEqual(requests.at(-1),{start:0,end:8,style});
 }
 assert.equal(press('u',{ctrlKey:false,metaKey:true}),true);
 assert.equal(press('u',{shiftKey:true}),false);
 assert.equal(press('u',{altKey:true}),false);
 assert.equal(press('x'),false);
 assert.equal(press('u',{isComposing:true}),false);
 context.composing=true;
 assert.equal(press('u'),false);
 context.composing=false;

 const notice=t.run("$('toast')");
 context.surface.selection={anchor:8,head:8};
 assert.equal(press('u'),true);
 assert.equal(notice.textContent,'Select the PDF text to format.');
 context.surface.selection={anchor:8,head:1};
 assert.equal(press('u'),true);
 assert.equal(notice.textContent,'Select complete characters to format.');
 context.surface.selection={anchor:8,head:0};
 t.run('inlineTransaction=Promise.resolve()');
 assert.equal(press('u'),true);
 assert.equal(notice.textContent,'Formatting needs a current selection in one editable PDF passage.');
 assert.equal(requests.length,4);
});

test('inline formatting sends canonical target details through the dedicated preparation operation',async()=>{
 const t=await setup(),preparations=[];
 t.control.plan=async request=>{
  assert.equal(request.action,'edit_plain_flow');
  assert.deepEqual(structuredClone(request.inline_format),{start:0,end:8,style:'bold'});
  return {sources:{...request.sources,'main.tex':'Changed source'},file:'main.tex'};
 };
 const format=t.run(`prepare=>{
   commitSources=async(_sources,options)=>{prepare(options.operation);return true};
   const selection={kind:'source',file:'main.tex',start:0,end:15,
     content:'Original source',expected_source:'Original source',literalPunctuation:true};
   const inlinePolicy={kind:'inline',page:2,line:{x:20,baseline:42,height:10}};
   return textOperation(selection,{plain:true,inlinePolicy,inlineFormat:{start:0,end:8,style:'bold'}});
 }`);
 assert.equal(await format(value=>preparations.push(structuredClone(value))),true);
 assert.deepEqual(preparations,[{
   kind:'format_inline',file:'main.tex',selection:[0,15],expected:'Original source',
   format:{start:0,end:8,style:'bold'},page:2,x:20,y:38.5,literal_punctuation:true,
 }]);
});

test('exact PDF replacements, deletions and splits prepare a typed operation with the same source range',async()=>{
 const t=await setup(),plans=[],operations=[];
 t.control.plan=async request=>{
   plans.push(structuredClone(request));
   return {sources:{...request.sources,'main.tex':request.content},file:'main.tex'};
 };
 const edit=t.run(`capture=>{
   commitSources=async(_sources,options)=>{capture(options.operation);return true};
   return (details,content)=>{
     const selection={kind:'source',file:'main.tex',start:8,end:15,
       content:' source',expected_source:'Original source',literalPunctuation:true};
     const inlinePolicy={kind:'inline-text',page:2,line:{x:20,baseline:42,height:10},...details};
     return textOperation(selection,{plain:true,inlinePolicy,content});
   };
 }`)(operation=>operations.push(structuredClone(operation)));
 for(const [details,action,content] of [
   [{exactReplacement:true},'replace_plain_range','Original draft'],
   [{exactDelete:true},'delete_plain_range','Original'],
   [{exactDelete:true,deleteEndPage:3},'delete_plain_range','Original'],
   [{kind:'inline-paragraph-split'},'split_plain_paragraph','Original\nsource'],
 ]){
   assert.equal(await edit(details,content),true);
   assert.equal(plans.at(-1).action,action);
   assert.deepEqual(plans.at(-1).selection,[8,15]);
   assert.deepEqual(plans.at(-1).sources,{'main.tex':'Original source','custom.sty':'Style source'});
   assert.deepEqual(operations.at(-1),{kind:'edit_plain_range',action,file:'main.tex',selection:[8,15],
     expected:' source',content,page:2,x:20,y:38.5,literal_punctuation:true,
     ...(details.deleteEndPage?{delete_end_page:3}:{})});
 }
});

test('published rows share logical offsets through paragraphs, wrapping and a font change',async()=>{
 const {inlineRows,buildInlineIndex}=await import('../web/core/inline-text.js');
 const text='A red word wraps here.\nBlue text follows.';
 const lines=['A red word','wraps here.','Blue text follows.'].map(text=>({text,page:1}));
 const rows=inlineRows(lines,text);
 assert.deepEqual(rows.map(row=>[row.start,row.end]),[[0,10],[11,22],[23,41]]);
 assert.equal(text[rows[2].start-1],'\n');
 assert.equal(text[rows[1].start-1],' ');
 const index=buildInlineIndex({pages:[{lines}]},[inlineGroup({text,expected:'formatted',range:[10,19]})],{'main.tex':'formatted'});
 assert.equal(index.byLine.get(lines[0]).entry,index.byLine.get(lines[2]).entry);
 assert.equal(inlineRows([{text:'Good bye.'}],'Goodbye.')[0].end,8);
 assert.equal(inlineRows([{text:'Unexpected'}],text),null);
});

test('repeated passages need a unique correspondence before caret placement',async()=>{
 const {buildInlineIndex}=await import('../web/core/inline-text.js');
 const lines=['Again.','Again.'].map(text=>({text,page:1}));
 const view={pages:[{lines}]},first={text:'Again.',range:[0,6],expected:'Again.'};
 assert.equal(buildInlineIndex(view,[inlineGroup(first)],{'main.tex':''}).byLine.size,0);
 const second={...first,range:[20,26]};
 assert.equal(buildInlineIndex(view,[first,second].map(flow=>inlineGroup(flow)),{'main.tex':''}).byLine.get(lines[1]).entry.start,20);
});

test('long pages map separate project files and split a flow that crosses a page',async()=>{
 const {buildInlineIndex,findInlineFlow}=await import('../web/core/inline-text.js');
 const line=(text,page)=>({text,page,runs:[]});
 const lead=line('Lead sentence.',20),next=line('Continued paragraph.',21),last=line('Final paragraph.',22);
 const pages=[{number:20,lines:[lead],inlineReason:null,selectionReason:'Object movement is unavailable'},
   {number:21,lines:[next],inlineReason:null},{number:22,lines:[last],inlineReason:null}];
 const part=(text,start)=>({range:[start,start+text.length],text,expected:text});
 const first='Lead sentence.\nContinued paragraph.';
 const groups=[inlineGroup(part(first,0),'sections/part.tex',[part(lead.text,0),part(next.text,15)]),
   inlineGroup(part(last.text,0),'sections/end.tex')];
 const view={pages};
 view.inlineIndex=buildInlineIndex(view,groups,{'sections/part.tex':first,'sections/end.tex':last.text});
 assert.equal(view.inlineIndex.byLine.get(next).entry.start,15);
 assert.equal(findInlineFlow(view,{file:'sections/end.tex',start:0,text:last.text}).page.number,22);
 assert.equal(findInlineFlow(view,{file:'sections/part.tex',start:0,text:lead.text}).page.number,20);
});

test('adjacent paragraphs on the same physical page keep one editable flow',async()=>{
 const {buildInlineIndex}=await import('../web/core/inline-text.js');
 const [lead,first,next]=['Lead.','First.','Second.'].map((text,i)=>({text,page:i?21:20}));
 const part=(line,start)=>({range:[start,start+line.text.length],text:line.text,expected:line.text});
 const file='sections/example.tex',source='\uFEFFLead.\r\n\r\nFirst.\r\n\r\nSecond.';
 const primary={range:[0,source.replace(/^\uFEFF/u,'').replaceAll('\r\n','\n').length],expected:source.slice(1),
   text:'Lead.\nFirst.\nSecond.'};
 const groups=[inlineGroup(primary,file,[part(lead,0),part(first,7),part(next,15)])];
 const view={pages:[{lines:[lead]},{lines:[first,next]}]};
 const index=buildInlineIndex(view,groups,{[file]:source});
 const firstEntry=index.byLine.get(first).entry;
 assert.equal(index.byLine.get(next).entry,firstEntry);
 assert.equal(firstEntry.content,'First.\r\n\r\nSecond.');
 assert.equal(firstEntry.text,'First.\nSecond.');
 assert.equal(index.byLine.get(next).row.offsets[0],7);
 assert.notEqual(index.byLine.get(lead).entry,firstEntry);
});

test('a rendered line without matching source starts no mapping or compilation',async()=>{
 const t=await probeSetup();
 const line={text:'Generated text',runs:[{size:12}]},page={number:1,lines:[line]};
 t.run('state.view').pages=[page];
 t.run('openInlineEdit')(line,page,30);
 assert.match(t.elements.get('toast').textContent,/read-only.*Ctrl\+click/);
 assert.equal(t.native.pending.size,0);assert.equal(t.native.history.length,0);
});

test('paragraph selection uses an anchored probe without committing source, history or the displayed PDF',async()=>{
 const t=await probeSetup();let finish,destroyed=false;t.control.prepare=()=>new Promise(r=>finish=r);
 const plan=t.control.plan;
 t.control.plan=async request=>{
   assert.equal(request.action,'probe_paragraph');
   return plan(request);
 };
 const pending=t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})");await new Promise(setImmediate);
 assert.equal(t.run("state.sources['main.tex']"),'Original source');assert.equal(t.native.history.length,0);assert.equal(t.run('state.result.build_id'),'last-good');
 finish({pdf:{destroy:async()=>{destroyed=true}}});const result=await pending;
 assert.equal(result.proof.schema,1);assert.equal(destroyed,true);assert.equal(t.native.pending.size,0);assert.equal(t.native.history.length,0);assert.equal(t.run('state.busy'),false);
});
test('a selection proof failure destroys the private PDF and discards its source token',async()=>{
 const t=await probeSetup();let destroyed=false;t.control.prepare=async()=>({pdf:{destroy:async()=>{destroyed=true}}});t.control.prove=()=>{throw new Error('Wrong source occurrence')};
 await assert.rejects(t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})"),/Wrong source occurrence/);
 assert.equal(destroyed,true);assert.equal(t.native.pending.size,0);assert.equal(t.native.history.length,0);assert.equal(t.run('state.result.build_id'),'last-good');
});

test('a scale change during full-page proof preparation cannot compile or authorize a stale selection',async()=>{
 const t=await probeSetup();let builds=0;t.control.compile=async()=>{builds++;throw Error('unexpected compile')};
 t.run('state.view.prepareSelectionProof=async()=>{state.view.scale=1.2}');
 await assert.rejects(t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})"),/changed|superseded|stale/i);
 assert.equal(builds,0);assert.equal(t.native.pending.size,0);assert.equal(t.native.history.length,0);assert.equal(t.run('state.busy'),false);
});

test('a wrong-source mapping cannot plan, compile, select or mutate the displayed document',async()=>{
 const t=await probeSetup();let plans=0,builds=0;
 t.control.resolve=async()=>({schema:1,build_id:'last-good',revision:0,file:'main.tex',expected_source:'Original source',content:'Different source',start:0,end:15,kind:'paragraph'});
 t.control.plan=async()=>{plans++;throw Error('Should not plan an invalid mapping')};
 t.control.compile=async()=>{builds++;throw Error('Should not compile an invalid mapping')};
 await assert.rejects(t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})"),/does not match/);
 assert.equal(plans,0);assert.equal(builds,0);assert.equal(t.native.history.length,0);assert.equal(t.native.pending.size,0);
 assert.equal(t.run('state.result.build_id'),'last-good');assert.equal(t.run("state.sources['main.tex']"),'Original source');
});
test('cancelling while the selection PDF is prepared cannot grant a selection',async()=>{
 const t=await probeSetup();let finish,destroyed=false;t.control.prepare=()=>new Promise(r=>finish=r);
 const pending=t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})");await new Promise(setImmediate);await t.run('cancelCompile()');
 finish({pdf:{destroy:async()=>{destroyed=true}}});await assert.rejects(pending,/source changed/);
 assert.equal(destroyed,true);assert.equal(t.native.pending.size,0);assert.equal(t.native.history.length,0);
});
test('a cached selection proof still checks baseline dependencies and avoids another compiler',async()=>{
 const t=await probeSetup();let builds=0;t.control.compile=async()=>{builds++;return {ok:true,build_id:'probe'}};
 await t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})");
 await t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})");assert.equal(builds,1);
 t.control.verify=async()=>{throw new Error('Changed asset')};
 await assert.rejects(t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})"),/Changed asset/);assert.equal(builds,1);
});

test('an unsupported first SyncTeX hint retries bounded samples before granting a proof',async()=>{
 const t=await probeSetup();let hints=0;t.control.resolve=async()=>{if(++hints===1)throw new Error('Structural source');return {schema:1,build_id:'last-good',revision:0,file:'main.tex',expected_source:'Original source',content:'Original source',start:0,end:15,kind:'paragraph'}};
 const result=await t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})");assert.equal(result.proof.schema,1);assert.equal(hints,2);assert.equal(t.native.history.length,0);
});
test('duplicate failed source hints do not trigger repeated private builds',async()=>{
 const t=await probeSetup();let builds=0;t.control.compile=async()=>{builds++;return {ok:true,build_id:'probe'}};t.control.prove=()=>{throw new Error('Pixel identity failed')};
 await assert.rejects(t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})"),/Pixel identity failed/);assert.equal(builds,1);assert.equal(t.native.pending.size,0);
});

test('bounded minipage alternatives require separate proofs and discard each rejected build',async()=>{
 const t=await probeSetup();const indexes=[];let proofs=0,destroyed=0;
 t.control.resolve=async args=>{indexes.push(args.candidate);const start=args.candidate;
  return {schema:1,build_id:'last-good',revision:0,file:'main.tex',expected_source:'Original source',content:'Original source'.slice(start),start,end:15,kind:'paragraph'}};
 t.control.prepare=async()=>({pdf:{destroy:async()=>{destroyed++}}});
 t.control.prove=()=>{if(++proofs<3)throw Error('The mapped source does not produce all the clicked text. Select it in the source editor.');return {schema:1,runs:[]}};
 const result=await t.run("resolveSourceSelection({buildId:'last-good',page:1,points:[],hits:[]})");
 assert.equal(result.start,2);assert.deepEqual(indexes,[0,1,2]);assert.equal(destroyed,3);
 assert.equal(t.native.pending.size,0);assert.equal(t.native.history.length,0);assert.equal(t.run('state.result.build_id'),'last-good');
});

async function literalSetup(){
 const t=await setup();t.control.describeText=async()=>({runs:[{id:0,text:'An',styles:[]},{id:1,text:'office',styles:['Bold']}],protected:['\\textbf']});
 await t.run("canvas.command('edit',selectTarget({kind:'source',file:'main.tex',content:'An \\\\textbf{office}',plain_text:null,start:0,end:18}))");return t;
}
test('the protected editor submits only changed run IDs and plain text',async()=>{
 const t=await literalSetup();assert.equal(t.run('state.dialog.literalMode'),true);
 t.run("state.dialog.literalInputs[1].input.value='archive & files';textOperation=async(_selection,options)=>{self.literalSubmission=options;return true}");
 await t.run("$('edit-form').onsubmit({preventDefault(){}})");
 const value=t.run('self.literalSubmission');assert.equal(value.literalEdits.length,1);assert.equal(value.literalEdits[0].id,1);assert.equal(value.literalEdits[0].text,'archive & files');assert.equal(value.content,undefined);
});
test('switching to LaTeX retains protected field edits through the native preview',async()=>{
 const t=await literalSetup();let edits;t.control.previewText=async args=>{edits=args.edits;return 'An \\textbf{archive}'};
 t.run("state.dialog.literalInputs[1].input.value='archive'");await t.run("$('edit-latex').onclick()");
 assert.equal(edits[0].id,1);assert.equal(t.run('state.dialog.literalMode'),false);assert.equal(t.run("$('edit-text').value"),'An \\textbf{archive}');
});
test('a stale text model cannot open a dialog against a newer revision',async()=>{
 const t=await setup();let finish;t.control.describeText=()=>new Promise(r=>finish=r);
 const pending=t.run("canvas.command('edit',selectTarget({kind:'source',file:'main.tex',content:'Original source',plain_text:null}))");await new Promise(setImmediate);t.run('state.revision++');finish({runs:[]});await pending;
 assert.equal(t.run('state.dialog'),null);
});
test('mode switching blocks submission until edits are transferred',async()=>{
 const t=await literalSetup();let finish;t.control.previewText=()=>new Promise(r=>finish=r);const pending=t.run("$('edit-latex').onclick()");await new Promise(setImmediate);
 assert.equal(t.run('state.dialog.switching'),true);assert.equal(t.run('state.dialog.literalInputs[0].input.disabled'),true);
 await t.run("$('edit-form').onsubmit({preventDefault(){}})");assert.equal(t.run("$('edit-dialog').open"),true);
 finish('An \\textbf{office}');await pending;assert.equal(t.run('state.dialog.switching'),false);
});

async function spacingSetup(){
 const t=await setup();t.control.describeText=async()=>({runs:[{id:0,text:'Name',styles:['Bold']}],protected:[],spacing:[{id:0,value:2,unit:'pt',source:'2pt',reason:null},{id:1,value:null,unit:'em',source:'1em',reason:'Use source editing'}]});
 await t.run("canvas.command('edit',selectTarget({kind:'source',file:'main.tex',content:'Name',plain_text:'Name',start:0,end:4}))");return t;
}
test('explicit spacing has numeric controls even for a simple text template',async()=>{
 const t=await spacingSetup();assert.equal(t.run('state.dialog.literalMode'),true);assert.equal(t.run('state.dialog.spacingInputs.length'),1);
 t.run("state.dialog.spacingInputs[0].input.value='5';textOperation=async(_selection,options)=>{self.spacingSubmission=options;return true}");await t.run("$('edit-form').onsubmit({preventDefault(){}})");
 const value=t.run('self.spacingSubmission');assert.equal(value.spacingEdits[0].id,0);assert.equal(value.spacingEdits[0].value,'5');assert.equal(value.literalEdits.length,0);
});
test('spacing survives the switch to LaTeX mode and is locked during transfer',async()=>{
 const t=await spacingSetup();let finish,args;t.control.previewText=value=>{args=value;return new Promise(r=>finish=r)};
 t.run("state.dialog.spacingInputs[0].input.value='6'");const pending=t.run("$('edit-latex').onclick()");await new Promise(setImmediate);
 assert.equal(t.run('state.dialog.spacingInputs[0].input.disabled'),true);assert.equal(args.spacingEdits[0].value,'6');
 finish('Name\\\\[6pt]');await pending;assert.equal(t.run("$('edit-text').value"),'Name\\\\[6pt]');assert.equal(t.run('state.dialog.literalMode'),false);
});
test('unchanged numeric spelling is a no-op while empty spacing is submitted for validation',async()=>{
 const t=await spacingSetup();t.run("state.dialog.spacingInputs[0].input.value='2.0'");assert.equal(t.run('spacingChanges(state.dialog).length'),0);
 t.run("state.dialog.spacingInputs[0].input.value=''");assert.equal(t.run('spacingChanges(state.dialog).length'),1);
});

 test('source cursor jumps to the verified PDF location without compiling or changing history', async () => {
   const t = await setup();
   t.run("editor.getPosition=()=>({lineNumber:1});state.view.scale=2;state.view.pages=[{shell:{getBoundingClientRect:()=>({top:280})}}];");
   const scroller = t.elements.get('preview-scroll');
   Object.assign(scroller, {scrollTop:70, clientHeight:250, getBoundingClientRect:()=>({top:20})});
   const before = t.native.snapshot();
   let requests = 0;
   t.native.invoke = async (name, args) => {
     assert.equal(name, 'pdf_from_source');
     assert.deepEqual(args, {buildId:'last-good',file:'main.tex',line:1});
     requests++;
     return {page:1,x:30,y:50,width:10,height:10};
   };
   await t.run('showCurrentSourceInPDF()');
   assert.equal(requests, 1);
   assert.equal(scroller.scrollTop, 305);
   assert.deepEqual(t.native.snapshot(), before);
   assert.equal(t.native.history.length, 0);
 });
 test('a verified PDF hit opens the returned source line without compiling or editing',async()=>{
  const t=await setup(),before=t.native.snapshot();
  t.run(`state.mode='inline';
    editor.setPosition=position=>{self.sourcePosition=position};
    editor.revealLineInCenter=line=>{self.revealedLine=line};
    editor.focus=()=>{self.sourceFocused=true};`);
  const requests=[];
  t.native.invoke=async(name,args)=>{
   requests.push({name,args});
   return {file:'custom.sty',line:1};
  };
  await t.run('revealPDFSource({baseline:40,height:10},{number:2},128)');
  assert.deepEqual(requests,[{name:'source_from_pdf',args:{buildId:'last-good',page:2,x:128,y:36.5}}]);
  assert.equal(t.run('state.file'),'custom.sty');
  assert.equal(t.run('self.sourcePosition.lineNumber'),1);
  assert.equal(t.run('self.revealedLine'),1);
  assert.equal(t.run('self.sourceFocused'),true);
  assert.deepEqual(t.native.snapshot(),before);
  assert.equal(t.native.history.length,0);
 });

 for(const interruption of ['new keystroke','revision change'])test(`PDF source lookup preserves focus after a ${interruption}`,async()=>{
  const t=await setup();
  t.run(`state.mode='inline';
    document.addEventListener=(event,fn,options)=>{if(event==='keydown'&&options.capture)self.cancelLookup=fn};
    editor.focus=()=>{self.sourceFocused=true};`);
  let admit,reply;
  const requested=new Promise(resolve=>{admit=resolve});
  t.native.invoke=()=>new Promise(resolve=>{reply=resolve;admit()});
  const pending=t.run('revealPDFSource({baseline:40,height:10},{number:2},128)');
  await requested;
  t.run(interruption==='new keystroke'?'self.cancelLookup()':'state.revision++');
  reply({file:'custom.sty',line:1});
  await pending;
  assert.equal(t.run('state.file'),'main.tex');
  assert.equal(t.run('self.sourceFocused'),undefined);
 });

 test('PDF source lookup defers to an active draft or stale compile',async()=>{
  const t=await setup();
  t.native.invoke=async()=>assert.fail('Read-only source jump should stay local');
  t.run("state.mode='inline'; inlineSessions.add({entry:{text:'before'},surface:{value:'after'}})");
  await t.run('revealPDFSource({baseline:40,height:10},{number:2},128)');
  assert.match(t.elements.get('toast').textContent,/Finish the PDF draft/);
  t.run('inlineSessions.clear();state.revision++');
  await t.run('revealPDFSource({baseline:40,height:10},{number:2},128)');
  assert.match(t.elements.get('toast').textContent,/Compile the current source/);
 });

 test('a changed cursor line suppresses an earlier mapping response', async () => {
   const t = await setup();
   t.run("self.line=1;editor.getPosition=()=>({lineNumber:self.line});state.view.pages=[{shell:{getBoundingClientRect:()=>({top:280})}}];");
   const scroller = t.elements.get('preview-scroll');
   Object.assign(scroller, {scrollTop:70, clientHeight:250, getBoundingClientRect:()=>({top:20})});
   let admit, release;
   const requested = new Promise(resolve => {admit=resolve});
   t.native.invoke = async () => new Promise(resolve => {release=resolve;admit()});
   const pending = t.run('showCurrentSourceInPDF()');
   await requested;
   t.run('self.line=2');
   release({page:1,x:30,y:50,width:10,height:10});
   await pending;
   assert.equal(scroller.scrollTop,70);
 });

test('free dragging a PDF text group routes through the verified direct source candidate',async()=>{
  const t=await setup();
  t.control.plan=async request=>{
    assert.equal(request.action,'move_source');
    assert.equal(request.dx,88);assert.equal(request.dy,70);
    return {sources:{...request.sources,'main.tex':'Positioned ordinary LaTeX source'},file:'main.tex'};
  };
  t.run('state.view.pageSizes=new Map([[1,{width:600,height:800}]])');
  const selection="{kind:'source',unitKind:'group',baselineLines:[{},{}],page:1,x:40,y:50,width:80,height:20,file:'main.tex',start:0,end:15,content:'Original source',expected_source:'Original source'}";
  assert.equal(await t.run("canvas.command('move',selectTarget("+selection+"),88,70)"),true);
  assert.equal(t.native.history.length,1);
  assert.deepEqual(t.native.sources,{'main.tex':'Positioned ordinary LaTeX source','custom.sty':'Style source'});
});

test('positioned-object movement submits a typed file, object and absolute offsets',async()=>{
 const t=await setup();
 t.run("state.view.objects=new Map();state.view.pageSizes=new Map([[1,{width:600,height:800}]]);");
 t.control.plan=async request=>{
  assert.equal(request.action,'move');
  assert.equal(request.id,'sig');
  return {sources:{...request.sources,'main.tex':'Positioned source'},file:'main.tex'};
 };
 const operations=[];
 t.run('capture=>{commitSources=async (_sources,options)=>{capture(options.operation);return true}}')(
  operation=>operations.push(structuredClone(operation))
 );
 const selection="{kind:'object',id:'sig',file:'main.tex',page:1,x:40,y:50,width:80,height:20,dx:2,dy:-4}";
 await t.run("canvas.command('move',selectTarget("+selection+"),1,0)");
 await t.run("canvas.command('move',canvas.selection,15,8)");
 assert.deepEqual(operations,[
  {kind:'move_positioned_object',file:'main.tex',id:'sig',dx:3,dy:-4},
  {kind:'move_positioned_object',file:'main.tex',id:'sig',dx:17,dy:4}
 ]);
});

test('reorder resolves the second paragraph independently and publishes the verified source',async()=>{
 const t=await setup();
 const source='Original source';
 const selection="{kind:'source',unitKind:'paragraph',file:'main.tex',page:1,start:0,end:8,content:'Original',expected_source:'Original source'}";
 t.run("const reorderLine={x:30,width:100,y:100,baseline:108,height:10};");
 t.run("resolveSourceSelection=async()=>({kind:'paragraph',file:'main.tex',start:9,end:15,content:'source',proof:{lines:[reorderLine]}});");
 let plans=0;
 const submitted=[];
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=(name,args)=>{
  if(name==='document_prepare')submitted.push(structuredClone(args.operation));
  return invoke(name,args);
 };
 t.control.plan=async request=>{
  plans++;
  assert.equal(request.action,'reorder_paragraph');
  assert.deepEqual(Array.from(request.selection),[0,8]);
  assert.deepEqual(Array.from(request.neighbor),[9,15]);
  assert.equal(request.before_neighbor,false);
  return {sources:{...request.sources,'main.tex':'source Original'},file:'main.tex'};
 };
 await t.run("canvas.command('reorder',selectTarget("+selection+"),{line:reorderLine,before:false})");
 assert.deepEqual(submitted,[{kind:'reorder_paragraph',file:'main.tex',selection:[0,8],expected:'Original',
  neighbor:[9,15],expected_neighbor:'source',before_neighbor:false}]);
 assert.equal(plans,1);
 assert.equal(t.native.sources['main.tex'],'source Original');
 assert.equal(t.native.history[0].sources['main.tex'],source);
});

test('dropping inside an unrelated wrapped paragraph cannot commit or fall back to free drag',async()=>{
 const t=await setup();
 const selection="{kind:'source',unitKind:'paragraph',file:'main.tex',page:1,start:0,end:8,content:'Original',expected_source:'Original source'}";
 t.run("const reorderLine={x:30,width:100,y:100,baseline:108,height:10};");
 t.run("resolveSourceSelection=async()=>({kind:'paragraph',file:'main.tex',start:9,end:15,proof:{lines:[reorderLine,{}]}});");
 let plans=0;
 t.control.plan=async()=>{plans++;throw Error('Unexpected plan')};
 await t.run("canvas.command('reorder',selectTarget("+selection+"),{line:reorderLine,before:false})");
 assert.equal(plans,0);
 assert.equal(t.native.history.length,0);
 assert.equal(t.native.sources['main.tex'],'Original source');
});

test('an old zoom completion cannot relabel a replacement PDF',async()=>{
 const t=await setup();
 t.run(`
   state.pdf={};state.zoom=0;
   $('preview-scroll').clientWidth=500;
   state.view={scale:1,pages:[],pageSizes:new Map([[1,{width:500}]]),
     zoomTo(scale){this.scale=scale},
     finishZoom(){return new Promise(resolve=>{globalThis.finishOldZoom=resolve})}};
 `);
 const old=t.run('renderPDF()');
 t.run(`
   state.view={pageCount:1,pages:[],scale:1.75};
   state.zoom=1.75;$('fit').textContent='175%';
   finishOldZoom(true);
 `);
 await old;
 assert.equal(t.elements.get('fit').textContent,'175%');
 assert.equal(t.run('state.zoom'),1.75);
});

test('a blocked zoom command leaves the PDF scale and label alone',async()=>{
 const t=await setup();
 t.run(`
   state.pdf={};state.zoom=1.25;$('fit').textContent='125%';
   state.view={scale:1.25,pages:[],pageSizes:new Map([[1,{width:500}]]),
     zoomTo(){throw Error('A draft cannot be moved by a zoom command')},
     finishZoom:async()=>false};
   const entry={text:'Original',rows:[{line:{}}]};
   const context={entry,surface:{value:'Original plus an unverified edit'}};
   state.view.inlineIndex={byLine:new Map([[entry.rows[0].line,{entry}]])};
   inlineSessions.add(context);inlineEditContext=context;
 `);
 await t.elements.get('zoom-in').onclick();
 assert.equal(t.run('state.zoom'),1.25);
 assert.equal(t.elements.get('fit').textContent,'125%');
});

test('zoom repositions a clean PDF selection without resetting its source points or focus',async()=>{
 const t=await setup();
 t.run(`
   const line={x:20,y:30,height:12},entry={file:'main.tex',expected_source:state.sources['main.tex'],text:'Original',rows:[{line}]};
   const second={text:'source',rows:[{line:{x:20,y:50,height:12}}]};
   const page={number:1},element={};
   const anchor={entry,offset:3},head={entry:second,offset:2},range={text:'Selected source'};
   const selection={anchor:3,head:3};
   const surface={page,element,value:entry.text,selection,
     adoptPage(target,next,scale){
       if(target!==page||next!==entry)throw Error('Zoom changed the original source occurrence');
       globalThis.adoptedScale=scale;
     },clearSelection(){globalThis.clearedCaret=true}};
   const context={entry,surface};
   state.view={scale:1,pages:[page],pageSizes:new Map([[1,{width:500}]]),
     zoomTo(scale){this.scale=scale},finishZoom:async()=>true,
     inlineIndex:{byLine:new Map([[line,{entry}]])}};
   state.pdf={};state.zoom=1;state.mode='inline';
   inlineSessions.add(context);inlineEditContext=context;document.activeElement=element;
   pdfTextRange={owner:context,view:state.view,revision:state.revision,anchor,head,range};
   paintPdfTextRange=(owner,start,end,committed,options)=>{
     if(owner!==context||start!==anchor||end!==head||committed!==range||options.reveal)
       throw Error('Zoom moved the selected source points');
     globalThis.reprojected=true;
   };
 `);
 const event={button:0,preventDefault(){this.prevented=true}};
 t.elements.get('zoom-in').listeners.get('mousedown')(event);
 assert.equal(event.prevented,true);
 await t.elements.get('zoom-in').onclick();
 assert.equal(t.run('adoptedScale'),1.1);
 assert.equal(t.run('clearedCaret && reprojected'),true);
 assert.equal(t.run('inlineEditContext.surface.element===document.activeElement'),true);
 assert.equal(t.run('inlineEditContext.surface.selection.head'),3);
 assert.equal(t.native.history.length,0);
});

for(const interrupted of [false,true]){
 test(interrupted?'a newer PDF click cancels restoring an earlier compile selection':'manual compile restores the retained PDF range after publishing',async()=>{
  const t=await setup();
  t.run(`
    const selection={view:state.view,owner:'original PDF selection'};
    const element={blur(){document.activeElement=null}};
    document.activeElement=element;
    const context={entry:{text:'word'},surface:{value:'word',element}};
    inlineSessions.add(context);inlineEditContext=context;
    closeInlineEdit=closed=>{inlineSessions.delete(closed);inlineEditContext=null;surfaceElements.scroller.focus()};
    capturePdfSelection=()=>selection;
    restorePdfSelection=saved=>{globalThis.restoredSelection=saved};
    document.addEventListener=(name,listener)=>{if(name==='pointerdown')globalThis.pointerAfterCompile=listener};
    publishPrepared=(prepared,result,options)=>{
      state.pdf=prepared.pdf;state.result=result;state.view=prepared;state.compiled=state.revision;
      globalThis.preservedAnchor=options.preserveAnchor;
    };
  `);
  let started,complete;
  const ready=new Promise(resolve=>{started=resolve});
  const compiling=new Promise(resolve=>{complete=resolve});
  t.control.compile=()=>{started();return compiling};
  const work=t.run('compile()');
  await ready;
  if(interrupted)t.run('pointerAfterCompile()');
  complete({ok:true,log:'',seconds:0,engine:'pdflatex',build_id:'new-pdf',objects:[]});
  await work;
  assert.equal(t.run('globalThis.preservedAnchor'),true);
  assert.equal(t.run('globalThis.restoredSelection?.owner'),interrupted?undefined:'original PDF selection');
  assert.equal(t.native.history.length,0);
 });
}

test('a stale source-to-PDF failure stays silent after the cursor moves',async()=>{
 const t=await setup();
 t.run(`
   globalThis.sourceLine=3;
   editor.getPosition=()=>({lineNumber:sourceLine});
   state.client.forward=()=>new Promise((_,reject)=>{globalThis.failOldMapping=reject});
 `);
 const old=t.run('showCurrentSourceInPDF()');
 t.run("sourceLine=4;failOldMapping(Error('An earlier mapping failed'));");
 await old;
 assert.equal(t.run("$('toast').textContent"),'');
 const current=t.run('showCurrentSourceInPDF()');
 t.run("failOldMapping(Error('The current mapping failed'));");
 await current;
 assert.equal(t.run("$('toast').textContent"),'The current mapping failed');
});

test('later PDF navigation owns the viewport while earlier source mapping is pending',async()=>{
 const t=await setup(),events=new EventTarget(),requests=[];
 const jump=t.run(`(events,requests)=>{
   document.addEventListener=events.addEventListener.bind(events);
   editor.getPosition=()=>({lineNumber:3});
   state.view.pages=[{shell:{getBoundingClientRect:()=>({top:500})}}];
   const scroll=surfaceElements.scroller;
   scroll.getBoundingClientRect=()=>({top:0});
   scroll.clientHeight=120;
   scroll.scrollTop=30;
   state.client.forward=()=>new Promise((resolve,reject)=>requests.push({resolve,reject}));
   return showCurrentSourceInPDF;
 }`)(events,requests);
 const top=()=>t.run('surfaceElements.scroller.scrollTop');
 const mapping={page:1,y:20};
 const beforeWheel=jump();
 events.dispatchEvent(new Event('wheel'));
 t.run('surfaceElements.scroller.scrollTop=140');
 requests[0].resolve(mapping);
 await beforeWheel;
 assert.equal(top(),140);
 const oldFailure=jump();
 events.dispatchEvent(new Event('keydown'));
 requests[1].reject(Error('Superseded source mapping'));
 await oldFailure;
 assert.equal(t.run("$('toast').textContent"),'');
 const first=jump(),latest=jump();
 requests[3].resolve(mapping);
 await latest;
 assert.equal(top(),600);
 requests[2].resolve({page:1,y:50});
 await first;
 assert.equal(top(),600);
});

test('forward lookup invalidates a pending Ctrl-click source jump',async()=>{
 const t=await setup();
 t.run(`
   state.mode='inline';
   state.view.pages=[{shell:{getBoundingClientRect:()=>({top:500})}}];
   surfaceElements.scroller.getBoundingClientRect=()=>({top:0});
   surfaceElements.scroller.clientHeight=120;
   surfaceElements.scroller.scrollTop=30;
   document.activeElement={};
   editor.getPosition=()=>({lineNumber:3});
   editor.setPosition=()=>{self.refocused=true};
   editor.revealLineInCenter=()=>{};
   editor.focus=()=>{};
   state.client.inverse=()=>new Promise(resolve=>{self.finishInverse=resolve});
   state.client.forward=async()=>({page:1,y:20});
 `);
 const inverse=t.run('revealPDFSource({baseline:28,height:12},{number:1},30)');
 await t.run('showCurrentSourceInPDF()');
 assert.equal(t.run('surfaceElements.scroller.scrollTop'),490);
 t.run("self.finishInverse({file:'main.tex',line:1})");
 await inverse;
 assert.equal(t.run('self.refocused'),undefined);
});

test('reopening the same workspace closes only the provisional native project and reuses its tab',async()=>{
 const t=await setup();
 const workspace='a'.repeat(64);
 const existing=t.run('state.project');
 existing.workspace_key=workspace;
 existing.name='Open project';
 const client=t.run('state.client');
 const opened={id:'temporary',name:existing.name,main:'main.tex',sources:{'main.tex':'Current disk bytes'},
   recoveries:[],recovery_error:null,restored:false,draft_warning:null,source_only:false,workspace_key:workspace};
 const calls=[];
 t.native.invoke=async(name,args)=>{
   calls.push({name,args});
   if(name==='open_project')return opened;
   if(name==='close_document'){
     if(args.discardRecovery&&args.revision==null)throw Error('A revision is required before discarding a live draft');
     return {warning:null};
   }
   throw Error('Unexpected command '+name);
 };
 const compileQueue=[];
 t.run('seen=>{homeLauncher.onChanged=()=>{};sendSelection=()=>{};'+
   'state.pending="manual";resumeProjectCompile=()=>seen.push(state.pending)}')(compileQueue);
 t.run("$('project-path').value='Open project/main.tex';$('project-dialog').showModal()");
 await t.run('projectControls.openPath()');
 assert.equal(t.run("$('project-dialog').open"),false);
 assert.equal(t.run('state.project'),existing);
 assert.equal(t.run('state.client'),client);
 assert.equal(t.run('projectSessions.items.size'),1);
 assert.equal(t.run("state.sources['main.tex']"),'Original source');
 assert.deepEqual(calls.map(({name})=>name),['open_project','close_document']);
 assert.equal(calls[1].args.projectId,opened.id);
 assert.equal(calls[1].args.discardRecovery,undefined);
 assert.deepEqual(compileQueue,['manual']);

 opened.id='moved';
 opened.main='moved.tex';
 opened.sources={'moved.tex':'Renamed on disk'};
 t.run("$('project-path').value='Open project/moved.tex';$('project-dialog').showModal()");
 await assert.rejects(t.run('projectControls.openPath()'),/Close the open tab for this folder/);
 assert.equal(t.run('state.client'),client);
 assert.equal(t.run("state.sources['main.tex']"),'Original source');
 assert.equal(t.run("$('project-dialog').open"),true);
 assert.deepEqual(compileQueue,['manual']);
 assert.ok(calls.filter(({name})=>name==='close_document').every(({args})=>args.projectId!==existing.id));
});

test('compiler profile and history stay with the project while another project is opening',async()=>{
 const t=await setup();
 const before=JSON.stringify(t.native.snapshot());
 let admit, rejectOpen;
 const requested=new Promise(resolve=>{admit=resolve});
 const invocations=[];
 t.native.invoke=async(name,args)=>{
   invocations.push({name,args});
   if(name!=='open_project')throw new Error(`Unexpected command ${name}`);
   return new Promise((_resolve,reject)=>{rejectOpen=reject;admit()});
 };
 t.run('state.canUndo=true;state.canRedo=true');
 const opening=t.run("openProject('other/main.tex')");
 await requested;
 const engine=t.elements.get('engine'), main=t.elements.get('main-file');
 assert.equal(engine.disabled,true);
 assert.equal(main.disabled,true);
 for(const id of ['undo','redo','compile','save'])assert.equal(t.elements.get(id).disabled,true,id);
 engine.value='xelatex';
 engine.onchange();
 main.value='other.tex';
 main.onchange();
 await t.run("commands.run('undo')");
 await t.run("commands.run('redo')");
 await t.run('state.client.flush()');
 assert.equal(t.run('state.engine'),'auto');
 assert.equal(t.run('state.project.main'),'main.tex');
 assert.equal(t.run('state.revision'),0);
 assert.equal(engine.value,'auto');
 assert.equal(main.value,'main.tex');
 assert.equal(JSON.stringify(t.native.snapshot()),before);
 assert.deepEqual(invocations.map(item=>item.name),['open_project']);
 rejectOpen(new Error('File disappeared'));
 await opening;
 for(const id of ['engine','main-file','undo','redo','compile','save'])assert.equal(t.elements.get(id).disabled,false,id);

 t.native.invoke=async(name,args)=>{
   assert.equal(name,'document_profile');
   assert.equal(args.projectId,'test');
   assert.equal(args.main,'main.tex');
   assert.equal(args.engine,'xelatex');
   return {...t.native.snapshot(),engine:args.engine,revision:args.revision+1};
 };
 engine.value='xelatex';
 engine.onchange();
 await t.run('state.client.flush()');
 assert.equal(t.run('state.client.snapshot.engine'),'xelatex');
});

async function pausedPDFDraft(){
 const t=await probeSetup();
 const original=t.native.sources['main.tex'];
 const line={text:original,page:1,x:20,y:32,width:150,height:12,baseline:42,runs:[{size:12}]};
 const shell={getBoundingClientRect:()=>({left:0,top:0,width:550,height:700})};
 const page={number:1,shell,lines:[line]};
 t.run('state.view').pages=[page];
 const {buildInlineIndex}=await import('../web/core/inline-text.js');
 t.control.flows=source=>[{range:[0,source.length],text:source,expected:source}];
 t.run('state.view').inlineIndex=buildInlineIndex(t.run('state.view'),[inlineGroup(t.control.flows(original)[0])],{'main.tex':original});
 const input=t.run("$('inline-text')");
 input.hidden=true;
 t.run('openInlineEdit')(line,page,50);
 t.run("document.activeElement=$('inline-text');publishPrepared=(prepared,result)=>{state.pdf=prepared.pdf;state.result=result;state.view=prepared;state.compiled=state.revision}");
 let candidateText,builds=0;
 t.control.plan=async request=>{
   candidateText=request.content;
   return {sources:{...request.sources,'main.tex':candidateText},file:'main.tex'};
 };
 t.control.compile=async()=>{
   builds++;
   if(t.control.holdInline)await t.control.holdInline();
   return {ok:true,build_id:'draft-'+builds};
 };
 t.control.prepare=async result=>({result,pdf:{destroy:async()=>{}},scale:1,pageCount:1,
   pages:[{number:1,shell,lines:[{...line,text:candidateText}]}]});
 t.run(`self.timers=[];
   setTimeout=(fn,delay)=>{const timer={fn,delay,canceled:false};self.timers.push(timer);return timer};
   clearTimeout=timer=>{if(timer)timer.canceled=true};`);
 const timers=t.run('self.timers');
 const auto=t.elements.get('auto');
 const edit=text=>{input.value=text;input.oninput({})};
 const nextInlineTimer=()=>timers.filter(timer=>timer.delay===650).at(-1);
 return {t,input,auto,edit,timers,nextInlineTimer,builds:()=>builds,original};
}

for(const firstFile of ['main.tex','notes.tex'])
test(`a committed ${firstFile} preview failure preserves and rebinds the unchanged sibling draft`,async()=>{
 const t=await probeSetup();
 const compile=t.elements.get('compile');
 const firstPassages={'main.tex':'Main passage.','notes.tex':'Included passage.'};
 const secondFile=firstFile==='main.tex'?'notes.tex':'main.tex';
 t.native.sources={...firstPassages,'custom.sty':'Style source'};
 const inlineFlow=text=>({range:[0,text.length],text,expected:text});
 const {buildInlineIndex}=await import('../web/core/inline-text.js');
 const shell={getBoundingClientRect:()=>({left:0,top:0,width:550,height:700})};
 const pageFor=(sources,file,number)=>({number,shell,lines:[
   {text:sources[file],page:number,x:20,y:32,width:190,height:12,baseline:42,runs:[{size:12}]},
 ]});
 const pagesFor=sources=>[pageFor(sources,firstFile,1),pageFor(sources,secondFile,2)];
 const groupsFor=sources=>[firstFile,secondFile].map(file=>inlineGroup(inlineFlow(sources[file]),file));
 const initial=t.run('state.view');
 initial.pages=pagesFor(t.native.sources);
 initial.inlineIndex=buildInlineIndex(initial,groupsFor(t.native.sources),t.native.sources);
 t.run(`snapshot=>{
   state.sources=snapshot.sources;state.saved=structuredClone(snapshot.sources);
   state.client=new DocumentClient(invoke,'test',snapshot,{changed:acceptDocument,failed:syncFailed});
   projectSessions.active.client=state.client;
   $('auto').checked=false;
   const template=$('inline-text');
   template.hidden=true;
   template.cloneNode=()=>Object.assign($('sibling-editor'),{removeAttribute(){},remove(){}});
   self.publishWorking=publishPrepared=(prepared,result)=>{
     state.pdf=prepared.pdf;state.result=result;state.view=prepared;state.compiled=state.revision;
   };
   publishPrepared=()=>{throw Error('Synthetic presentation failure')};
 }`)(t.native.snapshot());
 const plans=[];
 let builds=0,preparedSources=t.native.sources,omit=false;
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=async(name,args)=>name==='inline_flows'?
   groupsFor(args.sources).filter(({file})=>!omit||file!==secondFile):invoke(name,args);
 t.control.plan=async request=>{
   plans.push(request.file);
   return {file:request.file,sources:{...request.sources,[request.file]:request.content}};
 };
 t.control.compile=async({sources})=>{preparedSources=sources;return {ok:true,build_id:'draft-'+ ++builds}};
 t.control.prepare=async result=>({result,pdf:{destroy:async()=>{}},dispose(){},
   scale:1,pageCount:2,pages:pagesFor(preparedSources)});
 const edit=t.run(`(page,text)=>{
   openInlineEdit(page.lines[0],page,50);
   const context=inlineEditContext,input=context.surface.element;
   document.activeElement=input;
   input.value=text;input.oninput({});
   return context;
 }`);
 const first=edit(initial.pages[0],'First committed edit.');
 const sibling=edit(initial.pages[1],'Second pending edit.');
 await compile.onclick();
 assert.deepEqual(plans,[firstFile]);
 assert.equal(t.native.history.length,1);
 assert.equal(t.native.sources[firstFile],'First committed edit.');
 assert.equal(t.native.sources[secondFile],firstPassages[secondFile]);
 assert.equal(t.run('state.view'),initial);
 assert.equal(t.run('context=>inlineSessions.has(context)')(first),false);
 assert.equal(t.run('inlineEditContext'),sibling);
 assert.equal(sibling.surface.value,'Second pending edit.');

 t.run('publishPrepared=self.publishWorking');
 omit=true;
 await compile.onclick();
 assert.equal(builds,2);
 assert.equal(t.run('state.view'),initial);
 assert.match(t.elements.get('banner').textContent,/could not match this passage/);
 assert.equal(sibling.surface.value,'Second pending edit.');
 assert.deepEqual(plans,[firstFile]);
 omit=false;
 await compile.onclick();
 assert.equal(t.run('state.result.build_id'),'draft-3');
 assert.equal(sibling.entry.file,secondFile);
 assert.equal(sibling.previewRecovery,null);
 assert.equal(sibling.surface.value,'Second pending edit.');
 assert.equal(t.native.history.length,1);
 assert.deepEqual(plans,[firstFile]);
 await compile.onclick();
 assert.deepEqual(plans,[firstFile,secondFile]);
 assert.equal(t.native.history.length,2);
 assert.equal(t.native.sources[firstFile],'First committed edit.');
 assert.equal(t.native.sources[secondFile],'Second pending edit.');
});

test('Auto compile off keeps PDF typing and blur local until Compile',async()=>{
 const f=await pausedPDFDraft();
 f.auto.checked=false;
 f.edit('Updated source');
 assert.equal(f.nextInlineTimer(),undefined);
 f.t.run('document.activeElement=null');
 f.input.onblur();
 const blur=f.timers.find(timer=>timer.delay===0);
 blur.fn();
 assert.equal(f.nextInlineTimer(),undefined);
 assert.equal(await f.t.run('finishInlineEdit()'),false);
 assert.equal(f.builds(),0);
 assert.equal(f.t.native.sources['main.tex'],f.original);
 assert.equal(f.input.value,'Updated source');
 assert.match(f.t.elements.get('selection-hint').textContent,/waiting/i);
 await f.t.elements.get('compile').onclick();
 assert.equal(f.builds(),1);
 assert.equal(f.t.native.sources['main.tex'],'Updated source');
 assert.equal(f.t.native.history.length,1);
});

test('a read-only PDF hit releases the parked draft editing host and DOM selection',async()=>{
 const f=await pausedPDFDraft();
 f.auto.checked=false;
 f.input.onfocus?.();
 assert.equal(f.input.contentEditable,'plaintext-only');
 f.edit('Parked draft');
 const insideDraft={};
 f.input.contains=node=>node===insideDraft;
 const selection={anchorNode:insideDraft,focusNode:insideDraft,removeAllRanges(){
   this.anchorNode=null;
   this.focusNode=null;
 }};
 f.t.run('(selection)=>{document.getSelection=()=>selection;document.activeElement={className:"line-hit"}}')(selection);
 f.input.onblur();
 assert.equal(f.input.contentEditable,'false');
 assert.equal(selection.anchorNode,null);
 assert.equal(selection.focusNode,null);
 let prevented=false;
 f.input.onbeforeinput({isTrusted:true,inputType:'insertText',data:'X',preventDefault(){prevented=true}});
 assert.equal(prevented,true);
 assert.equal(f.input.value,'Parked draft');
 assert.equal(f.t.native.history.length,0);
 f.t.run('document.activeElement=$("inline-text")');
 f.input.onfocus();
 assert.equal(f.input.contentEditable,'plaintext-only');
 f.edit('Reopened draft');
 await f.t.elements.get('compile').onclick();
 assert.equal(f.t.native.sources['main.tex'],'Reopened draft');
 assert.equal(f.t.native.history.length,1);
});

test('a selection-only PDF passage resets a recycled editable host',async()=>{
 const f=await pausedPDFDraft();
 f.input.onfocus?.();
 assert.equal(f.input.contentEditable,'plaintext-only');
 f.t.run(`{
   const {entry}=inlineEditContext;
   closeInlineEdit(inlineEditContext);
   document.activeElement=null;
   entry.readOnly=true;
   const [page]=state.view.pages;
   openInlineEdit(page.lines[0],page,50);
 }`);
 assert.equal(f.input.hidden,false);
 assert.equal(f.input.contentEditable,'false');
 f.t.run('document.activeElement=$("inline-text")');
 f.input.onfocus();
 assert.equal(f.input.contentEditable,'false');
 assert.equal(f.input.value,f.original);
 assert.equal(f.t.native.history.length,0);
});

test('Compile refreshes a PDF whose inline edit was committed before publication failed',async()=>{
 const f=await pausedPDFDraft(),compile=f.t.elements.get('compile');
 f.auto.checked=false;
 f.t.run(`self.publishWorking=publishPrepared;
   publishPrepared=()=>{throw Error('Synthetic presentation failure')}`);
 f.edit('Updated source');
 await compile.onclick();
 assert.equal(f.t.native.sources['main.tex'],'Updated source');
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.t.run('state.result.build_id'),'last-good');
 assert.equal(f.t.run('fresh()'),false);
 assert.equal(f.t.run('hasInlineDrafts()'),false);
 assert.equal(f.input.hidden,true);
 assert.match(f.t.elements.get('banner').textContent,/applied to the source/);

 f.t.run('publishPrepared=self.publishWorking');
 await compile.onclick();
 assert.equal(f.t.run('state.result.build_id'),'draft-2');
 assert.equal(f.t.run('fresh()'),true);
 assert.equal(f.t.native.history.length,1);
});

for(const candidate of ['exact passage','missing passage','ineligible compiler output'])
test(`recovery refresh with ${candidate} preserves the newer draft until explicit Compile`,async()=>{
 const f=await pausedPDFDraft(),compile=f.t.elements.get('compile');
 f.auto.checked=false;
 const oldView=f.t.run('state.view');
 f.t.run(`self.publishWorking=publishPrepared;
   publishPrepared=()=>{throw Error('Synthetic presentation failure')}`);
 let started,release;
 const building=new Promise(resolve=>{started=resolve});
 f.t.control.holdInline=()=>new Promise(resolve=>{release=resolve;started()});
 f.edit('Updated source');
 const pending=compile.onclick();
 await building;
 const latest=f.original;
 f.edit(latest);
 release();
 await pending;
 assert.equal(f.t.native.sources['main.tex'],'Updated source');
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.t.run('state.result.build_id'),'last-good');
 assert.equal(f.input.value,latest);
 assert.equal(f.t.run('hasInlineDrafts()'),true);
 assert.match(f.t.run('inlineEditContext.error'),/applied to the source/);

 f.t.control.holdInline=null;
 const {flows,compile:build,prepare}=f.t.control;
 let prepared=0,disposed=0,destroyed=0,published=0;
 f.t.control.prepare=async result=>{
   prepared++;
   const view=await prepare(result);
   view.dispose=()=>{disposed++};
   view.pdf.destroy=async()=>{destroyed++};
   return view;
 };
 if(candidate==='missing passage')f.t.control.flows=()=>[];
 if(candidate==='ineligible compiler output')
   f.t.control.compile=async()=>({...await build(),verification_eligible:false});
 f.t.run('publishPrepared=self.publishWorking');
 f.t.run('publish=>{publishPrepared=(...args)=>{publish(args);self.publishWorking(...args)}}')(args=>{
   published++;
   assert.equal(args[2]?.preserveAnchor,true);
 });
 await compile.onclick();
 assert.equal(f.t.native.sources['main.tex'],'Updated source');
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.input.value,latest);
 assert.equal(f.t.run('hasInlineDrafts()'),true);

 if(candidate!=='exact passage'){
   assert.equal(published,0);
   assert.equal(f.t.run('state.result.build_id'),'last-good');
   assert.equal(f.t.run('state.view'),oldView);
   assert.equal(f.t.run('document.activeElement'),f.input);
   assert.ok(f.t.run('inlineEditContext.previewRecovery'));
   if(candidate==='missing passage'){
     assert.match(f.t.elements.get('banner').textContent,/could not match this passage/);
     assert.deepEqual([prepared,disposed,destroyed],[1,1,1]);
   }else{
     assert.deepEqual([prepared,disposed,destroyed],[0,0,0]);
   }
   f.t.control.flows=flows;
   f.t.control.compile=build;
   await compile.onclick();
 }
 assert.equal(published,1);
 assert.equal(f.t.run('state.result.build_id'),candidate==='exact passage'?'draft-2':'draft-3');
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.input.value,latest);
 assert.equal(f.t.run('inlineEditContext.entry.text'),'Updated source');
 assert.equal(f.t.run('inlineEditContext.previewRecovery'),null);
 f.t.run('publishPrepared=self.publishWorking');
 await compile.onclick();
 assert.equal(f.builds(),candidate==='exact passage'?3:4);
 assert.equal(f.t.native.sources['main.tex'],latest);
 assert.equal(f.t.native.history.length,2);
});

for(const cancel of [false,true])
test(`a held PDF composition ${cancel?'with Cancel retains the draft':'resumes recovery only after composition settles'}`,async()=>{
 const f=await pausedPDFDraft(),compile=f.t.elements.get('compile');
 const oldView=f.t.run('state.view');
 f.auto.checked=false;
 f.t.run(`self.publishWorking=publishPrepared;
   publishPrepared=()=>{throw Error('Synthetic presentation failure')}`);
 let onCommitBuild,finishCommitBuild;
 const commitBuilding=new Promise(resolve=>{onCommitBuild=resolve});
 f.t.control.holdInline=()=>new Promise(resolve=>{finishCommitBuild=resolve;onCommitBuild()});
 f.edit('Updated source');
 const commit=compile.onclick();
 await commitBuilding;
 f.edit('Updated source with a newer draft');
 finishCommitBuild();
 await commit;
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.t.native.sources['main.tex'],'Updated source');
 assert.ok(f.t.run('inlineEditContext.previewRecovery'));

 f.t.control.holdInline=null;
 f.t.run('publishPrepared=self.publishWorking');
 const prepare=f.t.control.prepare;
 let onRefreshPrepare,finishRefreshPrepare;
 const refreshPreparing=new Promise(resolve=>{onRefreshPrepare=resolve});
 f.t.control.prepare=async result=>{
   const view=await prepare(result);
   await new Promise(resolve=>{finishRefreshPrepare=resolve;onRefreshPrepare()});
   return view;
 };
 const refresh=compile.onclick();
 await refreshPreparing;
 const preedit='Updated source with a newer draft é';
 f.input.listeners.get('compositionstart')({isTrusted:true});
 f.input.value=preedit;
 f.input.oninput({isComposing:true});
 if(cancel)await f.t.elements.get('cancel-compile').onclick();
 f.t.control.prepare=prepare;
 finishRefreshPrepare();
 await refresh;

 assert.equal(f.t.run('state.view'),oldView);
 assert.equal(f.t.run('state.result.build_id'),'last-good');
 assert.equal(f.t.run('document.activeElement'),f.input);
 assert.equal(f.t.run('inlineEditContext.composing'),true);
 assert.equal(!!f.t.run('inlineEditContext.compileAfterComposition'),!cancel);
 assert.equal(f.input.value,preedit);
 assert.equal(f.t.native.history.length,1);

 f.input.listeners.get('compositionend')({isTrusted:true,data:'é'});
 await f.t.run('inlineEditContext.compositionEnd.fn()');
 assert.equal(f.t.run('inlineEditContext.composing'),false);
 assert.equal(f.input.value,preedit);
 assert.equal(f.t.native.sources['main.tex'],'Updated source');
 assert.equal(f.t.native.history.length,1);
 if(cancel){
   assert.equal(f.builds(),2);
   assert.equal(f.t.run('state.view'),oldView);
   await compile.onclick();
 }
 assert.equal(f.builds(),3);
 assert.equal(f.t.run('state.result.build_id'),'draft-3');
 assert.equal(f.t.run('inlineEditContext.previewRecovery'),null);
 assert.equal(f.t.native.history.length,1);
});

test('inline typing with an unknown commit status keeps its draft and blocks writes',async()=>{
 const f=await pausedPDFDraft(),compile=f.t.elements.get('compile');
 f.auto.checked=false;
 const invoke=f.t.native.invoke.bind(f.t.native);
 f.t.native.invoke=async(name,args)=>{
  const result=await invoke(name,args);
  if(name==='document_commit')throw Error('Synthetic acknowledgement loss');
  return result;
 };
 f.edit('Updated source');
 await compile.onclick();
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.t.run('state.client.error.name'),'CommitStatusUnknown');
 assert.equal(f.t.run('state.result.build_id'),'last-good');
 assert.equal(f.t.run('hasInlineDrafts()'),true);
 assert.equal(f.input.value,'Updated source');
 assert.equal(compile.disabled,true);
 assert.match(f.t.run('inlineEditContext.error'),/could not confirm/);
});

test('toggling Auto compile retires queued PDF edit callbacks and resumes the draft when enabled',async()=>{
 const f=await pausedPDFDraft();
 f.auto.checked=true;
 f.edit('Updated source');
 const stale=f.nextInlineTimer();
 assert.ok(stale);
 f.auto.checked=false;
 f.auto.onchange();
 assert.equal(stale.canceled,true);
 await stale.fn();
 assert.equal(f.builds(),0);
 assert.equal(f.t.native.sources['main.tex'],f.original);
 f.auto.checked=true;
 f.auto.onchange();
 const live=f.nextInlineTimer();
 assert.notEqual(live,stale);
 await stale.fn();
 assert.equal(live.canceled,false);
 await live.fn();
 assert.equal(f.builds(),1);
 assert.equal(f.t.native.sources['main.tex'],'Updated source');
});

test('Auto compile off stops a second PDF edit waiting behind in-flight verification',async()=>{
 const f=await pausedPDFDraft();
 f.auto.checked=true;
 let started,release;
 const pending=new Promise(resolve=>{started=resolve});
 f.t.control.holdInline=()=>new Promise(resolve=>{release=resolve;started()});
 f.edit('First update');
 const first=f.nextInlineTimer().fn();
 await pending;
 f.edit('Second update');
 const next=f.nextInlineTimer().fn();
 f.auto.checked=false;
 f.auto.onchange();
 f.t.control.holdInline=null;
 release();
 assert.equal(await first,true);
 assert.equal(await next,false);
 assert.equal(f.builds(),1);
 assert.equal(f.t.native.sources['main.tex'],'First update');
 assert.equal(f.input.value,'Second update');
 await f.t.elements.get('compile').onclick();
 assert.equal(f.builds(),2);
 assert.equal(f.t.native.sources['main.tex'],'Second update');
 assert.equal(f.input.hidden,false);
});

test('closing with paused PDF typing uses the usual save or discard decision',async()=>{
 const f=await pausedPDFDraft();
 f.auto.checked=false;
 f.edit('Pending history');
 f.t.run('closeController.closeWindow=async()=>{self.closeApproved=true}');
 let prevented=false;
 const closing=f.t.control.onClose({preventDefault(){prevented=true}});
 const dialog=f.t.elements.get('unsaved-close-dialog');
 assert.equal(prevented,true);
 assert.equal(dialog.open,true);
 dialog.returnValue='discard';
 dialog.listeners.get('close')();
 await closing;
 assert.equal(f.t.run('self.closeApproved'),true);
 assert.equal(f.t.native.sources['main.tex'],f.original);
 assert.equal(f.builds(),0);
});

test('Save verifies PDF edits with Auto compile off and preserves active PDF typing',async()=>{
 const f=await pausedPDFDraft();
 f.auto.checked=false;
 f.edit('Save this edit');
 const invoke=f.t.native.invoke.bind(f.t.native);
 let saved;
 f.t.native.invoke=async(name,args)=>{
   if(name!=='save_document')return invoke(name,args);
   saved=f.t.native.snapshot();
   assert.equal(args.revision,saved.revision);
   return {revision:saved.revision,recovery:saved.recovery};
 };
 await f.t.elements.get('save').onclick();
 assert.equal(f.builds(),1);
 assert.equal(saved.sources['main.tex'],'Save this edit');
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.input.hidden,false);
 assert.equal(f.t.run('document.activeElement'),f.input);

 f.edit('Save this edit too');
 assert.equal(f.t.native.sources['main.tex'],'Save this edit');
 assert.ok(f.t.run('hasInlineDrafts()'));
 f.t.run('document.activeElement=null');
 await f.t.elements.get('save').onclick();
 assert.equal(f.builds(),2);
 assert.equal(saved.sources['main.tex'],'Save this edit too');
 assert.equal(f.input.hidden,true);
});

async function pdfDraftFixture(){
 const t=await probeSetup();
 const original=t.native.sources['main.tex'];
 const line={text:original,page:1,x:20,y:32,width:150,height:12,baseline:42,runs:[{size:12}]};
 const shell={getBoundingClientRect:()=>({left:0,top:0,width:550,height:700})};
 const page={number:1,shell,lines:[line]};
 t.run('state.view').pages=[page];
 const {buildInlineIndex}=await import('../web/core/inline-text.js');
 t.control.flows=source=>[{range:[0,source.length],text:source,expected:source}];
 t.run('state.view').inlineIndex=buildInlineIndex(t.run('state.view'),[inlineGroup(t.control.flows(original)[0])],{'main.tex':original});
 const input=t.run("$('inline-text')");
 input.hidden=true;
 t.run('openInlineEdit')(line,page,50);
 t.run("document.activeElement=$('inline-text');publishPrepared=(prepared,result)=>{state.pdf=prepared.pdf;state.result=result;state.view=prepared;state.compiled=state.revision}");
 let candidateText,builds=0;
 t.control.plan=async request=>{
   candidateText=request.content;
   return {sources:{...request.sources,'main.tex':candidateText},file:'main.tex'};
 };
 t.control.compile=async()=>{
   builds++;
   return {ok:true,build_id:'draft-'+builds};
 };
 t.control.prepare=async result=>({result,pdf:{destroy:async()=>{}},scale:1,pageCount:1,
   pages:[{number:1,shell,lines:[{...line,text:candidateText}]}]});
 t.run(`self.timers=[];
   setTimeout=(fn,delay)=>{const timer={fn,delay,canceled:false};self.timers.push(timer);return timer};
   clearTimeout=timer=>{if(timer)timer.canceled=true};`);
 const edit=text=>{input.value=text;input.oninput({})};
 return {t,input,edit,builds:()=>builds,original};
}

async function clipboardPDFDraft(){
 const f=await pdfDraftFixture();
 const surface=f.t.run('inlineEditContext.surface');
 Object.defineProperty(surface,'selection',{get(){
   const [anchor,head]=f.input.range;
   return {anchor,head};
 }});
 surface.deleteSelection=()=>{
   const {anchor,head}=surface.selection;
   const start=Math.min(anchor,head),end=Math.max(anchor,head);
   f.input.range=[start,start];
   f.edit(f.input.value.slice(0,start)+f.input.value.slice(end));
   return true;
 };
 f.t.run('self.clipboard={};navigator={clipboard:self.clipboard}');
 const clipboard=f.t.run('self.clipboard');
 const select=(anchor,head)=>{f.input.range=[anchor,head]};
 const event=(data={})=>({isTrusted:true,preventDefault(){this.prevented=true},...data});
 return {...f,surface,clipboard,select,event};
}

function pdfMenuFixture(t) {
 const menu=t.run('pdfEditMenu'), doc=t.run('document');
 const {scroller,trigger}=menu;
 const box=()=>({left:900,top:610,bottom:630});
 Object.assign(menu.eventWindow,{innerWidth:960,innerHeight:640});
 Object.assign(menu.menu,{offsetWidth:240,offsetHeight:400});
 scroller.getBoundingClientRect=trigger.getBoundingClientRect=box;
 const key=(key,modifiers={})=>{
   const event={target:doc.activeElement,key,isTrusted:true,...modifiers,
     preventDefault(){this.defaultPrevented=true},stopPropagation(){this.stopped=true}};
   menu.keydown(event);
   return event;
 };
 return {menu,doc,scroller,trigger,key,box};
}

test('the PDF menu keeps keyboard focus and selection while navigating and copying',async()=>{
 const f=await clipboardPDFDraft();
 const {menu,doc,key,box,trigger}=pdfMenuFixture(f.t);
 f.input.getBoundingClientRect=box;
 f.select(8,0);
 let copied;
 f.clipboard.writeText=async text=>{copied=text};
 assert.equal(key('F10',{shiftKey:true}).defaultPrevented,true);
 assert.equal(trigger.getAttribute('aria-expanded'),'true');
 assert.equal(menu.menu.style.left,'720px');
 assert.equal(menu.menu.style.top,'240px');
 assert.equal(menu.menu.children.length,13);
 for(const item of menu.menu.children){
   assert.equal(item.getAttribute('role'),'menuitem');
   assert.ok(item.getAttribute('aria-keyshortcuts'));
 }
 assert.equal(doc.activeElement,f.input);
 assert.equal(menu.active.id,'pdf-append');
 assert.equal(key('ArrowDown').stopped,true);
 assert.equal(f.input.getAttribute('aria-activedescendant'),'pdf-copy-selection');
 key('End');
 assert.equal(menu.active,menu.items().at(-1));
 key('ArrowDown');
 assert.equal(menu.active,menu.items()[0]);
 key('ArrowUp');
 assert.equal(menu.active,menu.items().at(-1));
 key('Home');
 key('ArrowDown');
 assert.equal(key('Enter').defaultPrevented,true);
 assert.equal(copied,'Original');
 assert.equal(f.input.getAttribute('aria-activedescendant'),null);
 assert.equal(trigger.getAttribute('aria-expanded'),'false');
 assert.equal(doc.activeElement,f.input);
 assert.deepEqual(f.input.range,[8,0]);
 assert.equal(f.builds(),0);
});

test('right click and the primary Edit button preserve a PDF range and refuse an unavailable action',async()=>{
 const f=await clipboardPDFDraft();
 const {menu,doc,scroller,trigger,key}=pdfMenuFixture(f.t);
 f.select(0,8);
 let copies=0;
 f.clipboard.writeText=async()=>{copies++};
 const press=f.event({button:2});
 scroller.listeners.get('pointerdown')(press);
 assert.equal(press.prevented,true);
 const context=f.event({clientX:20,clientY:40});
 scroller.listeners.get('contextmenu')(context);
 assert.equal(context.prevented,true);
 const copy=menu.items().find(item=>item.id==='pdf-copy-selection');
 const click=f.event({button:0});
 copy.onpointerdown(click);
 assert.equal(click.prevented,true);
 await copy.onclick(click);
 menu.menu.listeners.get('click')();
 assert.equal(copies,1);
 const primary=f.event({button:0});
 trigger.onpointerdown(primary);
 assert.equal(primary.prevented,true);
 trigger.onclick();
 key('ArrowDown');
 assert.equal(menu.active,copy);
 f.select(0,0);
 f.t.run('updatePdfInputCommands()');
 assert.equal(copy.disabled,true);
 key(' ');
 assert.equal(copies,1);
 key('Escape');
 assert.equal(menu.owner,null);
 assert.equal(doc.activeElement,f.input);
 assert.equal(f.builds(),0);
});

test('the footer menu leaves its Edit button clickable for a second press',async()=>{
 const f=await clipboardPDFDraft();
 const {menu,doc,trigger}=pdfMenuFixture(f.t);
 f.select(0,8);
 trigger.onclick();
 assert.equal(trigger.getAttribute('aria-expanded'),'true');
 assert.equal(menu.menu.style.left,'720px');
 const top=parseFloat(menu.menu.style.top);
 assert.ok(top>=0 && top+menu.menu.offsetHeight<=trigger.getBoundingClientRect().top);
 assert.equal(doc.activeElement,f.input);
 trigger.onclick();
 assert.equal(trigger.getAttribute('aria-expanded'),'false');
 assert.equal(menu.owner,null);
 assert.equal(doc.activeElement,f.input);
 assert.deepEqual(f.input.range,[0,8]);
 assert.equal(f.builds(),0);
});

test('short windows scroll the Edit menu on the roomier side and reset its height on right click',async()=>{
 const t=await setup();
 const {menu,trigger,scroller}=pdfMenuFixture(t);
 menu.eventWindow.innerHeight=300;
 let box;
 trigger.getBoundingClientRect=()=>box;
 Object.defineProperty(menu.menu,'offsetHeight',{get:()=>Math.min(400,parseFloat(menu.menu.style.maxHeight)||400)});
 for(const [start,end,side] of [[178.5,202.5,'above'],[36.5,60.5,'below']]){
   box={left:12,top:start,bottom:end};
   trigger.onclick();
   const top=parseFloat(menu.menu.style.top), height=menu.menu.offsetHeight;
   assert.ok(height>0 && height<400 && top>=0 && top+height<=300);
   if(side==='above')assert.ok(top+height<=start);
   else assert.ok(top>=end);
   trigger.onclick();
 }
 scroller.listeners.get('contextmenu')({clientX:12,clientY:32,preventDefault(){}});
 assert.equal(menu.menu.style.maxHeight,'');
 menu.hide();
});

test('append and the menu are scoped to Type in PDF and never hijack search or composition',async()=>{
 const t=await setup();
 const {menu,doc,scroller,key}=pdfMenuFixture(t);
 const chord={ctrlKey:true,shiftKey:true};
 const find=t.run("$('pdf-query')");
 find.focus();
 assert.ok(!key('Enter',chord).defaultPrevented);
 assert.ok(!key('ContextMenu').defaultPrevented);
 scroller.focus();
 for(const mode of ['read','select']){
   t.run('setMode')(mode);
   assert.ok(!key('Enter',chord).defaultPrevented);
   assert.ok(!key('F10',{shiftKey:true}).defaultPrevented);
   assert.doesNotMatch(scroller.getAttribute('aria-keyshortcuts'),/Control\+Shift\+Enter/);
 }
 t.run("setMode('inline')");
 assert.match(scroller.getAttribute('aria-keyshortcuts'),/Shift\+F10 Control\+Shift\+Enter/);
 scroller.focus();
 for(const flag of ['altKey','metaKey','isComposing','repeat','defaultPrevented']){
   key('Enter',{...chord,[flag]:true});
   assert.ok(!t.run('state.dialog'));
 }
 assert.equal(key('ContextMenu').defaultPrevented,true);
 assert.equal(doc.activeElement,menu.menu);
 key('Escape');
 assert.equal(doc.activeElement,scroller);
 assert.equal(key('Enter',chord).stopped,true);
 assert.equal(t.run('state.dialog.kind'),'paragraph');
 assert.equal(doc.activeElement,t.elements.get('edit-text'));
 assert.equal(t.elements.get('edit-dialog').open,true);
});

test('Ctrl+T then Ctrl+W restores the same unsaved project and its history without closing it',async()=>{
 const t=await setup();
 t.run("state.project.name='Notes'; $('auto').checked=false; projectTabs.render(); editor.focus=()=>$('source').focus()");
 t.control.onEdit({changes:[{rangeOffset:0,rangeLength:0,text:'Changed '}]});
 await t.run('state.client.flush()');
 const session=t.run('projectSessions.active'),client=t.run('state.client'),view=t.run('state.view');
 const history=t.native.history.length;
 const press=key=>t.run('projectTabs').navigate({key,ctrlKey:true,preventDefault(){},stopPropagation(){}});
 press('t');
 assert.equal(t.run('homeLauncher.newTab'),true);
 assert.equal(t.run('document.activeElement'),t.elements.get('home-new'));
 assert.equal(t.run('projectTabs.activeButton.dataset.unsaved'),'true');
 press('w');
 assert.equal(t.run('homeLauncher.onHome'),false);
 assert.equal(t.run('projectSessions.active'),session);
 assert.equal(t.run('state.client'),client);
 assert.equal(t.run('state.view'),view);
 assert.equal(t.run('state.sources["main.tex"]'),'Changed Original source');
 assert.equal(t.run('dirty()'),true);
 assert.equal(t.native.history.length,history);
 assert.equal(t.run('document.activeElement'),t.elements.get('source'));
});

for (const operation of ['insert', 'replace', 'delete']) {
 test(`exact ${operation} refreshes after a committed PDF presentation failure`, async () => {
   const f = await clipboardPDFDraft();
   const compile = f.t.elements.get('compile');
   const context = f.t.run('inlineEditContext');
   f.t.elements.get('auto').checked = false;
   f.surface.insert = text => {
     const {anchor, head} = f.surface.selection;
     const start = Math.min(anchor, head);
     const end = Math.max(anchor, head);
     f.select(start + text.length, start + text.length);
     f.edit(f.input.value.slice(0, start) + text + f.input.value.slice(end));
     return true;
   };
   const requests = [];
   const plan = f.t.control.plan;
   f.t.control.plan = async request => {
     requests.push(request);
     return plan(request);
   };
   let startBuild, releaseBuild;
   const building = new Promise(resolve => { startBuild = resolve });
   const build = f.t.control.compile;
   f.t.control.compile = async () => {
     const result = await build();
     if (f.builds() === 1) {
       await new Promise(resolve => { releaseBuild = resolve; startBuild() });
     }
     return result;
   };
   f.t.run("self.publishWorking=publishPrepared;publishPrepared=()=>{throw Error('Synthetic presentation failure')}");
   const insertion = operation === 'insert';
   if (operation === 'delete') f.select(8, 3);
   else f.select(insertion ? 9 : 15, 9);
   if (operation === 'delete') {
     f.t.run('inlineKeydown')({key: 'Delete', preventDefault() {}}, context);
   } else {
     f.input.onpaste(f.event({clipboardData: {getData: () => 'marked'}}));
   }
   const accepted = operation === 'delete' ? 'Ori source' :
     insertion ? 'Original markedsource' : 'Original marked';
   assert.equal(f.input.value, accepted);
   const committing = compile.onclick();
   await Promise.race([building, committing.then(() => assert.fail('Exact edit did not reach the build'))]);
   const latest = 'Z' + accepted;
   f.edit(latest);
   releaseBuild();
   await committing;
   assert.equal(requests.length, 1);
   assert.equal(requests[0].action, operation === 'delete' ? 'delete_plain_range' : 'replace_plain_range');
   assert.equal(requests[0].expected, operation === 'delete' ? 'ginal' : insertion ? '' : 'source');
   assert.equal(f.t.native.sources['main.tex'], accepted);
   assert.equal(f.t.native.history.length, 1);
   assert.equal(f.t.run('state.result.build_id'), 'last-good');
   assert.equal(f.input.value, latest);

   f.t.run('publishPrepared=self.publishWorking');
   await compile.onclick();
   assert.equal(f.t.run('state.result.build_id'), 'draft-2');
   assert.equal(f.t.run('inlineEditContext.entry.text'), accepted);
   assert.equal(f.input.value, latest);
   assert.equal(requests.length, 1);
   assert.equal(f.t.native.history.length, 1);
   assert.equal(f.t.run('hasInlineDrafts()'), true);

   await compile.onclick();
   assert.equal(requests.length, 2);
   assert.equal(f.t.native.sources['main.tex'], latest);
   assert.equal(f.t.native.history.length, 2);
 });
}

test('PDF clipboard Copy emits logical plain text from a backward selection',async()=>{
 const f=await clipboardPDFDraft();
 f.select(15,8);
 const copied=[];
 const event=f.event({clipboardData:{setData:(type,text)=>copied.push({type,text})}});
 f.input.oncopy(event);
 assert.equal(event.prevented,true);
 assert.deepEqual(copied,[{type:'text/plain',text:' source'}]);
 assert.equal(f.input.value,f.original);
 assert.equal(f.t.native.history.length,0);
});


test('PDF clipboard Copy keeps mixed-direction and multiline text in logical order',async()=>{
 const f=await clipboardPDFDraft();
 const value='Start שלום\nمرحبا end';
 f.edit(value);
 f.select(value.length,0);
 const result=[];
 f.input.oncopy(f.event({clipboardData:{setData:(type,text)=>result.push([type,text])}}));
 assert.deepEqual(result,[['text/plain',value]]);
 assert.equal(f.builds(),0);
 assert.equal(f.t.native.history.length,0);
});

test('PDF clipboard Cut keeps the source if clipboard access fails',async()=>{
 const f=await clipboardPDFDraft();
 f.select(8,15);
 f.clipboard.writeText=async()=>{throw Error('permission denied')};
 const event=f.event();
 await f.input.oncut(event);
 assert.equal(event.prevented,true);
 assert.match(f.t.elements.get('toast').textContent,/Clipboard write failed/);
 assert.equal(f.input.value,f.original);
 assert.equal(f.builds(),0);
 assert.equal(f.t.native.history.length,0);
});

test('PDF clipboard Cut rechecks selection after the clipboard acknowledges the write',async()=>{
 const f=await clipboardPDFDraft();
 f.select(8,15);
 let complete;
 f.clipboard.writeText=text=>{assert.equal(text,' source');return new Promise(resolve=>{complete=resolve})};
 const cutting=f.input.oncut(f.event());
 assert.equal(f.input.value,f.original);
 f.select(0,8);
 complete();
 await cutting;
 assert.equal(f.input.value,f.original);
 assert.match(f.t.elements.get('toast').textContent,/selection changed/i);
 assert.equal(f.t.native.history.length,0);
});

test('PDF clipboard Cut keeps draft text when its native revision advances during copying',async()=>{
 const f=await clipboardPDFDraft();
 f.select(8,15);
 let finish;
 f.clipboard.writeText=()=>new Promise(resolve=>{finish=resolve});
 const cutting=f.input.oncut(f.event());
 f.t.run('state.revision++');
 finish();
 await cutting;
 assert.equal(f.input.value,f.original);
 assert.equal(f.t.native.history.length,0);
 assert.equal(f.builds(),0);
});

test('PDF clipboard Cut uses one verified source commit and Undo after a successful write',async()=>{
 const f=await clipboardPDFDraft();
 f.select(8,15);
 f.clipboard.writeText=async text=>assert.equal(text,' source');
 await f.input.oncut(f.event());
 assert.equal(f.input.value,'Original');
 assert.equal(f.t.native.sources['main.tex'],f.original);
 assert.equal(await f.t.run('flushInlineEdit(inlineEditContext)'),true);
 assert.equal(f.t.native.sources['main.tex'],'Original');
 assert.equal(f.t.native.history.length,1);
 await f.t.run("commands.run('undo')");
 assert.equal(f.t.native.sources['main.tex'],f.original);
});

test('PDF clipboard Cut reports copy-only completion if source verification refuses deletion',async()=>{
 const f=await clipboardPDFDraft();
 f.select(8,15);
 f.clipboard.writeText=async()=>{};
 f.t.control.plan=async()=>{throw Error('Cannot verify the source operation')};
 await f.input.oncut(f.event());
 assert.equal(await f.t.run('flushInlineEdit(inlineEditContext)'),false);
 assert.equal(f.t.native.sources['main.tex'],f.original);
 assert.equal(f.t.native.history.length,0);
 assert.match(f.t.elements.get('selection-hint').textContent,/Text copied\. The cut could not be verified/);
});

test('PDF clipboard Paste reads plain text, normalizes line endings, and uses the source planner',async()=>{
 const f=await clipboardPDFDraft();
 f.select(8,15);
 let pasted;
 f.t.control.plan=async request=>{
   pasted=request;
   throw Error('Test stops before the real planner escapes its input');
 };
 const literal='<b>\\input{chapter}</b> &\r\nשלום';
 const event=f.event({clipboardData:{getData(type){assert.equal(type,'text/plain');return literal}}});
 f.input.onpaste(event);
 assert.equal(event.prevented,true);
 assert.equal(f.input.value,'Original'+literal.replace('\r\n','\n'));
 assert.equal(await f.t.run('flushInlineEdit(inlineEditContext)'),false);
 assert.equal(pasted.plain,true);
 assert.equal(pasted.content,f.input.value);
 assert.equal(f.t.native.sources['main.tex'],f.original);
});

test('PDF clipboard Paste preserves selection text when there is no plain-text payload',async()=>{
 const f=await clipboardPDFDraft();
 f.select(8,15);
 const event=f.event({clipboardData:{getData(type){assert.equal(type,'text/plain');return ''}}});
 f.input.onpaste(event);
 assert.equal(event.prevented,true);
 assert.equal(f.input.value,f.original);
 assert.equal(f.builds(),0);
 assert.equal(f.t.native.history.length,0);
});


test('PDF clipboard Cut waits for an existing clipboard write before another cut',async()=>{
 const f=await clipboardPDFDraft();
 f.select(8,15);
 let finish,writes=0;
 f.clipboard.writeText=()=>new Promise(resolve=>{writes++;finish=resolve});
 const cutting=f.input.oncut(f.event());
 await f.input.oncut(f.event());
 assert.equal(writes,1);
 assert.equal(f.input.value,f.original);
 assert.match(f.t.elements.get('toast').textContent,/clipboard action is still running/);
 finish();
 await cutting;
 assert.equal(f.input.value,'Original');
});

test('ArrowDown follows the mapped column from the middle of a passage onto the next loaded page',async()=>{
 const t=await setup(),view=t.run('state.view'),viewport=t.elements.get('preview-scroll');
 Object.assign(viewport,{scrollTop:10,getBoundingClientRect:()=>({top:0,bottom:400})});
 const first={page:1,rows:[{line:{x:22,y:120,width:155,height:12}}]};
 const row={line:{x:24,y:30,width:110,height:10}};
 const second={page:2,rows:[row]};
 view.pages=[{number:2,shell:{getBoundingClientRect:()=>({top:430})}}];
 view.inlineIndex={entries:[first,second]};
 view.scale=1;
 const context={entry:first,composing:false,surface:{value:'First sentence',selection:{anchor:4,head:4},navigate:()=>({edgeX:55})}};
 t.run('self.destination=null;openInlineEdit=(line,page,x,{verticalX}={})=>{self.destination={line,page,x,verticalX};return true}');
 const event={key:'ArrowDown',preventDefault(){this.prevented=true}};
 t.run('inlineKeydown')(event,context);
 assert.equal(event.prevented,true);
 const destination=t.run('self.destination');
 assert.equal(destination.line,row.line);
 assert.equal(destination.page,view.pages[0]);
 assert.equal(destination.x,55);
 assert.equal(destination.verticalX,55);
 assert.equal(viewport.scrollTop,80);

 view.pages=[];
 const withoutPage={key:'ArrowDown',preventDefault(){this.prevented=true}};
 t.run('inlineKeydown')(withoutPage,context);
 assert.equal(withoutPage.prevented,undefined);
 assert.equal(viewport.scrollTop,80);

 view.inlineIndex=null;
 const stale={key:'ArrowDown',preventDefault(){this.prevented=true}};
 t.run('inlineKeydown')(stale,context);
 assert.equal(stale.prevented,undefined);
});

test('ArrowDown keeps the next row inside the PDF viewport within one edit surface',async()=>{
 const t=await setup(),view=t.run('state.view'),viewport=t.elements.get('preview-scroll');
 Object.assign(viewport,{scrollTop:20,getBoundingClientRect:()=>({top:0,bottom:400})});
 const page={number:2,shell:{getBoundingClientRect:()=>({top:365})}};
 view.scale=1;
 const preferredRow={line:{y:30.5,height:12}};
 const surface={page,preferredRow,navigate:()=>true};
 const event={key:'ArrowDown',preventDefault(){this.prevented=true}};
 t.run('inlineKeydown')(event,{entry:{},surface});
 assert.equal(event.prevented,true);
 assert.equal(viewport.scrollTop,28);
});

test('PDF pointer drag extends into adjacent plain text and can return to its own row',async()=>{
 const t=await setup(),seen=[];
 const raw='First\n\nSecond\n\nThird';
 const row=(text,y,page=1)=>({start:0,end:text.length,offsets:Array.from({length:text.length+1},(_,i)=>i),
   stops:Array.from({length:text.length+1},(_,i)=>10+i*10),line:{text,page,x:10,y,height:10}});
 const firstRow=row('First',10),secondRow=row('Second',35),thirdRow=row('Third',10,2);
 const entry=(r,start)=>({file:'main.tex',start,end:start+r.end,text:r.line.text,expected_source:raw,rows:[r]});
 const first=entry(firstRow,0),second=entry(secondRow,7),third=entry(thirdRow,15);
 const page={number:1,lines:[firstRow.line,secondRow.line]},nextPage={number:2,lines:[thirdRow.line]};
 t.run(`(first,second,third,seen)=>{
   const surface={element:{},value:first.text,offsetAt:(row,x)=>Math.min(row.end,Math.round((x-10)/10)),
     select(head,row,anchor){this.selection={head,anchor}},drawSelection(){}};
   const context={entry:first,surface};
   inlineSessions.add(context);inlineEditContext=context;document.activeElement=surface.element;
   state.mode='inline';
   state.view.inlineIndex={entries:[first,second,third],byLine:new Map(
     [first,second,third].map(entry=>[entry.rows[0].line,{entry,row:entry.rows[0]}]))};
   paintPdfTextRange=(owner,anchor,head,range,options)=>{
     pdfTextRange={owner,head,range,layers:new Map()};
     seen.push({text:range.text,reveal:options.reveal});
   };
 }`)(first,second,third,seen);
 const drag=t.run('openInlineEdit')(firstRow.line,page,30,{drag:true});
 assert.equal(drag(40,40),true);
 assert.deepEqual(seen.map(({text,reveal})=>[text,reveal]),[['rst\n\nSec',false]]);
 assert.equal(drag(40,39),true);
 assert.equal(seen.length,1);
 assert.equal(drag(30,15,nextPage),true);
 assert.equal(seen.at(-1).text,'rst\n\nSecond\n\nTh');
 assert.equal(drag(50,15),true);
 assert.equal(t.run('pdfTextRange'),null);
 assert.equal(t.run('inlineEditContext.surface.selection.anchor'),2);
 assert.equal(t.run('inlineEditContext.surface.selection.head'),4);
 assert.equal(t.native.history.length,0);
});
test('PDF drag follows two visual sides of the same logical offset',async()=>{
 const t=await setup(),selected=[];
 const text='aאבb';
 const row={start:0,end:text.length,line:{text,page:1,x:0,y:10,height:10},clusters:[
  {start:0,end:1,direction:'ltr',left:0,right:8},
  {start:2,end:3,direction:'rtl',left:10,right:18},
  {start:1,end:2,direction:'rtl',left:20,right:28},
  {start:3,end:4,direction:'ltr',left:30,right:38},
 ]};
 const entry={file:'main.tex',start:0,end:text.length,text,expected_source:text,rows:[row],bidiLayout:{}};
 const page={number:1,lines:[row.line]};
 t.run(`(entry,row,selected)=>{
  const surface={element:{},value:entry.text,offsetAt:()=>1,
    select(head,row,anchor,_column,affinity){this.selection={head,anchor};selected.push([head,anchor,affinity])},
    drawSelection(){}};
  const context={entry,surface};
  inlineSessions.add(context);inlineEditContext=context;document.activeElement=surface.element;
  state.mode='inline';state.view.inlineIndex={entries:[entry],byLine:new Map([[row.line,{entry,row}]])};
 }`)(entry,row,selected);
 const drag=t.run('openInlineEdit')(row.line,page,8,{drag:true});
 assert.equal(drag(28,15),true);
 assert.equal(drag(8,15),true);
 assert.equal(drag(8,15),true);
 assert.deepEqual(selected.map(value=>Array.from(value)),[[1,1,'trailing'],[1,1,'leading'],[1,1,'trailing']]);
 assert.equal(t.native.history.length,0);
});

test('Collapsing a PDF passage range preserves the chosen side of a soft wrap',async()=>{
 const t=await setup(),view=t.run('state.view');
 const first={start:0,end:4,offsets:[0,1,2,3,4],stops:[12,24,36,48,60],line:{page:1,x:12,y:25,height:10}};
 const next={start:4,end:8,offsets:[4,5,6,7,8],stops:[12,24,36,48,60],line:{page:1,x:12,y:38,height:10}};
 const entry={page:1,file:'main.tex',start:0,text:'abcdefgh',rows:[first,next]};
 const page={number:1};
 view.pages=[page];
 view.inlineIndex={bySource:new Map([['main.tex',new Map([[0,entry]])]])};
 const {event,context}=t.run(`(entry,next)=>{
   const context={entry,surface:{}},head={entry,offset:4,row:next};
   pdfTextRange={owner:context,view:state.view,revision:state.revision,head,range:{end:head},layers:new Map()};
   openInlineEdit=(line,page,x)=>{
     self.destination={line,page,x};
     inlineEditContext={entry,surface:{select(){},drawSelection(){}}};
     return true;
   };
   revealInlineRow=()=>{};
   return {context,event:{key:'ArrowDown',preventDefault(){this.prevented=true}}};
 }`)(entry,next);
 assert.equal(t.run('handlePdfRangeKey')(event,context),true);
 assert.equal(event.prevented,true);
 assert.equal(t.run('self.destination.line'),next.line);
 assert.equal(t.run('self.destination.x'),12);
});

test('a source revision change immediately clears a cross-passage PDF selection',async()=>{
 const t=await setup(),removed=[];
 t.run('removed=>{pdfTextRange={layers:new Map([[{}, {element:{remove:()=>removed.push(true)}}]])}}')(removed);
 t.run('source=>acceptDocument({...source,revision:source.revision+1})')(t.native.snapshot());
 assert.equal(t.run('pdfTextRange'),null);
 assert.deepEqual(removed,[true]);
 assert.doesNotMatch(t.elements.get('selection-hint').textContent,/Text selected/);
});

test('exact Backspace drafts locally with Auto compile off and sends exact selected LaTeX bytes only on request',async()=>{
 const t=await setup(),sent=[];
 const original='Quiet tail\r\n\r\nhead Quiet stays.';
 const entry={kind:'source',file:'main.tex',page:1,start:0,content:original,expected_source:original,
   text:'Quiet tail\nhead Quiet stays.',rows:[{start:0,line:{page:1,x:20,baseline:30,height:12}}]};
 const surface={value:entry.text,selection:{anchor:11,head:11},
   rowAt(){return entry.rows[0]},
   select(head,row,anchor){this.selection={anchor,head}},
   deleteSelection(){
     const {anchor,head}=this.selection;
     this.value=this.value.slice(0,anchor)+this.value.slice(head);
     this.selection={anchor,head:anchor};
   }};
 const context={entry,surface};
 t.run(`(context, sent) => {
   const { entry } = context;
   state.pdf = {};
   state.sources[entry.file] = entry.expected_source;
   state.view.inlineIndex = { entries: [entry], bySource: new Map([[entry.file, new Map([[entry.start, entry]])]]) };
   $('auto').checked = false;
   inlineSessions.add(context);
   textOperation = async (selection, options) => {
     sent.push({ selection, options });
     return false;
   };
 }`)(context,sent);
 let prevented=0;
 t.run('inlineKeydown')({key:'Backspace',preventDefault(){prevented++}},context);
 assert.equal(prevented,1);
 assert.equal(surface.value,'Quiet tailhead Quiet stays.');
 assert.equal(context.pendingPlainDelete.selection.content,'\r\n\r\n');
 assert.equal(await t.run('flushInlineEdit')(context,null,{automatic:true}),false);
 assert.equal(sent.length,0);
 surface.select(10,entry.rows[0],9);
 surface.deleteSelection();
 assert.equal(surface.value,'Quiet taihead Quiet stays.');
 await t.run('flushInlineEdit')(context);
 assert.equal(sent.length,1);
 assert.equal(sent[0].selection.content,'l\r\n\r\n');
 assert.equal(sent[0].options.content,surface.value);
 assert.equal(sent[0].options.inlinePolicy.exactDelete,true);
 assert.equal(sent[0].options.historySelection.anchor,12);
 assert.equal(t.run('state.sources["main.tex"]'),original);
 assert.ok(context.pendingPlainDelete);
});

test('repeated Delete uses its original draft caret after the user moves elsewhere',async()=>{
 const f=await clipboardPDFDraft(),calls=[];
 const context=f.t.run('inlineEditContext');
 context.entry.content=f.original;
 f.surface.rowAt=()=>context.entry.rows[0];
 f.surface.select=(head,_row,anchor=head)=>f.select(anchor,head);
 f.t.run('(calls)=>{$("auto").checked=false;textOperation=async(selection)=>{calls.push(selection);return false}}')(calls);
 f.select(8,8);
 f.input.onkeydown({key:'Backspace',preventDefault(){}});
 assert.equal(f.input.value,'Origina source');
 f.select(6,6);
 f.edit('Origin source');
 f.select(0,0);
 await f.t.run('flushInlineEdit')(context);
 assert.deepEqual(calls.map(selected=>selected.content),['al']);
 assert.equal(f.t.native.sources['main.tex'],f.original);
});

test('Arabic and Hebrew PDF key chords use the active project command dispatcher', async()=>{
 const f = await clipboardPDFDraft();
 const calls = [];
 f.t.run('calls => { commands.run = command => calls.push(command) }')(calls);
 const keys = [
   { key: '\u05d3', code: 'KeyS', ctrlKey: true },
   { key: '\u0626', code: 'KeyZ', ctrlKey: true, shiftKey: true },
   { key: '\u05d3', code: 'KeyS' },
   { key: '\u0626', code: 'KeyZ', ctrlKey: true, getModifierState: name => name === 'AltGraph' },
 ];
 for (const key of keys) f.input.onkeydown({ ...key, preventDefault() {} });
 assert.deepEqual(calls, ['save', 'redo']);
});

test('horizontal arrows leave an RTL passage through the correct logical neighbor',async()=>{
 const t=await setup();
 const {context,second,firstRow,thirdRow}=t.run(`
   const makeEntry=(text,direction)=>({text,rows:[{start:0,end:text.length,line:{runs:[{text,direction}]}}]});
   const first=makeEntry('Previous','ltr'),second=makeEntry('שלום','rtl'),third=makeEntry('Following','ltr');
   const surface={value:second.text,selection:{anchor:0,head:0},rowAt:()=>second.rows[0]};
   const context={entry:second,surface};
   state.view.inlineIndex={entries:[first,second,third]};
   focusMappedPdfPoint=point=>{globalThis.destination=point;return true};
   ({context,second,firstRow:first.rows[0],thirdRow:third.rows[0]});
 `);
 const key=key=>({key,preventDefault(){this.prevented=true}});
 const handle=t.run('inlineKeydown');
 const leftFirst=key('ArrowLeft');
 handle(leftFirst,context);
 assert.equal(leftFirst.prevented,undefined);
 assert.equal(t.run('globalThis.destination'),undefined);
 const rightFirst=key('ArrowRight');
 handle(rightFirst,context);
 assert.equal(rightFirst.prevented,true);
 assert.equal(t.run('destination.row'),firstRow);
 assert.equal(t.run('destination.offset'),firstRow.end);
 context.surface.selection={anchor:second.text.length,head:second.text.length};
 const leftLast=key('ArrowLeft');
 handle(leftLast,context);
 assert.equal(leftLast.prevented,true);
 assert.equal(t.run('destination.row'),thirdRow);
 assert.equal(t.run('destination.offset'),thirdRow.start);
 assert.equal(t.native.history.length,0);
});

test('repainting a virtual PDF page redraws the same source range with updated glyph stops',async()=>{
 const t=await setup();
 t.run(`
   const row={start:0,end:5,offsets:[0,1,2,3,4,5],stops:[10,20,30,40,50,60],line:{y:20,height:10}};
   const entry={page:2,rows:[row]};
   const element={replaceChildren(...marks){this.marks=marks}};
   const page={number:2,shell:{append(element){element.parentNode=this}}};
   const view=state.view;
   pdfTextRange={view,scale:view.scale,revision:state.revision,layers:new Map([[row,{element,from:2,to:4}]]),
     partsByPage:new Map([[2,[{rows:entry.rows,from:2,to:4}]]])};
   restoreInlineRangePage(view,page);
   globalThis.beforeRepaint={...element.marks[0].style};
   row.stops=[10,18,28,40,65,70];
   element.parentNode=null;
   restoreInlineRangePage(view,page);
   globalThis.afterRepaint={...element.marks[0].style};
   globalThis.reattached=element.parentNode===page.shell;
   pdfTextRange=null;
   const surface={page,element:{},drawSelection(){globalThis.redrawnCaret=true}};
   inlineEditContext={surface};
   document.activeElement=surface.element;
   restoreInlineRangePage(view,page);
 `);
 assert.equal(t.run('beforeRepaint.left'), '30px');
 assert.equal(t.run('beforeRepaint.width'), '20px');
 assert.equal(t.run('afterRepaint.left'), '28px');
 assert.equal(t.run('afterRepaint.width'), '37px');
 assert.equal(t.run('reattached && redrawnCaret'),true);
});

test('keyboard selection crosses a natural page break and paints only mounted pages',async()=>{
 const t=await setup();
 t.run(`
   document.createElement=()=>({style:{},parentNode:null,setAttribute(){},
     replaceChildren(...marks){this.marks=marks},remove(){this.parentNode=null}});
   const shell=()=>({append(element){element.parentNode=this}});
   const page1={number:1,shell:shell(),paintedVersion:0},page2={number:2,shell:shell(),paintedVersion:-1};
   const first={start:0,end:5,offsets:[0,1,2,3,4,5],stops:[10,20,30,40,50,60],
     line:{text:'First',x:10,y:75,height:10,page:1}};
   const next={start:6,end:12,offsets:[6,7,8,9,10,11,12],stops:[10,20,30,40,50,60,70],
     line:{text:'Second',x:10,y:20,height:10,page:2}};
   const entry={multiPage:true,page:1,text:'First Second',file:'main.tex',start:0,end:12,rows:[first,next],
     expected_source:'First Second',rowsByPage:new Map([[1,[first]],[2,[next]]])};
   const surface={selection:{anchor:2,head:2},page:page1,rowAt:offset=>offset<6?first:next,affinityAt:()=>null,clearSelection(){}};
   const context={entry,surface};
   state.view.pages=[page1,page2];state.view.lazy=true;
   state.view.inlineIndex={entries:[entry]};
   revealInlineRow=(page,line)=>{globalThis.revealed=page.number===line.page?page.number:null};
   const event={key:'ArrowDown',shiftKey:true,preventDefault(){this.prevented=true}};
   globalThis.selected=handlePdfRangeKey(event,context)&&event.prevented;
   globalThis.firstPaint=pdfTextRange.layers.size;
   globalThis.copied=null;
   copyInlineText({preventDefault(){},clipboardData:{setData(type,text){globalThis.copied=text}}},context);
   restoreInlineRangePage(state.view,page2);
   globalThis.repainted=pdfTextRange.layers.get(next).element.parentNode===page2.shell;
   releaseInlineRangePage(state.view,page2);
   globalThis.released=pdfTextRange.layers.size;
   const backspace={key:'Backspace',preventDefault(){this.prevented=true}};
   inlineKeydown(backspace,context);
   globalThis.preventedEdit=backspace.prevented;
   focusMappedPdfPoint=point=>{globalThis.collapsedPage=point.row.line.page;return true};
   handlePdfRangeKey({key:'ArrowDown',preventDefault(){}},context);
 `);
 assert.equal(t.run('selected'),true);
 assert.equal(t.run('revealed'),2);
 assert.equal(t.run('firstPaint'),1);
 assert.equal(t.run('copied'),'rst Se');
 assert.equal(t.run('repainted'),true);
 assert.equal(t.run('released'),1);
 assert.equal(t.run('preventedEdit'),true);
 assert.equal(t.run('collapsedPage'),2);
 assert.equal(t.native.history.length,0);
});

for(const presentationFailed of [false,true])test(presentationFailed
 ?'a committed PDF deletion across pages releases its draft after publication fails'
 :'a PDF delete across two mapped pages waits for Compile with Auto compile off',async()=>{
 const t=await setup();
 const raw='Left tail\r\n\r\nhead right.';
 const {context,event}=t.run(`(raw,presentationFailed)=>{
   const make=(text,start,page)=>({kind:'source',file:'main.tex',start,end:start+text.length,
     text,content:text,expected_source:raw,page,rows:[{start:0,line:{page}}]});
   const first=make('Left tail',0,1),second=make('head right.',first.end+2,2);
   const surface={value:second.text,selection:{anchor:5,head:5},element:{}};
   const owner={entry:second,surface};
   inlineSessions.add(owner);inlineEditContext=owner;
   state.sources['main.tex']=raw;
   const index={entries:[first,second],bySource:new Map()};
   state.view.inlineIndex=index;
   state.mode='inline';$('auto').checked=false;
   const anchor={entry:second,offset:5},head={entry:first,offset:5};
   pdfTextRange={owner,anchor,head,view:state.view,revision:state.revision,range:inlineRangeParts(index,anchor,head),layers:new Map()};
   textOperation=async(selection,options)=>{
     globalThis.deleteAttempt={selection,options};
     if(presentationFailed)throw new CommittedPresentationFailure(Error('Synthetic presentation failure'));
     return true;
   };
   closeInlineEdit=item=>{inlineSessions.delete(item);if(inlineEditContext===item)inlineEditContext=null};
   const event={key:'Delete',preventDefault(){this.prevented=true}};
   return {context:owner,event};
 }`)(raw,presentationFailed);
 t.run('inlineKeydown')(event,context);
 assert.equal(event.prevented,true);
 assert.equal(t.run('globalThis.deleteAttempt'),undefined);
 assert.equal(t.run('hasInlineDrafts()'),true);
 assert.equal(await t.run('flushInlineEdit')(context,null,{automatic:true}),false);
 assert.equal(t.run('globalThis.deleteAttempt'),undefined);
 assert.equal(await t.run('flushInlineEdit')(context),!presentationFailed);
 const {selection,options}=t.run('deleteAttempt');
 assert.equal(selection.content,'tail\r\n\r\nhead ');
 assert.equal(options.content,'Left right.');
 assert.equal(options.inlinePolicy.deleteEndPage,2);
 assert.deepEqual({...options.historySelection},{file:'main.tex',anchor:16,head:5});
 assert.equal(context.pendingAdjacentDelete,null);
 assert.equal(t.run('hasInlineDrafts()'),false);
});

for(const history of ['current','aborted','none'])
test(`PDF preparation with ${history} history requests only the relevant directional pages`,async()=>{
 const t=await setup(),requested=[];
 const nativeInvoke=t.native.invoke.bind(t.native);
 t.native.invoke=async(name,args)=>{
  if(name==='inline_glyphs'){
   requested.push(args.page);
   return {glyphs:[]};
  }
  return nativeInvoke(name,args);
 };
 t.control.flows=source=>[{range:[0,source.length],text:source,expected:source}];
 t.control.prepare=async result=>({
  result,pdf:{destroy:async()=>{}},pageCount:5,
  pages:Array.from({length:5},(_,index)=>({number:index+1,lines:[]})),dispose(){}
 });
 t.run(`history=>{
   const candidate=(file,range)=>({file,flow:{range}});
   findBidiCandidates=()=>new Map([
    [1,[candidate('main.tex',[0,3])]],
    [2,[candidate('main.tex',[7,11])]],
    [3,[candidate('custom.sty',[14,19])]],
    [4,[candidate('main.tex',[14,19])]],
    [5,[candidate('main.tex',[21,26])]]
   ]);
   if(history==='none')return;
   const controller=new AbortController();
   if(history==='aborted')controller.abort();
   pdfHistorySelection={controller,source:{file:'main.tex',anchor:16,head:9},
     identity:sessionIdentity(state),client:state.client,focus:document.activeElement};
 }`)(history);
 await t.run("compile('manual')");
 assert.equal(t.run('state.result.build_id'),'new-pdf');
 assert.deepEqual(requested,history==='current'?[1,2,4]:[1]);
});

for(const condition of ['current','composing','focus-left','source-changed'])
test(`a verified publication prepares only the eligible directional page when ${condition}`,async()=>{
 const t=await setup(),requested=[];
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=(name,args)=>{
  if(name==='inline_glyphs'){
   requested.push(args.page);
   return Promise.resolve({glyphs:[]});
  }
  return invoke(name,args);
 };
 t.control.flows=source=>[{range:[0,source.length],text:source,expected:source}];
 t.control.prepare=async result=>({result,pdf:{destroy:async()=>{}},pageCount:5,
  pages:Array.from({length:5},(_,index)=>({number:index+1,lines:[]})),dispose(){}});
 t.run(`condition=>{
  const text='AאB';
  const entry={file:'main.tex',start:0,end:3,text,expected_source:state.sources['main.tex'],rows:[{clusters:[]}]};
  const element={};
  inlineEditContext={entry,composing:condition==='composing',surface:{element,value:text}};
  document.activeElement=condition==='focus-left'?{}:element;
  findBidiCandidates=()=>new Map([
   [1,[{file:entry.file,flow:{range:[4,7],text}}]],
   [3,[{file:entry.file,flow:{range:[0,3],text}}]],
   [4,[{file:entry.file,flow:{range:[9,12],text}}]],
   [5,[{file:'custom.sty',flow:{range:[0,3],text}}]],
  ]);
  self.proposed={...state.sources,'custom.sty':'Other file changed'};
  if(condition==='source-changed')self.proposed['main.tex']='Focused file changed';
 }`)(condition);
 assert.equal(await t.run('commitCurrentBuild(self.proposed)'),true);
 assert.deepEqual(requested,condition==='current'?[1,3]:[1]);
 assert.equal(t.native.history.length,1);
});

for(const cancelled of [false,true]){
 test(cancelled?'PDF Undo respects newer input while its page is loading':'PDF Undo restores the exact prior backward range',async()=>{
  const t=await setup();
  const raw='First line';
  const {view,restore,complete}=t.run(`raw=>{
    state.sources['main.tex']=raw;
    state.mode='inline';
    const row={start:0,end:raw.length,offsets:Array.from({length:raw.length+1},(_,i)=>i),line:{page:1}};
    const entry={file:'main.tex',start:0,end:raw.length,text:raw,content:raw,expected_source:raw,page:1,rows:[row]};
    const view=state.view,controller=new AbortController();
    view.inlineIndex={entries:[entry],bySource:new Map([['main.tex',new Map([[0,entry]])]])};
    view.lazy=true;
    let complete;
    view.ensurePage=()=>new Promise(resolve=>{complete=resolve});
    const restore={controller,source:{file:'main.tex',anchor:8,head:2},identity:sessionIdentity(state),
      client:state.client,focus:document.activeElement};
    pdfHistorySelection=restore;
    homeLauncher.onHome=false;
    focusMappedPdfPoint=point=>{
      inlineEditContext={entry:point.entry,surface:{select:(head,row,anchor)=>{globalThis.selectedHistory={head,anchor}},
        drawSelection(){}}};
      return true;
    };
    return {view,restore,complete:()=>complete()};
  }`)(raw);
  const work=t.run('restorePdfHistorySelection()');
  if(cancelled)restore.controller.abort();
  complete();
  await work;
  const observed=t.run('globalThis.selectedHistory');
  if(cancelled)assert.equal(observed,undefined);
  else assert.deepEqual({...observed},{head:2,anchor:8});
  assert.equal(t.run('pdfHistorySelection'),null);
  assert.equal(t.run('state.view'),view);
 });
}

test('a completely erased PDF paragraph commits the exact deletion and reopens at its surviving neighbor',async()=>{
 const t=await setup(),requests=[];
 const raw='Before.\r\n\r\nQuiet text.\r\n\r\nAfter.';
 const context=t.run(String.raw`(raw,requests)=>{
   const texts=['Before.','Quiet text.','After.'];
   const caret=8;
   const entry={kind:'source',file:'main.tex',page:1,start:0,text:texts.join('\n'),content:raw,expected_source:raw,
     rows:[{start:0,line:{page:1}},{start:8,line:{page:1}},{start:20,line:{page:1}}]};
   const surface={element:$('inline-text'),value:entry.text,selection:{anchor:19,head:caret},
     deleteSelection(expected){this.value=expected;this.selection={anchor:caret,head:caret}}};
   const context={entry,surface};
   inlineSessions.add(context);inlineEditContext=context;document.activeElement=surface.element;
   state.sources['main.tex']=raw;$('auto').checked=false;
   state.view.inlineIndex = { entries: [entry], bySource: new Map([[entry.file, new Map([[entry.start, entry]])]]) };
   const target={entry:{file:'main.tex'},offset:7};
   textOperation=async(selection,options)=>{requests.push({selection,options});state.sources['main.tex']=raw.replace('Quiet text.','');return true};
   state.view.caretAfterDeletion=target;
   closeInlineEdit=item=>inlineSessions.delete(item);
   focusMappedPdfPoint=point=>{self.focused=point===target;return true};
   return context;
 }`)(raw,requests);
 t.run('inlineKeydown')({key:'Delete',preventDefault(){}},context);
 assert.equal(await t.run('flushInlineEdit')(context,null,{automatic:true}),false);
 assert.equal(requests.length,0);
 assert.equal(await t.run('flushInlineEdit')(context),true);
 assert.equal(requests.length,1);
 assert.equal(requests[0].selection.content,'Quiet text.');
 assert.equal(requests[0].options.content,'');
 assert.equal(requests[0].options.inlinePolicy.emptyPlainParagraph,true);
 assert.equal(requests[0].options.inlinePolicy.caretAfter,7);
 assert.equal(t.run('self.focused'),true);
});

test('a PDF deletion draft cannot publish after its passage mapping is replaced', async () => {
  const fixture = await clipboardPDFDraft();
  const { t } = fixture;
  const context = t.run('inlineEditContext');
  t.elements.get('auto').checked = false;
  fixture.select(8, 3);
  t.run('inlineKeydown')({ key: 'Delete', preventDefault() {} }, context);
  const draft = fixture.surface.value;
  assert.notEqual(draft, fixture.original);

  t.run(`{
    const { entry } = inlineEditContext;
    state.view.inlineIndex.bySource.get(entry.file).set(entry.start, { ...entry });
  }`);
  assert.equal(await t.run('flushInlineEdit')(context), false);
  assert.equal(fixture.builds(), 0);
  assert.equal(fixture.surface.value, draft);
  assert.equal(t.run('state.sources["main.tex"]'), fixture.original);
});

async function browserCompositionHandoff(){
 const f=await clipboardPDFDraft();
 const context=f.t.run('inlineEditContext');
 f.t.elements.get('auto').checked=false;
 f.input.onfocus();
 f.select(15,9);
 f.input.listeners.get('compositionstart')(f.event());
 const preedit=text=>{
   f.input.value='Original '+text;
   f.select(f.input.value.length,f.input.value.length);
   f.input.oninput(f.event({isComposing:true,inputType:'insertCompositionText',data:text}));
 };
 const end=(data,trust=false)=>f.input.listeners.get('compositionend')(f.event({isTrusted:trust,data}));
 const blur=trust=>{
   f.t.run('document.activeElement={className:"line-hit"}');
   f.input.onblur({isTrusted:trust});
 };
 preedit('café');
 return {f,context,preedit,end,blur};
}

for(const blurFirst of [false,true])
test(`a corroborated nonempty PDF composition ends with trusted blur ${blurFirst?'before':'after'} the end event`,async()=>{
 const {f,context,end,blur}=await browserCompositionHandoff();
 if(blurFirst)blur(true);
 end('café');
 if(!blurFirst)blur(true);
 assert.equal(context.composing,true);
 assert.ok(context.compositionEnd);
 await context.compositionEnd.fn();
 assert.equal(context.composing,false);
 assert.equal(f.input.contentEditable,'false');
 assert.equal(f.input.value,'Original café');
 assert.equal(context.pendingReplacement.change.selection.content,'source');
 assert.equal(f.t.native.history.length,0);
 await f.t.elements.get('compile').onclick();
 assert.equal(f.t.native.sources['main.tex'],'Original café');
 assert.equal(f.t.native.history.length,1);
});

for(const missing of ['still focused','synthetic blur','mismatched preedit','changed preedit'])
test(`an untrusted nonempty PDF composition end with ${missing} remains provisional`,async()=>{
 const {f,context,preedit,end,blur}=await browserCompositionHandoff();
 end(missing==='mismatched preedit'?'other':'café');
 if(missing!=='still focused')blur(missing!=='synthetic blur');
 if(missing==='changed preedit')preedit('cafés');
 await context.compositionEnd?.fn();
 assert.equal(context.composing,true);
 assert.equal(f.t.native.history.length,0);
 assert.equal(f.input.value,'Original '+(missing==='changed preedit'?'cafés':'café'));
});

test('an untrusted PDF composition end cannot supersede a queued trusted completion',async()=>{
 const {f,context,end}=await browserCompositionHandoff();
 end('café',true);
 const trusted=context.compositionEnd;
 end('café');
 assert.equal(context.compositionEnd,trusted);
 await trusted.fn();
 assert.equal(context.composing,false);
 assert.equal(f.input.value,'Original café');
});

test('PDF composition settles late input once and keeps the original range for Undo',async()=>{
 const f=await clipboardPDFDraft(),calls=[];
 const context=f.t.run('inlineEditContext');
 const raw='First tail\r\n\r\nhead Second';
 Object.assign(context.entry,{text:'First tail\nhead Second',content:raw,expected_source:raw,start:0});
 f.t.run('(raw,calls)=>{state.sources["main.tex"]=raw;$("auto").checked=false;'+
   'textOperation=async(selection,options)=>{calls.push({selection,options});return false}}')(raw,calls);
 f.input.value=context.entry.text;
 f.select(16,6);
 f.input.listeners.get('compositionstart')(f.event());
 f.input.value='First מרSecond';
 f.input.oninput({isComposing:true});
 assert.equal(context.pendingReplacement,undefined);
 f.input.listeners.get('compositionend')({isTrusted:false,data:'מר'});
 assert.equal(context.composing,true);
 assert.equal(f.t.run('self.timers.some(timer=>timer.delay===0&&!timer.canceled)'),false);
 assert.equal(await f.t.run('flushInlineEdit')(context),false);
 f.input.listeners.get('compositionend')(f.event({data:'מְר'}));
 f.input.value='First מְרSecond';
 f.input.oninput({isComposing:false});
 assert.equal(context.composing,true);
 f.t.run('self.timers.find(timer=>timer.delay===0&&!timer.canceled).fn()');
 assert.equal(context.composing,false);
 const settledTimers=f.t.run('self.timers.length');
 f.input.listeners.get('compositionend')(f.event({data:'מְר'}));
 assert.equal(f.t.run('self.timers.length'),settledTimers);
 assert.deepEqual(calls,[]);
 assert.equal(await f.t.run('flushInlineEdit')(context),false);
 assert.equal(calls.length,1);
 assert.equal(calls[0].selection.content,'tail\r\n\r\nhead ');
 assert.equal(calls[0].options.content,'First מְרSecond');
 assert.equal(calls[0].options.inlinePolicy.exactReplacement,true);
 assert.deepEqual({...calls[0].options.historySelection},{file:'main.tex',anchor:17,head:6});
 assert.equal(f.input.value,'First מְרSecond');
 assert.equal(f.t.native.history.length,0);
});

test('PDF composition cancellation restores any selected text removed provisionally',async()=>{
 const f=await clipboardPDFDraft();
 const context=f.t.run('inlineEditContext');
 f.select(15,9);
 context.surface.rowAt=()=>context.entry.rows[0];
 context.surface.select=(head,_row,anchor)=>f.select(anchor,head);
 f.input.listeners.get('compositionstart')(f.event());
 f.input.value=f.original.slice(0,9)+f.original.slice(15);
 f.input.oninput({isComposing:true});
 f.input.listeners.get('compositionend')(f.event({data:''}));
 f.t.run('self.timers.find(timer=>timer.delay===0&&!timer.canceled).fn()');
 assert.equal(f.input.value,f.original);
 assert.deepEqual(f.input.range,[15,9]);
 assert.equal(context.pendingReplacement,undefined);
 assert.equal(f.t.run('hasInlineDrafts()'),false);
 assert.equal(f.builds(),0);
});

for(const canceled of [false,true])test(canceled
 ?'canceling Compile during PDF composition leaves the settled draft available'
 :'manual Compile during PDF composition submits the settled draft once with Auto compile off',async()=>{
 const f=await clipboardPDFDraft(),requests=[];
 const context=f.t.run('inlineEditContext');
 f.t.run(`requests=>{
   $('auto').checked=false;
   state.client.cancel=async()=>{self.cancelledNative=true};
   textOperation=async(selection,options)=>{requests.push({selection,options});return false};
 }`)(requests);
 f.select(9,9);
 f.input.listeners.get('compositionstart')(f.event());
 f.input.value=f.original.slice(0,9)+'e'+f.original.slice(9);
 f.input.oninput({isComposing:true});
 await f.t.elements.get('compile').onclick();
 await f.t.elements.get('compile').onclick();
 const cancel=f.t.elements.get('cancel-compile');
 assert.equal(cancel.disabled,false);
 assert.equal(f.t.elements.get('compile-state').textContent,'Compile queued');
 assert.equal(requests.length,0);
 assert.equal(f.t.run('state.result.build_id'),'last-good');

 if(canceled){
  await cancel.onclick();
  assert.equal(cancel.disabled,true);
  assert.equal(context.composing,true);
  assert.equal(f.t.run('self.cancelledNative'),undefined);
 }
 f.input.listeners.get('compositionend')(f.event({data:'é'}));
 const final=f.original.slice(0,9)+'é'+f.original.slice(9);
 f.input.value=final;
 f.input.oninput({isComposing:false});
 assert.equal(requests.length,0);
 await f.t.run('self.timers.find(timer=>timer.delay===0&&!timer.canceled).fn()');
 assert.equal(requests.length,canceled?0:1);
 assert.equal(cancel.disabled,true);
 if(canceled){
  assert.equal(context.pendingReplacement.change.text,final);
  await f.t.elements.get('compile').onclick();
  assert.equal(requests.length,1);
 }
 assert.equal(requests[0].selection.start,9);
 assert.equal(requests[0].selection.end,9);
 assert.equal(requests[0].options.content,final);
 assert.equal(requests[0].options.inlinePolicy.exactReplacement,true);
 assert.equal(context.composing,false);
 assert.equal(context.pendingReplacement.change.text,final);
 assert.equal(f.input.value,final);
 assert.equal(f.t.run('state.result.build_id'),'last-good');
 assert.equal(f.t.native.history.length,0);
});

test('WebView cancellation restores the backward selection after trusted empty composing input',async()=>{
 const f=await clipboardPDFDraft();
 const context=f.t.run('inlineEditContext');
 f.select(15,9);
 context.surface.rowAt=()=>context.entry.rows[0];
 context.surface.select=(head,_row,anchor)=>f.select(anchor,head);
 f.input.listeners.get('compositionstart')(f.event());
 f.input.value=f.original.slice(0,9)+'caf';
 f.input.oninput(f.event({isComposing:true,inputType:'insertCompositionText',data:'caf'}));
 f.input.listeners.get('compositionend')({isTrusted:false,data:''});
 assert.equal(context.composing,true,'an uncorroborated end must leave the preedit alone');
 assert.equal(f.input.value,f.original.slice(0,9)+'caf');
 assert.equal(f.t.run('self.timers.some(timer=>timer.delay===0&&!timer.canceled)'),false);
 f.input.value=f.original.slice(0,9);
 f.input.oninput(f.event({isComposing:true,inputType:'insertCompositionText',data:null}));
 f.input.listeners.get('compositionend')({isTrusted:false,data:''});
 f.t.run('self.timers.find(timer=>timer.delay===0&&!timer.canceled).fn()');
 assert.equal(context.composing,false);
 assert.equal(f.input.value,f.original);
 assert.deepEqual(f.input.range,[15,9]);
 assert.equal(context.pendingComposition,undefined);
 assert.equal(f.t.run('hasInlineDrafts()'),false);
 assert.equal(f.builds(),0);
 assert.equal(f.t.native.history.length,0);
});

test('closing an inline PDF editor detaches its composition listeners',async()=>{
 const f=await clipboardPDFDraft();
 assert.equal(typeof f.input.listeners.get('compositionstart'),'function');
 assert.equal(typeof f.input.listeners.get('compositionend'),'function');
 f.t.run('closeInlineEdit(inlineEditContext)');
 assert.equal(f.input.listeners.has('compositionstart'),false);
 assert.equal(f.input.listeners.has('compositionend'),false);
});

test('PDF composition at a collapsed caret keeps the exact zero-width source range',async()=>{
 const f=await clipboardPDFDraft();
 const context=f.t.run('inlineEditContext');
 f.t.elements.get('auto').checked=false;
 f.select(9,9);
 f.input.listeners.get('compositionstart')(f.event());
 const text=f.original.slice(0,9)+'é'+f.original.slice(9);
 f.input.value=text;
 f.input.oninput({isComposing:true});
 f.input.listeners.get('compositionend')(f.event({data:'é'}));
 f.t.run('self.timers.find(timer=>timer.delay===0&&!timer.canceled).fn()');
 const change=context.pendingReplacement.change;
 assert.equal(change.selection.start,9);
 assert.equal(change.selection.end,9);
 assert.equal(change.selection.content,'');
 assert.equal(change.joined,text);
 assert.equal(f.builds(),0);
});

test('a previous PDF edit cannot move a new composition caret during its verified repaint',async()=>{
 const f=await clipboardPDFDraft();
 const context=f.t.run('inlineEditContext');
 let finish;
 f.t.run('(wait)=>{inlineTransaction=wait;state.busy=true}')(new Promise(resolve=>{finish=resolve}));
 f.select(9,9);
 f.input.listeners.get('compositionstart')(f.event());
 assert.equal(f.t.run('hasInlineDrafts()'),true);
 assert.ok(context.compositionSelection);
 f.input.value=f.original.slice(0,9)+'e'+f.original.slice(9);
 f.input.range=[10,10];
 f.input.oninput({isComposing:true});
 const next={...context.entry,start:6,end:6+f.original.length,expected_source:'Ahead '+f.original};
 const adopted=[];
 context.surface.adoptPage=(page,entry,scale,scroller,mode)=>{
   adopted.push({page,entry,mode,input:f.input.value,range:f.input.range});
 };
 f.t.run(`next=>{
   state.revision++;state.compiled=state.revision;
   state.sources['main.tex']=next.expected_source;
   state.view.inlineIndex={bySource:new Map([['main.tex',new Map([[next.start,next]])]])};
   rebindInlineContext(inlineEditContext,next.start,next.text);
   state.busy=false;inlineTransaction=null;
 }`)(next);
 finish();
 assert.equal(adopted[0].mode.composing,true);
 assert.equal(adopted[0].entry,next);
 assert.deepEqual(adopted[0].range,[10,10]);
 const final=f.original.slice(0,9)+'é'+f.original.slice(9);
 f.input.listeners.get('compositionend')(f.event({data:'é'}));
 f.input.value=final;
 f.input.oninput({isComposing:false});
 f.t.run('self.timers.find(timer=>timer.delay===0&&!timer.canceled).fn()');
 assert.equal(context.pendingReplacement.entry,next);
 assert.equal(context.pendingReplacement.change.selection.start,next.start+9);
 assert.equal(context.pendingReplacement.change.selection.end,next.start+9);
 assert.equal(f.input.value,final);
});

test('noncancelable PDF composition cannot overwrite a virtual selection draft',async()=>{
 const f=await clipboardPDFDraft();
 const context=f.t.run('inlineEditContext');
 context.surface.rowAt=()=>context.entry.rows[0];
 f.select(8,8);
 f.t.run('pdfTextRange={owner:inlineEditContext,layers:new Map()}');
 f.input.listeners.get('compositionstart')(f.event());
 f.input.value='Transient DOM input';
 f.input.oninput({isComposing:true});
 f.input.listeners.get('compositionend')(f.event({data:'Transient DOM input'}));
 f.input.oninput({isComposing:false});
 f.t.run('self.timers.find(timer=>timer.delay===0&&!timer.canceled).fn()');
 assert.equal(f.input.value,f.original);
 assert.equal(context.pendingReplacement,undefined);
 assert.equal(f.builds(),0);
});

test('explicit compile accepts one settled composition as one history step',async()=>{
 const f=await clipboardPDFDraft();
 const calls=[],plan=f.t.control.plan;
 f.t.control.plan=async request=>{calls.push(request);return plan(request)};
 f.t.elements.get('auto').checked=false;
 f.select(15,9);
 f.input.listeners.get('compositionstart')(f.event());
 f.input.value='Original café';
 f.input.range=[13,13];
 f.input.oninput({isComposing:true});
 await f.t.elements.get('compile').onclick();
 assert.equal(f.builds(),0);
 assert.equal(f.t.native.history.length,0);
 f.input.listeners.get('compositionend')(f.event({data:'café'}));
 f.t.run('self.timers.find(timer=>timer.delay===0&&!timer.canceled).fn()');
 assert.equal(f.t.native.sources['main.tex'],f.original);
 await f.t.elements.get('compile').onclick();
 assert.equal(calls.length,1);
 assert.equal(calls[0].action,'replace_plain_range');
 assert.equal(calls[0].expected,'source');
 assert.equal(f.builds(),1);
 assert.equal(f.t.native.sources['main.tex'],'Original café');
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.input.value,'Original café');
});

test('forward Delete delegates only at the end of a bullet',async()=>{
 const t=await setup(), calls=[];
 const first={listItem:true,ordinaryBullet:true,text:'First bullet.'};
 const second={listItem:true,ordinaryBullet:true,text:'Second bullet.'};
 const join={first,second,selection:{}};
 const context={entry:first,surface:{value:first.text,selection:{anchor:3,head:3}}};
 focusEditablePassage(t,context);
 t.run(`entry=>{
  Object.assign(entry,{file:'main.tex',start:20});
  state.view.inlineIndex.bySource.get(entry.file).set(entry.start,entry);
 }`)(second);
 t.run('(candidate,calls)=>{adjacentBulletJoin=(index,entry,forward)=>{calls.push({entry,forward});return candidate}}')(join,calls);
 t.run('target=>inlineSessions.add(target)')(context);
 t.run("$('auto').checked=false;flushInlineEdit=()=>{throw Error('unexpected compile')}");
 let prevented=false;
 const keydown=t.run('inlineKeydown'),event={key:'Delete',preventDefault(){prevented=true}};
 keydown(event,context);
 assert.equal(prevented,false);
 const end=first.text.length;
 context.surface.selection={anchor:end,head:end};
 keydown(event,context);
 assert.equal(prevented,true);
 assert.equal(context.pendingJoin,join);
 assert.equal(calls.length,1);
 assert.equal(calls[0].entry,first);
 assert.equal(calls[0].forward,true);
});

test('PDF Enter queues an exact paragraph split and retains later typing with Auto compile off',async()=>{
 const f=await clipboardPDFDraft(),calls=[];
 const context=f.t.run('inlineEditContext');
 Object.assign(context.entry,{page:1});
 const surface=context.surface;
 surface.rowAt=()=>context.entry.rows[0];
 surface.select=(head,_row,anchor=head)=>f.select(anchor,head);
 f.select(8,8);
 f.t.run('(calls)=>{$("auto").checked=false;textOperation=async(selection,options)=>{calls.push({selection,options});return false}}')(calls);
 const event={key:'Enter',preventDefault(){this.prevented=true}};
 f.input.onkeydown(event);
 assert.equal(event.prevented,true);
 assert.equal(f.input.value,'Original\nsource');
 assert.equal(f.t.native.sources['main.tex'],'Original source');
 assert.equal(await f.t.run('flushInlineEdit')(context,null,{automatic:true}),false);
 assert.deepEqual(calls,[]);
 surface.insert('new ');
 assert.equal(f.input.value,'Original\nnew source');
 assert.equal(await f.t.run('flushInlineEdit')(context),false);
 assert.equal(calls.length,1);
 assert.equal(calls[0].selection.content,' ');
 assert.equal(calls[0].options.inlinePolicy.kind,'inline-paragraph-split');
 assert.equal(calls[0].options.inlinePolicy.secondStart,10);
 assert.equal(calls[0].options.content,'Original\nsource');
 assert.equal(f.input.value,'Original\nnew source');
});

test('Enter at a mapped heading opens a visible prose draft and preserves the title and range',async()=>{
 const f=await clipboardPDFDraft(),calls=[];
 const context=f.t.run('inlineEditContext');
 Object.assign(context.entry,{headingAfter:40,page:1});
 f.t.run('(calls)=>{$("auto").checked=false;textOperation=async(selection,options)=>{calls.push({selection,options});return false}}')(calls);
 const end=f.original.length;
 f.select(end,end);
 const event={key:'Enter',preventDefault(){this.prevented=true}};
 f.input.onkeydown(event);
 assert.equal(event.prevented,true);
 assert.equal(f.input.value,f.original+'\n');
 assert.equal(context.pendingContinuation.kind,'heading');
 assert.equal(await f.t.run('flushInlineEdit')(context,null,{automatic:true}),false);
 assert.equal(calls.length,0);
 f.surface.insert('New paragraph.');
 assert.equal(await f.t.run('flushInlineEdit')(context),false);
 assert.equal(calls.length,1);
 assert.equal(calls[0].selection,context.entry);
 assert.equal(calls[0].options.content,'New paragraph.');
 assert.equal(calls[0].options.inlinePolicy.secondStart,42);
 assert.equal(calls[0].options.historySelection.head,end);
 assert.equal(f.input.value,f.original+'\nNew paragraph.');
});

test('a verified structural result finds the new row on its physical page',async()=>{
 const t=await setup();
 t.run(String.raw`{
   const earlier={line:{page:2,x:10},start:0,end:5};
   const inserted={line:{page:2,x:20},start:6,end:12};
   const target={entry:{page:2,text:'First\nSecond',rows:[earlier,inserted]},offset:6};
   const old={focus(){}},page1={number:1},page2={number:2};
   state.view.pages=[page1,page2];
   document.activeElement=old;
   const current={surface:{element:old,value:'First\nSecond',selection:{anchor:6,head:6}}};
   const surface={element:$('new-inline-host'),page:page2,rowAt:()=>inserted,
     select(head){this.selection={head}},drawSelection(){}};
   openInlineEdit=(line,page)=>{
     self.opened=[line.x,page.number];inlineEditContext={surface};
     document.activeElement=surface.element;return true;
   };
   revealInlineRow=(page,line)=>{self.revealed=[page.number,line.x]};
   closeInlineEdit=()=>{};
   restoreInlineCaret(current,'First\nSecond',6,target,target.offset,'paragraph split');
   self.result=surface.selection.head;
 }`);
 assert.deepEqual(Array.from(t.run('self.opened')),[20,2]);
 assert.deepEqual(Array.from(t.run('self.revealed')),[2,20]);
 assert.equal(t.run('self.result'),6);
});

test('an inactive structural draft retains additional typing without taking focus',async()=>{
 const t=await setup();
 t.run(`{
   const old=$('old-inline-host'),outside=$('outside');
   const current={surface:{element:old,value:'First!'}};
   const row={start:0,end:6,line:{x:20}};
   const target={page:{number:2},entry:{text:'Second',rows:[row]}};
   document.activeElement=outside;
   openInlineEdit=()=>{throw Error('inactive draft took focus')};
   restoreInlineCaret(current,'First',5,target,0,'paragraph split',{deferred:true});
   self.retainedError=current.error;
 }`);
 assert.equal(t.run("document.activeElement.id"),"outside");
 assert.match(t.run('self.retainedError'),/additional draft is still on the page/);
});

test('a queued structural draft rebinds its source bytes after a previous publication',async()=>{
 const f=await clipboardPDFDraft(),calls=[];
 const context=f.t.run('inlineEditContext'),old=context.entry;
 old.page=1;
 context.surface.rowAt=()=>context.entry.rows[0];
 context.surface.select=(head,_row,anchor=head)=>f.select(anchor,head);
 context.surface.adoptPage=()=>null;
 f.select(8,8);
 f.input.onkeydown({key:'Enter',preventDefault(){}});
 assert.equal(context.pendingPlainSplit.selection.start,8);
 const next={...old,start:7,end:7+old.text.length,expected_source:'Before '+old.text};
 f.t.run(`(next,calls)=>{
   state.sources['main.tex']=next.expected_source;
   state.view.inlineIndex={bySource:new Map([['main.tex',new Map([[7,next]])]])};
   rebindInlineContext(inlineEditContext,7,next.text);
   $('auto').checked=false;
   textOperation=async(selection,options)=>{calls.push({selection,options});return false};
 }`)(next,calls);
 assert.equal(f.input.value,'Original\nsource');
 assert.equal(await f.t.run('flushInlineEdit')(context),false);
 assert.equal(calls[0].selection.start,15);
 assert.equal(calls[0].selection.end,16);
 assert.equal(calls[0].options.historySelection.head,15);
});

test('Enter adds numbered items only after the tail of a standard numbered list',async()=>{
 const f=await clipboardPDFDraft(),context=f.t.run('inlineEditContext');
 f.t.elements.get('auto').checked=false;
 context.entry.listItem=true;
 context.surface.rowAt=()=>context.entry.rows[0];
 f.select(f.original.length,f.original.length);
 const event={key:'Enter',preventDefault(){this.prevented=true}};
 f.input.onkeydown(event);
 assert.equal(event.prevented,true);
 assert.equal(f.input.value,f.original);
 assert.equal(context.pendingContinuation,undefined);

 context.entry.numberedTail=true;
 f.select(3,3);
 f.input.onkeydown(event);
 assert.equal(f.input.value,f.original);
 f.select(f.original.length,f.original.length);
 f.input.onkeydown(event);
 assert.equal(context.pendingContinuation.kind,'list-item');
 assert.equal(f.input.value,f.original+'\n');
 assert.equal(f.builds(),0);
});

test('plain multiline clipboard input sends the exact backward source range and retains pending text on failure',async()=>{
 const f=await clipboardPDFDraft(),calls=[];
 const context=f.t.run('inlineEditContext');
 const raw='Before tail\r\n\r\nhead after.';
 Object.assign(context.entry,{text:'Before tail\nhead after.',content:raw,expected_source:raw,start:0,page:1,
   rows:[context.entry.rows[0],{start:12,line:{page:1,x:20,baseline:46,height:10}}]});
 f.input.value=context.entry.text;
 f.t.run('(raw,calls)=>{$("auto").checked=false;state.sources["main.tex"]=raw;textOperation=async(selection,options)=>{calls.push({selection,options});return false}}')(raw,calls);
 f.surface.insert=text=>{
   const {anchor,head}=f.surface.selection;
   const start=Math.min(anchor,head),end=Math.max(anchor,head);
   f.select(start+text.length,start+text.length);
   f.edit(f.input.value.slice(0,start)+text+f.input.value.slice(end));
   return true;
 };
 f.select(17,7);
 const requested=[];
 f.input.onpaste(f.event({clipboardData:{getData(type){requested.push(type);return 'New 15%\r\nA & '}}}));
 assert.deepEqual(requested,['text/plain']);
 assert.equal(f.input.value,'Before New 15%\nA & after.');
 assert.ok(context.pendingReplacement);
 assert.equal(await f.t.run('flushInlineEdit')(context),false);
 const [{selection,options}]=calls;
 assert.equal(selection.content,'tail\r\n\r\nhead ');
 assert.equal(options.content,'Before New 15%\nA & after.');
 assert.equal(options.inlinePolicy.kind,'inline-paragraph-split');
 assert.equal(options.inlinePolicy.exactReplacement,true);
 assert.equal(f.input.value,'Before New 15%\nA & after.');
});

test('typing over a selection uses its original range through a burst of newer input',async()=>{
 const f=await clipboardPDFDraft(),calls=[];
 const context=f.t.run('inlineEditContext');
 f.t.run('(calls)=>{$("auto").checked=false;textOperation=async(selection,options)=>{calls.push({selection,options});return false}}')(calls);
 f.select(15,9);
 f.input.onbeforeinput(f.event({inputType:'insertText',data:'A'}));
 f.input.value='Original A';
 f.select(10,10);
 f.input.oninput(f.event({inputType:'insertText',data:'A'}));
 for(const letter of ['&','B']){
   f.input.onbeforeinput(f.event({inputType:'insertText',data:letter}));
   f.input.value+=letter;
   f.select(f.input.value.length,f.input.value.length);
   f.input.oninput(f.event({inputType:'insertText',data:letter}));
 }
 assert.equal(f.input.value,'Original A&B');
 assert.equal(await f.t.run('flushInlineEdit')(context),false);
 assert.equal(calls[0].selection.content,'source');
 assert.equal(calls[0].options.content,'Original A&B');
 assert.equal(calls[0].options.inlinePolicy.exactReplacement,true);
 assert.deepEqual({...calls[0].options.historySelection},{file:'main.tex',anchor:15,head:9});
});

async function queueCrossPageCut() {
 const t=await setup();
 const raw='Left tail\r\n\r\nhead right.';
 const owner=t.run(`raw=>{
   const make=(text,start,page)=>({kind:'source',file:'main.tex',start,end:start+text.length,
     text,content:text,expected_source:raw,page,rows:[{start:0,line:{page}}]});
   const a=make('Left tail',0,1),b=make('head right.',a.end+2,2);
   const host = $('inline-text');
   host.cloneNode = () => ({...host});
   host.before = () => {};
   host.removeAttribute = function(name) { if (name === 'id') this.id = '' };
   host.remove = () => { host.removed = true };
   const owner={entry:b,surface:{element:host,value:b.text,selection:{anchor:0,head:0},dispose(){}}};
   const anchor={entry:b,offset:5},head={entry:a,offset:5};
   const index={entries:[a,b],sourceSlices:new Map(),
     bySource:new Map([[a.file, new Map([[a.start,a],[b.start,b]])]]),
     byLine:new Map([a,b].map(entry=>[entry.rows[0].line,{entry,row:entry.rows[0]}]))};
   state.sources['main.tex']=raw;state.view.inlineIndex=index;
   state.saved = { ...state.sources };
   document.createDocumentFragment = () => document.createElement('fragment');
   surfaceElements.scroller.focus = () => { document.activeElement = surfaceElements.scroller };
   editor.saveViewState = () => ({});
   editor.restoreViewState = () => {};
   editor.getSelections = () => [];
   globalThis.parkPDFView = () => ({});
   globalThis.returnPDFView = () => {};
   inlineSessions.add(owner);inlineEditContext=owner;document.activeElement=owner.surface.element;
   pdfTextRange={owner,anchor,head,view:state.view,revision:state.revision,range:inlineRangeParts(index,anchor,head),layers:new Map()};
   $('auto').checked=false;
   navigator={clipboard:{writeText:async text=>{self.clipboard=text}}};
   return owner;
 }`)(raw);
 await t.run('cutInlineText')({isTrusted:true,preventDefault(){}},owner);
 return {t, raw, owner};
}

test('Cut copies across mapped pages before queueing an exact source range',async()=>{
 const {t, raw, owner} = await queueCrossPageCut();
 assert.equal(t.run('self.clipboard'),'tail\n\nhead ');
 assert.equal(owner.pendingAdjacentDelete.deletion.selection.content,'tail\r\n\r\nhead ');
 assert.equal(owner.pendingAdjacentDelete.deletion.endPage,2);
 assert.equal(owner.pendingAdjacentDelete.cut,true);
 assert.equal(t.run('state.sources["main.tex"]'),raw);
 assert.equal(await t.run('flushInlineEdit')(owner,null,{automatic:true}),false);
});

test('a queued Cut survives parking the same source and PDF and saves exactly once', async () => {
  const {t, owner} = await queueCrossPageCut();
  const calls = [];
  const pending = owner.pendingAdjacentDelete;
  const original = pending.identity;
  const approved = t.run('captureCurrentEdits()');
  t.run(`calls => {
    state.client.save = async () => {
      calls.push('save');
      return { sources: { ...state.sources }, main: state.project.main, engine: state.engine };
    };
    textOperation = async (selection, options) => {
      calls.push(selection.content);
      state.sources['main.tex'] = options.content;
      return true;
    };
    parkCurrentProject();
    restoreProjectTab('test');
  }`)(calls);
  assert.equal(approved(), true);
  assert.equal(owner.pendingAdjacentDelete, pending);
  assert.notEqual(pending.identity, original);
  assert.equal(t.run('document.activeElement === surfaceElements.scroller'), true);
  assert.equal(t.run('hasInlineDrafts()'), true);
  assert.deepEqual(calls, []);
  const saved = await t.elements.get('save').onclick();
  assert.deepEqual(calls, ['tail\r\n\r\nhead ', 'save']);
  assert.equal(saved, true);
  assert.equal(t.run('state.saved["main.tex"]'), 'Left right.');
  assert.equal(t.run('hasInlineDrafts() || dirty()'), false);
});

for (const change of ['revision', 'build', 'view', 'canceled epoch']) {
  test('reactivating a queued Cut still rejects a stale ' + change, async () => {
    const {t, raw} = await queueCrossPageCut();
    const calls = [];
    t.run(`(change, calls) => {
      textOperation = async () => calls.push('edit');
      state.client.save = async () => calls.push('save');
      if (change === 'canceled epoch') state.buildEpoch++;
      parkCurrentProject();
      const parked = projectSessions.items.get('test').snapshot;
      if (change === 'revision') parked.compiled = ++parked.revision;
      if (change === 'build') parked.result = { build_id: 'different-pdf' };
      if (change === 'view') parked.view = { ...parked.view };
      restoreProjectTab('test');
      chooseUnsavedAction = async () => 'save';
    }`)(change, calls);
    assert.equal(await t.run("closeProjectTab('test')"), false);
    assert.deepEqual(calls, []);
    assert.equal(t.control.closedRequests, undefined);
    assert.equal(t.run("projectSessions.items.has('test')"), true);
    assert.equal(t.run('state.sources["main.tex"]'), raw);
    assert.equal(t.run('state.saving || closingProjectTab'), false);
  });
}

for (const accepted of [false, true]) {
  test('Close All with a queued Cut and a second tab when proof is ' + (accepted ? 'accepted' : 'refused'), async () => {
    const {t, raw} = await queueCrossPageCut();
    const calls = [];
    t.run(`(accepted, calls) => {
      state.client.save = async () => {
        calls.push('save');
        return {sources: {...state.sources}, main: state.project.main, engine: state.engine};
      };
      textOperation = async (selection, options) => {
        calls.push(selection.content);
        if (accepted) state.sources['main.tex'] = options.content;
        return accepted;
      };
      parkCurrentProject();
      const project = {id: 'other', main: 'main.tex', name: 'Other'};
      const client = {projectId: 'other', snapshot: {revision: 0}, flush: async () => {}};
      projectSessions.remember(project, client);
      const sources = {'main.tex': 'Second project'};
      Object.assign(state, {project, client, sources, saved: {...sources}, view: null, result: null, pdf: null});
      parkCurrentProject();
      restoreProjectTab('test');
      chooseUnsavedAction = async () => { calls.push('prompt ' + state.project.id); return 'save' };
      homeLauncher.readRecents = async () => [];
      getCurrentWindow = () => ({ close: async () => calls.push('window') });
    }`)(accepted, calls);
    t.control.close = async ({projectId}) => { calls.push('release ' + projectId) };
    await t.run("closeAllProjectTabs('test')");
    const expected = ['prompt test', 'tail\r\n\r\nhead '];
    if (accepted) expected.push('save', 'release test', 'release other', 'window');
    assert.deepEqual(calls, expected);
    assert.equal(t.run('projectSessions.items.size'), accepted ? 0 : 2);
    assert.equal(t.run('closingTabs || closingProjectTab || !!state.saving'), false);
    if (!accepted) {
      assert.equal(t.run('projectSessions.active.project.id'), 'test');
      assert.equal(t.run('state.sources["main.tex"]'), raw);
      assert.equal(t.run('dirty() || hasInlineDrafts()'), false);
    }
  });
}

for (const action of ['shortcut', 'toolbar']) {
  test('Undo cancels a queued Cut without requiring native history via ' + action, async () => {
    const {t, raw, owner} = await queueCrossPageCut();
    assert.equal(t.run('state.canUndo'), false);
    const undo = t.elements.get('undo');
    assert.equal(undo.disabled, false);
    if (action === 'shortcut') {
      const event = {key: 'z', ctrlKey: true, preventDefault() {this.defaultPrevented = true}};
      t.run('inlineKeydown')(event, owner);
      assert.equal(event.defaultPrevented, true);
    } else {
      t.run("document.activeElement = $('undo')");
      await undo.onclick();
      assert.equal(t.run('inlineEditContext'), null);
    }
    assert.equal(owner.pendingAdjacentDelete, null);
    assert.equal(t.run('hasInlineDrafts()'), false);
    assert.equal(undo.disabled, true);
    assert.equal(t.run('self.clipboard'), 'tail\n\nhead ');
    assert.equal(t.run('state.sources["main.tex"]'), raw);
    assert.equal(t.native.history.length, 0);
  });
}

test('collapsing Project Files keeps a pending PDF draft and repositions its editing surface',async()=>{
 const f=await clipboardPDFDraft();
 f.edit('Pending visual change');
 const toggle=f.t.elements.get('toggle-files'),attributes={};
 toggle.setAttribute=(name,value)=>{attributes[name]=value};
 let collapsed=false;
 f.t.run("$('project-files')").classList.toggle=()=>collapsed=!collapsed;
 f.t.run(`{
   document.activeElement=$('inline-text');
   homeLauncher.showEditor();
   self.positions=0;
   inlineEditContext.surface.page={number:1};
   inlineEditContext.surface.position=()=>{self.positions++};
   requestAnimationFrame=render=>render();
 }`);
 let prevented=false;
 toggle.onmousedown({button:0,preventDefault(){prevented=true}});
 assert.equal(prevented,true);
 toggle.onclick();
 assert.equal(attributes['aria-expanded'],'false');
 assert.equal(f.t.run('document.activeElement.id'),'inline-text');
 assert.equal(f.t.run('self.positions'),1);
 assert.equal(f.input.value,'Pending visual change');
 toggle.onclick();
 assert.equal(attributes['aria-expanded'],'true');
 assert.equal(f.t.run('self.positions'),2);
 assert.equal(f.builds(),0);
 assert.equal(f.t.native.sources['main.tex'],f.original);
});

test('Ctrl-click finds the exact literal column beside generated text in an included file',async()=>{
 const t=await setup(),calls=[];
 const line={text:'Line—next.',x:10,width:100,baseline:40,height:10};
 const authored='Line---next.\r\n\r\nFirst \\Name{} on this page.';
 const plain='﻿Above.\r\n'+authored;
 t.native.invoke=async(name,args)=>{calls.push({name,args});return {file:'main.tex',line:1}};
 t.run(`(line,plain,authored)=>{
   state.mode='inline';state.sources['included.tex']=plain;
   const text=line.text;
   const offsets=Array.from({length:text.length+1},(_,index)=>index);
   const row={line,start:0,end:text.length,offsets,stops:offsets.map(i=>10+i*10)};
   const from=text.length+1+'First '.length;
   const entry={kind:'source',file:'included.tex',start:7,text:text+'\\nFirst Quince on this page.',
     content:authored,expected_source:plain,rows:[row],generatedAnchors:[[from,from+6,27]]};
   state.view.inlineIndex={byLine:new Map([[line,{entry,row}]])};
   model.getPositionAt=offset=>({lineNumber:2,column:offset-6});
   editor.setPosition=position=>{self.sourcePosition=position};
   editor.revealLineInCenter=line=>{self.revealedLine=line};
   editor.focus=()=>{self.sourceFocused=true};
 }`)(line,plain,authored);
 await t.run('revealPDFSource')(line,{number:2},60);
 assert.deepEqual(calls,[]);
 assert.equal(t.run('state.file'),'included.tex');
 assert.deepEqual({...t.run('self.sourcePosition')},{lineNumber:2,column:8});
 assert.equal(t.run('self.sourceFocused'),true);
});

test('Ctrl-click uses SyncTeX for repeated text even when it has an editable occurrence',async()=>{
 const t=await setup(),line={text:'Repeated.',x:8,baseline:30,height:10};
 t.run(`line=>{
   state.mode='inline';
   editor.setPosition=position=>{self.sourcePosition=position};
   editor.revealLineInCenter=()=>{};editor.focus=()=>{};
   const entry={file:'main.tex',expected_source:state.sources['main.tex'],repeatedText:true,text:line.text};
   state.view.inlineIndex={byLine:new Map([[line,{entry,row:{line}}]])};
 }`)(line);
 const calls=[];
 t.native.invoke=async(name,args)=>{calls.push({name,args});return {file:'main.tex',line:1}};
 await t.run('revealPDFSource')(line,{number:2},30);
 assert.deepEqual(calls,[{name:'source_from_pdf',args:{buildId:'last-good',page:2,x:30,y:26.5}}]);
 assert.deepEqual({...t.run('self.sourcePosition')},{lineNumber:1,column:1});
});

test('Ctrl-click uses a macro use site only if the displayed build confirms its source line',async()=>{
 const t=await setup(),calls=[];
 const text='Meet Ada 🧪 now.',raw='Above.\r\nMeet \\Name{} now.';
 const line={text,x:10,width:text.length*10,baseline:40,height:10};
 t.run(` (line,raw)=>{
   state.mode='inline';state.sources['chapter.tex']=raw;
   const offsets=Array.from({length:line.text.length+1},(_,index)=>index);
   const row={line,start:0,end:line.text.length,offsets,stops:offsets.map(i=>10+i*10)};
   const entry={kind:'source',file:'chapter.tex',start:7,text:line.text,content:'Meet \\\\Name{} now.',
     expected_source:raw,rows:[row],generatedAnchors:[[5,11,12]]};
   state.view.inlineIndex={byLine:new Map([[line,{entry,row}]])};
   model.getPositionAt=offset=>({lineNumber:2,column:offset-6});
   editor.setPosition=position=>{self.sourcePosition=position};
   editor.revealLineInCenter=()=>{};editor.focus=()=>{};
 }`)(line,raw);
 let sourceLine=2;
 t.run("raw=>{state.client.snapshot.sources['chapter.tex']=raw}")(raw);
 const before=t.native.snapshot();
 t.native.invoke=async(name,args)=>{calls.push({name,args});return {file:'chapter.tex',line:sourceLine}};
 const jump=t.run('revealPDFSource');
 const position=()=>({...t.run('self.sourcePosition')});
 await jump(line,{number:2},65);
 assert.deepEqual(position(),{lineNumber:2,column:6});
 // A click just before the expansion shares its nearest caret stop.
 await jump(line,{number:2},59);
 assert.deepEqual(position(),{lineNumber:2,column:1});
 sourceLine=1;
 await jump(line,{number:2},65);
 assert.deepEqual(position(),{lineNumber:1,column:1});
 assert.equal(t.run('state.file'),'chapter.tex');
 assert.equal(calls.length,3);
 for(const request of calls)assert.equal(request.name,'source_from_pdf');
 assert.deepEqual(t.native.snapshot(),before);
 assert.equal(t.native.history.length,0);
});

test('a refused layout change stays open and an accepted retry closes it',async()=>{
 const t=await setup(), dialog=t.elements.get('controls-dialog');
 const requests=[];
 const context=t.run(`layoutContext={client:state.client,generation:homeLauncher.generation,origin:$("layout-controls"),identity:sessionIdentity(state),file:state.file,
   main:state.project.main,source:state.sources[state.file],sources:state.sources}`);
 dialog.open=true;
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=(name,args)=>{
   if(name!=='plan_adapter')return invoke(name,args);
   requests.push(args.request.value);
   return Promise.resolve({file:'main.tex',sources:{...context.sources,'main.tex':args.request.value}});
 };
 t.run('commitSources=async()=>false');
 const apply=t.run('applyLayoutControl'),change={control:0,key:'parskip',value:'3pt',selection:null};
 await apply(context,change);
 assert.equal(dialog.open,true);
 assert.match(t.elements.get('controls-message').textContent,/could not be verified/);
 t.run('commitSources=async()=>true');
 await apply(context,{...change,value:'4pt'});
 assert.equal(dialog.open,false);
 assert.deepEqual(requests,['3pt','4pt']);
});

test('closing Layout controls during planning prevents a pending submission',async()=>{
 const t=await setup(),dialog=t.elements.get('controls-dialog');
 t.run('self.commitCount=0;commitSources=async()=>{self.commitCount++;return true}');
 const context=t.run('layoutContext={client:state.client,generation:homeLauncher.generation,origin:$("layout-controls"),identity:sessionIdentity(state),file:state.file,main:state.project.main,source:state.sources[state.file],sources:state.sources}');
 dialog.open=true;
 let resolvePlan,plans=0;
 t.native.invoke=async(name)=>{
   assert.equal(name,'plan_adapter');plans++;
   return new Promise(resolve=>{resolvePlan=resolve});
 };
 const apply=t.run('applyLayoutControl'),change={control:0,key:'parskip',value:'4pt',selection:null};
 const first=apply(context,change);
 await apply(context,change);
 assert.equal(plans,1);
 t.elements.get('controls-close').onclick();
 resolvePlan({file:'main.tex',sources:{...context.sources,'main.tex':'changed'}});
 await first;
 assert.equal(t.run('self.commitCount'),0);
 assert.equal(dialog.open,false);
});

const adapterCases=[
 {file:'main.tex',control:2,key:'width',value:'35mm',selection:null},
 {file:'main.tex',control:0,key:'parskip',value:'4pt',selection:null},
 {file:'chapter.tex',control:3,key:'remove_image_reference',value:'',selection:null},
 {file:'chapter.tex',control:null,key:'style',value:'bold',selection:[0,5]},
 {file:'main.tex',control:null,key:'insert_image',value:'images/fixture.png',selection:[1,1]},
 {file:'chapter.tex',control:null,key:'insert_image',value:'images/fixture.png',selection:[1,1]},
];

for(const {file,control,key,value,selection} of adapterCases)test(`a ${key} edit in ${file} sends the minimal typed native operation`,async()=>{
 const t=await setup({includedSources:{'chapter.tex':'Included paragraph.'}});
 const before=t.native.snapshot().sources;
 const after={...before,[file]:before[file]+' changed'};
 const submissions=[];
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=(name,args)=>{
  if(name==='plan_adapter'){
   assert.deepEqual(structuredClone(args.request),{sources:before,main:'main.tex',file,expected_source:before[file],
    control,selection,key,value});
   return Promise.resolve({file,sources:after});
  }
  if(name==='document_prepare')submissions.push(structuredClone(args.operation));
  return invoke(name,args);
 };
 let intent;
 if(key==='insert_image'){
  intent={kind:'insert_image',cursor:1,asset:value};
  await t.run('(...args)=>projectControls.insertImage(...args)')({file,source:before[file],selection},value);
 }else{
  const context=t.run('file=>{state.file=file;return layoutContext={client:state.client,generation:homeLauncher.generation,origin:$("layout-controls"),identity:sessionIdentity(state),file,main:state.project.main,source:state.sources[file],sources:state.sources}}')(file);
  t.elements.get('controls-dialog').open=true;
  await t.run('applyLayoutControl')(context,{control,key,value,selection});
  assert.equal(t.elements.get('controls-dialog').open,false);
  if(key==='remove_image_reference')intent={kind:key,control};
  else if(key==='style')intent={kind:key,selection,value};
  else intent={kind:'parameter',control,key,value};
 }
 assert.deepEqual(submissions,[{kind:'edit_adapter',file,expected_source:before[file],intent}]);
 assert.deepEqual(t.native.sources,after);
 assert.equal(t.native.history.length,1);
});

test('Layout controls favor one source parameter at the caret but ask for a choice in a mixed selection',async()=>{
 const t=await setup();
 const source='Ordinary prose.\nNext line carrying a parameter.';
 const control={id:2,kind:'paragraph-spacing',label:'Extra space (pt)',line:2,
   parameters:[{key:'break_length',label:'Length',value:'2',reason:null}],reason:null};
 t.run("raw=>{state.sources['main.tex']=raw;editor.getPosition=()=>({lineNumber:2});editor.getSelection=()=>({isEmpty:()=>true})}")(source);
 const calls=[];
 t.native.invoke=async(name,args)=>{calls.push({name,args});return [control]};
 await t.run('openLayoutControls()');
 assert.equal(t.elements.get('controls-choice').value,'2');
 assert.equal(calls[0].name,'describe_adapters');
 assert.equal(calls[0].args.file,'main.tex');
 assert.equal(calls[0].args.project.sources['main.tex'],source);
 t.elements.get('controls-close').onclick();
 t.run("editor.getSelection=()=>({isEmpty:()=>false,getStartPosition:()=>({lineNumber:1,column:1}),getEndPosition:()=>({lineNumber:2,column:3})})");
 await t.run('openLayoutControls()');
 assert.equal(t.elements.get('controls-choice').value,'');
 assert.equal(t.elements.get('controls-dialog').open,true);
});

test('Layout controls label each parameter and Apply button without losing disabled reasons',async()=>{
 const t=await setup();
 t.run("editor.getPosition=()=>({lineNumber:1});editor.getSelection=()=>({isEmpty:()=>true})");
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=async (name,args)=>{
   if(name!=='describe_adapters')return invoke(name,args);
   return [{
     id:1, kind:'image', label:'Image', line:1, reason:null,
     parameters:[
       {key:'width',label:'Width',value:'35mm',reason:null},
       {key:'keepaspectratio',label:'Keep proportions',value:'true',reason:'Width only is available.'}
     ]
   }];
 };
 await t.run('openLayoutControls()');
 assert.equal(t.elements.get('controls-dialog').open,true,t.elements.get('toast')?.textContent);
 const [fieldset]=t.elements.get('controls-list').children;
 const [, hint, width, keepAspectRatio]=fieldset.children;
 assert.match(hint.textContent,/LaTeX chooses the final page position/);
 const ids=[];
 for(const [row,name] of [[width,'Width'],[keepAspectRatio,'Keep proportions']]){
   const [label,input,apply]=row.children;
   assert.equal(label.htmlFor,input.id);
   assert.equal(label.textContent,name);
   assert.equal(input.getAttribute('aria-label'),`Image ${name}`);
   assert.equal(apply.getAttribute('aria-label'),`Apply Image ${name}`);
   ids.push(input.id);
 }
 assert.notEqual(ids[0],ids[1]);
 assert.equal(width.children[1].value,'35mm');
 assert.deepEqual(keepAspectRatio.children[1].children.map(option=>option.value),['true','false']);
 assert.equal(keepAspectRatio.children[1].disabled,true);
 assert.equal(keepAspectRatio.children[1].title,'Width only is available.');
 assert.equal(keepAspectRatio.children[2].disabled,true);
});

test('PDF typing commits one history entry with the old caret and verified new caret',async()=>{
 const f=await clipboardPDFDraft();
 const requests=[],invoke=f.t.native.invoke.bind(f.t.native);
 f.t.native.invoke=async(name,args)=>{requests.push([name,args]);return invoke(name,args)};
 f.select(9,9);
 f.input.onbeforeinput(f.event({inputType:'insertText',data:'X'}));
 f.select(10,10);
 f.edit(f.original.slice(0,9)+'X'+f.original.slice(9));
 assert.equal(await f.t.run('flushInlineEdit')(f.t.run('inlineEditContext')),true);
 assert.equal(requests.filter(([name])=>name==='document_selection').length,0);
 const wire=requests.find(([name])=>name==='document_commit')[1].historySelection;
 assert.deepEqual(JSON.parse(JSON.stringify(wire)),{
   before:{file:'main.tex',anchor:9,head:9,secondary:[]},
   after:{file:'main.tex',anchor:10,head:10,secondary:[]},
 });
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.t.native.history[0].selection.head,9);
 assert.equal(f.t.native.snapshot().selection.head,10);
});

test('source IME updates keep one typing group even after a long pause',async()=>{
 const t=await setup(),groups=[];
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=async(name,args)=>{
   if(name==='document_edit')groups.push(args.group);
   return invoke(name,args);
 };
 t.composition.compositionstart();
 t.control.onEdit({changes:[{rangeOffset:0,rangeLength:0,text:'م'}]});
 await t.run('state.client.flush()');
 t.run('state.lastHistory=Date.now()-5000');
 t.control.onEdit({changes:[{rangeOffset:0,rangeLength:1,text:'مَ'}]});
 await t.run('state.client.flush()');
 t.composition.compositionend();
 t.control.onEdit({changes:[{rangeOffset:2,rangeLength:0,text:' '}]});
 await t.run('state.client.flush()');
 assert.equal(groups.length,3);
 assert.equal(groups[0],groups[1]);
 assert.notEqual(groups[1],groups[2]);
});

for (const [placement, replacement] of [
 ['above', 'The edited first passage became longer.'],
 ['above', 'Short.'],
 ['below', 'The edited second passage became longer.'],
 ['below', 'Short.'],
 ['changed exterior', 'The edited first passage became longer.'],
]) {
 test(`same-file recovery after a committed edit ${placement} (${replacement})`, async () => {
  const t=await probeSetup();
  const file='main.tex', style='Style source';
  const upper='Original first passage.', lower='Original second passage.';
  const prefix='\uFEFF% Before 😀\r\n\r\n', separation='\r\n\r\n', suffix='\r\n\r\n% Exterior marker\r\n';
  const original=prefix+upper+separation+lower+suffix;
  const editedIndex=placement==='below'?1:0;
  const heldIndex=1-editedIndex;
  const passages=[upper,lower];
  const draft='The other passage keeps its pending draft.';
  const rawEdited=original.replace(passages[editedIndex],replacement);
  const committed=placement==='changed exterior'?rawEdited.replace('Exterior marker','Altered outside the passages'):rawEdited;
  const final=committed.replace(passages[heldIndex],draft);
  const fileSources=source=>({[file]:source,'custom.sty':style});
  function paragraphs(source){
   return source.replace(/^\uFEFF/u,'').replace(/\r\n?/gu,'\n').split('\n\n').slice(1,3);
  }
  function flows(source){
   const normalized=source.replace(/^\uFEFF/u,'').replace(/\r\n?/gu,'\n');
   return paragraphs(source).map(text=>{
    const start=normalized.indexOf(text);
    return inlineGroup({range:[start,start+text.length],text,expected:text});
   });
  }
  const shell={getBoundingClientRect:()=>({left:0,top:0,width:550,height:700})};
  const pagesFor=source=>paragraphs(source).map((text,index)=>({number:index+1,shell,lines:[
   {text,page:index+1,x:20,y:32,width:190,height:12,baseline:42,runs:[{size:12}]},
  ]}));
  const {buildInlineIndex}=await import('../web/core/inline-text.js');
  t.native.sources=fileSources(original);
  const initial=t.run('state.view');
  initial.pages=pagesFor(original);
  initial.inlineIndex=buildInlineIndex(initial,flows(original),t.native.sources);
  t.run(`snapshot=>{
   state.sources=snapshot.sources;state.saved=structuredClone(snapshot.sources);
   state.client=new DocumentClient(invoke,'test',snapshot,{changed:acceptDocument,failed:syncFailed});
   projectSessions.active.client=state.client;
   $('auto').checked=false;
   const template=$('inline-text');
   template.hidden=true;
   template.cloneNode=()=>Object.assign($('same-file-editor'),{removeAttribute(){},remove(){}});
   self.publishWorking=(prepared,result)=>{
    state.pdf=prepared.pdf;state.result=result;state.view=prepared;state.compiled=state.revision;
   };
   publishPrepared=()=>{throw Error('Synthetic presentation failure')};
  }`)(t.native.snapshot());
  const plans=[], saves=[];
  let builds=0, preparedSource=original, omitHeld=false;
  const invoke=t.native.invoke.bind(t.native);
  t.native.invoke=async(name,args)=>{
   if(name==='inline_flows')return flows(args.sources[file]).filter((_,index)=>!omitHeld||index!==heldIndex);
   if(name==='save_document'){
    const snapshot=t.native.snapshot();
    assert.equal(args.revision,snapshot.revision);
    saves.push(snapshot.sources);
    return {revision:snapshot.revision,recovery:snapshot.recovery};
   }
   return invoke(name,args);
  };
  t.control.plan=async request=>{
   const content=plans.length===0?replacement:draft;
   const expected=plans.length===0?original:committed;
   assert.equal(request.file,file);
   assert.equal(request.sources[file],expected);
   assert.equal(request.content,content);
   plans.push(content);
   return {file,sources:fileSources(plans.length===1?committed:final)};
  };
  t.control.compile=async({sources})=>{
   preparedSource=sources[file];
   return {ok:true,build_id:'same-file-'+ ++builds};
  };
  t.control.prepare=async result=>({result,pdf:{destroy:async()=>{}},dispose(){},scale:1,
   pageCount:2,pages:pagesFor(preparedSource)});
  const edit=t.run(`(page,text)=>{
   openInlineEdit(page.lines[0],page,50);
   const context=inlineEditContext,input=context.surface.element;
   document.activeElement=input;
   input.value=text;input.oninput({});
   return context;
  }`);
  const order=editedIndex===0?[0,1]:[1,0];
  const contexts=[];
  for(const index of order)contexts[index]=edit(initial.pages[index],index===editedIndex?replacement:draft);
  const held=contexts[heldIndex];
  // Submit the first captured draft explicitly while retaining the other editor.
  const first=contexts[editedIndex];
  t.run('context=>{document.activeElement=context.surface.element}')(first);
  await t.run('context=>flushInlineEdit(context)')(first);
  assert.deepEqual(plans,[replacement],first.error||t.elements.get('banner').textContent);
  assert.equal(t.native.history.length,1);
  assert.deepEqual(t.native.sources,fileSources(committed));
  assert.equal(t.run('state.view'),initial);
  assert.equal(t.run('context=>inlineSessions.has(context)')(first),false);
  assert.equal(t.run('inlineEditContext'),held);
  assert.equal(held.surface.value,draft);
  if(placement==='changed exterior'){
   assert.equal(held.previewRecovery,undefined);
   return;
  }

  const expectedStart=flows(committed)[heldIndex].primary.range[0];
  assert.equal(held.previewRecovery?.start,expectedStart,'retained prospective UTF-16 passage start');
  assert.equal(held.previewRecovery?.source,committed);
  t.run('publishPrepared=self.publishWorking');
  const compile=t.elements.get('compile');
  omitHeld=true;
  await compile.onclick();
  assert.equal(t.run('state.view'),initial);
  assert.match(t.elements.get('banner').textContent,/could not match this passage/);
  assert.equal(held.surface.value,draft);
  assert.deepEqual(plans,[replacement]);
  omitHeld=false;
  await compile.onclick();
  assert.equal(t.run('state.result.build_id'),'same-file-3');
  assert.equal(held.entry.start,expectedStart);
  assert.equal(held.previewRecovery,null);
  assert.equal(held.surface.value,draft);
  assert.equal(t.native.history.length,1);
  assert.deepEqual(plans,[replacement]);

  await t.elements.get('save').onclick();
  assert.deepEqual(plans,[replacement,draft]);
  assert.equal(t.native.history.length,2);
  assert.deepEqual(saves,[fileSources(final)]);
  assert.equal(t.run('state.client.error'),null);
  assert.deepEqual(t.native.sources,fileSources(final));
  await t.elements.get('undo').onclick();
  assert.deepEqual(t.native.sources,fileSources(committed));
  await t.elements.get('undo').onclick();
  assert.deepEqual(t.native.sources,fileSources(original));
 });
}

for(const submit of ['compile','save'])test(`ordinary PDF typing prepares a typed inline flow through ${submit}`,async()=>{
 const f=await pausedPDFDraft();
 const {t}=f;
 f.auto.checked=false;
 const plans=[],preparations=[],saves=[];
 const nativeInvoke=t.native.invoke.bind(t.native);
 t.native.invoke=async(name,args)=>{
  if(name==='plan_text_object')plans.push(structuredClone(args.request));
  if(name==='document_prepare')preparations.push(structuredClone(args));
  if(name==='save_document'){
   const snapshot=t.native.snapshot();
   assert.equal(args.revision,snapshot.revision);
   saves.push(snapshot.sources);
   return {revision:snapshot.revision,recovery:snapshot.recovery};
  }
  return nativeInvoke(name,args);
 };
 const content=f.original+' extended.';
 f.edit(content);
 assert.equal(t.native.history.length,0);
 assert.equal(plans.length,0);
 await t.elements.get(submit).onclick();
 assert.equal(t.run('state.client.error'),null);
 assert.equal(plans.length,1);
 assert.equal(preparations.length,1);
 const [plan]=plans;
 const [prepare]=preparations;
 const {x,y,page}=plan.inline_origin;
 assert.equal(plan.action,'edit_plain_flow');
 assert.equal(plan.file,'main.tex');
 assert.equal(plan.content,content);
 assert.equal(plan.sources['main.tex'],f.original);
 assert.deepEqual(plan.selection,[0,f.original.length]);
 assert.equal(page,1);
 assert.equal(prepare.revision,0);
 assert.deepEqual(prepare.operation,{kind:'edit_inline_flow',file:'main.tex',selection:[0,f.original.length],
  expected:f.original,content,x,y,page,literal_punctuation:plan.inline_origin.literal_punctuation===true});
 assert.deepEqual(prepare.sources,{'main.tex':content,'custom.sty':'Style source'});
 assert.equal(f.builds(),1);
 assert.equal(t.native.history.length,1);
 assert.deepEqual(t.native.sources,prepare.sources);
 assert.deepEqual(saves,submit==='save'?[prepare.sources]:[]);
 await t.elements.get('undo').onclick();
 assert.equal(t.native.sources['main.tex'],f.original);
});

for(const keepFirst of [false,true])test(`recovery keeps same-file and included drafts ${keepFirst?'with':'after'} a newer draft in the committed passage`,async()=>{
 const t=await probeSetup();
 const descriptions=[
  {file:'main.tex',original:'First authored passage.',pending:'First edit commits before its preview fails.'},
  {file:'main.tex',original:'Second authored passage.',pending:'Second still has an independent draft.'},
  {file:'notes.tex',original:'Included authors keep this passage.',pending:'Included draft remains pending.'},
 ];
 const prefix='\uFEFF% Original heading 😀\r\n\r\n';
 const original={'main.tex':prefix+descriptions[0].original+'\r\n\r\n'+descriptions[1].original+'\r\n',
  'notes.tex':'% Included comment\r\n\r\n'+descriptions[2].original+'\r\n','custom.sty':'Unchanged style'};
 const firstDraft=descriptions[0].pending;
 const newerDraft=firstDraft+' Additional typing stays on the page.';
 function passages(sources){
  const text=source=>source.replace(/^\uFEFF/u,'').replace(/\r\n?/gu,'\n');
  const main=text(sources['main.tex']),notes=text(sources['notes.tex']);
  const [upper,lower]=main.split('\n\n').slice(1).map(line=>line.trimEnd());
  const included=notes.split('\n\n')[1].trimEnd();
  return [upper,lower,included].map((text,index)=>({text,file:descriptions[index].file,
   start:(index===2?notes:main).indexOf(text)}));
 }
 const flows=sources=>passages(sources).map(({file,text,start})=>(
  inlineGroup({range:[start,start+text.length],text,expected:text},file)));
 const shell={getBoundingClientRect:()=>({left:0,top:0,width:550,height:700})};
 const pagesFor=sources=>passages(sources).map(({text},index)=>({number:index+1,shell,lines:[
  {text,page:index+1,x:20,y:32,width:190,height:12,baseline:42,runs:[{size:12}]},
 ]}));
 const {buildInlineIndex}=await import('../web/core/inline-text.js');
 t.native.sources=structuredClone(original);
 const view=t.run('state.view');
 view.pages=pagesFor(original);
 view.inlineIndex=buildInlineIndex(view,flows(original),original);
 t.run(`snapshot=>{
  state.sources=snapshot.sources;state.saved=structuredClone(snapshot.sources);
  state.client=new DocumentClient(invoke,'test',snapshot,{changed:acceptDocument,failed:syncFailed});
  projectSessions.active.client=state.client;
  $('auto').checked=false;
  const template=$('inline-text');template.hidden=true;
  let serial=0;
  template.cloneNode=()=>Object.assign($('recovery-editor-'+ ++serial),{removeAttribute(){},remove(){}});
  self.publishWorking=(prepared,result)=>{
   state.pdf=prepared.pdf;state.result=result;state.view=prepared;state.compiled=state.revision;
  };
  publishPrepared=()=>{throw Error('Synthetic presentation failure')};
 }`)(t.native.snapshot());
 const plans=[],saves=[];
 let release,signal,preparedSources=original,builds=0,omit=null;
 const started=new Promise(resolve=>{signal=resolve});
 const invoke=t.native.invoke.bind(t.native);
 t.native.invoke=async(name,args)=>{
  if(name==='inline_flows')return flows(args.sources).filter((_,index)=>index!==omit);
  if(name==='save_document'){
   const snapshot=t.native.snapshot();saves.push(snapshot.sources);
   return {revision:snapshot.revision,recovery:snapshot.recovery};
  }
  return invoke(name,args);
 };
 t.control.plan=async request=>{
  const current=passages(request.sources).find(item=>item.file===request.file&&item.start===request.selection[0]);
  assert.equal(request.expected,current?.text);
  plans.push([request.file,request.content]);
  return {file:request.file,sources:{...request.sources,
   [request.file]:request.sources[request.file].replace(current.text,request.content)}};
 };
 t.control.compile=async({sources})=>{
  preparedSources=sources;
  const build=++builds;
  if(build===1)await new Promise(resolve=>{release=resolve;signal()});
  return {ok:true,build_id:'recovery-'+build};
 };
 t.control.prepare=async result=>({result,pdf:{destroy:async()=>{}},dispose(){},scale:1,
  pageCount:3,pages:pagesFor(preparedSources)});
 const edit=t.run(`(page,text)=>{
  openInlineEdit(page.lines[0],page,50);
  const context=inlineEditContext,input=context.surface.element;
  document.activeElement=input;
  input.value=text;input.oninput({});
  return context;
 }`);
 const contexts=descriptions.map(({pending},index)=>edit(view.pages[index],pending));
 const first=t.run('context=>flushInlineEdit(context)')(contexts[0]);
 await started;
 if(keepFirst)t.run(`(context,text)=>{
  document.activeElement=context.surface.element;
  context.surface.element.value=text;context.surface.element.oninput({});
 }`)(contexts[0],newerDraft);
 release();
 await first;
 const committed=structuredClone(t.native.sources);
 assert.equal(t.native.history.length,1);
 assert.deepEqual(plans,[['main.tex',firstDraft]]);
 assert.equal(t.run('state.view'),view);
 const held=contexts.slice(keepFirst?0:1);
 for(const context of held)assert.ok(context.previewRecovery,'Each surviving draft must have an independent proof');
 assert.deepEqual(held.map(context=>context.previewRecovery.start),passages(committed).slice(keepFirst?0:1).map(p=>p.start));
 const values=held.map(context=>context.surface.value);
 assert.deepEqual(values,keepFirst?[newerDraft,...descriptions.slice(1).map(p=>p.pending)]:descriptions.slice(1).map(p=>p.pending));

 t.run('publishPrepared=self.publishWorking');
 const compile=t.elements.get('compile');
 omit=2;
 await compile.onclick();
 assert.equal(t.run('state.view'),view);
 assert.match(t.elements.get('banner').textContent,/could not match this passage/);
 assert.deepEqual(held.map(context=>context.surface.value),values);
 assert.equal(t.native.history.length,1);
 assert.equal(plans.length,1);
 omit=null;
 await compile.onclick();
 assert.equal(t.run('state.result.build_id'),'recovery-3');
 assert.ok(held.every(context=>context.previewRecovery===null));
 assert.deepEqual(held.map(context=>context.surface.value),values);
 assert.equal(t.native.history.length,1);
 assert.equal(plans.length,1);

 await t.elements.get('save').onclick();
 assert.equal(t.run('state.client.error'),null);
 assert.equal(t.native.history.length,held.length+1);
 assert.deepEqual(plans.map(([,text])=>text),[firstDraft,...values]);
 assert.deepEqual(saves,[t.native.sources]);
 assert.equal(passages(saves[0])[0].text,keepFirst?newerDraft:firstDraft);
 assert.deepEqual(passages(saves[0]).slice(1).map(p=>p.text),descriptions.slice(1).map(p=>p.pending));
 for(let i=0;i<held.length;i++)await t.elements.get('undo').onclick();
 assert.deepEqual(t.native.sources,committed);
 await t.elements.get('undo').onclick();
 assert.deepEqual(t.native.sources,original);
});

for(const mode of ['trusted completion','corroborated completion','composition input','wrong data','untrusted input','no pending end'])
test(`blurred PDF composition final input enforces ${mode}`,async()=>{
 const {f,context,preedit,end,blur}=await browserCompositionHandoff();
 const isTrustedCompletion=mode!=='corroborated completion';
 if(isTrustedCompletion)preedit('caf');
 if(mode!=='no pending end')end('café',isTrustedCompletion);
 blur(true);
 const destination=f.t.run('document.activeElement');
 const isAllowed=['trusted completion','corroborated completion','composition input'].includes(mode);
 const options={isTrusted:mode!=='untrusted input',isComposing:false,
  inputType:mode==='composition input'?'insertFromComposition':'insertText',data:mode==='wrong data'?'X':'café'};
 const event=f.event(options);
 f.input.onbeforeinput(event);
 assert.equal(!!event.prevented,!isAllowed);
 assert.equal(f.t.run('document.activeElement'),destination);
 assert.equal(f.t.native.history.length,0);
 if(!isAllowed)return;

 f.input.value='Original café';f.select(13,13);f.input.oninput(f.event(options));
 if(mode!=='composition input'){
  const duplicate=f.event(options);
  f.input.onbeforeinput(duplicate);
  assert.equal(!!duplicate.prevented,true,'the allowance is consumed by the first actual input');
 }
 await context.compositionEnd.fn();
 assert.equal(context.composing,false);
 assert.equal(f.input.contentEditable,'false');
 assert.equal(context.pendingReplacement.change.selection.content,'source');
 assert.equal(context.pendingReplacement.change.replacement,'café');
 assert.equal(f.t.run('document.activeElement'),destination);
 const late=f.event(options);f.input.onbeforeinput(late);
 assert.equal(!!late.prevented,true,'the settled host cannot accept a later insertion');
 const invoke=f.t.native.invoke.bind(f.t.native);
 const saves=[];
 f.t.native.invoke=async(name,args)=>{
  if(name!=='save_document')return invoke(name,args);
  const snapshot=f.t.native.snapshot();
  saves.push(snapshot.sources['main.tex']);
  return {revision:snapshot.revision,recovery:snapshot.recovery};
 };
 await f.t.elements.get('save').onclick();
 assert.deepEqual(saves,['Original café']);
 assert.equal(f.t.native.history.length,1);
 assert.equal(f.t.run('document.activeElement'),destination);
 await f.t.elements.get('undo').onclick();
 assert.equal(f.t.native.sources['main.tex'],'Original source');
});

for(const mode of ['text index','dispose throws','destroy rejects','missing draft mapping'])
test(`failed preview preparation cleans both candidate resources when ${mode}`,async()=>{
 const f=mode==='missing draft mapping'?await clipboardPDFDraft():null;
 const t=f?.t??await setup();
 const oldView=t.run('state.view');
 const oldPdf=t.run('state.pdf');
 const initial=structuredClone(t.native.sources);
 const oldResult=t.run('state.result');
 const cleanups=[];
 if(f){
  f.input.value=f.original+' still pending';
  t.run("$('auto').checked=false;state.compiled=-1;rememberDraftRecovery(inlineEditContext,inlineEditContext.entry.text)");
  t.control.flows=()=>[];
 }
 const error=mode==='missing draft mapping'?/could not match this passage/:/Synthetic text index failure/;
 const failedPdf={destroy:async()=>{
  cleanups.push('destroy');
  if(mode==='destroy rejects')throw Error('Synthetic destruction error');
 }};
 const failed={
  pageCount:1,pdf:failedPdf,
  get pages(){
   if(!f)throw Error('Synthetic text index failure');
   return [];
  },
  dispose(){
   cleanups.push('dispose');
   if(mode==='dispose throws'||f)throw Error('Synthetic disposal error');
  },
 };
 t.control.prepare=async()=>failed;
 await t.elements.get('compile').onclick();
 assert.deepEqual(cleanups,['dispose','destroy']);
 assert.match(t.elements.get('banner').textContent,error);
 assert.equal(t.run('state.view'),oldView);
 assert.equal(t.run('state.pdf'),oldPdf);
 assert.equal(t.run('state.result'),oldResult);
 assert.deepEqual(t.native.sources,initial);
 assert.equal(t.native.revision,0);
 assert.equal(t.native.history.length,0);
 if(f){
  assert.equal(f.input.value,f.original+' still pending');
  assert.ok(t.run('inlineEditContext.previewRecovery'));
  return;
 }

 const freshPdf={destroy:async()=>{cleanups.push('destroy adopted PDF')}};
 t.control.prepare=async result=>({result,pdf:freshPdf,pages:[],pageCount:1,dispose(){cleanups.push('dispose adopted PDF')}});
 t.control.compile=async()=>({ok:true,build_id:'healthy-retry'});
 await t.elements.get('compile').onclick();
 assert.equal(t.run('state.result.build_id'),'healthy-retry');
 assert.equal(t.run('state.pdf'),freshPdf);
 assert.deepEqual(cleanups,['dispose','destroy']);
 assert.deepEqual(t.native.sources,initial);
 assert.equal(t.native.history.length,0);
});

for (const change of ['active composition', 'settled composition', 'pending source write']) {
 test(`visual candidate yields to ${change} before source changes are acknowledged`, async()=>{
  const t=await setup();
  let releaseVerification,destroyed=0,commits=0,statusLookups=0;
  const native=t.native.invoke.bind(t.native);
  let releaseEdit;
  const editHold=new Promise(resolve=>{releaseEdit=resolve});
  t.native.invoke=async(name,args)=>{
   if(name==='document_commit')commits++;
   if(name==='document_commit_status')statusLookups++;
   if(name==='document_edit')await editHold;
   return native(name,args);
  };
  const verifying=new Promise(resolve=>{
   t.control.verify=()=>new Promise(release=>{releaseVerification=release;resolve()});
  });
  t.control.prepare=async()=>({pageCount:1,pdf:{destroy:async()=>{destroyed++}}});
  const candidate=t.run("commitCurrentBuild({...state.sources,'main.tex':'Visual candidate'})");
  await verifying;
  let sourceWrite;
  if(change==='pending source write'){
   sourceWrite=t.run("state.client.edit('main.tex',[{offset:0,length:15,text:'Original source'}])");
   assert.equal(t.run('state.client.pending'),1);
  }else{
   t.composition.compositionstart();
   if(change==='settled composition')t.composition.compositionend();
  }
  assert.equal(t.run('state.revision'),0,'native revision is still the baseline');
  releaseVerification();
  await new Promise(setImmediate);
  releaseEdit();
  if(sourceWrite)await sourceWrite;
  assert.equal(await candidate,false,'a visual candidate loses ownership');
  assert.equal(commits,0);
  assert.equal(statusLookups,0);
  assert.equal(t.native.history.length,0);
  assert.equal(t.native.pending.size,0);
  assert.equal(destroyed,1);
  assert.equal(t.native.sources['main.tex'],'Original source');
  assert.equal(t.run('state.result.build_id'),'last-good');
 });
}

for(const scenario of ['browser completion','late echo','different window','newer preedit']){
 test(`a ${scenario} at unchanged PDF focus has the correct composition outcome`,async()=>{
  const {f,context}=await browserCompositionHandoff();
  const hostWindow=f.t.run('window');
  f.t.run('performance={now:()=>103}');
  const input=(data,timeStamp)=>{
   f.input.value='Original '+data;
   f.select(f.input.value.length,f.input.value.length);
   f.input.oninput(f.event({isComposing:true,inputType:'insertCompositionText',data,timeStamp}));
  };
  input('café',100);
  f.input.listeners.get('compositionend')(f.event({isTrusted:false,data:'café',
   view:scenario==='different window'?{}:hostWindow,timeStamp:scenario==='late echo'?108:102}));
  if(scenario==='newer preedit')input('cafés',104);
  await context.compositionEnd?.fn();
  if(scenario==='browser completion'){
   assert.equal(context.composing,false);
   assert.equal(context.pendingReplacement.change.selection.content,'source');
   assert.equal(f.t.native.history.length,0);
   await f.t.elements.get('compile').onclick();
   assert.equal(f.t.native.sources['main.tex'],'Original café');
   assert.equal(f.t.native.history.length,1);
   assert.deepEqual(f.t.native.history[0].selection,{file:'main.tex',anchor:15,head:9,secondary:[]});
  }else{
   assert.equal(context.composing,true);
   assert.equal(f.t.native.sources['main.tex'],'Original source');
   assert.equal(f.t.native.history.length,0);
  }
 });
}



for(const [key,offset,affinity,x] of [['ArrowLeft',3,'trailing',10],['ArrowRight',1,'leading',30]]){
 for(const backward of [false,true])test(`${key} collapses the ${backward?'backward':'forward'} selection to its physical RTL edge`,async()=>{
  const t=await setup();
  t.run(`backward=>{
   const clusters=[
    {start:0,end:1,direction:'ltr',left:0,right:10},
    {start:2,end:3,direction:'rtl',left:10,right:20},
    {start:1,end:2,direction:'rtl',left:20,right:30},
    {start:3,end:4,direction:'ltr',left:30,right:40},
   ];
   const entry={text:'aאבb',bidiLayout:{},rows:[{clusters,line:{text:'aאבb'}}]};
   state.view.inlineIndex={};
   self.bidiContext={entry,surface:{selection:backward?{anchor:3,head:1}:{anchor:1,head:3}}};
   focusMappedPdfPoint=point=>{self.movedBidiCaret=point;return true};
  }`)(backward);
  const event={key,preventDefault(){this.prevented=true}};
  assert.equal(t.run('event=>handlePdfRangeKey(event,self.bidiContext)')(event),true);
  assert.equal(event.prevented,true);
  assert.deepEqual(Array.from(t.run('[self.movedBidiCaret.offset,self.movedBidiCaret.affinity,self.movedBidiCaret.x]')),[offset,affinity,x]);
 });
}

for(const shiftKey of [false,true])test(`${shiftKey?'Shift+':'plain '}Arrow stays on the mapped caret when no visual position can be proven`,async()=>{
 const t=await setup();
 t.run(`{
  const row={clusters:[{start:0,end:1,direction:'rtl',left:10,right:20}],line:{text:'א'}};
  const entry={text:'א',bidiLayout:{},rows:[row]};
  state.view.inlineIndex={};
  self.bidiContext={entry,surface:{selection:{anchor:1,head:1},affinity:'trailing',affinityAt:offset=>offset===1?'trailing':null,rowAt:()=>row}};
  pdfArrowPoint=()=>null;
  focusMappedPdfPoint=()=>{throw Error('A boundary had no proven destination')};
 }`);
 const event={key:'ArrowLeft',shiftKey,preventDefault(){this.prevented=true}};
 assert.equal(t.run('event=>handlePdfRangeKey(event,self.bidiContext)')(event),true);
 assert.equal(event.prevented,true);
});

for(const [key,selected,expected] of [
 ['ArrowLeft',[2,4],[3,'trailing',10]],
 ['ArrowRight',[0,2],[1,'leading',30]],
]){
 for(const backward of [false,true]){
  for(const overlay of [false,true])test(`${key} uses the outer selected glyph for a ${backward?'backward':'forward'} ${overlay?'overlay':'inline'} range`,async()=>{
   const t=await setup();
   t.run(`({selected,backward,overlay})=>{
    const clusters=[
     {start:0,end:1,direction:'ltr',left:0,right:10},
     {start:2,end:3,direction:'rtl',left:10,right:20},
     {start:1,end:2,direction:'rtl',left:20,right:30},
     {start:3,end:4,direction:'ltr',left:30,right:40},
    ];
    const row={start:0,end:4,clusters,line:{text:'aאבb'}};
    const laterRow={start:5,end:10,line:{text:'later',page:2}};
    const entry={text:'aאבb later',bidiLayout:{},rows:[row,laterRow]};
    const [start,end]=selected;
    const [anchor,head]=backward?[end,start]:[start,end];
    const point=offset=>({entry,row,offset});
    state.view.inlineIndex={};
    self.bidiEdgeContext={entry,surface:{selection:{anchor,head},rowAt:()=>row}};
    if(overlay)pdfTextRange={owner:self.bidiEdgeContext,view:state.view,revision:state.revision,
      anchor:point(anchor),head:point(head),range:{start:point(start),end:point(end)},layers:new Map()};
    focusMappedPdfPoint=point=>{self.selectedGlyphEdge=point;return true};
   }`)({selected,backward,overlay});
   const event={key,preventDefault(){this.prevented=true}};
   assert.equal(t.run('event=>handlePdfRangeKey(event,self.bidiEdgeContext)')(event),true);
   assert.equal(event.prevented,true);
   assert.deepEqual(Array.from(t.run('[self.selectedGlyphEdge.offset,self.selectedGlyphEdge.affinity,self.selectedGlyphEdge.x]')),expected);
   assert.equal(t.run('pdfTextRange'),null);
  });
 }
}

for(const interaction of ['none','wheel','focus away and back','failed flush']){
 test(`manual Compile tracks ${interaction} before the source flush resolves`,async()=>{
  const t=await setup();
  const listeners=new Map();
  const signals=new Set();
  t.run(`(listeners,signals)=>{
   const observe=(type,callback,options)=>{
    if(options?.signal){
     listeners.set(type,callback);signals.add(options.signal);
     options.signal.addEventListener('abort',()=>listeners.delete(type),{once:true});
    }
   };
   document.addEventListener=observe;
   window.addEventListener=observe;
   const caret={id:'pdf-caret',blur(){document.activeElement=self.focusAfterClose}};
   self.focusAfterClose=surfaceElements.scroller;
   surfaceElements.scroller.addEventListener=(type,callback,options)=>observe('preview:'+type,callback,options);
   document.activeElement=caret;
   const context={entry:{text:'Original source'},surface:{value:'Original source',element:caret}};
   inlineSessions.add(context);
   inlineEditContext=context;
   capturePdfSelection=()=>({view:state.view});
   closeInlineEdit=closed=>{inlineSessions.delete(closed);inlineEditContext=null;surfaceElements.scroller.focus()};
   self.restorations=0;
   restorePdfSelection=()=>{self.restorations++};
   const publish=publishPrepared;
   publishPrepared=(prepared,result,options)=>{
    self.preserveAnchor=options.preserveAnchor;
    publish(prepared,result,options);
    state.view=prepared;
   };
   state.client.flush=()=>new Promise((resolve,reject)=>{
    self.finishFlush=resolve;
    self.failFlush=()=>reject(Error('Synthetic source sync failure'));
   });
  }`)(listeners,signals);
  const compiling=t.run("compile('manual')");
  if(interaction==='wheel')listeners.get('wheel')?.({type:'wheel'});
  if(interaction==='focus away and back'){
   t.run('document.activeElement={id:"other"}');
   listeners.get('preview:blur')?.({relatedTarget:t.run('document.activeElement')});
   t.run('document.activeElement=self.focusAfterClose');
  }
  t.run(interaction==='failed flush'?'self.failFlush()':'self.finishFlush()');
  await compiling;
  assert.ok([...signals].every(signal=>signal.aborted));
  assert.equal(listeners.size,0);
  if(interaction==='failed flush'){
   assert.equal(t.run('state.result.build_id'),'last-good');
   assert.equal(t.run('self.restorations'),0);
   assert.ok(signals.size>0);
  }else{
   assert.equal(t.run('state.result.build_id'),'new-pdf');
   assert.equal(t.run('self.preserveAnchor'),true);
   assert.equal(t.run('self.restorations'),interaction==='none'?1:0);
  }
 });
}
