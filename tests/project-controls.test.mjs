import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ProjectControls} from '../web/core/project-controls.js';
function setup(){const elements=new Map(),calls=[],notices=[];
 const element=id=>({id,value:'',children:[],disabled:false,open:false,addEventListener(){},setAttribute(){},append(...items){this.children.push(...items)},replaceChildren(){this.children=[]},close(){this.open=false},showModal(){this.open=true}});
 const document={getElementById:id=>{if(!elements.has(id))elements.set(id,element(id));return elements.get(id)},createElement:()=>element('generated')};
 const state={project:{id:'p',name:'Project'},sources:{'main.tex':'Original'},revision:0,client:{},result:{build_id:'before'}};
 const options={document,getState:()=>state,flush:async()=>{calls.push('flush')},isDirty:()=>false,lock:()=>{state.saving=true},unlock:()=>{state.saving=false},
  invoke:async(name,args)=>{calls.push({name,args});if(name==='export_project_archive')return null;if(name==='import_image')return {asset:'images/image-test.png'};if(name==='open_project')return {id:'new',main:'main.tex',recoveries:[],recovery_error:null};throw Error(name)},
  confirm:async()=>false,open:async()=>null,save:async()=>null,adopt:async project=>{state.project=project},compile:async()=>calls.push('compile'),notify:text=>notices.push(text),cursor:()=>({file:'main.tex',source:'Original',selection:[0,0]}),insertImage:async()=>calls.push('insert')};
 const controls=new ProjectControls(options);return {controls,state,elements,calls,notices,options,locked:()=>!!state.saving};
}
test('opening another project delegates adoption without discarding the existing draft',async()=>{
 const t=setup();
 t.state.sources['main.tex']='Unsaved source';
 const original=t.state.project;
 t.controls.isDirty=()=>true;
 t.controls.confirm=async()=>assert.fail('Tabbed opening does not ask to discard the current project');
 let parked;
 t.controls.adopt=async project=>{
   parked={project:t.state.project,sources:{...t.state.sources}};
   t.state.project=project;
 };
 t.elements.get('project-path').value='C:/fixture/main.tex';
 await t.controls.openPath();
 assert.equal(parked.project,original);
 assert.equal(parked.sources['main.tex'],'Unsaved source');
 assert.equal(t.state.project.id,'new');
 assert.equal(t.locked(),false);
});


test('a second project switch cannot join an in-flight source flush',async()=>{
 const t=setup();let release;
 const flushed=new Promise(resolve=>{release=resolve});
 t.controls.flush=()=>flushed;
 t.elements.get('project-path').value='C:/first/main.tex';
 const first=t.controls.openPath();
 t.elements.get('project-path').value='C:/second/main.tex';
 const second=t.elements.get('project-open-path').onclick();
 release();await Promise.all([first,second]);
 assert.deepEqual(t.calls.filter(call=>call?.name==='open_project').map(call=>call.args.path),['C:/first/main.tex']);
 assert.equal(t.calls.filter(call=>call==='compile').length,1);
 assert.match(t.notices[0],/Wait for the current operation/);
 assert.equal(t.locked(),false);
});

test('a failed source flush releases the project switch lock',async()=>{
 const t=setup();t.controls.flush=async()=>{throw Error('Source could not be synchronized')};
 t.elements.get('project-path').value='C:/fixture/main.tex';
 await assert.rejects(t.controls.openPath(),/Source could not be synchronized/);
 assert.equal(t.state.project.id,'p');assert.equal(t.locked(),false);
 assert.deepEqual(t.calls,[]);
});

test('valid existing path opens and compiles once only after adoption and unlock',async()=>{
 const t=setup();let adoptedOptions;
 t.controls.adopt=async(project,options)=>{assert.equal(t.locked(),true);adoptedOptions=options;t.state.project=project;t.state.client={id:'new-client'}};
 t.controls.compile=async reason=>{assert.equal(t.locked(),false);assert.equal(t.state.project.id,'new');assert.equal(reason,'manual');t.calls.push('compile')};
 t.elements.get('project-path').value=' "C:/fixture/main.tex" ';await t.controls.openPath();
 assert.deepEqual(adoptedOptions,{compileOnOpen:true});assert.equal(t.calls.filter(c=>c==='compile').length,1);
 assert.deepEqual(t.calls.find(c=>c?.name==='open_project').args,{path:'C:/fixture/main.tex'});assert.equal(t.notices.length,0);
});

test('invalid path never compiles the previously open project',async()=>{
 const t=setup();t.controls.invoke=async()=>{throw Error('Path does not exist')};t.elements.get('project-path').value='C:/missing/main.tex';
 await assert.rejects(t.controls.openPath(),/does not exist/);assert.equal(t.calls.includes('compile'),false);assert.equal(t.state.project.id,'p');assert.equal(t.locked(),false);
});

