import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {acceptWorkspaceReply,createWorkspaceInvoke,WorkspaceProtocolError} from '../web/core/workspace-protocol.js';
const wire=JSON.parse(await readFile(new URL('./fixtures/document-ipc.json',import.meta.url),'utf8'));
test('picture replies bind each supported occurrence, dimensions and raster to the requested build',()=>{
  const args={buildId:'new',project:{main:'main.tex',sources:{'main.tex':'\\includegraphics{image.png}'}}};
  const hit={page:1,control:0,line:1,asset:'image.png',figure:false,sizing:'width',can_align:true,
    alignment:'',rotation:0,trim:[0,0,0,0],natural_width:8,natural_height:6,x:12,y:10,width:40,height:30};
  const check=(pictures,build_id='new')=>acceptWorkspaceReply('picture_targets',args,{build_id,pictures});
  assert.equal(check([hit]).pictures[0],hit);
  assert.throws(()=>check([hit],'old'),WorkspaceProtocolError);
  assert.throws(()=>check([hit,hit]),WorkspaceProtocolError);
  for(const change of [{width:NaN},{height:0},{rotation:46},{page:0},{line:0},{extra:true},
    {asset:'../same.png'},{asset:'folder/other.tex'},{trim:[-1,0,0,0]},{trim:[0]},{natural_width:null},
    {alignment:'inline'},{sizing:'automatic'}]){
    assert.throws(()=>check([{...hit,...change}]),WorkspaceProtocolError);
  }
  const image={build_id:'new',asset:'image.png',width:8,height:6,data:'iVBORw0KGgo='};
  const read=delta=>acceptWorkspaceReply('picture_raster',{buildId:'new',asset:hit.asset},{...image,...delta});
  assert.deepEqual(read({}),image);
  for(const bad of [{build_id:'old'},{asset:'other.png'},{height:Infinity},{data:'<svg>'},{data:'/9j/'},{data:'iVBORw0KGgo=abcd'}]){
    assert.throws(()=>read(bad),WorkspaceProtocolError);
  }
});
test('the inline range contract checks optional punctuation and continuation metadata',()=>{
  const args={main:'main.tex',sources:{'main.tex':'2--4'}};
  const primary={range:[0,4],expected:'2--4',text:'2–4',literal_text:'2--4'};
  const check=value=>acceptWorkspaceReply('inline_flows',args,[{file:'main.tex',primary:value,paragraphs:[]}]);
  assert.equal(check(primary)[0].primary.literal_text,'2--4');
  for(const literal_text of [null,17,'',primary.text])
    assert.throws(()=>check({...primary,literal_text}),WorkspaceProtocolError);
  assert.equal(check({...primary,partial_start:true})[0].primary.partial_start,true);
  for(const partial_start of [false,null,'true'])
    assert.throws(()=>check({...primary,partial_start}),WorkspaceProtocolError);
  assert.throws(()=>check({...primary,partial_start:true,numbered_heading:true}),WorkspaceProtocolError);
});
for(const [command,key,args={}] of [
  ['open_project','project'],['open_recent','project'],['recover_document','project'],['open_typing_draft','project'],
  ['recent_projects','recent_projects'],['review_encoding','encoding_review'],['import_project_archive','imported_project'],
  ['convert_encoding','imported_project'],['import_image','imported_image'],['project_recoveries','pending_saves'],
  ['discard_document_recovery','pending_saves'],['typing_drafts','inventory'],['discard_typing_draft','inventory'],
  ['document_snapshot','snapshot'],['document_prepare','prepared_reply',{revision:8}],
  ['describe_adapters','adapter_controls',{source:'\\includegraphics[width=2cm]{image.png}\n\\vspace{2mm}'}],['describe_text_edit','text_model'],
])test('actual Rust Serde '+command+' reply passes the workspace boundary',()=>{
  assert.ok(Object.hasOwn(wire,key),key);assert.deepEqual(acceptWorkspaceReply(command,args,wire[key]),wire[key]);
});
for(const [command,key,change] of [
  ['open_project','project',v=>{v.main='absent.tex'}],['open_project','project',v=>{delete v.restored}],
  ['project_recoveries','pending_saves',v=>{v[0].state='done'}],['typing_drafts','inventory',v=>{v.drafts[0].revision='7'}],
  ['recent_projects','recent_projects',v=>{v[0].engine='shell'}],['import_image','imported_image',v=>{v.asset='../image.png'}],
  ['review_encoding','encoding_review',v=>{v.fingerprint='wrong'}],['describe_text_edit','text_model',v=>{delete v.spacing}],
])test('workspace refuses malformed '+command+' reply before adoption',()=>{
  const value=structuredClone(wire[key]);change(value);assert.throws(()=>acceptWorkspaceReply(command,{},value),WorkspaceProtocolError);
});
test('source plans retain unrelated files, refuse new files and bind their target',()=>{
  const args={request:{sources:{'main.tex':'Main','part.tex':'Old','other.sty':'Keep'},main:'main.tex',file:'part.tex'}};
  const plan={sources:{...args.request.sources,'part.tex':'New'},file:'part.tex'};
  assert.equal(acceptWorkspaceReply('plan_adapter',args,plan),plan);
  for(const bad of [{...plan,file:'main.tex'},{...plan,sources:{...plan.sources,'other.sty':'Changed'}},{...plan,sources:{...plan.sources,'extra.tex':'New'}}])assert.throws(()=>acceptWorkspaceReply('plan_adapter',args,bad),WorkspaceProtocolError);
});
test('unit acknowledgements are exact and native errors propagate without becoming successes',async()=>{
  for(const name of ['mark_clean_exit','export_project_archive'])for(const value of [undefined,{},true,'ok'])assert.throws(()=>acceptWorkspaceReply(name,{},value),WorkspaceProtocolError);
  const failure=new Error('Disk is locked');const invoke=createWorkspaceInvoke(async()=>{throw failure});await assert.rejects(invoke('open_project',{}),e=>e===failure);
  assert.equal(await createWorkspaceInvoke(async()=>null)('mark_clean_exit',{}),null);
});

