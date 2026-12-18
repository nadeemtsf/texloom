export function renderProjectRecents(document,list,recent,openRecent) {
  list.replaceChildren();
  for(const entry of recent){
    const button=document.createElement('button');
    button.type='button';
    const name=document.createElement('span'),location=document.createElement('span');
    name.className='recent-project-name';
    name.textContent=entry.name+' · '+entry.main;
    location.className='recent-project-location';
    location.textContent=entry.path;
    button.append(name,location);
    button.title=entry.path;
    button.onclick=()=>openRecent(entry);
    list.append(button);
  }
  if(!recent.length)list.textContent='Projects you open will appear here.';
}

/** Project tools. Native services own path, byte, revision and disk checks. */
export class ProjectControls {
  constructor({document,invoke,getState,flush,isDirty,lock,unlock,confirm,open,save,adopt,compile,notify,cursor,insertImage}) {
    Object.assign(this,{document,invoke,getState,flush,isDirty,lock,unlock,confirm,open,save,adopt,compile,notify,cursor,insertImage});
    this.$=id=>document.getElementById(id);this.review=null;this.choices=new Map();this.serial=0;
    const bind=(id,fn)=>{this.$(id).onclick=()=>this.run(fn)};
    bind('projects',()=>this.show());bind('project-open-path',()=>this.openPath());
    bind('project-create',()=>this.create());bind('project-choose-parent',()=>this.chooseParent());
    bind('project-browse-file',()=>this.browse(false));bind('project-browse-folder',()=>this.browse(true));
    bind('project-import',()=>this.importZip());bind('project-export',()=>this.exportZip());
    bind('project-review-encoding',()=>this.reviewEncoding());bind('encoding-convert',()=>this.convert());
    bind('import-image',()=>this.image());
    this.$('project-close').onclick=()=>{if(!this.getState().saving)this.$('project-dialog').close()};
    this.$('encoding-close').onclick=()=>{if(!this.getState().saving)this.$('encoding-dialog').close()};
    for(const id of ['project-dialog','encoding-dialog'])this.$(id).addEventListener('cancel',event=>{if(this.getState().saving)event.preventDefault()});
    this.$('project-path').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();this.run(()=>this.openPath())}});
  }
  async run(fn) {try{await fn()}catch(error){this.notify(String(error?.message||error))}}
  blocked() {const s=this.getState();return s.saving||s.opening||s.mutating||s.composing||s.busy;}
  ready() {if(this.blocked())throw Error('Wait for the current operation to finish.');}
  async show() {
    this.ready();this.$('project-export').disabled=!this.getState().project;
    this.$('project-dialog').showModal();const serial=++this.serial;
    const recent=await this.invoke('recent_projects',{});if(serial!==this.serial)return;
    renderProjectRecents(this.document,this.$('project-recents'),recent,entry=>this.run(()=>this.openRecent(entry)));
  }
  async openRecent(entry) {
    try{
      return await this.switchProject(()=>this.invoke('open_recent',{path:entry.path}),{compileOnOpen:true});
    }catch(error){
      if(String(error?.message||error)!=='The main file for this recent project was moved or deleted.')throw error;
      this.notify('Choose the project’s main .tex file at its new location.');
      return this.browse(false);
    }
  }
  path(){const path=this.$('project-path').value.trim().replace(/^"(.*)"$/u,'$1');if(!path)throw Error('Enter a project file or folder path.');return path;}
  canCompileOpened(project){return !!project&&!project.source_only&&!project.restored&&!project.recovery_error&&!project.recoveries?.length&&typeof project.main==='string'&&project.main.endsWith('.tex');}
  async switchProject(load, { compileOnOpen = false, isCurrent = () => true } = {}) {
    this.ready();
    this.lock();let project=null,adopted=false,reused=false,client=null,shouldCompile=false;
    try{
      await this.flush();
      if (!isCurrent()) return;
      project=await load();shouldCompile=compileOnOpen&&this.canCompileOpened(project);reused=await this.adopt(project,{compileOnOpen:shouldCompile})===true;adopted=reused||this.getState().project?.id===project.id;
      if(reused)shouldCompile=false;
      client=this.getState().client;
      if (!adopted) throw Error('The project could not be displayed.');
      this.$('encoding-dialog').close();
      this.$('project-dialog').close();
    }finally{if(project&&!adopted)await this.invoke('close_document',{projectId:project.id}).catch(()=>{});this.unlock()}
    if(shouldCompile){
      // Native loading/adoption must succeed, and the switching lock must be
      // released before compilation. Never compile a replacement project.
      const current=this.getState();
      if(current.project?.id===project.id&&current.client===client&&this.canCompileOpened(project))await this.compile('manual');
    }else if(adopted&&!reused&&!project.source_only)this.notify('Project source opened. Review it, then choose Compile to build its PDF.');
  }
  openPath(){const path=this.path();return this.switchProject(()=>this.invoke('open_project',{path}),{compileOnOpen:true});}
  async chooseParent(){this.ready();const parent=await this.open({directory:true,multiple:false,title:'Choose a parent folder for a new project'});if(typeof parent==='string')this.$('project-parent').value=parent;}
  async create(){
    const template=this.$('project-template').value,name=this.$('project-new-name').value.trim(),parent=this.$('project-parent').value.trim()||null;
    if(!name)throw Error('Enter a name for the new project.');
    await this.switchProject(async()=>{const created=await this.invoke('create_project',{template,name,parent});this.$('project-path').value=created.path;return this.invoke('open_project',{path:created.path})});
  }
  async browse(directory) {
    this.ready();const path=await this.open({directory,multiple:false,title:directory?'Open project folder':'Open LaTeX project',...(!directory?{filters:[{name:'LaTeX source',extensions:['tex']}]}:{})});
    if(typeof path!=='string')return;this.$('project-path').value=path;await this.openPath();
  }
  async importZip() {
    this.ready();const path=await this.open({multiple:false,filters:[{name:'LaTeX project ZIP',extensions:['zip']}]});if(typeof path!=='string')return;
    await this.switchProject(async()=>{const imported=await this.invoke('import_project_archive',{path});this.$('project-path').value=imported.path;return this.invoke('open_project',{path:imported.path})});
  }
  async exportZip() {
    this.ready();if(!this.getState().project)return;this.lock();
    try{await this.flush();const s=this.getState();const path=await this.save({defaultPath:s.project.name+'.zip',filters:[{name:'LaTeX project ZIP',extensions:['zip']}]});if(!path)return;
      await this.invoke('export_project_archive',{projectId:s.project.id,revision:s.revision,path});this.notify('Project ZIP exported with the current source, images and engine choice.');
    }finally{this.unlock()}
  }
  async reviewEncoding() {
    this.ready();
    const projects = this.$('project-dialog');
    const encodingDialog = this.$('encoding-dialog');
    if (!projects.open || encodingDialog.open) return;

    const pathInput = this.$('project-path');
    const pathValue = pathInput.value;
    const path = this.path();
    const origin = this.document.activeElement;
    const projectDialogSerial = this.serial;
    this.encodingRequest?.abort();
    const request = new AbortController();
    const { signal } = request;
    this.encodingRequest = request;
    const invalidate = () => request.abort();
    origin?.addEventListener('blur', invalidate, { once: true, signal });
    pathInput.addEventListener('input', invalidate, { signal });
    projects.addEventListener('close', invalidate, { once: true, signal });
    const ownsReview = () => !signal.aborted && this.encodingRequest === request &&
      this.serial === projectDialogSerial && projects.open && !encodingDialog.open &&
      !this.blocked() && this.document.activeElement === origin && pathInput.value === pathValue;

    let review;
    try {
      review = await this.invoke('review_encoding', { path });
      if (!ownsReview()) return;
    } catch (error) {
      if (ownsReview()) throw error;
      return;
    } finally {
      if (this.encodingRequest === request) {
        this.encodingRequest = null;
      }
      invalidate();
    }

    this.review = review;
    this.choices.clear();
    const list=this.$('encoding-files');list.replaceChildren();this.$('encoding-preview').value='';this.$('encoding-message').textContent='';
    let latestPreview = null;
    for(const issue of review.files){const row=this.document.createElement('label');row.className='parameter-row';const name=this.document.createElement('span');name.textContent=issue.file;
      const select=this.document.createElement('select');select.setAttribute('aria-label',issue.file+' encoding');
      for(const [value,label] of [['','Choose original encoding'],['utf-8','UTF-8'],['windows-1252','Western Windows'],['iso-8859-1','Latin-1'],['windows-1256','Arabic Windows'],['windows-1255','Hebrew Windows'],['utf-16le','UTF-16 little endian'],['utf-16be','UTF-16 big endian'],['shift_jis','Japanese Shift JIS'],['gb18030','Chinese GB18030'],['big5','Chinese Big5']]){
        const option=this.document.createElement('option');option.value=value;option.textContent=label;select.append(option)}
      select.value = issue.detected || '';
      let previewRequest = null;
      select.onchange = () => {
        previewRequest = null;
        this.choices.delete(issue.file);
        this.conversionReady();
      };
      const preview = this.document.createElement('button');
      preview.type = 'button';
      preview.textContent = 'Preview';
      preview.onclick = () => this.run(async () => {
        const encoding = select.value;
        if (!encoding) throw Error('Choose the original source encoding.');

        const request = {};
        previewRequest = request;
        latestPreview = request;
        const ownsPreview = () => encodingDialog.open && this.review === review &&
          previewRequest === request && select.value === encoding;

        let decoded;
        try {
          decoded = await this.invoke('preview_encoding', { path: review.root, file: issue.file, encoding });
        } catch (error) {
          if (ownsPreview() && latestPreview === request) throw error;
          return;
        }
        if (!ownsPreview()) return;

        this.choices.set(issue.file, { file: issue.file, encoding, sha256: issue.sha256 });
        this.conversionReady();
        if (latestPreview !== request) return;

        this.$('encoding-preview').value = decoded;
        this.$('encoding-message').textContent = issue.file + ' · ' + encoding + ' · read-only preview';
      });
      row.append(name, select, preview);
      list.append(row);
    }
    if(!review.files.length)this.$('encoding-message').textContent='All source files are already valid UTF-8. Open the project normally.';
    this.conversionReady();
    encodingDialog.showModal();
  }
  conversionReady(){this.$('encoding-convert').disabled=!this.review?.files.length||this.choices.size!==this.review.files.length;}
  async convert() {
    this.ready();
    const dialog = this.$('encoding-dialog');
    const review = this.review;
    if (!dialog.open || !review?.files.length || this.choices.size !== review.files.length) return;

    const request = {};
    const choices = [...this.choices.values()];
    this.encodingConversion = request;
    const isCurrent = () => this.encodingConversion === request && dialog.open && this.review === review &&
      choices.every(choice => this.choices.get(choice.file) === choice);

    try {
      const parent = await this.open({
        directory: true,
        multiple: false,
        title: 'Choose a folder for the UTF-8 copy, outside the original project'
      });
      if (!parent || !isCurrent()) return;

      await this.switchProject(async () => {
        const copy = await this.invoke('convert_encoding', {
          path: review.root, parent, fingerprint: review.fingerprint, choices
        });
        return this.invoke('open_project', { path: copy.path });
      }, { isCurrent });
    } catch (error) {
      if (isCurrent()) throw error;
    } finally {
      if (this.encodingConversion === request) {
        this.encodingConversion = null;
      }
    }
  }
  async image() {
    this.ready();
    const { client, project, file, buildEpoch, compileApproved } =
      this.getState();
    if (!project) {
      return;
    }
    if (compileApproved === false) {
      throw Error("Review and compile the project before importing an image.");
    }

    const ownsProject = (current = this.getState()) =>
      current.client === client &&
      current.project?.id === project.id &&
      current.buildEpoch === buildEpoch;
    await this.flush();
    if (!ownsProject() || this.getState().file !== file) {
      return;
    }
    const context = this.cursor();
    if (!context) {
      throw Error("Place the source cursor where the image should appear.");
    }
    const { revision } = this.getState();
    const ownsSource = () => {
      const current = this.getState();
      return (
        ownsProject(current) &&
        current.file === file &&
        current.revision === revision &&
        current.sources[context.file] === context.source
      );
    };

    const path = await this.open({
      multiple: false,
      title: "Import image",
      filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "pdf"] }],
    });
    if (typeof path !== "string" || !ownsProject()) {
      return;
    }
    this.ready();
    if (!ownsSource()) {
      throw Error("The source changed. Choose the image again.");
    }

    this.lock();
    let image;
    try {
      await this.flush();
      if (!ownsSource()) {
        return;
      }
      image = await this.invoke("import_image", {
        projectId: project.id,
        revision,
        path,
      });
    } finally {
      this.unlock();
    }

    const before = this.getState().result?.build_id;
    if (ownsSource()) {
      await this.compile();
    }
    if (!ownsProject()) {
      return;
    }
    if (!ownsSource()) {
      this.notify(
        "Image staged as " +
          image.asset +
          ". The source changed. Choose Import image again at the intended position.",
      );
      return;
    }
    if (this.getState().result?.build_id === before) {
      this.notify(
        "Image staged as " +
          image.asset +
          ". Compile the project and choose Import image again.",
      );
      return;
    }
    await this.insertImage(context, image.asset);
  }
}
