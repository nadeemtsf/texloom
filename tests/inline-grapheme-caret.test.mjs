import test from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex,caretOffset,graphemeBoundaries,inlineRows,wordRangeAt} from '../web/core/inline-text.js';
import {InlineSurface} from '../web/core/inline-surface.js';

test('canonical matching maps the displayed accent to the original code units',()=>{
  const authored='E\u0301lan';
  const [row]=inlineRows([{text:'Élan'}],authored);
  assert.deepEqual(row.offsets,[0,2,3,4,5]);
  assert.equal(row.end,authored.length);
  const [reverse]=inlineRows([{text:authored}],'Élan');
  assert.deepEqual(reverse.offsets,[0,0,1,2,3,4]);
  assert.equal(inlineRows([{text:'Elan'}],authored),null);
});

test('a normalized initial cluster matches only a unique rendered occurrence',()=>{
  const text='E\u0301lan enters.';
  const sources={'main.tex':text};
  const one={page:1,text:'Élan enters.',x:20,width:90};
  const flow={file:'main.tex',primary:{text,expected:text,range:[0,text.length]},paragraphs:[]};
  const oneMatch=buildInlineIndex({pages:[{number:1,lines:[one]}]},[flow],sources);
  assert.equal(oneMatch.byLine.get(one).entry.text,text);
  const repeat=buildInlineIndex({pages:[{number:1,lines:[one,{...one}]}]},[flow],sources);
  assert.equal(repeat.entries.length,0);
});

test('the surface skips interior slots of source and displayed graphemes',()=>{
  const surface=Object.create(InlineSurface.prototype);
  const expanded={line:{text:'E\u0301lan'},offsets:[0,0,1,2,3,4],stops:[0,9,10,20,30,40]};
  surface.caretBoundaries=graphemeBoundaries('Élan');
  assert.equal(surface.offsetAt(expanded,6),1);
  assert.equal(surface.offsetAt(expanded,4),0);

  for(const text of ['\u{1D11E}','E\u0301','👩🏽‍🔬','🇵🇸']){
    const row={line:{text},offsets:Array.from({length:text.length+1},(_,n)=>n),
      stops:Array.from({length:text.length+1},(_,n)=>10*n)};
    surface.caretBoundaries=graphemeBoundaries(text);
    assert.deepEqual([...surface.caretBoundaries].sort((a,b)=>a-b),[0,text.length]);
    for(let x=1;x<row.stops.at(-1);x++)assert.ok([0,text.length].includes(surface.offsetAt(row,x)),text);
  }
});

test('word ranges retain Unicode spelling and exclude separators and standalone emoji',()=>{
  const value="E\u0301lan, can't \u05e9\u05dc\u05d5\u05dd \u0643\u0644\u0645\u0629 \u{1f469}\u{1f3fd}\u200d\u{1f52c}.";
  for(const word of ["E\u0301lan","can't","\u05e9\u05dc\u05d5\u05dd","\u0643\u0644\u0645\u0629"]){
    const start=value.indexOf(word),range=wordRangeAt(value,start+1);
    assert.deepEqual(range,{start,end:start+word.length});
  }
  for(const token of [',',' ','\u{1f469}','.']){
    assert.equal(wordRangeAt(value,value.indexOf(token)),null);
  }
});

test('word hit testing distinguishes a glyph from the caret after it',()=>{
  const surface=Object.create(InlineSurface.prototype);
  const value='E\u0301lan, dog';
  const [row]=inlineRows([{text:'\u00c9lan, dog'}],value);
  row.stops=row.offsets.map((_,index)=>index*10);
  surface.caretBoundaries=graphemeBoundaries(value);
  Object.defineProperty(surface,'value',{value});
  assert.equal(surface.offsetAt(row,39),5);
  assert.deepEqual(surface.wordAt(row,39),{start:0,end:5});
  assert.equal(surface.wordAt(row,41),null);
  assert.equal(surface.wordAt(row,55),null);
  assert.deepEqual(surface.wordAt(row,89),{start:7,end:10});
});

test('a mapped word can extend across a discretionary line break',()=>{
  const surface=Object.create(InlineSurface.prototype);
  const value='Alphabetic writing';
  const rows=inlineRows([{text:'Alpha-'},{text:'betic writing'}],value);
  for(const row of rows)row.stops=row.offsets.map((_,index)=>index*10);
  Object.defineProperty(surface,'value',{value});
  assert.deepEqual(surface.wordAt(rows[0],49),{start:0,end:10});
  assert.deepEqual(surface.wordAt(rows[1],4),{start:0,end:10});
  assert.equal(surface.wordAt(rows[0],55),null);
});

test('the changed draft word and its extended hit use the painted width',()=>{
  const surface=Object.create(InlineSurface.prototype);
  const value='cat caf\u00e9';
  const line={text:'cat',x:0,width:30};
  const row={line,offsets:[0,1,2,3],stops:[0,10,20,30]};
  const draft={...row,offsets:Array.from({length:9},(_,index)=>index),
    stops:Array.from({length:9},(_,index)=>index*10),caretColumns:null};
  surface.caretBoundaries=graphemeBoundaries(value);
  Object.defineProperty(surface,'value',{value});
  const hit={style:{}};
  surface.page={inlineLineHits:new Map([[line,hit]])};
  surface.scale=2;
  surface.draftRows=[draft];
  surface.updateDraftHit();
  assert.equal(hit.style.minWidth,'160px');
  assert.deepEqual(surface.wordAt(row,79),{start:4,end:8});
  surface.draftRows=null;
  surface.updateDraftHit();
  assert.equal(hit.style.minWidth,'');
});

test('the changed draft uses the new text boundary information',()=>{
  const surface=Object.create(InlineSurface.prototype);
  const old={line:{text:'K'},offsets:[0,1],stops:[0,15]};
  surface.caretBoundaries=graphemeBoundaries('K𝄞');
  surface.draftRows=[{line:old.line,offsets:[0,1,2,3],stops:[0,15,22,27],caretColumns:null}];
  assert.equal(surface.offsetAt(old,24),3);
  assert.equal(surface.offsetAt(old,16),1);
  assert.equal(caretOffset([1,2],1.5,()=>false),null);
});
