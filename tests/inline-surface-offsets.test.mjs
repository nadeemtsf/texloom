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
