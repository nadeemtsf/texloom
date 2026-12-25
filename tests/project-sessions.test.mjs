import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canParkProject,ProjectSessions} from '../web/core/project-sessions.js';

function projectFixture(id, revision) {
  const project={id,name:id};
  const sources={'main.tex':id+' source'};
  return {project,client:{projectId:id,snapshot:{revision}},sources,revision,compiled:revision,
    canUndo:true,canRedo:false,view:{owner:id},pdf:{owner:id}};
}

test('a command belongs to one activation even when its project and PDF return unchanged', () => {
  const sessions = new ProjectSessions();
  const state = {...projectFixture('first', 1), buildEpoch: 0};
  const {project, client, view} = state;
  sessions.remember(project, client);
  const commands = sessions.commands({
    getState: () => state,
    available: name => name === 'save' && !state.saving,
    handlers: {save: owns => owns},
  });
  const owns = commands.run('save');
  assert.equal(owns(), true);
  sessions.park(state, {});
  assert.equal(commands.can('save'), false);
  sessions.activate(project.id, state);
  assert.equal(state.view, view);
  assert.equal(owns(), false);
  assert.equal(commands.run('save')(), true);
  state.saving = true;
  assert.equal(commands.run('save'), undefined);
});

test('tab rendering preserves the focused control, respects a new focus owner and disposes shortcuts', () => {
  const sessions = new ProjectSessions();
  const state = projectFixture('first', 0);
  sessions.remember(state.project, state.client);
  const listeners = new Map();
  const eventWindow = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  const document = {
    body: {}, querySelectorAll: () => [],
    createElement() {
      return {
        dataset: {}, attributes: {}, focus() { document.activeElement = this; },
        setAttribute(name, value) { this.attributes[name] = value; },
        append(...children) { this.children = children; },
      };
    },
  };
  const homeButton = document.createElement();
  const strip = {
    children: [], fallback: document.body,
    contains(button) { return this.children.some(group => group.children.includes(button)); },
    replaceChildren(...groups) {
      if (this.contains(document.activeElement)) document.activeElement = this.fallback;
      this.children = groups;
    },
  };
  const tabs = sessions.createTabControls({
    document, eventWindow, strip, homeButton, onHome: () => false,
    isUnsaved: () => false, activate() {}, close() {},
  });
  tabs.render();
  strip.children[0].children[1].focus();
  tabs.render();
  assert.equal(document.activeElement, strip.children[0].children[1]);
  tabs.updateActive('first', true);
  assert.equal(tabs.focusDestination().attributes['aria-label'], 'first, unsaved changes');
  strip.fallback = homeButton;
  tabs.render();
  assert.equal(document.activeElement, homeButton);
  assert.equal(listeners.has('keydown'), true);
  tabs.dispose();
  assert.equal(listeners.size, 0);
  assert.equal(strip.children.length, 0);
});

test('parking and activating a tab preserves its own source, history, and compiled preview',()=>{
  const first=projectFixture('first',4),second=projectFixture('second',9);
  const state={...first,buildEpoch:1,lastHistory:100};
  const sessions=new ProjectSessions();
  sessions.remember(first.project,first.client);
  const firstPresentation={cursor:{line:12},pdf:{top:1700,left:8}};
  sessions.park(state,firstPresentation);
  Object.assign(state,second);
  sessions.remember(second.project,second.client);
  sessions.park(state,{cursor:{line:6},pdf:{top:490,left:0}});
  assert.deepEqual(sessions.activate('first',state),firstPresentation);
  assert.equal(state.client,first.client);
  assert.deepEqual(state.sources,first.sources);
  assert.equal(state.canUndo,true);
  assert.equal(state.compiled,4);
  assert.equal(state.view,first.view);
  assert.equal(state.pdf,first.pdf);
  assert.equal(state.lastHistory,0);
  assert.equal(state.buildEpoch,2);
  assert.equal(sessions.forget('second').snapshot.view,second.view);
  assert.throws(()=>sessions.forget('first'),/Park/);
});

