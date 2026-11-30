import test from 'node:test';
import assert from 'node:assert/strict';
import {buildInlineIndex} from '../web/core/inline-text.js';

function sample(numbered_heading, duplicate=false){
 const file='main.tex',text='The title',value={file,primary:{range:[0,text.length],expected:text,text,numbered_heading},paragraphs:[]};
 const counter={text:'1.1',x:30,width:13,height:14},title={text,x:60,width:75,height:14};
 const line={page:1,x:30,y:63,width:105,height:14,baseline:75,text:'1.1 The title',runs:[counter,title]};
 const lines=duplicate?[line,{...line}]:[line];
 return {line,index:buildInlineIndex({pages:[{number:1,lines}]},[value],{[file]:text})};
}

test('a numbered heading uses the title runs while retaining the original hit target',()=>{
 const {line,index}=sample(true),match=index.byLine.get(line);
 assert.equal(match.entry.text,'The title');
 assert.equal(match.row.line.x,60);
 assert.equal(match.row.line.width,75);
 assert.equal(match.row.line.text,'The title');
 assert.equal(match.row.line.originalLine,line);
 assert.deepEqual(match.row.line.runs,[line.runs[1]]);
});

test('prose and starred titles cannot discard a rendered leading number',()=>{
 assert.equal(sample(undefined).index.entries.length,0);
 assert.equal(sample(false).index.entries.length,0);
});

test('identical numbered titles without a disambiguating match stay read-only',()=>{
 assert.equal(sample(true,true).index.entries.length,0);
});

test('list bodies exclude the bullet or number and retain all wrapped rows',()=>{
 const file='main.tex', text='First item continues here.';
 const expected='First item\n  continues here.';
 for(const label of ['•','2.']){
  const primary={range:[0,expected.length],expected,text,list_item:true};
  const counter={text:label,x:30,width:8,height:14};
  const body={text:'First item',x:50,width:65,height:14};
  const first={page:1,x:30,y:61,width:85,height:14,text:label+' First item',runs:[counter,body]};
  const second={page:1,x:50,y:76,width:100,height:14,text:'continues here.'};
  const view={pages:[{number:1,lines:[first,second]}]},sources={[file]:expected};
  const index=buildInlineIndex(view,[{file,primary,paragraphs:[]}],sources);
  const match=index.byLine.get(first);
  assert.equal(match.entry.listItem,true);
  assert.deepEqual(match.row.line.runs,[body]);
  assert.equal(match.row.stops[0],50);
  assert.equal(index.byLine.get(second).entry,match.entry);
  assert.equal(match.entry.text,text);
  const plain={...primary,list_item:false};
  assert.equal(buildInlineIndex(view,[{file,primary:plain,paragraphs:[]}],sources).entries.length,0);
 }
});

test('a wrapped item with a merged PDF label starts at its continuation column',()=>{
 const file='main.tex',text='First item continues here.';
 const primary={range:[0,text.length],expected:text,text,list_item:true};
 const bare={page:1,x:50,y:20,width:130,height:14,text};
 for(const label of ['•','12.']){
  const run={text:label+' First item',x:30,width:85,height:14};
  const first={...run,page:1,y:61,runs:[run]};
  const second={page:1,x:50,y:76,width:100,height:14,text:'continues here.'};
  const view={pages:[{number:1,lines:[bare,first,second]}]};
  const index=buildInlineIndex(view,[{file,primary,paragraphs:[]}],{[file]:text});
  assert.equal(index.byLine.has(bare),false);
  const match=index.byLine.get(first);
  assert.equal(match.row.line.originalLine,first);
  assert.equal(match.row.line.runs[0].text,'First item');
  assert.equal(match.row.stops[0],50);
  assert.equal(match.row.stops.at(-1),115);
  assert.equal(index.byLine.get(second).entry,match.entry);
 }
});

test('typeset spacing maps to the authored nonbreaking separator',()=>{
 const file='main.tex',source='Limit 256~MiB.',text='Limit 256\u00a0MiB.';
 const primary={range:[0,source.length],expected:source,text};
 for(const separator of [' ','\u00a0']){
  const line={page:1,x:30,y:61,width:85,height:14,text:'Limit 256'+separator+'MiB.'};
  const index=buildInlineIndex({pages:[{number:1,lines:[line]}]},[{file,primary,paragraphs:[]}],{[file]:source});
  const match=index.byLine.get(line);
  assert.equal(match.entry.text,text);
  assert.equal(match.row.offsets[10],10);
 }
});
