import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex} from '../web/core/inline-text.js';

const line=text=>({text,page:1,x:20,y:40,width:122,height:12});
const flow=text=>({file:'main.tex',primary:{text,range:[0,text.length],expected:text},paragraphs:[]});

test('the editable range index finds smart quotes and ligatures at the start of rendered text',()=>{
  for(const [source,rendered] of [
    ["'Word after an apostrophe.",'’Word after an apostrophe.'],
    ['`Word after a grave accent.','‘Word after a grave accent.'],
    ['‘A literal curly quote.','‘A literal curly quote.'],
    ['flower with a ligature.',' ﬂower with a ligature.'],
  ]){
    const row=line(rendered);
    const index=buildInlineIndex({pages:[{lines:[row]}]},[flow(source)],{'main.tex':source});
    assert.equal(index.byLine.get(row)?.entry.text,source,rendered);
    const offsets=index.byLine.get(row).row.offsets;
    assert.equal(offsets[0],0);
    assert.equal(offsets.at(-1),source.length);
  }
});

test('normalizing the initial quote never picks an ambiguous rendered occurrence',()=>{
  const source="'Duplicate sentence.";
  const lines=[line('’Duplicate sentence.'),line('’Duplicate sentence.')];
  const index=buildInlineIndex({pages:[{lines}]},[flow(source)],{'main.tex':source});
  assert.equal(index.byLine.size,0);
});
