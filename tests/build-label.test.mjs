import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildLabel,showBuildLabel} from '../scripts/build-label.mjs';

const git=(changed,commit='0123abc')=>(root,command)=>command==='rev-parse'
  ?{status:commit?0:128,stdout:commit?commit+'\n':''}:{status:changed?1:0,stdout:''};

test('the header names the version and commit of a build',async()=>{
  const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
  const shown=showBuildLabel(html,buildLabel('1.2.3','.',git(false)));
  assert.match(shown,/<small id="app-version" title="Texloom 1\.2\.3, built from commit 0123abc">v1\.2\.3 · 0123abc<\/small>/u);
  assert.doesNotMatch(shown,/>DESKTOP</u);
});

test('a changed tree is marked and a source archive keeps its version',()=>{
  assert.equal(buildLabel('1.2.3','.',git(true)).text,'v1.2.3 · 0123abc+');
  assert.equal(buildLabel('1.2.3','.',git(false,'')).text,'v1.2.3');
  assert.throws(()=>showBuildLabel('<html></html>',{text:'',title:''}),/no place/u);
});