test('automatic open does not compile source-only, recovery-blocked or non-tex main files',async()=>{
 for(const overrides of [{source_only:true},{restored:true},{recovery_error:'pending recovery'},{recoveries:[{id:'pending'}]},{main:'notes.text'}]){
  const t=setup();t.controls.invoke=async()=>({id:'new',main:'main.tex',recoveries:[],recovery_error:null,...overrides});
  t.elements.get('project-path').value='C:/fixture';await t.controls.openPath();assert.equal(t.calls.includes('compile'),false,JSON.stringify(overrides));
 }
});

test('a superseded project or client cannot receive the automatic compile',async()=>{
 for(const change of [t=>{t.state.project={id:'other'}},t=>{t.state.client={id:'other'}}]){
  const t=setup();t.controls.unlock=()=>{change(t)};t.elements.get('project-path').value='C:/fixture/main.tex';await t.controls.openPath();assert.equal(t.calls.includes('compile'),false);
 }
});

test('opening a recent project uses the same automatic compile route',async()=>{
 const t=setup();t.controls.invoke=async name=>name==='recent_projects'?[{name:'Fixture',main:'main.tex',path:'C:/fixture'}]:{id:'recent',main:'main.tex',recoveries:[],recovery_error:null};
 await t.controls.show();await t.elements.get('project-recents').children[0].onclick();assert.equal(t.state.project.id,'recent');assert.equal(t.calls.filter(c=>c==='compile').length,1);
});

test('reopening a moved recent can be canceled without changing or compiling the project',async()=>{
 const t=setup();
 let pickers=0;
 t.controls.invoke=async name=>{
   assert.equal(name,'open_recent');
   throw Error('The main file for this recent project was moved or deleted.');
 };
 t.controls.open=async options=>{assert.equal(options.directory,false);pickers++;return null};
 await t.controls.openRecent({path:'C:/moved'});
 assert.equal(pickers,1);
 assert.equal(t.state.project.id,'p');
 assert.equal(t.calls.includes('compile'),false);
 assert.equal(t.locked(),false);
 assert.match(t.notices[0],/new location/);

 t.controls.invoke=async()=>{throw Error('Permission denied')};
 await assert.rejects(t.controls.openRecent({path:'C:/locked'}),/Permission denied/);
 assert.equal(pickers,1);
});

test('choosing a moved recent main adopts and compiles only the picked project',async()=>{
 const t=setup(),moved='C:/relocated/paper.tex';
 t.controls.invoke=async(name,args)=>{
   t.calls.push({name,args});
   if(name==='open_recent')throw 'The main file for this recent project was moved or deleted.';
   assert.equal(name,'open_project');
   assert.equal(args.path,moved);
   return {id:'moved',main:'paper.tex',recoveries:[],recovery_error:null};
 };
 t.controls.open=async options=>{assert.equal(t.locked(),false);assert.equal(options.directory,false);return moved};
 await t.controls.openRecent({path:'C:/old'});
 assert.equal(t.state.project.id,'moved');
 assert.equal(t.state.project.main,'paper.tex');
 assert.equal(t.calls.filter(call=>call==='compile').length,1);
 assert.equal(t.locked(),false);
});

test('compilation failure retains the adopted project and leaves switching unlocked',async()=>{
 const t=setup();t.controls.compile=async()=>{throw Error('Compiler failed')};t.elements.get('project-path').value='C:/fixture';
 await assert.rejects(t.controls.openPath(),/Compiler failed/);assert.equal(t.state.project.id,'new');assert.equal(t.locked(),false);
});
test('ZIP export flushes source and binds the acknowledged revision without reopening the project',async()=>{const t=setup();t.controls.flush=async()=>{t.state.revision=7;t.calls.push('flush')};t.controls.save=async()=> 'C:/copy.zip';await t.controls.exportZip();assert.deepEqual(t.calls[1],{name:'export_project_archive',args:{projectId:'p',revision:7,path:'C:/copy.zip'}});assert.equal(t.state.project.id,'p');assert.equal(t.locked(),false);assert.match(t.notices[0],/exported/)});
test('importing an image cannot insert source against a failed new baseline', async () => {
  const t = setup();
  t.controls.open = async () => 'C:/image.png';
  await t.controls.image();
  assert.equal(t.state.sources['main.tex'], 'Original');
  assert.equal(t.calls.includes('insert'), false);
  assert.deepEqual(t.notices, ['Image staged as images/image-test.png. Compile the project and choose Import image again.']);
  assert.equal(t.locked(), false);
});

function imageProject() {
  const t = setup();
  Object.assign(t.state, { file: "main.tex", buildEpoch: 3 });
  t.state.sources["other.tex"] = t.state.sources["main.tex"];
  return t;
}

for (const boundary of ["project", "file"]) {
  test(`image import abandons the picker when the initiating ${boundary} changes during its first flush`, async () => {
    const t = imageProject();
    const flush = Promise.withResolvers();
    let pickers = 0;
    t.controls.flush = () => flush.promise;
    t.controls.open = async () => {
      pickers++;
      return null;
    };
    const pending = t.controls.image();
    if (boundary === "project") {
      t.state.project = { id: "another" };
      t.state.client = {};
      t.state.buildEpoch++;
    } else {
      t.state.file = "other.tex";
    }
    flush.resolve();
    await pending;
    assert.equal(pickers, 0);
    assert.deepEqual(t.calls, []);
    assert.equal(t.locked(), false);
  });
}

