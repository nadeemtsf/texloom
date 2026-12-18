import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CanvasController} from '../web/core/canvas-controller.js';

// Exercise the actual controller with a small event/DOM boundary, not another
// gesture implementation. Native Windows pointer acceptance remains separate.
class Element{
 constructor(){this.style={};this.events=new Map();this.classList={add(){},remove(){}};this.removed=false;this.width=0;this.height=0;}
 addEventListener(name,fn){this.events.set(name,fn)}
 removeEventListener(name,fn){if(this.events.get(name)===fn)this.events.delete(name)}
 setAttribute(){}
 closest(){return null}
 matches(){return false}
 setPointerCapture(id){this.capture=id}
 focus(options){this.focused=options;document.activeElement=this}
 getContext(){return {drawImage(){}}}
 remove(){this.removed=true}
}
function setup({scale=1,mode='select',revision=0}={}){
 const generated=[];globalThis.document={addEventListener(){},removeEventListener(){},querySelector:()=>null,querySelectorAll:()=>[],createElement:()=>{const e=new Element();generated.push(e);return e}};
 const state={mode,revision,compiled:0,result:{build_id:'current'},sources:{'main.tex':'Text'}};
 const operations=[],notifications=[],eventWindow=new Element();
 const c=new CanvasController({getSession:()=>state,resolve:async()=>{},move:async(...args)=>operations.push(args),edit(){},selected(){},notify:t=>notifications.push(t),eventWindow});
 c.drawFrame=()=>{};
 const canvas=new Element();canvas.width=1000;canvas.style.width='500px';
 const page={querySelector:()=>canvas,append(){}};const frame=new Element();frame.closest=()=>page;
 const selection={kind:'source',page:1,x:20,y:50,width:100,height:20};c.selection=selection;c.view={scale,result:state.result};
 const event={button:0,pointerId:7,clientX:10,clientY:20,preventDefault(){},stopPropagation(){}};
 return {state,c,frame,selection,event,operations,generated,notifications,eventWindow};
}
test('pointer movement renders only an outline and release invokes exactly one edit',async()=>{
 const t=setup();t.c.drag(t.event,t.frame,t.selection);assert.equal(t.frame.capture,7);assert.deepEqual(t.frame.focused,{preventScroll:true});
 for(let n=0;n<20;n++)t.frame.events.get('pointermove')({pointerId:7,clientX:30+n,clientY:40,altKey:false});
 assert.equal(t.operations.length,0);assert.equal(t.generated.length,0);assert.notEqual(t.frame.style.transform,'');
 const up=t.frame.events.get('pointerup');await up({pointerId:7});assert.equal(t.operations.length,1);assert.equal(t.operations[0][0],t.selection);
 assert.equal(t.frame.events.size,0);assert.equal(t.frame.style.transform,'');assert.ok(t.generated.every(e=>e.removed));
});
test('click jitter creates no candidate or ghost',async()=>{
 const t=setup();t.c.drag(t.event,t.frame,t.selection);t.frame.events.get('pointermove')({pointerId:7,clientX:11,clientY:21,altKey:false});await t.frame.events.get('pointerup')({pointerId:7});
 assert.equal(t.operations.length,0);assert.equal(t.generated.length,0);
});
test('Escape clears the gesture and restores its visual state without an edit',()=>{
 const t=setup();t.c.drag(t.event,t.frame,t.selection);t.frame.events.get('pointermove')({pointerId:7,clientX:45,clientY:65,altKey:false});t.c.onEscape({key:'Escape'});
 assert.equal(t.operations.length,0);assert.equal(t.c.selection,null);assert.equal(t.frame.events.size,0);assert.equal(t.frame.style.transform,'');assert.ok(t.generated.every(e=>e.removed));
});
test('pointer cancellation never executes the pending movement',()=>{
 const t=setup();t.c.drag(t.event,t.frame,t.selection);t.frame.events.get('pointermove')({pointerId:7,clientX:45,clientY:65,altKey:false});t.frame.events.get('pointercancel')();
 assert.equal(t.operations.length,0);assert.equal(t.frame.events.size,0);assert.ok(t.generated.every(e=>e.removed));
});

