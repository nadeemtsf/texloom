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
