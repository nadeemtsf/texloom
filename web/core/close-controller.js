// PDF drafts can change without advancing the native revision. Keep a
// decision local to the exact passages the user saw, including structural
// edits that need not change the visible text. Never persist the snapshot.
export function captureCloseEdits(state, getDrafts) {
  const { client, project, revision } = state;
  const snapshot = () => getDrafts()?.flatMap(context => [
    context, context.entry, context.surface.value, context.previewRecovery,
    context.pendingJoin, context.pendingSplit, context.pendingContinuation,
    context.pendingPlainSplit, context.pendingAdjacentDelete,
    context.pendingPlainDelete, context.pendingReplacement, context.pendingSoftBreak
  ]);
  const original = snapshot();
  return () => {
    if (!original || state.client !== client || state.project !== project ||
        state.revision !== revision || state.composing) return false;
    const latest = snapshot();
    return latest?.length === original.length && original.every((value, i) => value === latest[i]);
  };
}

/** Confirm unsaved changes before releasing the current native document. */
export class CloseController {
  constructor({getState,isDirty,confirm,closeWindow,invoke,lock,unlock,notify,chooseUnsavedAction,saveProject,
    ownsActivation = () => () => true, captureEdits = () => () => true, beforeClose, onClosed}) {
    Object.assign(this, {ownsActivation, captureEdits, beforeClose, onClosed});
    Object.assign(this,{getState,isDirty,confirm,closeWindow,invoke,lock,unlock,notify,chooseUnsavedAction,saveProject});
    this.prompting=false;this.approvedClose=false;
  }
  async confirmWithoutRecovery(current) {
    const action=await this.chooseUnsavedAction();
    if (!current()) return false;
    if(action==='discard')return true;
    if(action!=='save')return false;
    // A refused draft can leave the original source clean without saving it.
    const saved = await this.saveProject();
    return !!saved && !this.isDirty();
  }
  async handle(event) {
    const state=this.getState();
    if (this.approvedClose && !this.approval?.()) {
      this.approvedClose = false;
      this.approval = null;
    }
    if(state.saving||state.opening||state.mutating||state.composing||this.prompting){
      event.preventDefault();this.notify('Wait for the current edit, Save or recovery to finish before closing.');return;
    }
    if(!this.approvedClose&&this.isDirty()){
      event.preventDefault();this.prompting=true;
      const {client, revision} = state, owns = this.ownsActivation();
      const current = () => owns() && this.getState().client === client;
      const edits = this.captureEdits();
      const unchanged = () => current() && this.getState().revision === revision && edits();
      try{
        const yes=this.chooseUnsavedAction?await this.confirmWithoutRecovery(unchanged):await this.confirm('Close without saving? Your unsaved changes will stay in Recover work. Original project files will not change. To permanently remove a draft, use Discard selected draft in Recover work.',
          {title:'Keep a recovery copy and close?',kind:'warning',okLabel:'Keep draft and close',cancelLabel:'Keep editing'});
        if (yes && current() && (unchanged() || !this.isDirty())) {
          const approvedRevision = this.getState().revision;
          const approvedEdits = this.captureEdits();
          this.approval = () => current() && this.getState().revision === approvedRevision && approvedEdits();
          this.approvedClose = true;
          this.prompting = false;
          await this.closeWindow();
        }
      }catch(error){this.approvedClose=false;this.approval=null;this.notify(String(error?.message||error))}
      finally{this.prompting=false}
      return;
    }
    const approved = this.approvedClose ? this.approval : this.captureEdits();
    this.approvedClose = false;
    this.approval = null;
    const client=state.client,project=state.project?.id;let closed=false;this.lock();
    try{
      if (project && this.beforeClose) await this.beforeClose();
      await client?.flush();
      const current=this.getState();
      if(client!==current.client||project!==current.project?.id)throw Error('The project changed before closing. Review it before trying again.');
      if (!approved()) throw Error('The edits changed before closing. Review them and try again.');
      const dirty=this.isDirty(),protection=current.recovery;
      if(!this.chooseUnsavedAction&&dirty&&(client?.error||protection?.error||protection?.protected_revision!==current.revision))
        throw Error('The latest changes do not have a complete recovery copy. Keep this window open and Save, save a copy, or retry recovery before closing.');
      if(project){
        const reply=await this.invoke('close_document',{projectId:project,revision:client.snapshot.revision,discardRecovery:!!this.chooseUnsavedAction||!dirty});
        if(reply?.warning)this.notify(reply.warning);
      }
      closed=true;
      try { this.onClosed?.() }
      finally { await this.invoke('mark_clean_exit') }
    }catch(error){
      // Once native close succeeded, reopening this now-closed document replica
      // would be misleading. An exit-marker failure must not do that.
      if(!closed){event.preventDefault();this.approvedClose=false;this.unlock()}
      this.notify(String(error?.message||error));
    }
  }
}