test('losing pointer capture cancels the outline without editing source',()=>{
 const t=setup();t.c.drag(t.event,t.frame,t.selection);t.frame.events.get('pointermove')({pointerId:7,clientX:45,clientY:65,altKey:false});
 t.frame.events.get('lostpointercapture')();assert.equal(t.operations.length,0);assert.equal(t.frame.events.size,0);assert.equal(t.frame.style.transform,'');
});
test('switching windows cancels a held drag and a later deliberate drag still works',async()=>{
 const t=setup();t.c.drag(t.event,t.frame,t.selection);
 t.frame.events.get('pointermove')({pointerId:7,clientX:45,clientY:65,altKey:false});
 t.eventWindow.events.get('blur')();
 assert.equal(t.operations.length,0);assert.equal(t.frame.events.size,0);
 assert.equal(t.frame.style.transform,'');assert.equal(t.c.selection,t.selection);
 assert.equal(t.c.cancelGesture,null);
 t.c.drag(t.event,t.frame,t.selection);
 t.frame.events.get('pointermove')({pointerId:7,clientX:30,clientY:40,altKey:false});
 await t.frame.events.get('pointerup')({pointerId:7});assert.equal(t.operations.length,1);
});

test('disposing a controller releases its window listener and active gesture',()=>{
 const t=setup();t.c.drag(t.event,t.frame,t.selection);t.c.destroy();
 assert.equal(t.eventWindow.events.has('blur'),false);assert.equal(t.frame.events.size,0);
 assert.equal(t.operations.length,0);assert.equal(t.c.view,null);
});
test('switching windows removes a marquee without resolving or replacing the selection',()=>{
 const t=setup(),shell=new Element();let resolutions=0;
 const scroller=new Element();
 shell.closest=selector=>selector==='#preview-scroll'?scroller:null;
 shell.getBoundingClientRect=()=>({left:0,top:0});shell.append=()=>{};
 t.c.resolve=async()=>{resolutions++};
 t.c.marquee({...t.event,target:{closest:()=>null}},shell,[],1);
 shell.events.get('pointermove')({pointerId:7,clientX:80,clientY:90});
 assert.equal(t.generated.length,1);assert.equal(t.generated[0].removed,false);
 t.eventWindow.events.get('blur')();
 assert.equal(t.generated[0].removed,true);assert.equal(shell.events.size,0);
 assert.equal(t.c.selection,t.selection);assert.equal(resolutions,0);assert.equal(t.operations.length,0);
});
test('zoom and free movement preserve PDF-point deltas',async()=>{
 const t=setup({scale:2});t.c.drag(t.event,t.frame,t.selection);t.frame.events.get('pointermove')({pointerId:7,clientX:31,clientY:45,altKey:true});
 assert.equal(t.operations.length,0);await t.frame.events.get('pointerup')({pointerId:7});assert.equal(t.operations[0][1],10.5);assert.equal(t.operations[0][2],12.5);
});
test('stale and reading surfaces do not start a drag',()=>{
 for(const options of [{mode:'read'},{revision:1}]){const t=setup(options);t.c.drag(t.event,t.frame,t.selection);assert.equal(t.frame.events.size,0);assert.equal(t.frame.capture,undefined);assert.equal(t.operations.length,0);}
});

test('Ctrl-click on a typeset line routes to source navigation without creating an edit',()=>{
 const t=setup({mode:'inline',scale:2}),shell=new Element();
 shell.append=()=>{};
 shell.getBoundingClientRect=()=>({left:30});
 const line={text:'Typeset text',x:20,y:60,width:100,height:12};
 const page={shell,lines:[line],number:2};
 const navigations=[],edits=[];
 t.c.revealSource=(...args)=>navigations.push(args);
 t.c.inlineEdit=(...args)=>edits.push(args);
 t.c.bindPage(t.c.view,page);
 const hit=t.generated[0];
 hit.onclick({...t.event,clientX:68,ctrlKey:true});
 assert.deepEqual(navigations,[[line,page,20]]);
 assert.equal(edits.length,0);
 hit.onclick({...t.event,clientX:150});
 assert.deepEqual(edits,[[line,page,60,{extend:undefined}]]);
 assert.equal(navigations.length,1);
});

