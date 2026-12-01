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
