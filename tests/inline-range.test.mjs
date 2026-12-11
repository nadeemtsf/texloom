import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex} from '../web/core/inline-text.js';
import {currentRangeCaret,exactPdfParagraph,exactPdfParagraphSplit,extendPlainParagraphDelete,inlineRangeParts,literalPdfHistoryRange,moveRangeHead,moveRangeRow,moveRangeWord,planAdjacentPdfDelete,planPlainParagraphChange,planPlainParagraphDelete,rangePointAtRow,reprojectRangePoint,sourceCaretForPdfPoint} from '../web/core/inline-range.js';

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

test('word and vertical PDF navigation require whole grapheme origins',()=>{
  const text='e\u0301 X';
  const first={start:0,end:2,offsets:[0,2],stops:[10,20],line:{text:'e\u0301'}};
  const second={start:3,end:4,offsets:[3,4],stops:[10,20],line:{text:'X'}};
  const entry={text,rows:[first,second]};
  const index={entries:[entry]};
  for(const offset of [-1,1,1.5,text.length+1]){
    const point={entry,row:first,offset};
    assert.equal(moveRangeWord(index,point,1),null);
    assert.equal(moveRangeRow(index,point,1,10),null);
  }
  assert.equal(moveRangeWord(index,{entry,offset:0},1).offset,2);
  assert.deepEqual(moveRangeRow(index,{entry,row:first,offset:2},1),{entry,offset:4,row:second,column:20});
});

test('vertical navigation refuses a missing stop and a stale row even with a carried column', () => {
  const first = {start: 0, end: 4, offsets: [0, 2, 4], stops: [10, 20, 30], line: {text: 'abcd', page: 1}};
  const second = {start: 4, end: 6, offsets: [4, 5, 6], stops: [10, 20, 30], line: {text: 'ef', page: 1}};
  const entry = {text: 'abcdef', rows: [first, second]};
  const index = {entries: [entry]};
  for (const point of [{entry, row: first, offset: 1}, {entry, row: {...first}, offset: 2}]) {
    assert.equal(moveRangeRow(index, point, 1), null);
    assert.equal(moveRangeRow(index, point, 1, 20), null);
  }
  assert.equal(moveRangeRow(index, {entry, row: first, offset: 4}, 1).row, second);
  assert.equal(moveRangeRow(index, {entry, row: second, offset: 4}, -1).row, first);
});

test('vertical navigation preserves the requested bidi stop and refuses an unmatched affinity', () => {
  const first = {start: 0, end: 2, clusters: [
    {start: 0, end: 1, direction: 'ltr', left: 10, right: 20},
    {start: 1, end: 2, direction: 'rtl', left: 40, right: 50},
  ]};
  const second = {start: 2, end: 3, offsets: [2, 3], stops: [20, 50], line: {text: 'b', page: 1}};
  const entry = {text: 'aשb', rows: [first, second]};
  const index = {entries: [entry]};
  assert.equal(moveRangeRow(index, {entry, row: first, offset: 1, affinity: 'leading'}, 1).offset, 3);
  assert.equal(moveRangeRow(index, {entry, row: first, offset: 1, affinity: 'trailing'}, 1).offset, 2);
  const unmatched = {entry, row: first, offset: 2, affinity: 'leading'};
  assert.equal(moveRangeRow(index, unmatched, 1), null);
  assert.equal(moveRangeRow(index, unmatched, 1, 50), null);
});

