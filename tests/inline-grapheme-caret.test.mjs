import test from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex,caretOffset,graphemeBoundaries,inlineRows} from '../web/core/inline-text.js';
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

test('the changed draft uses the new text boundary information',()=>{
  const surface=Object.create(InlineSurface.prototype);
  const old={line:{text:'K'},offsets:[0,1],stops:[0,15]};
  surface.caretBoundaries=graphemeBoundaries('K𝄞');
  surface.draftRows=[{line:old.line,offsets:[0,1,2,3],stops:[0,15,22,27],caretColumns:null}];
  assert.equal(surface.offsetAt(old,24),3);
  assert.equal(surface.offsetAt(old,16),1);
  assert.equal(caretOffset([1,2],1.5,()=>false),null);
});