test('the launch path is either absent or a supported LaTeX source',()=>{
 assert.equal(acceptWorkspaceReply('startup_project_path',{},null),null);
 assert.equal(acceptWorkspaceReply('startup_project_path',{},'Draft folder/main.tex'),'Draft folder/main.tex');
 for(const value of [undefined,'','main.text',{}])assert.throws(()=>acceptWorkspaceReply('startup_project_path',{},value),WorkspaceProtocolError);
});

test('direct PDF text plans can change only the selected source file',()=>{
  const args={request:{sources:{'main.tex':'Main','part.tex':'Old'},main:'main.tex',file:'part.tex',id:'target',action:'replace_source'}};
  const plan={sources:{...args.request.sources,'part.tex':'New'},file:'part.tex',object_id:'target',operation:'replace_source'};
  assert.equal(acceptWorkspaceReply('plan_text_object',args,plan),plan);
  for(const bad of [
    {...plan,sources:{...plan.sources,'main.tex':'Changed'}},
    {...plan,sources:{...plan.sources,'texloom-objects.sty':'Support file'}},
    {...plan,object_id:'other'},
    {...plan,operation:'wrap'},
  ])assert.throws(()=>acceptWorkspaceReply('plan_text_object',args,bad),WorkspaceProtocolError);
});

test('only an eligible image control can offer source reference removal',()=>{
  const args={source:'\\includegraphics[width=2cm]{image.png}\n\\vspace{2mm}'};
  const [image]=structuredClone(wire.adapter_controls);
  assert.equal(acceptWorkspaceReply('describe_adapters',args,[image])[0].removable_image,true);
  for(const bad of [{...image,kind:'spacing'},{...image,reason:'Unsupported'},{...image,removable_image:false}])
    assert.throws(()=>acceptWorkspaceReply('describe_adapters',args,[bad]),WorkspaceProtocolError);
});

test('generated anchors stay inside both projected text ranges and point to authored commands',()=>{
  const authored='2--4 \\Name{}';
  const args={main:'main.tex',sources:{'main.tex':authored}};
  const primary={range:[0,authored.length],expected:authored,text:'2–4 Ada',literal_text:'2--4 Ada'};
  const check=generated_anchors=>acceptWorkspaceReply('inline_flows',args,[
    {file:'main.tex',primary:{...primary,generated_anchors},paragraphs:[]},
  ]);
  const anchors=[[4,7,5,5]];
  assert.deepEqual(check(anchors)[0].primary.generated_anchors,anchors);
  for(const bad of [[],[[4,8,5,5]],[[4,7,4,5]],[[4,7,5,6]],[[4,7,5,13]],[[4,7,5,5],[4,7,5,5]]])
    assert.throws(()=>check(bad),WorkspaceProtocolError);
});

test('staged image names must identify the exact reported content', () => {
  const sha256 = 'a'.repeat(64);
  const receipt = {asset: 'images/texloom-' + sha256 + '.png', sha256};
  assert.deepEqual(acceptWorkspaceReply('import_image', {}, receipt), receipt);
  assert.throws(() => acceptWorkspaceReply('import_image', {}, {
    ...receipt, sha256: 'b'.repeat(64)
  }), WorkspaceProtocolError);
});