test('a refused ordinary PDF line click moves focus without starting an editor or gesture',()=>{
 const t=setup({mode:'inline'}),shell=new Element();
 shell.append=()=>{};
 shell.getBoundingClientRect=()=>({left:0,top:0});
 const line={text:'Repeated source',x:20,y:60,width:100,height:12};
 const page={shell,lines:[line],number:3};
 const navigations=[];
 t.c.revealSource=(...args)=>navigations.push(args);
 t.c.inlineEdit=()=>undefined;
 t.c.bindPage(t.c.view,page);
 const hit=t.generated[0],down={...t.event,pointerType:'mouse',clientX:30};
 hit.onpointerdown(down);
 assert.deepEqual(hit.focused,{preventScroll:true});
 assert.equal(hit.capture,undefined);
 assert.equal(t.c.cancelGesture,null);
 assert.deepEqual(navigations,[]);

 for(const modifier of ['ctrlKey','metaKey','shiftKey','altKey']){
   hit.focused=undefined;
   hit.onpointerdown({...down,[modifier]:true});
   assert.equal(hit.focused,undefined);
 }
 hit.onclick({...down,detail:1,ctrlKey:true});
 assert.deepEqual(navigations,[[line,page,30]]);
});

test('dragging PDF text uses document coordinates, keeps the anchor and suppresses the release click',()=>{
 const t=setup({mode:'inline',scale:2}),shell=new Element();
 shell.append=()=>{};
 shell.getBoundingClientRect=()=>({left:30,top:50});
 const line={text:'First row',x:20,y:60,width:100,height:12};
 const page={shell,lines:[line],number:2};
 const starts=[],ends=[];
 t.c.inlineEdit=(...args)=>{starts.push(args);return (x,y)=>{ends.push([x,y]);return true}};
 t.c.bindPage(t.c.view,page);
 const hit=t.generated[0];
 const down={...t.event,pointerType:'mouse',clientX:72,clientY:174,shiftKey:true};
 hit.onpointerdown(down);
 assert.equal(hit.capture,down.pointerId);
 assert.deepEqual(starts,[[line,page,21,{extend:true,drag:true}]]);
 shell.events.get('pointermove')({...down,clientX:73});
 assert.equal(ends.length,0);
 shell.events.get('pointermove')({...down,clientX:150,clientY:216});
 shell.events.get('pointerup')({...down,clientX:170,clientY:220});
 hit.onclick({...down,detail:1,clientX:170,clientY:220});
 assert.deepEqual(ends,[[60,83],[70,85]]);
 assert.equal(starts.length,1);
 assert.equal(shell.events.size,1);
 assert.equal(t.c.cancelGesture,null);
});

test('a native double-click selects a word only after two unmodified stationary mouse clicks',()=>{
 const t=setup({mode:'inline',scale:2}),shell=new Element();
 shell.append=()=>{};
 shell.getBoundingClientRect=()=>({left:30,top:50});
 const line={text:'First row',x:20,y:60,width:100,height:12};
 const page={shell,lines:[line],number:2};
 const edits=[],moves=[],objectEdits=[];
 t.c.inlineEdit=(...args)=>{edits.push(args);return (x,y)=>{moves.push([x,y]);return true}};
 t.c.selectHits=(...args)=>objectEdits.push(args);
 t.c.bindPage(t.c.view,page);
 const hit=t.generated[0],down={...t.event,pointerType:'mouse',clientX:90,clientY:180};
 const click=(event=down,release=event)=>{
   hit.onpointerdown(event);
   shell.events.get('pointerup')?.(release);
 };
 click();click({...down,clientX:92});
 hit.ondblclick({...down,clientX:92});
 assert.deepEqual(edits.splice(0),[
   [line,page,30,{extend:undefined,drag:true}],
   [line,page,31,{extend:undefined,drag:true}],
   [line,page,31,{word:true}],
 ]);
 for(const modifier of ['shiftKey','ctrlKey','metaKey','altKey']){
   click({...down,[modifier]:true});click();
   hit.ondblclick(down);
 }
 click(down,{...down,ctrlKey:true});click();
 hit.ondblclick(down);
 click(down,{...down,clientX:130});click();
 hit.ondblclick(down);
 assert.equal(edits.some(args=>args[3].word),false);
 assert.deepEqual(moves,[[50,65]]);
 t.state.mode='select';
 hit.focus();
 hit.ondblclick(down);
 assert.deepEqual(objectEdits,[[[line],2,true,hit]]);
});

