import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex,caretInterval,caretOffset,isRTLLine,measuredCaretStops} from '../web/core/inline-text.js';
import {paintInlineDraft} from '../web/core/inline-draft.js';
import {extractTextGeometry} from '../web/core/geometry.js';

test('a single RTL run flows from its right edge while logical offsets remain ordered',()=>{
  const {lines}=extractTextGeometry([
    {str:'שלום',dir:'rtl',width:40,fontName:'Hebrew',transform:[10,0,0,10,20,60]},
  ],{},1,100);
  assert.equal(isRTLLine(lines[0]),true);
  const stops=measuredCaretStops(lines[0]);
  assert.deepEqual(stops,[60,50,40,30,20]);
  assert.equal(caretOffset(stops,59),0);
  assert.equal(caretOffset(stops,22),4);
  assert.equal(caretInterval(stops,[0,1,2,3,4],54),0);
  assert.equal(caretInterval(stops,[0,1,2,3,4],27),3);
});

test('cluster boundaries are honored even when geometry decreases',()=>{
  const stops=[50,45,40,30];
  const offsets=[0,1,2,3];
  const valid=index=>index!==1;
  assert.equal(caretOffset(stops,44,valid),2);
  assert.equal(caretInterval(stops,offsets,44,valid),0);
  assert.equal(caretInterval(stops,offsets,60,valid),null);
});

test('numbers and mixed-script runs stay outside the single-direction adapter',()=>{
  for(const text of ['שלום ABC','שלום 123','العربية ١٢']){
    assert.equal(isRTLLine({runs:[{text,direction:'rtl'}]}),false);
  }
  assert.equal(isRTLLine({runs:[{text:'العربية، هذا نص.',direction:'rtl'}]}),true);
});

test('mixed RTL geometry has no editable caret until its logical run order is proved',()=>{
 const text='שלום 123';
 const {lines}=extractTextGeometry([{str:text,dir:'rtl',width:60,fontName:'Hebrew',transform:[10,0,0,10,20,60]}],{},1,100);
 const view={pages:[{lines}]},primary={text,range:[0,text.length],expected:text};
 const index=buildInlineIndex(view,[{file:'main.tex',primary,paragraphs:[]}],{'main.tex':text});
 assert.equal(index.byLine.has(lines[0]),false);
});

test('styled RTL runs map in authored order across separate physical run bounds',()=>{
  const text='שלום עולם';
  const {lines}=extractTextGeometry([
    {str:'עולם',dir:'rtl',width:40,fontName:'Hebrew-Bold',transform:[10,0,0,10,10,60]},
    {str:'שלום',dir:'rtl',width:40,fontName:'Hebrew',transform:[10,0,0,10,55,60]},
  ],{},1,100);
  const line=lines[0];
  assert.equal(line.text,text);
  const primary={text,range:[0,text.length],expected:text};
  const index=buildInlineIndex({pages:[{lines}]},[{file:'main.tex',primary,paragraphs:[]}],{'main.tex':text});
  const {row}=index.byLine.get(line);
  assert.deepEqual(row.stops,[95,85,75,65,55,50,40,30,20,10]);
  assert.equal(row.offsets[caretOffset(row.stops,95)],0);
  assert.equal(row.offsets[caretOffset(row.stops,30)],7);
});

test('displaced or opposing RTL runs remain unmapped',()=>{
  const run=(str,dir,x)=>({str,dir,width:40,fontName:'Hebrew',transform:[10,0,0,10,x,60]});
  for(const [input,text] of [
    [[run('עולם','rtl',20),run('שלום','rtl',55)],'עולם שלום'],
    [[run('hello','ltr',10),run('שלום','rtl',55)],'hello שלום'],
  ]){
    const {lines}=extractTextGeometry(input,{},1,100);
    const primary={text,range:[0,text.length],expected:text};
    const index=buildInlineIndex({pages:[{lines}]},[{file:'main.tex',primary,paragraphs:[]}],{'main.tex':text});
    assert.equal(index.byLine.has(lines[0]),false);
  }
});

test('a styled RTL draft shifts following runs left without moving the line',()=>{
  const text='שלום עולם';
  const {lines}=extractTextGeometry([
    {str:'עולם',dir:'rtl',width:40,fontName:'Bold',transform:[10,0,0,10,20,60]},
    {str:'שלום',dir:'rtl',width:40,fontName:'Roman',transform:[10,0,0,10,65,60]},
  ],{},1,100);
  const page={lines,shell:{dataset:{pdfWidth:'150'}}};
  const primary={text,range:[0,text.length],expected:text};
  const index=buildInlineIndex({pages:[page]},[{file:'main.tex',primary,paragraphs:[]}],{'main.tex':text});
  const {entry,row}=index.byLine.get(lines[0]);
  const placements=[];
  const context={measureText:text=>({width:text.length*10}),setTransform(){},fillRect(){},
    save(){},translate(x,y){placements.push([x,y])},scale(){},fillText(){},restore(){}};
  const canvas={style:{},getContext:()=>context};
  const [draft]=paintInlineDraft(canvas,page,entry,'שלוום עולם',1,row);
  assert.deepEqual(placements,[[105,40],[50,40]]);
  assert.deepEqual(draft.stops,[105,95,85,75,65,55,50,40,30,20,10]);
  assert.deepEqual(draft.offsets,[0,1,2,3,4,5,6,7,8,9,10]);
});

test('contextual Arabic display forms retain the source letter offsets',()=>{
  const text='مرحبا بالعالم', rendered='ﻣﺭﺣﺑﺎ ﺑﺎﻟﻌﺎﻟﻡ';
  const {lines}=extractTextGeometry([
    {str:rendered,dir:'rtl',width:130,fontName:'Arabic',transform:[10,0,0,10,20,60]},
  ],{},1,100);
  const primary={text,range:[0,text.length],expected:text};
  const index=buildInlineIndex({pages:[{lines}]},[{file:'main.tex',primary,paragraphs:[]}],{'main.tex':text});
  const {entry,row}=index.byLine.get(lines[0]);
  assert.equal(entry.text,text);
  assert.deepEqual(row.offsets,Array.from({length:text.length+1},(_,index)=>index));
  assert.equal(row.offsets[caretOffset(row.stops,row.stops[2])],2);
});

test('an Arabic presentation ligature with multiple source letters remains ambiguous',()=>{
  const text='لا', rendered='ﻻ';
  const {lines}=extractTextGeometry([
    {str:rendered,dir:'rtl',width:16,fontName:'Arabic',transform:[10,0,0,10,20,60]},
  ],{},1,100);
  const primary={text,range:[0,text.length],expected:text};
  const index=buildInlineIndex({pages:[{lines}]},[{file:'main.tex',primary,paragraphs:[]}],{'main.tex':text});
  assert.equal(index.byLine.get(lines[0]),undefined);
});
