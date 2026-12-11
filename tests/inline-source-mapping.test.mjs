import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex,measuredCaretStops} from '../web/core/inline-text.js';
import {InlineSurface} from '../web/core/inline-surface.js';
import {generatedSourceUseAtRow} from '../web/core/inline-range.js';

const line=text=>({text,page:1,x:20,y:40,width:122,height:12});
const flow=text=>({file:'main.tex',primary:{text,range:[0,text.length],expected:text},paragraphs:[]});

test('an opaque-line continuation maps its exact rendered suffix and never clamps the prefix',()=>{
  const text='A mapped 2–4 range wraps here.';
  const group=flow(text);
  group.primary.partial_start=true;
  const first={...line('Opaque pdfL TEX wrote A mapped 2–4'),runs:[
    {...line('Opaque pdfL'),x:20,width:35},
    {...line('TEX wrote A mapped 2–4'),x:56,width:86},
  ]};
  const second={...line('range wraps here.'),y:52};
  const unrelated={...line('Another A mapped 2–4'),y:10};
  const index=rows=>buildInlineIndex({pages:[{lines:rows}]},[group],{'main.tex':text});
  const matching=index([unrelated,line('wrong continuation'),first,second,line('Outside prose.')]);
  assert.equal(matching.entries.length,1);
  assert.equal(matching.byLine.get(unrelated),undefined);
  const row=matching.byLine.get(first).row;
  const offset=first.text.indexOf('A mapped');
  const originalStops=measuredCaretStops(first);
  assert.equal(row.line.x,originalStops[offset]);
  assert.deepEqual(row.stops,originalStops.slice(offset));
  assert.equal(row.line.runs[0].text,'A mapped 2–4');
  assert.equal(row.offsets.at(-1),'A mapped 2–4'.length);
  const surface=Object.create(InlineSurface.prototype);
  assert.equal(surface.offsetAt(row,row.line.x-1),null);
  assert.equal(surface.offsetAt(row,row.line.x),0);
  assert.equal(surface.wordAt(row,row.line.x-1),null);
  assert.equal(index([first,second,{...first,y:75},{...second,y:87}]).entries.length,0);
  assert.equal(index([line('An opaque XA mapped 2–4'),second]).entries.length,0);
  assert.equal(index([first,{...second,text:'range wraps here. Outside prose.'}]).entries.length,0);
  group.primary.partial_start=false;
  assert.equal(index([first,second]).entries.length,0);
});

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

test('TeX punctuation follows the actual font and refuses competing occurrences',()=>{
  const source='Range 2--4.';
  const standard='Range 2–4.';
  const group=flow(source);
  group.primary.text=standard;
  group.primary.literal_text=source;
  const index=rows=>buildInlineIndex({pages:[{lines:rows}]},[group],{'main.tex':source});
  for(const [visible,literal] of [[source,true],[standard,false]]){
    const row=line(visible);
    const mapped=index([row]).byLine.get(row);
    assert.equal(mapped.entry.text,visible);
    assert.equal(mapped.entry.literalPunctuation,literal);
    assert.equal(mapped.row.offsets.at(-1),visible.length);
  }
  for(const rows of [[line(source),line(standard)],[line(standard),line(source)]])
    assert.equal(index(rows).entries.length,0);
});

test('paragraphs printed under different punctuation conventions keep separate edit ranges',()=>{
  const first='First A--B.',second='Second C--D.',source=first+'\n\n'+second;
  const range=(value,start)=>({text:value.replace('--','–'),literal_text:value,expected:value,range:[start,start+value.length]});
  const group={file:'main.tex',primary:{expected:source,text:'First A–B.\nSecond C–D.',literal_text:first+'\n'+second,range:[0,source.length]},
    paragraphs:[range(first,0),range(second,first.length+2)]};
  const rows=[line('First A–B.'),line(second)];
  const {entries}=buildInlineIndex({pages:[{lines:rows}]},[group],{'main.tex':source});
  assert.deepEqual(entries.map(({text,literalPunctuation})=>[text,literalPunctuation]),[[rows[0].text,false],[second,true]]);
});

test('a generated use site follows the punctuation spelling and the clicked glyph',()=>{
  const raw='A---\\Name{} followed.';
  const group={file:'main.tex',primary:{expected:raw,range:[0,raw.length],text:'A—Ada followed.',
    literal_text:'A---Ada followed.',generated_anchors:[[2,5,4,4]]},paragraphs:[]};
  for(const text of [group.primary.text,group.primary.literal_text]){
    const rendered=line(text);
    const {entry,row}=buildInlineIndex({pages:[{lines:[rendered]}]},[group],{'main.tex':raw}).byLine.get(rendered);
    const from=text.indexOf('Ada'),to=from+3;
    assert.deepEqual(entry.generatedAnchors,[[from,to,4]]);
    assert.equal(generatedSourceUseAtRow(entry,row,(row.stops[from]+row.stops[to])/2),4);
    assert.equal(generatedSourceUseAtRow(entry,row,row.stops[from]-0.01),null);
    assert.equal(generatedSourceUseAtRow(entry,row,row.stops[to]),null);
  }
});
