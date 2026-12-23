import assert from 'node:assert/strict';
import {test} from 'node:test';
import {InlineSurface} from '../web/core/inline-surface.js';

test('a mapped PDF edit surface reads both selection ends without laying out a copy',()=>{
  const first = {}, last = {};
  const selection = {anchorNode:last,anchorOffset:7,focusNode:first,focusOffset:2,isCollapsed:false,rangeCount:1};
  const surface = Object.create(InlineSurface.prototype);
  surface.element = {
    contains:node=>node===first||node===last,
    ownerDocument:{getSelection:()=>selection}
  };
  surface.textOffsets = new WeakMap([[first,0],[last,19]]);
  assert.deepEqual(surface.selection,{anchor:26,head:2});
});

test('a selection outside the PDF edit surface has no cached offsets',()=>{
  const text = {}, outside = {};
  const selection = {anchorNode:text,anchorOffset:0,focusNode:outside,focusOffset:1,rangeCount:1};
  const surface = Object.create(InlineSurface.prototype);
  surface.element = {
    contains:node=>node===text,
    ownerDocument:{getSelection:()=>selection}
  };
  surface.textOffsets = new WeakMap([[text,0]]);
  assert.equal(surface.selection,null);
});

test('browser input and composition invalidate old text offsets before refresh',()=>{
  const listeners = new Map();
  const element = {
    ownerDocument:{createElement:()=>({setAttribute(){},remove(){}})},
    addEventListener:(event,handler,capture)=>{assert.equal(capture,true);listeners.set(event,handler);},
    removeEventListener:(event,handler,capture)=>{assert.equal(capture,true);assert.equal(listeners.get(event),handler);listeners.delete(event);},
    classList:{remove(){}}
  };
  const surface = new InlineSurface(element);
  for(const event of ['input','compositionstart']){
    surface.textOffsets = new WeakMap();
    listeners.get(event)();
    assert.equal(surface.textOffsets,null);
  }
  surface.dispose();
  assert.equal(listeners.size,0);
});

test('browser input and composition clear the affinity of the previous logical offset',()=>{
  const listeners=new Map();
  const element={ownerDocument:{createElement:()=>({setAttribute(){}})},
    addEventListener:(event,handler)=>listeners.set(event,handler)};
  const surface=new InlineSurface(element);
  for(const event of ['input','compositionstart']){
    surface.affinity='trailing';
    surface.affinityOffset=1;
    assert.equal(surface.affinityAt(1),'trailing');
    assert.equal(surface.affinityAt(2),null);
    listeners.get(event)();
    assert.equal(surface.affinityAt(1),null);
  }
});

test('Home and End follow the rendered row and preserve the anchor when extended',()=>{
  const row={start:10,end:34,line:{}};
  const surface=Object.create(InlineSurface.prototype);
  surface.element={classList:{contains:()=>false}};
  surface.entry={rows:[row]};
  let selection={anchor:22,head:22};
  Object.defineProperty(surface,'selection',{get:()=>selection});
  surface.select=(head,position,anchor)=>{
    assert.equal(position,row);
    selection={anchor,head};
  };
  surface.drawSelection=()=>{};
  assert.equal(surface.navigate('End',true),true);
  assert.deepEqual(selection,{anchor:22,head:34});
  assert.equal(surface.navigate('Home',true),true);
  assert.deepEqual(selection,{anchor:22,head:10});
  assert.equal(surface.navigate('End'),true);
  assert.deepEqual(selection,{anchor:34,head:34});
});

for(const backwards of [false,true])test(`PDF publication preserves the ${backwards?'backward':'forward'} logical range when the caret edge loses proof`,()=>{
  const text='AאB';
  const row={start:0,end:3,clusters:[
    {start:0,end:1,direction:'ltr',left:0,right:8},
    {start:1,end:2,direction:'rtl',left:10,right:18},
    {start:2,end:3,direction:'ltr',left:20,right:28},
  ]};
  const entry={file:'main.tex',start:0,end:3,text,expected_source:text,rows:[row]};
  const newRow={...row,clusters:row.clusters.map(cluster=>({...cluster,left:cluster.left+60,right:cluster.right+60}))};
  const newEntry={...entry,rows:[newRow]};
  const head=backwards?1:2;
  const anchor=backwards?2:1;
  const affinity=backwards?'leading':'trailing';
  const surface=Object.create(InlineSurface.prototype);
  surface.element={ownerDocument:{}};
  surface.element.ownerDocument.activeElement=surface.element;
  surface.entry=entry;
  surface.preferredRow=row;
  surface.affinity=affinity;
  surface.affinityOffset=head;
  Object.defineProperties(surface,{selection:{value:{anchor,head}},value:{value:text}});
  surface.initialize=next=>{surface.entry=next};
  surface.position=()=>{};
  surface.rowAt=()=>surface.preferredRow;
  surface.drawSelection=()=>{};
  surface.select=(offset,at,start,_column,side=null)=>{surface.rebound={offset,at,start,side}};

  surface.adoptPage({},newEntry,1,{});
  assert.deepEqual(surface.rebound,{offset:head,at:newRow,start:anchor,side:affinity});
  const unproved={...newRow,clusters:newRow.clusters.map(cluster=>cluster.start===1?{...cluster,direction:'ltr'}:cluster)};
  surface.adoptPage({},{...newEntry,rows:[unproved]},1,{});
  assert.deepEqual(surface.rebound,{offset:head,at:unproved,start:anchor,side:null});
});

test('a draft keeps its text while Home hides the document',()=>{
  // innerText leaves out text whose computed visibility is hidden.
  const body={children:[],append(node){this.children.push(node);node.parent=this}};
  const node=(text,style={visibility:'hidden'})=>({
    style,ownerDocument:{body},removeAttribute(){},
    get innerText(){return /visibility:visible/u.test(this.style.cssText||'')&&this.parent===body?text:''},
    checkVisibility(options){assert.equal(options.visibilityProperty,true);return false},
    cloneNode(deep){assert.equal(deep,true);return node(text,{})},
    remove(){body.children.splice(body.children.indexOf(this),1)},
  });
  const surface=Object.create(InlineSurface.prototype);
  surface.element=node('First paragraph.\r\nSecond paragraph.');
  assert.equal(surface.value,'First paragraph.\nSecond paragraph.');
  assert.deepEqual(body.children,[]);
  surface.element={checkVisibility:()=>true,innerText:'Visible draft'};
  assert.equal(surface.value,'Visible draft');
});
