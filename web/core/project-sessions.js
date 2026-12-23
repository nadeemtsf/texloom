/** Keep only per-project data when the shared desktop editor switches tabs.
 * Transient dialog and operation locks remain window-wide. */
const projectFields=[
  'project','client','sources','saved','savedProfile','file','engine','revision','compiled',
  'result','pdf','view','canUndo','canRedo','typingGroup','recovery','restoredDirty','zoom','compileApproved',
  'mode','busy','pending','cancelRequested','compileFeedback'
];

// Source commands use Monaco's exact key chords. Use the same modifier
// policy on PDF surfaces and after a structural edit retires the host.
export function workspaceShortcut(event, layoutKey) {
  if (event.defaultPrevented || event.isComposing || event.altKey ||
      event.getModifierState?.('AltGraph') || !(event.ctrlKey || event.metaKey)) return null;
  const key = layoutKey ?? event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (event.shiftKey) return null;
  switch (key) {
    case 'y': return 'redo';
    case 's': return 'save';
    case 'enter': return 'compile';
    default: return null;
  }
}

export function canParkProject(state,{preview=false}={}){
  return !state.opening&&!state.saving&&(!state.busy||preview)&&!state.mutating&&
    !state.composing&&!state.previewZooming&&!state.client?.error;
}

export class ProjectSessions {
  constructor() {
    this.items=new Map();
    this.active=null;
    this.activation=null;
  }

  // Captures one activation, including the case where the same tab is
  // parked and then restored while an asynchronous command is waiting.
  ownsActivation() {
    const activation = this.activation;
    return () => !!activation && this.activation === activation;
  }

  commands({ getState, available, handlers }) {
    const can = name => {
      const state = getState();
      return !!this.active && this.active.client === state.client &&
        this.active.project === state.project && available(name, state);
    };
    return {
      can,
      run: name => {
        if (can(name)) return handlers[name](this.ownsActivation());
      }
    };
  }

  createTabControls(options) {
    return new ProjectTabControls(this, options);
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
    this.activation={};
    return session;
  }

  park(state,presentation) {
    const session=this.active;
    if(!session||session.client!==state.client||session.project!==state.project)
      throw Error('The open project changed while its tab was being suspended.');
    session.snapshot=Object.fromEntries(projectFields.map(field=>[field,state[field]]));
    session.presentation=presentation;
    this.activation=null;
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
    this.activation={};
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
    session.client.disconnect?.();
    return session;
  }
}

// Own the tab strip and its shortcuts. Project activation, draft storage and
// confirmation remain with the session and the commands supplied by the app.
class ProjectTabControls {
  constructor(sessions, {document, eventWindow, strip, homeButton, newButton, onHome, isUnsaved, activate, close, openTab, closeNewTab}) {
    Object.assign(this, {sessions, document, eventWindow, strip, homeButton, onHome, isUnsaved, activate, close, openTab, closeNewTab});
    this.activeButton = null;
    this.keydown = event => this.navigate(event);
    eventWindow.addEventListener('keydown', this.keydown, true);
    if (newButton) newButton.onclick = () => this.openTab();
  }

  dispose() {
    this.eventWindow.removeEventListener('keydown', this.keydown, true);
    this.strip.replaceChildren();
    this.activeButton = null;
  }

  focusActive() {
    this.activeButton?.focus({preventScroll:true});
  }

  focusDestination() {
    return this.onHome() ? this.homeButton : this.activeButton || this.homeButton;
  }

  updateUnsaved(button, unsaved) {
    const value = String(!!unsaved);
    if (button.dataset.unsaved === value) return;
    button.dataset.unsaved = value;
    button.setAttribute('aria-label', button.textContent + (unsaved ? ', unsaved changes' : ''));
  }

  updateActive(id, unsaved) {
    if (this.activeButton && this.activeButton.dataset.projectTab === id) {
      this.updateUnsaved(this.activeButton, unsaved);
    }
  }

  render() {
    const {document, sessions, strip} = this;
    const origin = strip.contains(document.activeElement) ? document.activeElement : null;
    const focused = origin?.dataset;
    const items = [];
    let restoreFocus = null;
    this.activeButton = null;
    for (const session of sessions.items.values()) {
      const {id, name} = session.project;
      const group = document.createElement('div');
      group.className = 'project-tab';
      const label = document.createElement('button');
      label.type = 'button';
      label.textContent = label.title = name;
      label.dataset.projectTab = id;
      const active = sessions.active === session;
      label.setAttribute('aria-pressed', String(!this.onHome() && active));
      if (active) this.activeButton = label;
      this.updateUnsaved(label, this.isUnsaved(session));
      label.onclick = () => this.activate(id);

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'project-tab-close';
      close.textContent = '×';
      close.setAttribute('aria-label', 'Close ' + name);
      close.title = 'Close tab';
      close.dataset.projectTabClose = id;
      close.onclick = async () => {
        const hadFocus = document.activeElement === close;
        if (await this.close(id) && hadFocus && document.activeElement === document.body) {
          this.focusDestination().focus({preventScroll:true});
        }
      };
      if (focused?.projectTab === id) restoreFocus = label;
      if (focused?.projectTabClose === id) restoreFocus = close;
      group.append(label, close);
      items.push(group);
    }
    strip.replaceChildren(...items);
    if (origin && document.activeElement === document.body) {
      (restoreFocus || this.focusDestination()).focus({preventScroll:true});
    }
  }

  navigate(event) {
    if (event.defaultPrevented || event.isComposing || !event.ctrlKey || event.altKey ||
        event.metaKey || event.shiftKey || this.document.querySelectorAll('dialog[open]').length) return;
    const id = this.sessions.active?.project.id;
    if ((event.key === 't' || event.key === 'T') && this.openTab) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void this.openTab();
      return;
    }
    if (event.key === 'w' || event.key === 'W') {
      if (event.repeat || this.closeNewTab?.()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!id || this.onHome()) return;
      event.preventDefault();
      event.stopPropagation();
      void this.close(id);
      return;
    }
    if (event.key !== 'PageUp' && event.key !== 'PageDown') return;
    const ids = [...this.sessions.items.keys()];
    if (!ids.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = this.onHome() ? -1 : ids.indexOf(id);
    const step = event.key === 'PageDown' ? 1 : -1;
    const index = current < 0 ? (step > 0 ? 0 : ids.length - 1) : (current + step + ids.length) % ids.length;
    void this.activate(ids[index]);
  }
}
