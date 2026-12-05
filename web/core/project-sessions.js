/** Keep only per-project data when the shared desktop editor switches tabs.
 * Transient dialog and operation locks remain window-wide. */
const projectFields=[
  'project','client','sources','saved','savedProfile','file','engine','revision','compiled',
  'result','pdf','view','canUndo','canRedo','typingGroup','recovery','restoredDirty','zoom','compileApproved',
  'mode','busy','pending','cancelRequested','compileFeedback'
];

export function canParkProject(state,{preview=false}={}){
  return !state.opening&&!state.saving&&(!state.busy||preview)&&!state.mutating&&
    !state.composing&&!state.previewZooming&&!state.client?.error;
}

export class ProjectSessions {
  constructor() {
    this.items=new Map();
    this.active=null;
  }

  forWorkspace(key) {
    if(!key)return null;
    return [...this.items.values()].find(session=>session.project.workspace_key===key)||null;
  }

  remember(project, client) {
    if(this.active)throw Error('Park the current project before opening another tab.');
    if(client.projectId!==project.id)throw Error('The project and its editor session do not match.');
    if(this.items.has(project.id)||this.forWorkspace(project.workspace_key))throw Error('That project session is already open.');
    const session={project,client,snapshot:null,presentation:null,previewJob:null};
    this.items.set(project.id,session);
    this.active=session;
    return session;
  }

  park(state,presentation) {
    const session=this.active;
    if(!session||session.client!==state.client||session.project!==state.project)
      throw Error('The open project changed while its tab was being suspended.');
    session.snapshot=Object.fromEntries(projectFields.map(field=>[field,state[field]]));
    session.presentation=presentation;
    this.active=null;
    return session;
  }

  activate(id,state) {
    const session=this.items.get(id);
    if(this.active||!session?.snapshot)throw Error('Finish the current tab switch before selecting another project.');
    Object.assign(state,session.snapshot);
    state.lastHistory=0;
    state.buildEpoch++;
    this.active=session;
    const presentation=session.presentation;
    session.snapshot=null;
    session.presentation=null;
    return presentation;
  }

  stateFor(session,activeState) {
    if(this.items.get(session.project.id)!==session)return null;
    if(this.active===session)return activeState.client===session.client?activeState:null;
    return session.snapshot;
  }

  forget(id) {
    const session=this.items.get(id);
    if(!session?.snapshot||session===this.active)throw Error('Park this project before closing its tab.');
    this.items.delete(id);
    return session;
  }
}