test('a removed PDF page cancels its held text selection',()=>{
 const t=setup({mode:'inline'}),shell=new Element();
 shell.append=()=>{};
 shell.querySelectorAll=()=>[];
 shell.getBoundingClientRect=()=>({left:0,top:0});
 const line={text:'First row',x:20,y:60,width:100,height:12};
 const page={shell,lines:[line],number:1};
 t.c.inlineEdit=()=>()=>true;
 t.c.bindPage(t.c.view,page);
 const hit=t.generated[0];
 hit.onpointerdown({...t.event,pointerType:'mouse'});
 assert.equal(shell.events.size,5);
 t.c.unbindPage(shell);
 assert.equal(shell.events.size,0);
 assert.equal(t.c.cancelGesture,null);
});
test('selecting the verified movable object restores keyboard focus after a PDF publication',()=>{
 const t=setup(),object={id:'text-current',kind:'object',page:1};
 t.c.view.result.objects=[object];t.c.view.objects=new Map([[object.id,{page:1,instances:1,pages:new Set([1])}]]);t.c.view.pages=[{number:1}];
 t.c.drawFrame=()=>t.frame;t.c.selectObject(object.id);
 assert.equal(t.c.selection.id,object.id);assert.deepEqual(t.frame.focused,{preventScroll:true});
});

for (const interruption of ['none', 'refocus', 'rebind', 'epoch', 'revision', 'client', 'mode']) {
  test('keyboard selection checks the original focus and PDF after mapping: ' + interruption, async () => {
    const {c, state, frame, notifications} = setup();
    const origin = new Element();
    origin.focus();
    state.client = {};
    state.buildEpoch = 3;
    const page = {number: 1, lines: [], shell: new Element()};
    page.shell.querySelectorAll = () => [];
    const line = {id: 'entry', page: 1, x: 20, baseline: 60, width: 30, height: 10};
    const view = c.view;
    view.pages = [page];
    let edits = 0;
    c.edit = () => { edits++; };
    c.drawFrame = () => c.selection ? frame : null;
    const deferred = Promise.withResolvers();
    let owns;
    c.resolve = request => {
      owns = request.owns;
      state.busy = true;
      return deferred.promise;
    };
    const pending = c.selectHits([line], 1, true, origin);
    // The native selection proof owns the busy state until it finishes.
    assert.equal(owns(), true);
    if (interruption === 'refocus') {
      origin.events.get('blur')();
      origin.focus();
    } else if (interruption === 'rebind') {
      c.bind(null);
      c.bind(view);
    } else if (interruption === 'epoch') state.buildEpoch++;
    else if (interruption === 'revision') state.compiled = ++state.revision;
    else if (interruption === 'client') state.client = {};
    else if (interruption === 'mode') state.mode = 'read';
    if (['refocus','rebind'].includes(interruption)) assert.equal(owns(), false);
    state.busy = false;
    deferred.resolve({file: 'main.tex', expected_source: 'Text', kind: 'paragraph',
      proof: {schema: 1, build_id: 'current', page: 1, lines: [line], runs: []}});
    await pending;
    assert.equal(c.mappingPage, null);
    assert.equal(edits, interruption === 'none' ? 1 : 0);
    if (interruption === 'none') {
      assert.equal(c.selection.unitKind, 'paragraph');
      assert.equal(document.activeElement, frame);
    } else {
      assert.equal(c.selection, null);
      assert.equal(document.activeElement, origin);
      assert.equal(notifications.length, 1);
    }
    c.destroy();
  });
}

test('zoom keeps a verified object only in its own view and never across a tab switch', () => {
  const {c, state} = setup();
  const shell = new Element();
  shell.querySelectorAll = () => [];
  const page = {number: 1, lines: [], shell};
  const bounds = {page: 1, instances: 1, pages: new Set([1])};
  const object = {id: 'object-a', content: 'First'};
  const view = {pages: [page], scale: 1, result: {...state.result, objects: [object]},
    objects: new Map([[object.id, bounds]])};
  c.bind(view);
  const before = c.selectObject(object.id);
  c.beginZoom();
  view.scale = 1.5;
  c.bind(view);
  assert.equal(c.selection.id, object.id);
  assert.notEqual(c.selection, before);
  assert.equal(c.can('edit', before), false);
  c.bind({...view});
  assert.equal(c.selection, null);
  c.selectObject(object.id);
  c.bind(null);
  c.bind(view);
  assert.equal(c.selection, null);
  c.destroy();
});

