import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex} from '../web/core/inline-text.js';
import {inlineRangeParts,moveRangeHead,moveRangeRow,moveRangeWord,reprojectRangePoint} from '../web/core/inline-range.js';

function twoPassages(gap='\r\n\r\n'){
  const a='First e\u0301.',b='👩🏽‍🔬 second.';
  const raw='\uFEFF'+a+gap+b;
  const start=a.length+gap.replaceAll('\r\n','\n').length;
  const first={start:0,end:a.length,file:'main.tex',page:1,text:a,expected_source:raw,rows:[{line:{page:1}}]};
  const second={start,end:start+b.length,file:'main.tex',page:2,text:b,expected_source:raw,rows:[{line:{page:2}}]};
  return {first,second,index:{entries:[first,second],sourceSlices:new Map()}};
}

test('forward and backward keyboard selection preserve logical Unicode and paragraph order',()=>{
  const {first,second,index}=twoPassages();
  const before={entry:first,offset:6},tail={entry:first,offset:first.text.length};
  const boundary=moveRangeHead(index,tail,1);
  assert.deepEqual(boundary,{entry:second,offset:0});
  const after=moveRangeHead(index,boundary,1);
  assert.equal(after.offset,'👩🏽‍🔬'.length);
  assert.equal(inlineRangeParts(index,before,after).text,'e\u0301.\n\n👩🏽‍🔬');
  assert.equal(inlineRangeParts(index,after,before).text,'e\u0301.\n\n👩🏽‍🔬');
  assert.deepEqual(moveRangeHead(index,boundary,-1),tail);
  assert.equal(inlineRangeParts(index,before,{entry:second,offset:1}),null);
});

test('range navigation reuses the file offsets only within the current index',()=>{
  const {first,second,index}=twoPassages();
  const from={entry:first,offset:first.text.length},to={entry:second,offset:0};
  assert.deepEqual(moveRangeHead(index,from,1),to);
  const cached=index.sourceSlices.get('main.tex');
  assert.equal(typeof cached,'function');
  assert.equal(inlineRangeParts(index,from,to).text,'\n\n');
  assert.equal(index.sourceSlices.get('main.tex'),cached);

  const updated=twoPassages('\r\n\\newpage\r\n');
  assert.equal(moveRangeHead(updated.index,{entry:updated.first,offset:updated.first.text.length},1),null);
  assert.notEqual(updated.index.sourceSlices.get('main.tex'),cached);
});

test('a source command, duplicate mapping, or file boundary stops selection',()=>{
  const crossed=twoPassages('\r\n\\newpage\r\n');
  const from={entry:crossed.first,offset:crossed.first.text.length};
  assert.equal(moveRangeHead(crossed.index,from,1),null);
  assert.equal(inlineRangeParts(crossed.index,from,{entry:crossed.second,offset:0}),null);
  const {first,second,index}=twoPassages();
  const changed={entry:{...second},offset:0};
  assert.equal(inlineRangeParts(index,{entry:first,offset:0},changed),null);
  second.file='another.tex';
  assert.equal(moveRangeHead(index,{entry:first,offset:first.text.length},1),null);
});

test('vertical selection keeps its horizontal column through a short row and into the next page',()=>{
  const row=(page,start,end,stops,text)=>({
    start,end,stops,offsets:Array.from({length:stops.length},(_,i)=>start+i),line:{page,text},
  });
  const first=row(1,0,4,[20,30,40,50,60],'Long');
  const short=row(1,5,6,[20,30],'A');
  const final=row(2,0,5,[20,30,40,50,60,70],'Other');
  const raw='Long A\r\n\r\nOther';
  const previous={rows:[first,short],text:'Long A',file:'main.tex',start:0,end:6,expected_source:raw};
  const next={rows:[final],text:'Other',file:'main.tex',start:8,end:13,expected_source:raw};
  const index={entries:[previous,next]};
  const origin={entry:previous,offset:3,row:first};
  const middle=moveRangeRow(index,origin,1);
  assert.equal(middle.row,short);
  assert.equal(middle.offset,6);
  assert.equal(middle.column,50);
  const across=moveRangeRow(index,middle,1,middle.column);
  assert.equal(across.row,final);
  assert.equal(across.entry,next);
  assert.equal(across.offset,3);
  assert.equal(inlineRangeParts(index,origin,across).text,'g A\n\nOth');
  assert.equal(moveRangeRow(index,across,-1,across.column).offset,6);
});

