import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PDFPageActions} from '../web/core/pdf-page-actions.js';

function setup(){
  const nodes=new Map(),copies=[],messages=[];
  function element(id){
    if(!nodes.has(id)){
      const attributes=new Map(),handlers={};
      nodes.set(id,{open:false,handlers,attributes,scrollTop:0,classList:{toggle(){}},
        addEventListener:(name,callback)=>{handlers[name]=callback},
        getAttribute:name=>attributes.get(name),
        setAttribute:(name,value)=>attributes.set(name,value),
        showModal(){this.open=true},close(){this.open=false;handlers.close?.()},select(){this.selected=true},contains(){return false},closest(){return null},
        focus(){this.focused=true},getBoundingClientRect:()=>({top:50}),
      });
    }
    return nodes.get(id);
  }
  const state={mode:'read',generation:0,epoch:0,view:{
    pageCount:2,pages:[{shell:{getBoundingClientRect:()=>({top:50})}},{shell:{getBoundingClientRect:()=>({top:550})}}],
    pdf:{getPage:async n=>({getTextContent:async()=>({items:[{str:'Page '+n,hasEOL:true},{str:'Second line.'}]})})},
  }};
  const scroller=element('preview-scroll');
  scroller.contains=node=>state.view.pages.some(page=>page.shell===node);
  const actions=new PDFPageActions({
    document:{getElementById:element,querySelector:()=>null},scroller,count:element('page-count'),
    getContext:()=>({...state}),currentPage:()=>2,copyText:async text=>copies.push(text),notify:msg=>messages.push(msg),
  });
  actions.update();
  return {actions,copies,messages,state,element};
}

test('the named picker navigates the accepted PDF without asking for another build',()=>{
  const t=setup(),{actions,element}=t;
  assert.equal(element('page-count').getAttribute('aria-label'),'Go to PDF page, 2 pages');
  let stopped=false;
  element('pdf-preview').handlers.keydown({
    key:'g',ctrlKey:true,target:{closest:()=>null},preventDefault(){},stopPropagation(){stopped=true}
  });
  assert.equal(stopped,true);
  assert.equal(actions.input.value,'2');
  assert.equal(actions.input.max,'2');
  assert.equal(actions.input.selected,true);
  actions.input.valueAsNumber=3;
  actions.go();
  assert.equal(actions.dialog.open,true);
  actions.input.valueAsNumber=2;
  actions.go();
  assert.equal(actions.dialog.open,false);
  assert.equal(actions.scroller.scrollTop,500);
  assert.equal(actions.scroller.focused,true);
});

test('setting a page in a superseded picker cannot scroll the current project',()=>{
  const {actions,state}=setup();
  actions.open();
  actions.input.valueAsNumber=2;
  state.generation++;
  actions.go();
  assert.equal(actions.dialog.open,false);
  assert.equal(actions.scroller.scrollTop,0);
});

test('page copy preserves line breaks, and switching modes fences a delayed result',async()=>{
  const {actions,state,copies,messages}=setup();
  await actions.copyPage();
  assert.deepEqual(copies,['Page 2\nSecond line.']);
  assert.match(messages[0],/page 2/);

  let release;
  state.view.pdf.getPage=async()=>({getTextContent:()=>new Promise(resolve=>{release=resolve})});
  const pending=actions.copyPage();
  await Promise.resolve();
  state.mode='inline';actions.update();
  state.mode='read';actions.update();
  release({items:[{str:'Obsolete copy'}]});
  await pending;
  assert.equal(copies.length,1);
});

test('copying a blank or image-only page leaves the clipboard alone',async()=>{
  const {actions,state,copies,messages}=setup();
  state.view.pdf.getPage=async()=>({getTextContent:async()=>({items:[{type:'image'},{str:' '}]})});
  await actions.copyPage();
  assert.equal(copies.length,0);
  assert.match(messages[0],/no copyable text/);
});