test('a bidi caret hit does not select an offset inside a mapped cluster',()=>{
  const entry={text:'ש\u05b8A'};
  const split={clusters:[{start:0,end:1,direction:'rtl',left:10,right:20}]};
  const whole={clusters:[{start:0,end:2,direction:'rtl',left:10,right:20}]};
  assert.equal(rangePointAtRow(entry,split,10),null);
  assert.deepEqual(rangePointAtRow(entry,whole,10),{entry,offset:2,row:whole,column:10,affinity:'trailing'});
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

test('a rebuilt bidi view requires the saved side of a logical boundary',()=>{
  const text='AאB';
  const clusters=[
    {start:0,end:1,direction:'ltr',left:0,right:10},
    {start:1,end:2,direction:'rtl',left:10,right:20},
    {start:2,end:3,direction:'ltr',left:20,right:30},
  ];
  const originalRow={start:0,end:text.length,clusters};
  const original={file:'main.tex',start:0,end:text.length,text,expected_source:text,rows:[originalRow]};
  const row={...originalRow,clusters:clusters.map(cluster=>({...cluster,left:cluster.left+50,right:cluster.right+50}))};
  const entry={...original,rows:[row]};
  const byStart=new Map([[0,entry]]);
  const index={bySource:new Map([[original.file,byStart]])};
  const saved={entry:original,offset:1,row:originalRow,affinity:'leading'};
  assert.deepEqual(reprojectRangePoint(index,saved),{entry,offset:1,row,affinity:'leading'});
  assert.deepEqual(reprojectRangePoint(index,{...saved,affinity:'trailing'}),
    {entry,offset:1,row,affinity:'trailing'});
  assert.equal(currentRangeCaret(index,reprojectRangePoint(index,saved)).x,70);
  assert.equal(currentRangeCaret(index,reprojectRangePoint(index,{...saved,affinity:'trailing'})).x,60);

  byStart.set(0,{...entry,rows:[{start:0,end:text.length,offsets:[0,1,2,3]}]});
  assert.equal(reprojectRangePoint(index,saved),null);
  assert.equal(reprojectRangePoint(index,{...saved,affinity:null}).offset,1);

  byStart.set(0,{...entry,rows:[{start:0,end:1,clusters:clusters.slice(0,1)}]});
  assert.equal(reprojectRangePoint(index,saved),null);
  assert.equal(reprojectRangePoint(index,{...saved,affinity:'trailing'}).affinity,'trailing');
});

test('a rebuilt bidi view refuses a side when the authored cluster direction or original proof changes',()=>{
  const clusters=[
    {start:0,end:1,direction:'ltr',left:0,right:8},
    {start:1,end:2,direction:'rtl',left:10,right:18},
    {start:2,end:3,direction:'ltr',left:20,right:28},
  ];
  const row={start:0,end:3,clusters};
  const previous={file:'main.tex',start:0,end:3,text:'AאB',expected_source:'AאB\n\nAאB',rows:[row]};
  const newRow={...row,clusters:clusters.map(cluster=>cluster.start===1?{...cluster,direction:'ltr'}:cluster)};
  const updated={...previous,rows:[newRow]};
  const index={bySource:new Map([[previous.file,new Map([[0,updated],[5,{...updated,start:5,end:8}]])]])};
  const saved={entry:previous,offset:1,row,affinity:'leading'};
  assert.equal(reprojectRangePoint(index,saved),null);
  assert.equal(reprojectRangePoint(index,{...saved,affinity:'trailing'}).row,newRow);
  index.bySource.get(previous.file).set(0,{...updated,rows:[row]});
  assert.equal(reprojectRangePoint(index,{...saved,row:{...row}}),null);
  assert.equal(reprojectRangePoint(index,{...saved,entry:{...previous,expected_source:'AאB'}}),null);
});

test('current mapped caret placement requires a current entry and the exact requested x stop',()=>{
  const a={offsets:[0,2,4],stops:[10,20,30]};
  const b={offsets:[4,5],stops:[12,26]};
  const left={clusters:[{start:4,end:5,direction:'ltr',left:10,right:20}]};
  const right={clusters:[{start:3,end:4,direction:'rtl',left:30,right:42}]};
  const entry={file:'main.tex',start:0,text:'e\u0301abc',rows:[a,b,left,right]};
  const index={bySource:new Map([[entry.file,new Map([[entry.start,entry]])]])};
  assert.equal(currentRangeCaret(index,{entry,offset:4,row:a}).x,30);
  assert.equal(currentRangeCaret(index,{entry,offset:4,row:b}).x,12);
  assert.equal(currentRangeCaret(index,{entry,offset:1,row:a}),null);
  assert.equal(currentRangeCaret(index,{entry,offset:3,row:a}),null);
  assert.equal(currentRangeCaret(index,{entry:{...entry},offset:4,row:a}),null);
  assert.equal(currentRangeCaret(index,{entry,offset:4,row:{...a}}),null);
  assert.equal(currentRangeCaret(index,{entry,offset:4,row:left,affinity:'leading'}).x,10);
  assert.equal(currentRangeCaret(index,{entry,offset:4,row:right,affinity:'trailing'}).x,30);
  assert.equal(currentRangeCaret(index,{entry,offset:4,row:right,affinity:'leading'}),null);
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

function prose(text,content,starts=[0]){
 return {kind:'source',file:'included.tex',start:40,end:40+content.replaceAll('\r\n','\n').length,
   text,content,rows:starts.map(start=>({start,line:{page:2}}))};
}

test('Backspace and Delete target the same explicit LaTeX break from opposite ends',()=>{
 const text='First line\nSecond line.\nThird line.';
 const gap='\\\\*[3pt]\r\n  ';
 const entry=prose(text,'First line'+gap+'Second line.\\\\\r\n  Third line.',[0,11,24]);
 const back=planPlainParagraphDelete(entry,{anchor:11,head:11},{key:'Backspace'});
 const forward=planPlainParagraphDelete(entry,{anchor:10,head:10},{key:'Delete'});
 assert.equal(back.selection.content,gap);
 assert.deepEqual(back.selection,forward.selection);
 assert.equal(back.text,'First lineSecond line.\nThird line.');
 assert.equal(back.joined,'First lineSecond line.');
 assert.equal(back.history.anchor,40+10+gap.replaceAll('\r\n','\n').length);
 assert.equal(forward.history.anchor,50);
});

test('a backwards PDF selection deletes one CRLF source range across a paragraph break',()=>{
 const text='First lead tail\nhead Second closing.';
 const raw='First \r\n  lead tail\r\n\r\nhead Second\r\n  closing.';
 const entry=prose(text,raw);
 const from=text.indexOf('tail'),to=text.indexOf('Second');
 const result=planPlainParagraphDelete(entry,{anchor:to,head:from},{key:'Delete'});
 assert.equal(result.joined,'First lead Second closing.');
 assert.equal(result.selection.content,'tail\r\n\r\nhead ');
 assert.equal(result.selection.start,40+raw.split('tail')[0].replaceAll('\r\n','\n').length);
 assert.equal(result.history.anchor,result.selection.end);
 assert.equal(result.history.head,result.selection.start);
});

test('exact PDF deletion removes complete escaped or composed characters',()=>{
 const text='Costs 15% today and 15% later.';
 const raw='Costs 15\\% today and 15\\% later.';
 const at=text.lastIndexOf('%');
 const escaped=planPlainParagraphDelete(prose(text,raw),{anchor:at+1,head:at+1},{key:'Backspace'});
 assert.equal(escaped.selection.content,'\\%');
 assert.equal(escaped.selection.start,40+raw.lastIndexOf('\\%'));
 assert.equal(escaped.text,'Costs 15% today and 15 later.');
 const accent=prose('A café today.','A café today.');
 const whole=planPlainParagraphDelete(accent,{anchor:5,head:5},{key:'Delete'});
 assert.equal(whole.selection.content,'é');
 assert.equal(planPlainParagraphDelete(accent,{anchor:6,head:6},{key:'Delete'}),null);
 const ascii=planPlainParagraphDelete(prose('Book.','Book.'),{anchor:2,head:2},{key:'Delete'});
 assert.equal(ascii.selection.start,42);
 assert.equal(ascii.text,'Bok.');
});

test('word delete crosses a mapped separator and refuses a protected source boundary',()=>{
 const pair=prose('First tail\nhead Second','First tail\r\n\r\nhead Second');
 const before=planPlainParagraphDelete(pair,{anchor:11,head:11},{key:'Backspace',word:true});
 const after=planPlainParagraphDelete(pair,{anchor:10,head:10},{key:'Delete',word:true});
 assert.equal(before.selection.content,'tail\r\n\r\n');
 assert.equal(after.selection.content,'\r\n\r\nhead');
 assert.equal(planPlainParagraphDelete({...pair,content:'First tail\n\\section{head Second}'},
  {anchor:10,head:10},{key:'Delete',word:true}),null);
});

test('rapid adjacent Backspace preserves one exact source deletion and the initial Undo caret',()=>{
 const text='Keep 15% tail.',raw='Keep 15\\%  tail.';
 const entry=prose(text,raw);
 const head=text.indexOf('%')+1;
 const first=planPlainParagraphDelete(entry,{anchor:head,head},{key:'Backspace'});
 const caret={anchor:head-2,head:head-2};
 const combined=extendPlainParagraphDelete(entry,first,'Keep 1 tail.',caret);
 assert.equal(combined.selection.content,'5\\%');
 assert.equal(combined.joined,'Keep 1 tail.');
 assert.deepEqual(combined.history,first.history);
 assert.equal(extendPlainParagraphDelete(entry,first,'Keep X tail.',caret),first);
 assert.equal(extendPlainParagraphDelete(entry,first,'Keep 1 tail.',{anchor:3,head:3}),first);
});

test('rapid adjacent forward Delete can cover the separator and following grapheme',()=>{
 const text='Keep tail\nénd.',raw='Keep tail\r\n\r\nénd.';
 const entry=prose(text,raw,[0,10]),head=text.indexOf('\n');
 const caret={anchor:head,head};
 const first=planPlainParagraphDelete(entry,caret,{key:'Delete'});
 const combined=extendPlainParagraphDelete(entry,first,'Keep tailnd.',caret);
 assert.equal(combined.selection.content,'\r\n\r\né');
 assert.equal(combined.joined,'Keep tailnd.');
 assert.deepEqual(combined.history,first.history);
 assert.equal(extendPlainParagraphDelete(entry,first,'Keep taiĺnd.',caret),first);
});

test('Delete joins mapped passages using an exact CRLF range and retains its original caret',()=>{
  const raw='Left tail\r\n\r\nhead right.';
  const row=text=>({start:0,line:{page:1,text}});
  const make=(text,start)=>({kind:'source',file:'main.tex',page:1,start,end:start+text.length,
    text,content:text,expected_source:raw,rows:[row(text)]});
  const first=make('Left tail',0),second=make('head right.',first.end+2);
  const index={entries:[first,second],sourceSlices:new Map()};
  const a={entry:first,offset:5},b={entry:second,offset:5};
  const selected=planAdjacentPdfDelete(index,{anchor:b,head:a},{key:'Delete'});
  assert.equal(selected.deletion.selection.content,'tail\r\n\r\nhead ');
  assert.equal(selected.deletion.joined,'Left right.');
  assert.deepEqual(selected.deletion.history,{file:'main.tex',anchor:second.start+5,head:5});
  const head={entry:second,offset:0};
  const joined=planAdjacentPdfDelete(index,{anchor:head,head},{key:'Backspace'});
  assert.equal(joined.deletion.selection.content,'\r\n\r\n');
  assert.deepEqual(joined.deletion.history,{file:'main.tex',anchor:second.start,head:second.start});
  second.page=2;
  const reflow=planAdjacentPdfDelete(index,{anchor:a,head:b},{key:'Delete'});
  assert.equal(reflow.deletion.endPage,2);
  assert.equal(reflow.deletion.proofStart,0);
  assert.equal(reflow.deletion.caretInParagraph,5);
  second.page=3;
  assert.equal(planAdjacentPdfDelete(index,{anchor:a,head:b},{key:'Delete'}),null);
  second.page=1;second.readOnly=true;
  assert.equal(planAdjacentPdfDelete(index,{anchor:a,head:b},{key:'Delete'}),null);
});

test('selecting the complete contents of a plain paragraph targets its original bytes',()=>{
  const entry=prose('A paragraph.','A paragraph.');
  const result=planPlainParagraphDelete(entry,{anchor:0,head:entry.text.length},{key:'Delete'});
  assert.equal(result.text,'');
  assert.equal(result.joined,'');
  assert.equal(result.selection.content,'A paragraph.');
  assert.deepEqual(result.history,{file:'included.tex',anchor:40,head:52});
});

test('standalone LaTeX paragraph commands are exact deletion separators',()=>{
  const text='First.\nNext.',raw='First.\r\n  \\par{}\r\n  Next.';
  const entry=prose(text,raw,[0,7]),selection={anchor:7,head:7};
  const deletion=planPlainParagraphDelete(entry,selection,{key:'Backspace'});
  assert.equal(deletion.selection.content,'\r\n  \\par{}\r\n  ');
  assert.equal(deletion.joined,'First.Next.');
  const commented={...entry,content:raw.replace('\\par{}','\\par{}% preserved comment')};
  assert.equal(planPlainParagraphDelete(commented,selection,{key:'Backspace'}),null);
});

test('an exact source paragraph and backward history range resolve through fresh geometry',()=>{
  const entry=prose('First.\nJoined text.','First.\r\n\r\nJoined text.',[0,7]);
  entry.expected_source=' '.repeat(entry.start)+entry.content;
  const index={entries:[entry]};
  const target=exactPdfParagraph(index,entry.file,48,'Joined text.');
  assert.deepEqual(target,{entry,offset:7});
  assert.equal(exactPdfParagraph(index,entry.file,49,'Joined text.'),null);
  const restored=literalPdfHistoryRange(index,{file:entry.file,anchor:54,head:48});
  assert.equal(restored.anchor.offset,13);
  assert.equal(restored.head.offset,7);
  assert.equal(restored.range.text,'Joined');
  assert.equal(literalPdfHistoryRange({entries:[entry,{...entry}]},{file:entry.file,anchor:54,head:48}),null);
  assert.equal(literalPdfHistoryRange({entries:[{...entry,repeatedText:true}]},{file:entry.file,anchor:54,head:48}),null);
});

test('a whole-paragraph Delete plans the surviving PDF caret using exact source boundaries',()=>{
  const first='First.',middle='Quiet text.',last='Last.';
  const raw=[first,middle,last].join('\r\n\r\n');
  const entry=prose([first,middle,last].join('\n'),raw,[0,first.length+1,first.length+middle.length+2]);
  const start=first.length+1,end=start+middle.length;
  const backward=planPlainParagraphDelete(entry,{anchor:end,head:start},{key:'Delete'});
  assert.equal(backward.text,'First.\n\nLast.');
  assert.equal(backward.joined,'');
  assert.equal(backward.caretAfter,entry.start+first.length);
  assert.deepEqual(backward.history,{file:entry.file,anchor:entry.start+end+1,head:entry.start+start+1});
  const leading=planPlainParagraphDelete(entry,{anchor:first.length,head:0},{key:'Delete'});
  assert.equal(leading.caretAfter,entry.start+2);
});

test('Enter splits inside ordinary PDF prose and captures the original insertion point',()=>{
 const entry=prose('First sentence. Next sentence.','First sentence. Next sentence.');
 const before=planPlainParagraphChange(entry,{anchor:15,head:15},{key:'Enter'});
 const after=planPlainParagraphChange(entry,{anchor:16,head:16},{key:'Enter'});
 assert.equal(before.selection.content,' ');
 assert.deepEqual(before.selection,after.selection);
 assert.equal(before.joined,'First sentence.\nNext sentence.');
 assert.equal(before.history.head,55);
 assert.equal(after.history.head,56);
 assert.equal(planPlainParagraphChange(entry,{anchor:0,head:0},{key:'Enter'}),null);
});

test('a split across a typeset page break resolves both exact authored paragraphs',()=>{
  const first={...prose('First sentence.','First sentence.'),page:3};
  const second={...prose('Next sentence.','Next sentence.'),start:57,end:71,page:4};
  const index={entries:[first,second]};
  assert.deepEqual(exactPdfParagraphSplit(index,first.file,40,57,first.text,second.text),{entry:second,offset:0});
  assert.equal(exactPdfParagraphSplit(index,first.file,40,56,first.text,second.text),null);
  assert.equal(exactPdfParagraphSplit(index,first.file,40,57,second.text,second.text),null);
  second.page=5;
  assert.equal(exactPdfParagraphSplit(index,first.file,40,57,first.text,second.text),null);
});

test('a heading or ordinary bullet can reproject an exact prior caret for Undo',()=>{
  for (const structure of [{headingAfter:66},{listItem:true,ordinaryBullet:true}]){
    const entry={...prose('Sole text.','Sole text.'),...structure};
    entry.rows[0].line.originalLine={};
    entry.expected_source=' '.repeat(entry.start)+entry.content;
    const restored=literalPdfHistoryRange({entries:[entry]},{file:entry.file,anchor:44,head:44});
    assert.equal(restored.head.offset,4);
  }
});

test('source carets and exact edits keep each kind of authored TeX space and punctuation',()=>{
 const text='A 256\u00a0MiB—64\u00a0KiB and “yes”.';
 const raw="A 256~MiB---64\\nobreakspace{}KiB and ``yes''.";
 const entry=prose(text,raw);
 const at=text.indexOf('—');
 assert.deepEqual(sourceCaretForPdfPoint({entry,offset:at}),{file:entry.file,position:entry.start+raw.indexOf('---')});
 assert.deepEqual(sourceCaretForPdfPoint({entry,offset:at+1}),{file:entry.file,position:entry.start+raw.indexOf('---')+3});
 const dash=planPlainParagraphChange(entry,{anchor:at,head:at},{key:'Delete'});
 assert.equal(dash.selection.content,'---');
 const nb=text.lastIndexOf('\u00a0');
 assert.equal(planPlainParagraphChange(entry,{anchor:nb,head:nb},{key:'Delete'}).selection.content,'\\nobreakspace{}');
 const literalText='A---B',literal={...prose(literalText,literalText),literalPunctuation:true};
 assert.equal(planPlainParagraphChange(literal,{anchor:2,head:2},{key:'Delete'}).selection.content,'-');
 assert.equal(sourceCaretForPdfPoint({entry:prose('A generated word','A \\word{}'),offset:4}),null);
});

test('a generated paragraph does not block precise literal carets in neighboring CRLF paragraphs',()=>{
 const first='Unique literal source stays.',generated='First Quince on this page.',last='Last—literal.';
 const rawFirst=first,rawGenerated='First \\Name{} on this page.',rawLast='Last---literal.';
 const entry=prose([first,generated,last].join('\n'),[rawFirst,rawGenerated,rawLast].join('\r\n\r\n'));
 const macro=first.length+1+generated.indexOf('Quince');
 entry.generatedAnchors=[[macro,macro+'Quince'.length,entry.start+rawFirst.length+2+rawGenerated.indexOf('\\Name')]];
 assert.deepEqual(sourceCaretForPdfPoint({entry,offset:12}),{file:entry.file,position:entry.start+12});
 assert.equal(sourceCaretForPdfPoint({entry,offset:macro+1}),null);
 assert.equal(sourceCaretForPdfPoint({entry,offset:first.length+2}),null);
 const lastStart=first.length+generated.length+2;
 assert.deepEqual(sourceCaretForPdfPoint({entry,offset:lastStart+5}),{
   file:entry.file,position:entry.start+rawFirst.length+rawGenerated.length+4+'Last---'.length,
 });
 assert.equal(planPlainParagraphChange(entry,{anchor:12,head:12},{key:'Delete'}),null);
});
