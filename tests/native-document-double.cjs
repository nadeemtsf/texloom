// IPC boundary double for frontend integration tests. The actual native state
// machine and byte-preservation behavior are tested separately in Rust.
class NativeDocumentDouble {
 constructor(control){this.control=control;this.sources={'main.tex':'Original source','custom.sty':'Style source'};
  this.revision=0;this.main='main.tex';this.engine='auto';this.history=[];this.redo=[];this.selection=null;this.pending=new Map();}
 snapshot(){return structuredClone({sources:this.sources,revision:this.revision,main:this.main,engine:this.engine,
  can_undo:!!this.history.length,can_redo:!!this.redo.length,selection:this.selection,recovery:{draft_id:null,protected_revision:null,error:null}});}
 record(){this.history.push(this.snapshot());this.redo=[];}
 async invoke(name,args){
  if(name==='inline_flows')return this.control.flows?.(args.sources[args.main]).map(primary=>({file:args.main,primary,paragraphs:[]}))??[];
  if(name==='describe_text_edit'){const value=await this.control.describeText?.(args);return value?{spacing:[],...value}:value;}
  if(name==='preview_text_edit')return this.control.previewText?.(args);
  if(name==='resolve_text_selection')return {unit_id:'fixture-unit',first_line:1,last_line:1,plain_text:null,rectangles:[],...await this.control.resolve(args)};
  if(name==='plan_text_object'){const value=await this.control.plan(args.request);return {object_id:args.request.id||'fixture-object',operation:args.request.action,...value};}
  if(name==='mark_clean_exit'){this.control.cleanExits=(this.control.cleanExits??0)+1;return null;}
  if(name==='verify_build')return (await this.control.verify?.(args))??null;
  if(name==='cancel_compilation')return null;
  if(name==='close_document'){(this.control.closedRequests??=[]).push(args);return (await this.control.close?.(args))??{warning:null};}
  if(name==='typing_drafts')return {drafts:[],errors:[]};
  if(name==='document_selection')return {revision:this.revision,selection:{file:args.file,anchor:args.anchor,head:args.head,secondary:args.secondary},recovery:{draft_id:null,protected_revision:null,error:null}};
  if(name==='document_prepare'){
   if(this.control.prepareFailure)throw Error(this.control.prepareFailure);
   if(args.revision!==this.revision)throw new Error('Stale document');
   const token='candidate-'+(this.pending.size+1);this.pending.set(token,{sources:structuredClone(args.sources),base:this.revision});
   return {token,revision:this.revision+1};
  }
  if(name==='compile_document'){
   if(args.revision!==this.revision)throw new Error('Stale compilation');
   const pending=args.token?this.pending.get(args.token):null;
   const revision=pending?pending.base+1:this.revision;
   const reply=await this.control.compile({sources:pending?.sources??this.sources,revision});
   const result={build_id:'fixture-build',log:'',engine:'pdflatex',seconds:0,passes:reply.ok?2:1,
    job_id:args.requestId,pdf:reply.ok?[37,80,68,70,45,49,46,55,10]:[],objects:[],
    diagnostics:[],verification_eligible:!!reply.ok,...reply};
   if(pending&&result.ok)pending.build=result.build_id;
   return {...result,revision:result.revision??revision};
  }
  if(name==='document_commit'){
   const pending=this.pending.get(args.token);
   if(!pending||pending.base!==this.revision||pending.build!==args.buildId)throw new Error('Invalid native candidate');
   if(args.historySelection)this.selection=args.historySelection.before;
   this.record();this.sources=structuredClone(pending.sources);
   this.selection=args.historySelection?.after??null;
   this.revision++;this.pending.delete(args.token);return this.snapshot();
  }
  if(name==='document_discard'){this.pending.delete(args.token);return null;}
  if(name==='document_edit'){
   if(args.revision!==this.revision)throw new Error('Stale source');
   const base_revision=this.revision;let source=this.sources[args.file];
   for(const c of [...args.changes].sort((a,b)=>b.offset-a.offset))source=source.slice(0,c.offset)+c.text+source.slice(c.offset+c.length);
   const changed=source!==this.sources[args.file];
   if(changed){this.record();this.sources[args.file]=source;this.revision++;this.pending.clear();}
   return {...this.snapshot(),kind:'source_delta',base_revision,sources:changed?{[args.file]:source}:{},selection:null};
  }
  if(name==='document_history'){
   if(args.revision!==this.revision)throw new Error('Stale history');
   const from=args.redo?this.redo:this.history,to=args.redo?this.history:this.redo;
   if(from.length){to.push(this.snapshot());const old=from.pop();this.sources=old.sources;this.main=old.main;this.engine=old.engine;this.selection=old.selection;this.revision++;}
   this.pending.clear();return this.snapshot();
  }
  throw new Error('Unexpected command '+name);
 }
}
module.exports={NativeDocumentDouble};
