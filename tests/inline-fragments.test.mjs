import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex,findInlineFlow} from '../web/core/inline-text.js';
import {inlineLineItemAt,inlineLineItems} from '../web/core/inline-fragments.js';
import {inlineRangeParts,planPlainParagraphDelete,rangePointAtRow,sourceCaretForPdfPoint} from '../web/core/inline-range.js';

// Ten points per character keeps every expected caret position readable.
const line=(text,y,x=0,page=1)=>({text,page,x,y,baseline:y+10,height:10,width:text.length*10,
  runs:[{text,x,width:text.length*10,size:10,font:'serif'}]});
const project=(source,...texts)=>{
  let from=0;
  return texts.map(value=>{
    const {text,fragment=true}=typeof value==='string'?{text:value}:value;
    const start=source.indexOf(text,from);
    assert.ok(start>=0,text);
    from=start+text.length;
    return {file:'main.tex',paragraphs:[],primary:{range:[start,from],expected:text,text,...(fragment?{fragment}:{})}};
  });
};
const index=(source,lines,groups)=>buildInlineIndex({pages:[{number:1,lines}]},groups,{'main.tex':source});
const texts=(index,line)=>inlineLineItems(index,line).map(({entry})=>entry.text);

test('two command arguments on one PDF line keep separate source ranges',()=>{
  const source='\\entry{North University}{Oslo, Norway}';
  const row=line('North University Oslo, Norway',0),result=index(source,[row],project(source,'North University','Oslo, Norway'));
  assert.deepEqual(texts(result,row),['North University','Oslo, Norway']);
  const right=inlineLineItemAt(result,row,205);
  assert.equal(right.entry.text,'Oslo, Norway');
  assert.equal(Math.round(right.row.line.x),170);
  assert.equal(right.row.stops[0],right.row.line.x);
  const point=rangePointAtRow(right.entry,right.row,230);
  assert.equal(point.offset,6);
  assert.deepEqual(sourceCaretForPdfPoint(point),{file:'main.tex',position:source.indexOf('Norway')});
  assert.equal(inlineLineItemAt(result,row,20).entry.text,'North University');
});

test('punctuation between arguments and generated text stays read-only',()=>{
  const source='\\contact{Portfolio}{Notes}';
  const row=line('Portfolio | Reference generated | Notes',0);
  const result=index(source,[row],project(source,'Portfolio','Notes'));
  assert.equal(inlineLineItemAt(result,row,220),undefined);
  assert.equal(inlineLineItemAt(result,row,-20).entry.text,'Portfolio');
  assert.equal(inlineLineItemAt(result,row,900).entry.text,'Notes');
});

test('a fragment never starts or ends inside another word',()=>{
  const source='\\x{art}';
  const row=line('party artful',0);
  assert.deepEqual(texts(index(source,[row],project(source,'art')),row),[]);
});

test('repeated arguments follow source order, or their neighbors when a copy is generated',()=>{
  const source='\\e{Alpha}{Oslo}\\e{Beta}{Oslo}\\e{Gamma}{Bergen}';
  const rows=[line('Alpha Oslo',0),line('Beta Oslo',20),line('Gamma Bergen',40)];
  const flows=project(source,'Alpha','Oslo','Beta','Oslo','Gamma','Bergen');
  const plain=index(source,rows,flows);
  assert.deepEqual(rows.map(row=>texts(plain,row)),[['Alpha','Oslo'],['Beta','Oslo'],['Gamma','Bergen']]);
  assert.equal(inlineLineItems(plain,rows[1])[1].entry.start,source.lastIndexOf('Oslo'));
  assert.equal(inlineLineItems(plain,rows[1])[1].entry.repeatedText,true);
  // The page repeats the word below without a source argument.
  const extra=line('Oslo',60),result=index(source,[...rows,extra],flows);
  assert.deepEqual(rows.slice(0,2).map(row=>texts(result,row)[1]),['Oslo','Oslo']);
  assert.deepEqual(texts(result,extra),[]);
});

test('an unresolved repeated argument stays read-only',()=>{
  const source='\\e{Same}';
  const rows=[line('Same',0),line('Same',20)];
  const result=index(source,rows,project(source,'Same'));
  assert.deepEqual(rows.flatMap(row=>texts(result,row)),[]);
});

test('a wrapped argument crosses another column and an inserted hyphen',()=>{
  const source='\\point{Built a deliberate parser}';
  const rows=[line('Built a delib-',0),line('Autumn',0,600),line('erate parser',12)];
  const result=index(source,rows,project(source,'Built a deliberate parser'));
  const [{entry}]=inlineLineItems(result,rows[0]);
  assert.equal(entry.rows.length,2);
  assert.equal(inlineLineItems(result,rows[2])[0].entry,entry);
  assert.deepEqual(texts(result,rows[1]),[]);
  assert.equal(rangePointAtRow(entry,entry.rows[1],50).offset,'Built a deliberate'.length);
});

test('an ordinary passage keeps its line and its source range',()=>{
  const source='A whole passage.\n\n\\e{whole}{Cell}';
  const rows=[line('A whole passage.',0),line('whole Cell',20)];
  const groups=[...project(source,{text:'A whole passage.',fragment:false}),...project(source,'whole','Cell')];
  const nested=groups[1].primary;
  assert.ok(nested.range[1]<groups[0].primary.range[1],'fixture: the first match is inside the passage');
  const last=source.lastIndexOf('whole');
  groups.push({file:'main.tex',paragraphs:[],primary:{...nested,range:[last,last+5]}});
  const result=index(source,rows,groups);
  assert.deepEqual(texts(result,rows[0]),['A whole passage.']);
  assert.deepEqual(texts(result,rows[1]),['whole','Cell']);
  assert.deepEqual(result.entries.map(entry=>entry.start),result.entries.map(entry=>entry.start).toSorted((a,b)=>a-b));
});

test('fragments type as ordinary replacements and never join a paragraph range',()=>{
  const source='\\e{First}{Second}';
  const row=line('First Second',0),view={pages:[{number:1,lines:[row]}]};
  view.inlineIndex=index(source,[row],project(source,'First','Second'));
  const [first,second]=inlineLineItems(view.inlineIndex,row);
  assert.equal(planPlainParagraphDelete(first.entry,{anchor:5,head:5},{key:'Backspace'}),null);
  assert.equal(inlineRangeParts(view.inlineIndex,{entry:first.entry,offset:0,row:first.row},{entry:second.entry,offset:3,row:second.row}),null);
  assert.equal(findInlineFlow(view,{file:'main.tex',start:first.entry.start,text:'First'}).entry,first.entry);
});

test('a font-specific hyphen still matches the hyphen in the source',()=>{
  const source='A well-kept page has two rows.';
  const rows=[line('A well\u2010kept page has',0),line('two rows.',12)];
  const result=index(source,rows,project(source,{text:source,fragment:false}));
  assert.equal(result.byLine.get(rows[0])?.entry.text,source);
});