test('word ranges extend to the next logical word across an adjacent page',()=>{
 const raw='First two\r\n\r\nNext phrase.';
 const make=(text,page,start)=>({file:'main.tex',text,page,start,end:start+text.length,expected_source:raw,
   rows:[{line:{page}}]});
 const first=make('First two',1,0),next=make('Next phrase.',2,11);
 const index={entries:[first,next]};
 const anchor={entry:first,offset:6};
 const end=moveRangeWord(index,anchor,1);
 assert.deepEqual(end,{entry:first,offset:9});
 const across=moveRangeWord(index,end,1);
 assert.deepEqual(across,{entry:next,offset:4});
 assert.equal(inlineRangeParts(index,anchor,across).text,'two\n\nNext');
 assert.deepEqual(moveRangeWord(index,{entry:next,offset:0},-1),anchor);
 const separated={...next,start:13};
 assert.equal(moveRangeWord({entries:[first,separated]},end,1),null);
});

test('a rebuilt view resolves the original source point and its side of a wrap',()=>{
  const {first}=twoPassages(),offset=6;
  const trailing={start:0,end:offset,offsets:[0,offset]};
  const leading={start:offset,end:first.text.length,offsets:[offset,first.text.length]};
  const moved={...first,page:4,rows:[trailing,leading]};
  const bySource=new Map([[first.file,new Map([[first.start,moved]])]]);
  const index={bySource};
  assert.deepEqual(reprojectRangePoint(index,{entry:first,offset,row:{start:0,end:offset}}),
    {entry:moved,offset,row:trailing});
  assert.deepEqual(reprojectRangePoint(index,{entry:first,offset,row:{start:offset,end:10}}),
    {entry:moved,offset,row:leading});
  assert.equal(reprojectRangePoint(index,{entry:first,offset:7}),null);
  bySource.get(first.file).set(first.start,{...moved,expected_source:first.expected_source+' '});
  assert.equal(reprojectRangePoint(index,{entry:first,offset}),null);
  bySource.get(first.file).delete(first.start);
  assert.equal(reprojectRangePoint(index,{entry:first,offset}),null);
});

test('a unique paragraph across consecutive pages retains one logical source range',()=>{
  const text='First line continues here.';
  const line=(text,page)=>({text,page,x:10,width:80,y:20,height:10});
  const first=line('First line',1),second=line('continues here.',2);
  const primary={text,range:[0,text.length],expected:text};
  const groups=[{file:'main.tex',primary,paragraphs:[]}];
  const sources={'main.tex':text};
  const view={pages:[{lines:[first]},{lines:[second]}]};
  const index=buildInlineIndex(view,groups,sources);
  const entry=index.entries[0],[a,b]=entry.rows;
  assert.equal(entry.multiPage,true);
  assert.equal(index.byLine.get(first).entry,index.byLine.get(second).entry);
  const start={entry,offset:6,row:a},end={entry,offset:20,row:b};
  assert.equal(inlineRangeParts(index,start,end).text,text.slice(6,20));
  assert.equal(moveRangeRow(index,start,1).row,b);
  const interrupted={pages:[{lines:[first]},{lines:[line('Running header',2),second]}]};
  assert.equal(buildInlineIndex(interrupted,groups,sources).entries.length,0);
  const duplicate={pages:[{lines:[first]},{lines:[second]},{lines:[line(first.text,3)]},{lines:[line(second.text,4)]}]};
  assert.equal(buildInlineIndex(duplicate,groups,sources).entries.length,0);
  const missing={pages:[{lines:[first]},{inlineReason:'unsupported',lines:[]},{lines:[line(second.text,3)]}]};
  assert.equal(buildInlineIndex(missing,groups,sources).entries.length,0);
  const heading=[{...groups[0],primary:{...primary,numbered_heading:false}}];
  assert.equal(buildInlineIndex(view,heading,sources).entries.length,0);
});