test("image import refuses an obsolete picker after source changes back to the same bytes", async () => {
  const t = imageProject();
  const shown = Promise.withResolvers();
  const picker = Promise.withResolvers();
  t.controls.open = () => {
    shown.resolve();
    return picker.promise;
  };
  const pending = t.controls.image();
  await shown.promise;
  t.state.revision += 2;
  picker.resolve("C:/image.png");
  await assert.rejects(pending, /The source changed/);
  assert.deepEqual(t.calls, ["flush"]);
  assert.equal(t.locked(), false);
});

test("image import rechecks the file and revision after the post-picker flush", async () => {
  const t = imageProject();
  const reached = Promise.withResolvers();
  const secondFlush = Promise.withResolvers();
  t.controls.open = async () => "C:/image.png";
  t.controls.flush = async () => {
    if (t.locked()) {
      reached.resolve();
      await secondFlush.promise;
    }
  };
  const pending = t.controls.image();
  await reached.promise;
  t.state.file = "other.tex";
  t.state.revision++;
  secondFlush.resolve();
  await pending;
  assert.deepEqual(t.calls, []);
  assert.equal(t.locked(), false);
});

test("image import can finish staging for its owner without compiling a replacement project", async () => {
  const t = imageProject();
  const requested = Promise.withResolvers();
  const copy = Promise.withResolvers();
  t.state.revision = 7;
  t.controls.open = async () => "C:/image.png";
  t.controls.invoke = (name, args) => {
    requested.resolve({ name, args });
    return copy.promise;
  };
  const pending = t.controls.image();
  assert.deepEqual(await requested.promise, {
    name: "import_image",
    args: { projectId: "p", revision: 7, path: "C:/image.png" },
  });
  t.state.project = { id: "another" };
  t.state.client = {};
  t.state.buildEpoch++;
  copy.resolve({ asset: "images/image-test.png" });
  await pending;
  assert.deepEqual(t.calls, ["flush", "flush"]);
  assert.deepEqual(t.notices, []);
  assert.equal(t.locked(), false);
});

test("image import uses the original source cursor after staging and publishing its own baseline", async () => {
  const t = imageProject();
  const target = { file: "main.tex", source: "Original", selection: [2, 4] };
  t.state.revision = 9;
  t.controls.cursor = () => target;
  t.controls.open = async () => {
    t.controls.cursor = () => ({ ...target, selection: [0, 0] });
    return "C:/image.png";
  };
  t.controls.compile = async () => {
    assert.equal(t.locked(), false);
    t.state.result = { build_id: "new-baseline" };
    t.calls.push("compile");
  };
  t.controls.insertImage = async (context, asset) => {
    assert.equal(context, target);
    assert.equal(asset, "images/image-test.png");
    t.calls.push("insert");
  };
  await t.controls.image();
  assert.deepEqual(t.calls, [
    "flush",
    "flush",
    {
      name: "import_image",
      args: { projectId: "p", revision: 9, path: "C:/image.png" },
    },
    "compile",
    "insert",
  ]);
});

test("canceling the image picker preserves source and never copies an asset", async () => {
  const t = imageProject();
  t.controls.open = async () => null;
  await t.controls.image();
  assert.deepEqual(t.calls, ["flush"]);
  assert.deepEqual(t.notices, []);
  assert.equal(t.locked(), false);
});

test("switching to another file during the baseline compile leaves the staged asset available", async () => {
  const t = imageProject();
  const compiling = Promise.withResolvers();
  const completed = Promise.withResolvers();
  t.controls.open = async () => "C:/image.png";
  t.controls.compile = () => {
    compiling.resolve();
    return completed.promise;
  };
  const pending = t.controls.image();
  await compiling.promise;
  t.state.file = "other.tex";
  t.state.result = { build_id: "new-baseline" };
  completed.resolve();
  await pending;
  assert.equal(
    t.calls.filter((call) => call?.name === "import_image").length,
    1,
  );
  assert.equal(t.calls.includes("insert"), false);
  assert.match(t.notices[0], /Image staged as images\/image-test\.png/);
  assert.equal(t.locked(), false);
});

test('failed native project loading always releases editing and retains the current project',async()=>{const t=setup();await assert.rejects(t.controls.switchProject(async()=>{throw Error('Not UTF-8')}),/UTF-8/);assert.equal(t.state.project.id,'p');assert.equal(t.locked(),false)});
test('creating a starter project opens its source without automatically running LaTeX',async()=>{const t=setup();t.controls.$('project-new-name').value=' New letter ';t.controls.$('project-template').value='letter';t.controls.invoke=async(name,args)=>{t.calls.push({name,args});return name==='create_project'?{path:'C:/new-letter'}:{id:'new',recoveries:[],recovery_error:null}};await t.controls.create();assert.equal(t.state.project.id,'new');assert.deepEqual(t.calls.filter(c=>typeof c==='object').map(c=>c.name),['create_project','open_project']);assert.equal(t.calls.includes('compile'),false);assert.equal(t.locked(),false)});