test('an unsafe transition cannot replace the active session or reuse another project',()=>{
  const first=projectFixture('first',4),second=projectFixture('second',6);
  const sessions=new ProjectSessions();
  assert.throws(()=>sessions.remember(first.project,second.client),/do not match/);
  sessions.remember(first.project,first.client);
  assert.throws(()=>sessions.remember(second.project,second.client),/Park/);
  assert.throws(()=>sessions.park(second,{}),/changed/);
  assert.equal(sessions.active.client,first.client);
  assert.equal(canParkProject(first),true);
  for(const flag of ['busy','saving','opening','previewZooming','mutating','composing']){
    assert.equal(canParkProject({...first,[flag]:true}),false,flag);
  }
  assert.equal(canParkProject({...first,client:{error:new Error('Snapshot failed')}}),false);
});

test('a second open of the same canonical directory resolves to its existing tab',()=>{
  const first=projectFixture('first',4), second=projectFixture('duplicate',0);
  first.project.workspace_key=second.project.workspace_key='a'.repeat(64);
  const sessions=new ProjectSessions();
  const saved=sessions.remember(first.project,first.client);
  sessions.park(first,{});
  assert.equal(sessions.forWorkspace(second.project.workspace_key),saved);
  assert.equal(sessions.forWorkspace('b'.repeat(64)),null);
  assert.throws(()=>sessions.remember(second.project,second.client),/already open/);
  assert.equal(sessions.items.size,1);
});

test('a finished preview can update only its parked target project',()=>{
  const a=projectFixture('first',4), b=projectFixture('second',6);
  const state={...a,busy:true,buildEpoch:2};
  const sessions=new ProjectSessions();
  const first=sessions.remember(a.project,a.client);
  sessions.park(state,{});
  Object.assign(state,b,{busy:false});
  const second=sessions.remember(b.project,b.client);
  const parked=sessions.stateFor(first,state);
  assert.equal(parked.busy,true);
  const newView={owner:'first',buildId:'final-first'};
  Object.assign(parked,{busy:false,view:newView});
  assert.equal(sessions.stateFor(second,state),state);
  assert.equal(state.view,b.view);
  sessions.park(state,{});
  sessions.activate('first',state);
  assert.equal(state.view,newView);
  assert.equal(state.busy,false);
  sessions.forget('second');
  assert.equal(sessions.stateFor(second,state),null);
});

test('tab switches are allowed for a preview compilation but not a pending visual mutation',()=>{
  const source={busy:true};
  assert.equal(canParkProject(source),false);
  assert.equal(canParkProject(source,{preview:true}),true);
  assert.equal(canParkProject({...source,mutating:true},{preview:true}),false);
  assert.equal(canParkProject({...source,saving:true},{preview:true}),false);
});

test('Ctrl+T respects dialogs, composition and repeats, then Ctrl+W closes only the launcher', () => {
  const sessions = new ProjectSessions();
  const first = projectFixture('first', 4);
  sessions.remember(first.project, first.client);
  const calls = [], newButton = {};
  let dialogs = [], pending = false;
  const tabs = sessions.createTabControls({
    document: { querySelectorAll: () => dialogs }, eventWindow: {addEventListener() {}}, newButton,
    openTab() { calls.push('new'); pending = true; },
    closeNewTab() { if (!pending) return false; calls.push('dismiss'); pending = false; return true; },
    onHome: () => pending, close: id => calls.push(id),
  });
  const key = (overrides = {}) => tabs.navigate({
    key: 't', ctrlKey: true, preventDefault() {}, stopPropagation() {}, ...overrides,
  });
  dialogs = [{}];
  key();
  dialogs = [];
  for (const flag of ['isComposing', 'repeat', 'defaultPrevented', 'altKey', 'metaKey', 'shiftKey'])
    key({[flag]: true});
  key();
  key({key: 'w'});
  key({key: 'w', repeat: true});
  assert.deepEqual(calls, ['new', 'dismiss']);
  assert.equal(sessions.active.project.id, 'first');
  newButton.onclick();
  assert.deepEqual(calls, ['new', 'dismiss', 'new']);
});
