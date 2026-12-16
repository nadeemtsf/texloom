import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PDFSearch,pdfSearchRange} from '../web/core/pdf-search.js';

function setup(){
  const elements=new Map(),events=[],errors=[],pending=new Map();
  const element=id=>elements.get(id)||elements.set(id,{value:'',textContent:'',addEventListener(){}}).get(id);
  const view={result:{build_id:'cached-pdf'},pageCount:2,pages:[1,2].map(n=>({shell:{isConnected:true,classList:{add:()=>events.push(n)},scrollIntoView(){}}})),
    ensurePage:n=>new Promise((resolve,reject)=>pending.set(n,{resolve,reject}))};
  const search=new PDFSearch({document:{getElementById:element,querySelectorAll:()=>[],addEventListener(){}},getView:()=>view,notify:e=>errors.push(e)});
  search.highlight=(_page,occurrence)=>events.push('highlight '+occurrence);
  search.document.activeElement=search.input;
  search.input.value='target';search.searchedQuery='target';search.searchedView=view;search.matches=[{page:1,occurrence:0},{page:2,occurrence:1}];
  return {search,view,events,errors,pending};
}
test('a slower earlier navigation cannot replace the newest PDF match',async()=>{
  const {search,events,pending}=setup();
  const first=search.step(1),second=search.step(1);
  pending.get(2).resolve();await second;pending.get(1).resolve();await first;
  assert.deepEqual(events,[2,'highlight 1']);assert.equal(search.count.textContent,'2 / 2');
});
test('reset while a page loads prevents stale highlighting and match counts',async()=>{
  const {search,events,pending}=setup();const first=search.step(1);search.reset();
  pending.get(1).resolve();await first;
  assert.deepEqual(events,[]);assert.equal(search.count.textContent,'');
});
test('failure of superseded navigation does not report a new error',async()=>{
  const {search,errors,pending}=setup();const first=search.step(1),second=search.step(1);
  pending.get(2).resolve();await second;pending.get(1).reject(Error('old page unavailable'));await first;
  assert.deepEqual(errors,[]);assert.equal(search.count.textContent,'2 / 2');
});

test('leaving the workspace cancels pending navigation and keeps the last displayed match',async()=>{
  const {search,events,pending}=setup();
  const first=search.step(1);
  pending.get(1).resolve();await first;
  const second=search.step(1);
  search.setWorkspaceAvailable(false);
  search.setWorkspaceAvailable(true);
  pending.get(2).resolve();await second;
  assert.deepEqual(events,[1,'highlight 0']);
  assert.equal(search.count.textContent,'1 / 2');
  assert.equal(search.suspend().index,0);
});


test('returning to an unchanged PDF restores the previous result without scrolling or retaining the PDF object',async()=>{
  const {search,view,events,pending}=setup();
  const last=search.step(-1);
  pending.get(2).resolve();await last;
  events.length=0;pending.clear();
  view.pages[1].shell.scrollIntoView=()=>assert.fail('Tab restore jumped to the match');
  search.highlight=(_page,occurrence,options)=>{
    assert.equal(options.scroll,false);
    events.push('highlight '+occurrence);
    return true;
  };
  const saved=search.suspend();
  assert.deepEqual(Object.keys(saved),['buildId','query','matches','index']);
  assert.equal(search.count.textContent,'');
  await search.restore(saved);
  assert.deepEqual(events,['highlight 1',2]);
  assert.equal(search.count.textContent,'2 / 2');
  assert.equal(pending.size,0,'restoring keeps the visible page and skips a PDF render request');
});

test('a different compilation rebuilds the same query passively instead of applying stale hits',async()=>{
  const {search,view,events,pending}=setup();
  const saved=search.suspend(),pages=[];
  search.getView=()=>replacement;
  const replacement={...view,result:{build_id:'new-pdf'},pdf:{async getPage(number){
    pages.push(number);
    return {getTextContent:async()=>({items:[{str:number===2?'target target':'target'}]})};
  }}};
  await search.restore(saved);
  assert.deepEqual(pages,[1,2]);
  assert.deepEqual(events,[]);
  assert.equal(pending.size,0);
  assert.equal(search.count.textContent,'3 matches');
  const previous=search.step(-1);
  pending.get(2).resolve();await previous;
  assert.equal(search.count.textContent,'3 / 3');
});

