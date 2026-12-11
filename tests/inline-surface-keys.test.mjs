import {test} from 'node:test';
import assert from 'node:assert/strict';
import {InlineSurface} from '../web/core/inline-surface.js';

test('vertical navigation reports the measured column when the caret is on the last row',()=>{
 const row={line:{},start:0,end:5,offsets:[0,1,2,3,4,5],stops:[30,37,44,51,58,65]};
 const surface=Object.create(InlineSurface.prototype);
 surface.entry={rows:[row]};
 surface.element={classList:{contains:()=>false}};
 Object.defineProperty(surface,'selection',{value:{anchor:3,head:3},writable:true});
 assert.deepEqual(surface.navigate('ArrowDown'),{edgeX:51});
 surface.selection={anchor:2,head:3};
 assert.equal(surface.navigate('ArrowDown'),false);
});

test('vertical caret movement keeps its column through a short middle row',()=>{
 const rows=[
  {line:{},start:0,end:4,offsets:[0,1,2,3,4],stops:[30,40,50,60,70]},
  {line:{},start:5,end:6,offsets:[5,6],stops:[30,40]},
  {line:{},start:7,end:11,offsets:[7,8,9,10,11],stops:[30,40,50,60,70]}
 ];
 const surface=Object.create(InlineSurface.prototype);
 surface.entry={rows};
 surface.element={classList:{contains:()=>false}};
 Object.defineProperty(surface,'selection',{value:{anchor:3,head:3},writable:true});
 surface.select=(point,row,anchor,verticalX)=>{surface.selection={anchor:point,head:point};surface.preferredRow=row;surface.verticalX=verticalX};
 surface.drawSelection=()=>{};
 assert.equal(surface.navigate('ArrowDown'),true);
 assert.equal(surface.selection.head,6);
 assert.equal(surface.navigate('ArrowDown'),true);
 assert.equal(surface.selection.head,10);
 assert.equal(surface.verticalX,60);
});

function reflowSurface(value, oldRows, selection, preferredRow=oldRows[0]){
 const surface=Object.create(InlineSurface.prototype);
 const saved=[];
 surface.element={ownerDocument:{}};
 surface.element.ownerDocument.activeElement=surface.element;
 Object.defineProperty(surface,'value',{value});
 Object.defineProperty(surface,'selection',{value:selection});
 surface.entry={rows:oldRows};
 surface.preferredRow=preferredRow;
 surface.verticalX=42;
 surface.initialize = (entry) => saved.push(['initialize', entry]);
 surface.position=(page,entry)=>{surface.entry=entry;surface.page=page};
 surface.select=(head,row,anchor,column)=>saved.push(['select',head,row,anchor,column]);
 surface.drawSelection=()=>{};
 return {surface,saved};
}

test('after reflow, a reversed selection follows its logical offsets to the new page',()=>{
 const oldRows=[{line:{},start:0,end:5},{line:{},start:5,end:11}];
 const rows=[{line:{},start:0,end:2},{line:{},start:3,end:11}];
 const entry={text:'One two now',rows}, nextPage={number:2};
 const {surface,saved}=reflowSurface(entry.text,oldRows,{anchor:10,head:5});
 const activeRow=surface.adoptPage(nextPage,entry,1.25,{});
 assert.equal(surface.page,nextPage);
 assert.equal(activeRow,rows[1]);
 assert.deepEqual(saved, [
   ['initialize', entry],
   ['select', 5, rows[1], 10, 42],
 ]);
});

test('after rebuilding, a caret at a shared wrap stop keeps its trailing affinity',()=>{
 const oldRows=[{line:{},start:0,end:4},{line:{},start:4,end:8}];
 const rows=[{line:{},start:0,end:4},{line:{},start:4,end:9}];
 const entry={text:'Long word',rows};
 const {surface,saved}=reflowSurface(entry.text,oldRows,{anchor:4,head:4});
 assert.equal(surface.adoptPage({number:1},entry,1,{}),rows[0]);
 assert.deepEqual(saved[1],['select',4,rows[0],4,42]);
});

test('reflow does not replace newer input or a live composition',()=>{
 const oldRows=[{line:{},start:0,end:8}];
 const rows=[{line:{},start:0,end:5},{line:{},start:6,end:9}];
 const entry={text:'Short day',rows};
 for(const [value,composing] of [['Unverified input',false],['Short day',true]]){
   const {surface,saved}=reflowSurface(value,oldRows,{anchor:3,head:3});
   surface.adoptPage({number:2},entry,1,{},{composing});
   assert.equal(surface.value,value);
   assert.deepEqual(saved,[]);
 }
});