test('another pointer cannot move, release or cancel the active drag',async()=>{
  const t=setup();t.c.drag(t.event,t.frame,t.selection);
  t.frame.events.get('pointermove')({pointerId:8,clientX:100,clientY:100});
  await t.frame.events.get('pointerup')({pointerId:8});t.frame.events.get('pointercancel')({pointerId:8});
  assert.equal(t.operations.length,0);assert.equal(t.frame.events.has('pointerup'),true);
  t.frame.events.get('pointermove')({pointerId:7,clientX:30,clientY:40,altKey:false});
  await t.frame.events.get('pointerup')({pointerId:7});assert.equal(t.operations.length,1);
});

test('marquee lost capture removes its listeners and cannot resolve a later release',()=>{
  const t=setup(),shell=new Element();let resolved=0;shell.getBoundingClientRect=()=>({left:0,top:0});shell.append=()=>{};
  const scroller=new Element();
  shell.closest=selector=>selector==='#preview-scroll'?scroller:null;
  t.c.resolve=async()=>{resolved++};t.c.marquee({...t.event,target:{closest:()=>null}},shell,[],1);
  shell.events.get('pointermove')({pointerId:7,clientX:80,clientY:90});
  shell.events.get('lostpointercapture')({pointerId:7});assert.equal(shell.events.size,0);
  assert.equal(t.generated[0].removed,true);assert.equal(resolved,0);assert.equal(t.c.cancelGesture,null);
});


test('zoom refinement fences held drags and selection until the view is ready',()=>{
 const t=setup();t.state.previewZooming=true;
 t.c.drag(t.event,t.frame,t.selection);assert.equal(t.frame.events.size,0);assert.equal(t.operations.length,0);
 t.state.previewZooming=false;t.c.drag(t.event,t.frame,t.selection);assert.equal(t.frame.events.has('pointermove'),true);t.c.destroy();
});

test('rebinding reused PDF page shells removes old hits and pointer handlers',()=>{
 const t=setup(),shell=new Element(),hits=[];let removed=0,oldHandler;
 shell.append=hit=>hits.push(hit);shell.querySelectorAll=()=>hits.splice(0).map(hit=>({remove(){removed++}}));
 const view={scale:1,pages:[{number:1,shell,lines:[{text:'same line',x:10,y:20,width:50,height:15}]}]};
 // bind must own one handler and one hit per source line on every zoom.
 t.generated.length=0;t.c.bind(view);oldHandler=shell.events.get('pointerdown');
 t.c.bind(view);assert.notEqual(shell.events.get('pointerdown'),oldHandler);assert.equal(hits.length,1);assert.equal(removed,1);
 t.c.destroy();assert.equal(shell.events.has('pointerdown'),false);assert.equal(hits.length,0);
});

test('a drop at an independent neighbor is routed to reorder and Alt keeps free movement',async()=>{
 const t=setup();
 const selected={x:20,y:50,width:100,height:10},neighbor={x:20,y:80,width:100,height:10};
 const shell={append(){},getBoundingClientRect:()=>({left:0,top:0})};
 const reorders=[];
 t.c.reorder=async(...args)=>reorders.push(args);
 Object.assign(t.selection,{unitKind:'paragraph',baselineLines:[selected]});
 t.c.view.pages=[{shell,number:1,lines:[selected,neighbor]}];
 for(const altKey of [false,true]){
  t.c.drag(t.event,t.frame,t.selection);
  t.frame.events.get('pointermove')({pointerId:7,clientX:35,clientY:94,altKey});
  assert.equal(reorders.length,0);
  if(!altKey){
   assert.equal(t.generated[0].className,'paragraph-drop-line');
   assert.equal(t.generated[0].textContent,undefined);
   assert.equal(t.generated[0].style.top,'94px');
  }
  await t.frame.events.get('pointerup')({pointerId:7,clientX:35,clientY:94,altKey});
  if(!altKey){
   assert.deepEqual(reorders.pop(),[t.selection,{line:neighbor,before:false,y:94}]);
   assert.equal(t.operations.length,0);
   assert.equal(t.generated[0].removed,true);
  }
 }
 assert.equal(t.operations.length,1);
});