test('explicit navigation takes over a passive search already in progress',async()=>{
  const {search,view,pending}=setup();
  let unblock,reads=0;
  view.pdf={getPage:()=>{
    reads++;
    if(reads===1)return new Promise(resolve=>{unblock=resolve});
    return Promise.resolve({getTextContent:async()=>({items:[{str:'target'}]})});
  }};
  search.document.activeElement=search.input;
  const refresh=search.refreshFocused();
  const previous=search.step(-1);
  search.refreshFocused();
  unblock({getTextContent:async()=>({items:[{str:'target'}]})});
  await new Promise(setImmediate);
  pending.get(2).resolve();
  await Promise.all([refresh,previous]);
  assert.equal(reads,2);
  assert.equal(search.count.textContent,'2 / 2');
});


test('query changes reuse extracted page text only for the current PDF view',async()=>{
 const {search,view}=setup();
 let extraction=0;
 view.pdf={async getPage(n){
   return {getTextContent:async()=>{extraction++;return {items:[{str:n===1?'target another':'another'}]}}};
 }};
 await search.find(null);
 assert.equal(search.count.textContent,'1 match');
 search.input.value='another';
 search.input.oninput({isComposing:true});
 await search.find(null);
 assert.equal(search.count.textContent,'2 matches');
 assert.equal(extraction,2);
 const next={...view,result:{build_id:'changed-build'},pdf:{async getPage(){
   return {getTextContent:async()=>{extraction++;return {items:[{str:'new text'}]}}};
 }}};
 search.getView=()=>next;
 await search.find(null);
 assert.equal(search.count.textContent,'No matches');
 assert.equal(extraction,4);
});

test('a newest query shares in-flight extraction and a failed page can be retried',async()=>{
 const {search,view,errors}=setup();
 let rejectFirst,reads=0;
 view.pdf={async getPage(){
   reads++;
   return {getTextContent:()=>reads===1?
     new Promise((_,reject)=>{rejectFirst=reject}):
     Promise.resolve({items:[{str:'new text'}]})};
 }};
 const stale=search.find(null);
 await new Promise(setImmediate);
 search.input.value='new text';
 const latest=search.find(null);
 rejectFirst(Error('One temporary extraction failure'));
 await Promise.all([stale,latest]);
 assert.equal(reads,1);
 assert.deepEqual(errors,['One temporary extraction failure']);
 await search.find(null);
 assert.equal(reads,3);
 assert.equal(search.count.textContent,'2 matches');
});


test('a full search retains no text for a page that would exceed the cache limit',async()=>{
 const {search,view,errors}=setup();
 const nearLimit='A'.repeat(8_000_000);
 view.pdf={getPage:async n=>({getTextContent:async()=>({items:[{str:n===1?nearLimit:'B'}]})})};
 await search.find(null);
 assert.match(errors[0],/eight-million-character limit/);
 assert.equal(search.textCache.characters,8_000_000);
 assert.deepEqual([...search.textCache.pages.keys()],[1]);
 search.suspend();
 assert.equal(search.textCache,null);
});


test('PDF Find treats adjacent styled runs as one word and collapses explicit line whitespace',async()=>{
 const {search,view}=setup();
 const items=[{str:'A con'},{str:'tin'},{str:'uation ',hasEOL:true},{str:'  line'}];
 view.pageCount=1;
 view.pdf={async getPage(){return {getTextContent:async()=>({items})}}};
 search.input.value='continuation line';
 await search.find(null);
 assert.equal(search.matches.length,1);
 assert.deepEqual(pdfSearchRange('A continuation    line','continuation line'),[2,22]);
 search.input.value='con tin';
 await search.find(null);
 assert.equal(search.matches.length,0,'a style change cannot introduce a new word gap');
});

test('the highlighted range starts and ends in the text nodes of a split-run match',t=>{
 const {search}=setup();
 delete search.highlight;
 const highlights=new Map(),endpoints=[];
 t.mock.method(search.document,'querySelectorAll',()=>[]);
 const originalCss=globalThis.CSS,originalHighlight=globalThis.Highlight;
 t.after(()=>{globalThis.CSS=originalCss;globalThis.Highlight=originalHighlight});
 globalThis.CSS={highlights};
 globalThis.Highlight=class{constructor(range){this.range=range}};
 search.document.createRange=()=>({
   setStart:(node,offset)=>endpoints.push(['start',node.data,offset]),
   setEnd:(node,offset)=>endpoints.push(['end',node.data,offset])
 });
 const span=data=>({firstChild:{nodeType:3,data},scrollIntoView(){}});
 const parts=[span('A '),span('con'),span('tinuation'),{nodeName:'BR'},span(' line')];
 search.input.value='continuation line';
 assert.equal(search.highlight({shell:{querySelectorAll:()=>parts}},0,{scroll:false}),true);
 assert.deepEqual(endpoints,[['start','con',0],['end',' line',5]]);
 assert.ok(highlights.has('texloom-search'));
});
