import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController.js';
import 'monaco-editor/esm/vs/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/esm/vs/editor/contrib/multicursor/browser/multicursor.js';
import 'monaco-editor/esm/vs/editor/contrib/clipboard/browser/clipboard.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFPageView, EventBus, SimpleLinkService } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import pdfWorkerURL from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { invoke as nativeInvoke, Channel } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save, confirm } from '@tauri-apps/plugin-dialog';
import { preparePDFView, prepareLoadedPDF, publishPDFView, capturePDFScrollAnchor, parkPDFView, returnPDFView } from './core/pdf-surface.js';
import { reflowReadingAnchor } from './core/reading-anchor.js';
import { PictureEditor } from './core/picture-editor.js';
import { createCompileInvoke } from './core/compile-progress.js';
import { startPDFWorker } from './core/pdf-document.js';
import { PreliminaryPreview } from './core/preliminary-preview.js';
import { PreliminaryPDFSurface, renderPreliminaryPDF } from './core/preliminary-pdf.js';
import { acceptUnverifiedPreview } from './core/build-protocol.js';
import { CanvasController } from './core/canvas-controller.js';
import { PDFEditMenu } from './core/pdf-edit-menu.js';
import { bindPDFScrolling } from './core/pdf-scroll.js';
import {pagesInVerticalRange} from './core/pdf-page-view.js';
import { stageCandidate, sessionIdentity, StaleCandidate, CompilationFailure, CommittedPresentationFailure, CommitStatusUnknown, compileDiagnostic } from './core/transactions.js';
import { inside, intersects } from './core/geometry.js';
import { DocumentClient, editorText, sameSources, VisualCommitRefused } from './core/document-client.js';
import { TypingRecoveryController } from './core/typing-recovery.js';
import { captureCloseEdits, CloseController } from './core/close-controller.js';
import draftRecoveryEnabled from './draft-recovery.json';
import { validateSelectionProbe } from './core/selection-proof.js';
import { bidiCaretAtX, bidiRangeEdge, moveBidiCaret } from './core/bidi-geometry.js';
import { bindBidiPage, buildInlineIndex, findBidiCandidates, findInlineFlow, findSplitBullet, insertedAtInlineChange, isRTLLine, adjacentBulletJoin } from './core/inline-text.js';
import { inlineLineItemAt, inlineLineItems } from './core/inline-fragments.js';
import { InlineSurface, inlineSelectionMark } from './core/inline-surface.js';
import {currentRangeCaret,exactPdfParagraph,exactPdfParagraphSplit,extendPlainParagraphDelete,generatedSourceUseAtRow,inlineRangeParts,literalPdfHistoryRange,moveRangeHead,moveRangeRow,moveRangeWord,planAdjacentPdfDelete,planPlainParagraphChange,planPlainParagraphDelete,rangePointAtRow,provenBidiCaret,reprojectRangePoint,restoreProvenBidiCaret,sourceCaretForPdfPoint,tailPdfParagraph} from './core/inline-range.js';
import { createWorkspaceInvoke } from './core/workspace-protocol.js';
import { ProjectControls, renderProjectRecents } from './core/project-controls.js';
import { renderTableControls } from './core/table-controls.js';
import { HomeLauncher } from './core/home-launcher.js';
import { canParkProject, ProjectSessions, workspaceShortcut } from './core/project-sessions.js';
import { PDFSearch } from './core/pdf-search.js';
import { PDFPageActions } from './core/pdf-page-actions.js';
import { SetupHelp } from './core/setup-help.js';
import { installPerformanceDiagnostics, performanceOutcome } from './core/performance-diagnostics.js';
import { SourceHighlight, selectionSourceRange } from './core/source-highlight.js';
import { applyTextInputAppearance, renderProtectedCommands } from './core/text-input-appearance.js';
import { positionDialogNear, clearDialogPosition } from './core/dialog-anchor.js';

const pdfViewLibrary = { ...pdfjs, PDFPageView, EventBus, SimpleLinkService };
// Keep the experimental first-pass view available for development only.
// Normal compilation publishes a PDF after the build has settled.
const ENABLE_PRELIMINARY_PREVIEW = false;
const invoke = createWorkspaceInvoke(ENABLE_PRELIMINARY_PREVIEW ? createCompileInvoke(nativeInvoke, callback => new Channel(callback), {
  start: request => preliminary.start({ ...request, client: state.client, epoch: state.buildEpoch, engine: state.engine }),
  message: (raw, ticket) => preliminary.offer(ticket, acceptUnverifiedPreview(raw, ticket.request)),
  end: ticket => preliminary.end(ticket)
}) : nativeInvoke);
const diagnostics = installPerformanceDiagnostics();

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerURL;
monaco.languages.register({ id: 'latex' });
monaco.languages.setMonarchTokensProvider('latex', {
  tokenizer: {
    root: [
      [/%.*$/, 'comment'], [/\\[a-zA-Z@]+\*?|\\./, 'keyword'], [/[{}\[\]]/, 'delimiter'], [/\$[^$]*\$/, 'string']
    ]
  }
});
monaco.languages.setLanguageConfiguration('latex', {
  comments: { lineComment: '%' }, brackets: [['{', '}'], ['[', ']']],
  autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }]
});
monaco.editor.defineTheme('texloom', {
  base: 'vs', inherit: true, rules: [
    { token: 'keyword', foreground: '426F4B' }, { token: 'comment', foreground: '89947C', fontStyle: 'italic' }, { token: 'delimiter', foreground: '9C824D' }
  ], colors: {
    'editor.background': '#FCFCF8', 'editor.foreground': '#40543E', 'editorLineNumber.foreground': '#A7B398',
    'editor.selectionBackground': '#BCD5A880', 'editor.lineHighlightBackground': '#EEF4E6', 'editorCursor.foreground': '#365D3E'
  }
});

const $ = id => document.getElementById(id);
const toastAnnouncements = new Map();
for (const container of [document.body, ...document.querySelectorAll('dialog')]) {
  const announcement = document.createElement('div');
  announcement.className = 'visually-hidden';
  announcement.setAttribute('role', 'status');
  container.append(announcement);
  toastAnnouncements.set(container, announcement);
}
const clone = value => structuredClone(value);
const message = error => typeof error === 'string' ? error : error?.message || String(error);
const PT_PER_MM = 72 / 25.4;
const model = monaco.editor.createModel('', 'latex');
const editor = monaco.editor.create($('editor'), {
  model, theme: 'texloom', automaticLayout: true,
  minimap: { enabled: false }, fontFamily: 'Consolas, monospace', fontSize: 13, lineHeight: 23, wordWrap: 'on',
  scrollBeyondLastLine: false, renderWhitespace: 'selection', padding: { top: 18 },
  unicodeHighlight: { ambiguousCharacters: false }, accessibilitySupport: 'auto'
});
const state = {
  project: null, sources: {}, saved: {}, savedProfile: null, file: '', engine: 'auto', revision: 0, compiled: -1, result: null, pdf: null, view: null,
  lastHistory: 0, typingGroup: 0, suppress: false, client: null,
  canUndo: false, canRedo: false, opening: false, mutating: false, composing: false,
  buildEpoch: 0, cancelRequested: false,
  recovery: null, restoredDirty: false,
  busy: false, pending: false, compileFeedback: null, previewZooming: false, zoom: 0, mode: 'inline', compileTimer: null, renderSerial: 0, renderAbort: null, dialog: null, compileApproved: false
};
let inlineEditContext = null, inlineTransaction = null, pdfTextRange = null, pdfHistorySelection = null;
const pdfHistoryCarets=new WeakMap();
let keyboardPdfReturn=null,pdfKeyboardEntry=null;
let pdfPointerRange=null;
let inlineSessions = new Set();
let waitingSave = null;
let showingDraftStatus = false;
let sourceCompositionEpoch = 0;
const projectSessions = new ProjectSessions();
let closingTabs = false, closingProjectTab = false;
let renderedFileClient=null,sourceNavigation=null;
let renderedDiagnosticClient = null;
let inlineCutPending=false,inlinePastePending=false;
const inlineStyleShortcuts = new Map([['b', 'bold'], ['i', 'italic'], ['u', 'underline']]);
// Dedicated keys follow native history even when setValue clears Monaco's stack.
const undoContext = editor.createContextKey('texloomCanUndo', false);
const redoContext = editor.createContextKey('texloomCanRedo', false);
const reorderContext = editor.createContextKey('texloomCanReorder', false);
const surfaceElements = { pages: $('pages'), scroller: $('preview-scroll'), count: $('page-count'), empty: $('empty') };
const pdfRangeButton=document.createElement('button');
pdfRangeButton.id='pdf-select-range';pdfRangeButton.type='button';pdfRangeButton.textContent='Select range';
pdfRangeButton.title='Select PDF text by clicking both ends without dragging';
pdfRangeButton.setAttribute('aria-controls','preview-scroll');
pdfRangeButton.setAttribute('aria-pressed','false');
pdfRangeButton.disabled=true;
pdfRangeButton.onclick=togglePdfPointerRange;
pdfRangeButton.onpointerdown=event=>{
  if(pdfPointerRange&&event.button===0)event.preventDefault();
};
$('inline-mode').after(pdfRangeButton);
function pdfMenuCommand(id,label,description,shortcut){
  const button=document.createElement('button');
  button.id=id;button.type='button';button.textContent=label;
  button.title=description+' ('+shortcut+')';
  button.setAttribute('aria-label',label);
  button.setAttribute('aria-keyshortcuts',shortcut.replace('Ctrl+','Control+'));
  const keys=document.createElement('kbd');
  keys.textContent=shortcut;
  button.append(keys);
  button.setAttribute('role','menuitem');
  button.setAttribute('aria-controls','preview-scroll');
  // The keyboard shortcuts act in the editor. These equivalent pointer
  // commands must not take focus away from its caret or selection.
  button.tabIndex=-1;button.disabled=true;
  button.onpointerdown=event=>{if(event.button===0)event.preventDefault()};
  return button;
}
const pdfCopySelectionButton=pdfMenuCommand('pdf-copy-selection','Copy selection','Copy the current PDF selection','Ctrl+C');
const pdfCutSelectionButton=pdfMenuCommand('pdf-cut-selection','Cut selection','Cut the current PDF selection','Ctrl+X');
const pdfDeleteSelectionButton=pdfMenuCommand('pdf-delete-selection','Delete selection','Delete selected PDF text without changing the clipboard','Delete');
const pdfPasteButton=pdfMenuCommand('pdf-paste','Paste','Paste plain text into the current PDF passage','Ctrl+V');
pdfCopySelectionButton.onclick=async event=>{
  if(!event.isTrusted)return;
  const context=activePdfClipboardContext();
  const text=context&&inlineClipboardSelection(context)?.text;
  if(!text)return;
  try{await navigator.clipboard.writeText(text);toast('Text copied.')}
  catch{toast('Clipboard write failed. Try Ctrl+C in the PDF preview.')}
};
pdfCutSelectionButton.onclick=event=>{
  const context=activePdfClipboardContext();
  if(context&&!pdfCutSelectionButton.disabled)void cutInlineText(event,context);
};
pdfDeleteSelectionButton.onclick=event=>{
  if(!event.isTrusted||pdfDeleteSelectionButton.disabled)return;
  const context=activePdfClipboardContext(),selected=context&&inlineClipboardSelection(context);
  if(!canDeletePdfSelection(context,selected))return;
  const range=pdfTextRange?.owner===context?pdfTextRange:null;
  deletePdfSelection(context,selected,range);
};
pdfPasteButton.onclick=pastePdfFromClipboard;
const pdfFormatButtons=Array.from(inlineStyleShortcuts,([key,style])=>{
  const label=style[0].toUpperCase()+style.slice(1);
  const button=pdfMenuCommand('pdf-format-'+style,label,label+' the current PDF selection','Ctrl+'+key.toUpperCase());
  button.onclick=event=>{
    const context=activePdfClipboardContext();
    if(event.isTrusted&&context&&!button.disabled)formatPdfSelection(context,style);
  };
  return button;
});
const pdfParagraphBreakButton=pdfMenuCommand('pdf-paragraph-break','New paragraph/item','Split or continue the current PDF paragraph or list item','Enter');
const pdfLineBreakButton=pdfMenuCommand('pdf-line-break','Line break','Insert a line break within the current PDF passage','Shift+Enter');
const pdfInsertTabButton=pdfMenuCommand('pdf-insert-tab','Insert tab','Insert four-space tab spacing at the PDF caret','Tab');
pdfInsertTabButton.onclick=event=>{
  if(event.isTrusted&&!pdfInsertTabButton.disabled)insertPdfTab(activePdfClipboardContext());
};
for(const [button,soft] of [[pdfParagraphBreakButton,false],[pdfLineBreakButton,true]])button.onclick=event=>{
  const context=activePdfClipboardContext();
  if(event.isTrusted&&context&&!button.disabled)applyPdfBreak(context,soft);
};
const pdfJoinKeys=['Backspace','Delete'];
const pdfJoinButtons=pdfJoinKeys.map(key=>{
  const label=key==='Delete'?'Join next':'Join previous';
  const button=pdfMenuCommand('pdf-join-'+key.toLowerCase(),label,label+' at the current PDF passage boundary',key);
  button.onclick=event=>{
    const context=activePdfClipboardContext();
    if(!event.isTrusted||button.disabled||!canChangeCleanPdfPassage(context))return;
    const join=planPdfBoundaryJoin(context,key);
    if(!join)return toast('There is no supported join at this PDF caret.');
    if(join.adjacent)draftAdjacentPdfDelete(context,join.adjacent);
    else if(join.bullets)applyPdfBulletJoin(context,join.bullets);
    else if(!applyPlainPdfChange(context,join.selection,join.deletion))toast('The PDF passages could not be joined.');
  };
  return button;
});
const pdfMenu=$('pdf-edit-menu');
const pdfAppendItem=pdfMenuCommand('pdf-append','Append paragraph','Append paragraph','Ctrl+Shift+Enter');
pdfAppendItem.onclick=()=>commands.run('add');
pdfMenu.append(pdfAppendItem,pdfCopySelectionButton,pdfCutSelectionButton,pdfDeleteSelectionButton,pdfPasteButton,...pdfFormatButtons,
  pdfParagraphBreakButton,pdfLineBreakButton,pdfInsertTabButton,...pdfJoinButtons);
const pdfEditMenu = new PDFEditMenu({
  document, eventWindow: window, scroller: surfaceElements.scroller, menu: pdfMenu, trigger: $('pdf-edit-actions'),
  input: () => activePdfClipboardContext()?.surface.element,
  enabled: () => state.mode === 'inline' && !homeLauncher.onHome && !state.opening &&
    !state.composing && !inlineEditContext?.composing && !document.querySelector('dialog[open]'),
  refresh: () => {
    updatePdfInputCommands();
    pdfAppendItem.disabled = !commands.can('add');
  },
  append: () => {
    if (commands.can('add')) commands.run('add');
    else toast('Finish editing and compile the document before adding a paragraph.');
  }
});

const preliminarySurface = ENABLE_PRELIMINARY_PREVIEW ? new PreliminaryPDFSurface({
  container: surfaceElements.scroller, pages: surfaceElements.pages, document,
  dismiss: () => { preliminary?.clear(); $('cancel-compile').focus() }
}) : null;
const preliminary = preliminarySurface ? new PreliminaryPreview({
  // The early preview makes the earlier pages inert, including any PDF draft editor.
  current: request => state.project?.id === request.projectId && state.revision === request.revision && state.client === request.client &&
    state.buildEpoch === request.epoch && state.engine === request.engine && state.busy && !state.cancelRequested && !state.opening &&
    !state.mutating && !state.saving && !state.composing && !inlineEditContext && !state.client?.pending && !state.client?.error,
  render: (preview, { signal }) => renderPreliminaryPDF(pdfViewLibrary, preview, {
    document, signal,
    width: surfaceElements.scroller.clientWidth, page: Number(state.view ? capturePDFScrollAnchor(surfaceElements)?.page : 1) || 1,
    resources: {
      cMapUrl: new URL('/pdfjs/cmaps/', location.href).href, cMapPacked: true,
      standardFontDataUrl: new URL('/pdfjs/standard_fonts/', location.href).href, wasmUrl: new URL('/pdfjs/wasm/', location.href).href
    }
  }),
  show: prepared => { pdfSearch.reset(); preliminarySurface.show(prepared) }, hide: () => preliminarySurface.hide()
}) : null;
const pdfNavigation = bindPDFScrolling(surfaceElements.scroller, {
  getScale: () => canZoom() ? (state.zoom || state.view.scale) : null,
  onZoom: (scale, origin) => zoomPDF(scale, origin),
  onNavigate: () => canvas.cancelGesture?.(),
  renderZoom: () => finishPDFZoom(), setTimer: (fn, delay) => setTimeout(fn, delay), clearTimer: id => clearTimeout(id)
});
const sourceHighlight = new SourceHighlight({ editor, getState: () => state, isCurrent: () => fresh() && state.mode === 'select', activateFile: activateSourceFile });
const setupHelp = new SetupHelp({
  document,
  focusOwner: () => {
    const client = state.client;
    const generation = homeLauncher.generation;
    return () => !!client && state.client === client && !state.opening &&
      !homeLauncher.onHome && homeLauncher.generation === generation;
  }
});
const pdfSearch = new PDFSearch({
  document,
  getView: () => preliminary?.visible || homeLauncher.onHome ? null : state.view,
  notify: toast
});
const pdfPageActions = new PDFPageActions({
  document, scroller: surfaceElements.scroller, count: surfaceElements.count,
  getContext: () => ({
    view: preliminary?.visible || homeLauncher.onHome || state.opening ? null : state.view,
    generation: homeLauncher.generation, epoch: state.buildEpoch, mode: state.mode
  }),
  currentPage: view => Number(capturePDFScrollAnchor(surfaceElements)?.page ?? view.pageCount),
  copyText: text => navigator.clipboard.writeText(text), notify: toast
});
const canvas = new CanvasController({
  diagnostics,
  getSession: () => state,
  available: view => state.view === view && state.client === projectSessions.active?.client &&
    !homeLauncher.onHome && !closingTabs && !hasInlineDrafts(),
  resolve: resolveSourceSelection,
  move: (selection, dx, dy, trace) => moveText(selection, dx, dy, trace),
  reorder: (selection, destination) => reorderText(selection, destination),
  edit: selection => editText(selection),
  showSource,
  detachObject: selection => textOperation(selection, { detach: true }),
  inlineEdit: openInlineEdit,
  restoreInlineRangePage,
  releaseInlineRangePage,
  revealSource: revealPDFSource,
  extendSelection:()=>$('object-add-lines').checked,
  inlineRangePicking:()=>!!pdfPointerRange,
  pickInlineRange:pickPdfPointerRange,
  selected: selection => showObjectInspector(selection),
  notify: text => toast(text)
});
const pictureEditor = new PictureEditor({
  document, eventWindow: window, invoke, open, getSession: () => state,
  identity: () => sessionIdentity(state),
  ready: () => fresh() && state.mode !== 'read' && !homeLauncher.onHome && !closingTabs &&
    !closingProjectTab && !hasInlineDrafts() &&
    state.client === projectSessions.active?.client,
  commit: commitSources, clearSelection: () => canvas.clear(), notify: toast, cancelCompile
});
const typingRecovery = draftRecoveryEnabled ? new TypingRecoveryController({
  invoke, document, getState: () => state, isDirty: dirty,
  adopt: project => openProject(null, project), notify: toast, confirm, saveCopy: saveProjectCopy,
  lock: () => { state.saving = true; editorReadOnly(); updateControls() },
  unlock: () => { state.saving = false; editorReadOnly(); updateControls() }
}) : null;
const projectControls = new ProjectControls({
  document, invoke, getState: () => state, flush: () => state.client?.flush(), isDirty: dirty,
  lock: () => { state.saving = true; editorReadOnly(); updateControls() }, unlock: () => { state.saving = false; editorReadOnly(); updateControls() },
  confirm, open, save, adopt: (project, options) => openProject(null, project, options), compile, notify: toast,
  cursor: () => { const selection = editor.getSelection(); return selection ? { file: state.file, source: state.sources[state.file], selection: [model.getOffsetAt(selection.getEndPosition()), model.getOffsetAt(selection.getEndPosition())] } : null },
  insertImage: async (context, asset) => {
    const request = { sources: clone(state.sources), main: state.project.main, file: context.file, expected_source: context.source, control: null, selection: context.selection, key: 'insert_image', value: asset };
    const identity = sessionIdentity(state);
    const baselineBuildId = state.result?.build_id;
    const plan = await invoke('plan_adapter', { request });
    if (identity !== sessionIdentity(state)) {
      throw new StaleCandidate();
    }
    if (!await commitSources(plan.sources, {
      file: context.file, operation: {
        kind: 'edit_adapter', file: context.file,
        expected_source: context.source, intent: { kind: 'insert_image', cursor: context.selection[1], asset }
      },
      expectedIdentity: identity,
      baselineBuildId
    })) toast('The image remains staged. Its source insertion was not accepted.');
    else toast('Image inserted. Save to write ' + asset + ' into the project.');
  }
});

const homeLauncher = new HomeLauncher({
  home: $('home-page'), editor: $('workspace-editor'), toolbar: $('workspace-toolbar'),
  homeButton: $('home-tab'), editorButton: $('editor-tab'), recentList: $('home-recents'),
  onChanged: () => {
    $('new-project-tab').classList.toggle('hidden', !homeLauncher.newTab);
    $('new-tab').disabled = homeLauncher.newTab;
    pdfEditMenu.hide(false);
    if (homeLauncher.onHome) endWorkspaceInput();
    if (waitingSave) status();
    projectTabs.render(); syncCompilerOutput(); updateControls();
  },
  hasProject: () => !!state.project, readRecents: () => invoke('recent_projects', {}),
  renderRecents: (list, entries, openRecent) => renderProjectRecents(document, list, entries, openRecent),
  openRecent: entry => projectControls.run(() => projectControls.openRecent(entry)),
  focusEditor: () => editor.focus(), focusHome: () => $(homeLauncher.newTab ? 'home-new' : 'home-title').focus(), notify: toast
});
$('close-new-tab').onclick = () => homeLauncher.closeTab();
const projectTabs = projectSessions.createTabControls({
  openTab: () => {
    if (!state.opening && !closingTabs && !closingProjectTab && !state.composing && !inlineEditContext?.composing)
      return homeLauncher.openTab();
  },
  closeNewTab: () => homeLauncher.closeTab(),
  document, eventWindow: window, strip: $('project-tabs'), homeButton: $('home-tab'), newButton: $('new-tab'),
  onHome: () => homeLauncher.onHome,
  isUnsaved: session => {
    const snapshot = projectSessions.stateFor(session, state);
    const drafts = session === projectSessions.active ? hasInlineDrafts() : session.presentation?.inline?.dirty;
    return drafts || (snapshot && dirty(snapshot));
  },
  activate: switchProjectTab,
  close: closeProjectTab
});
const commands = projectSessions.commands({
  getState: () => state,
  available: (name, current) => {
    if (homeLauncher.onHome || closingTabs || closingProjectTab || current.opening ||
        current.saving || current.client.error) return false;
    // Only Save can wait on the inline transaction that owns the lock.
    // An unrelated mutation still blocks every project command.
    if (current.mutating && !(name === 'save' && inlineTransaction)) return false;
    switch (name) {
      case 'compile': return !current.busy;
      case 'save': return !current.composing && ![...inlineSessions].some(context => context.composing) &&
        (!current.busy || !!inlineTransaction);
      case 'undo':
      case 'redo':
        if (current.composing || inlineEditContext?.composing) return false;
        if (name === 'undo' && canCancelPdfCommand(inlineEditContext)) return true;
        if (!$('auto').checked && hasInlineDrafts()) return false;
        return name === 'undo' ? current.canUndo : current.canRedo;
      case 'layout': return !current.composing && !current.busy && !hasInlineDrafts();
      case 'add':
      case 'showPdf': return fresh() && !hasInlineDrafts();
      default: return false;
    }
  },
  handlers: {
    save: owns => saveActiveProject(owns),
    compile: () => compile(),
    undo: owns => undo(false, owns),
    redo: owns => undo(true, owns),
    layout: () => openLayoutControls(),
    add: () => openParagraphEditor(),
    showPdf: () => showCurrentSourceInPDF()
  }
});
$('home-open').onclick = () => projectControls.run(() => projectControls.browse(false));
$('home-new').onclick = () => projectControls.run(async () => {
  const opening = projectControls.show();
  if ($('project-dialog').open) $('project-new-name').focus();
  await opening;
});
$('home-example').onclick = () => openProject();

function toast(text) {
  const dialog = document.activeElement?.closest('dialog:modal');
  const container = dialog ?? document.body;
  const visual = $('toast');
  if (visual.parentElement !== container) {
    container.append(visual);
  }
  visual.textContent = text;
  visual.classList.remove('hidden');

  clearTimeout(toast.announcementTimer);
  if (toast.announcement) {
    toast.announcement.textContent = '';
  }
  const announcement = toastAnnouncements.get(container);
  toast.announcement = announcement;
  // Give assistive technology a separate update when the same message repeats.
  toast.announcementTimer = setTimeout(() => {
    if (!dialog || dialog.open) {
      announcement.textContent = text;
    }
  }, 100);

  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    visual.classList.add('hidden');
    announcement.textContent = '';
  }, 5500);
}
function dirty(projectState = state) {
  const { client, sources, saved, savedProfile, project, engine, restoredDirty } = projectState;
  return restoredDirty || !!client?.pending || !!client?.error || !sameSources(sources, saved) ||
    !!savedProfile && (project?.main !== savedProfile.main || engine !== savedProfile.engine);
}
function status(text, inlinePending = hasInlineDrafts()) {
  showingDraftStatus = inlinePending;
  const label = (waitingSave?.visible() && waitingSave.label) ||
    (inlinePending ? 'Unsaved PDF edits' : text) ||
    (dirty() ? 'Unsaved changes' : 'All changes saved');
  const element = $('status');
  if (element.textContent !== label) element.textContent = label;
}
function acceptDocument(snapshot) {
  if (snapshot.revision !== state.revision || snapshot.engine !== state.engine || snapshot.main !== state.project?.main) {
    clearPdfTextRange();
    state.compileFeedback = null;
    preliminary?.clear();
  }
  state.sources = { ...snapshot.sources }; state.revision = snapshot.revision;
  state.project.main = snapshot.main; state.engine = snapshot.engine;
  state.canUndo = snapshot.can_undo; state.canRedo = snapshot.can_redo;
  state.recovery = snapshot.recovery ?? state.recovery;
  status(); updateControls();
}
function editorReadOnly() { editor.updateOptions({ readOnly: closingTabs || state.opening || state.mutating || state.saving || !!state.client?.error || !!inlineEditContext }); }
function syncFailed(error) {
  preliminary?.clear();
  editorReadOnly();
  $('banner').textContent = 'Source synchronization paused. Your editor text is retained; copy it before reopening the project. ' + message(error);
  $('banner').classList.remove('hidden'); updateControls();
}
function syncEditor() {
  sourceHighlight.clear();
  state.suppress = true;
  try { model.setValue(editorText(state.sources[state.file] || '')); model.setEOL(monaco.editor.EndOfLineSequence.LF) }
  finally { state.suppress = false }
  $('active-file').textContent = state.file; renderFiles();
}
function activateSourceFile(file) {
  if (!Object.hasOwn(state.sources, file)) throw Error('This source file is no longer available.');
  const previous = state.file;
  if (file !== previous) state.lastHistory = 0;
  try { state.file = file; syncEditor() }
  catch (error) {
    state.file = previous;
    try { syncEditor() } catch {
      // Keep the replica stopped if editor/file correspondence cannot be restored.
      if (state.client) state.client.error = error instanceof Error ? error : new Error(String(error));
      syncFailed(error);
    }
    throw error;
  }
}
function fresh() { return !!state.result && state.result.verification_eligible !== false && state.revision === state.compiled && !state.previewZooming && !state.busy && !state.client?.pending && !state.client?.error && !state.mutating && !state.saving && !state.composing && !state.opening }
function canExport() { return !!state.project && !!state.client && !state.busy && !state.opening && !state.mutating && !state.composing && !state.saving && !state.client.error }
function canChangeBuildProfile(inlinePending = hasInlineDrafts()) {
  return !!state.project && !!state.client && !state.opening && !state.saving && !state.mutating && !state.client.error && !inlinePending;
}
function ownsDeferredCompile(request) {
  return !!request && request.client === state.client && request.epoch === state.buildEpoch;
}
function updateControls() {
  pictureEditor.sync();
  const focused=document.activeElement;
  const inspectorFocus=$('object-selection').contains(focused);
  const commandGroup=focused?.matches('button:is(#compile,#cancel-compile,#save,#undo,#redo):enabled')
    ?focused.closest('[data-command-focus]'):null;
  typingRecovery?.renderProtection();
  pdfSearch.setWorkspaceAvailable(!!state.project && !homeLauncher.onHome && !closingTabs);
  pdfPageActions.update();
  const inlinePending = hasInlineDrafts();
  if (inlinePending !== showingDraftStatus) status(undefined, inlinePending);
  projectTabs.updateActive(state.project?.id, inlinePending || dirty());
  for (const name of ['compile', 'save', 'undo', 'redo']) $(name).disabled = !commands.can(name);
  pdfAppendItem.disabled = !commands.can('add');
  $('show-pdf').disabled = !commands.can('showPdf');
  $('layout-controls').disabled = !commands.can('layout');
  for (const id of ['zoom-in', 'zoom-out', 'fit']) $(id).disabled = !canZoom();
  for (const mode of ['select', 'inline', 'read']) $(mode + '-mode').disabled = !canChooseMode();
  for (const name of ['apply', 'edit', 'source', 'before', 'after', 'detach', 'reset']) {
    $('object-' + name).disabled = !canvas.selection || !canvas.can(name === 'apply' ? 'move' : name);
  }
  const ready = fresh() && !inlinePending;
  const groupSelection = state.mode === 'select' && canvas.selection?.kind === 'source';
  $('object-add-lines-control').classList.toggle('hidden', !groupSelection);
  $('object-add-lines').disabled = !groupSelection || !canvas.can('edit');
  if (!groupSelection) $('object-add-lines').checked = false;
  $('export').disabled = !canExport() || inlinePending;
  $('open').disabled = !!state.saving || state.mutating || state.opening;
  for (const id of ['projects', 'import-image']) $(id).disabled = inlinePending || state.busy || state.composing || state.mutating || state.opening || !!state.saving;
  $('engine').disabled = $('main-file').disabled = !canChangeBuildProfile(inlinePending);
  const compileQueued = state.pending === 'manual' || [...inlineSessions].some(context => ownsDeferredCompile(context.compileAfterComposition));
  $('cancel-compile').disabled = state.mutating || !state.busy && !compileQueued;
  undoContext.set(!$('undo').disabled); redoContext.set(!$('redo').disabled);
  reorderContext.set(canReorderDocument() && !inlineEditContext);
  // The browser can drop focus when a command disables its own button.
  // Use a stable group, never another action that a repeated key could fire.
  if(commandGroup&&focused.disabled&&!state.opening&&!homeLauncher.onHome&&
      !document.querySelector('dialog[open]')&&commandGroup.getClientRects().length&&
      (document.activeElement===focused||document.activeElement===document.body))
    commandGroup.focus({preventScroll:true});
  const compiling = state.busy ? 'Compiling candidate…' : compileQueued ? 'Compile queued' : null;
  for (const [id, text] of [
    ['compile-state', compiling ?? state.compileFeedback?.label ?? ''],
    ['compile-announcement', compiling ?? state.compileFeedback?.announcement ?? ''],
  ]) {
    const node = $(id);
    if (node.textContent !== text) node.textContent = text;
  }
  const timing = $('last-compile-time'), seconds = state.result?.seconds;
  const label = Number.isFinite(seconds) && seconds >= 0 ? `Last compile ${seconds.toFixed(2)} s` : '';
  if (timing.textContent !== label) timing.textContent = label;
  // Refuse stale canvas commands without blurring a hit during its own proof.
  // A changed source revision cannot keep that hit as a focus target.
  const staleRevision=state.revision!==state.compiled;
  if((inspectorFocus&&focused.disabled||staleRevision&&state.mode==='select'&&
      surfaceElements.pages.contains(focused)&&focused.matches('.line-hit,.text-object-hit,.text-object-frame'))&&
      (document.activeElement===focused||document.activeElement===document.body))
    surfaceElements.scroller.focus({preventScroll:true});
  surfaceElements.pages.classList.toggle('stale',staleRevision||state.busy);
  const readOnlyPassage = inlineEditContext && isPdfSelectionOnly(inlineEditContext.entry);
  const rangeAvailable=ready&&state.mode==='inline'&&!!state.view?.inlineIndex;
  if(pdfPointerRange&&!ownsPdfPointerRange(pdfPointerRange))clearPdfPointerRange();
  if(!rangeAvailable&&document.activeElement===pdfRangeButton&&!homeLauncher.onHome)
    surfaceElements.scroller.focus({preventScroll:true});
  pdfRangeButton.classList.toggle('hidden',state.mode!=='inline');
  pdfRangeButton.disabled=!rangeAvailable;
  updatePdfInputCommands();
  const hint=pdfPointerRange?(pdfPointerRange.anchor?'Click the other end of the range.':'Click one end of the range.'):
    pdfTextRange?'Text selected. Use Copy or press Escape.':inlineEditContext?.error||
    (readOnlyPassage ? 'Select or copy this text. Ctrl+click to edit its source.' : inlinePending && !$('auto').checked && !state.busy ?
      'PDF edits waiting for Compile or Save.' : state.mode === 'read' ? 'Select text to copy, or choose Copy page text.' :
    state.mode==='inline'&&inlineEditContext?.surface.element===focused?'Shift+Tab returns to the PDF preview. F6 switches to source.':
    state.mode==='inline'?'Click to type, or press Enter in the PDF preview.':
    'Click text to select it. Press Enter in the preview to choose a text line with the keyboard.');
  if($('selection-hint').textContent!==hint)$('selection-hint').textContent=hint;
}
function sourceChanged(revision) {
  state.revision = revision ?? state.revision + 1; state.compileFeedback = null; canvas.clear(); status(); scheduleCompile(); updateControls();
}
let layoutContext = null, layoutRequest = 0;
function layoutFeedback(text) {
  if ($('controls-dialog').open) $('controls-message').textContent = text;
  else toast(text);
}
async function openLayoutControls() {
  if (!commands.can('layout') || document.querySelector('dialog[open]')) return;
  const origin=$('layout-controls'),client=state.client,file=state.file,request=++layoutRequest;
  const generation=homeLauncher.generation;
  const owns = projectSessions.ownsActivation();
  const active = () => owns() && request === layoutRequest && client === state.client &&
    file === state.file && generation === homeLauncher.generation && commands.can('layout');
  origin.focus({preventScroll:true});
  if(document.activeElement!==origin)return;
  const attempt=new AbortController(),{signal}=attempt,cancel=()=>attempt.abort();
  const caretListener=editor.onDidChangeCursorSelection(cancel);
  origin.addEventListener('blur',cancel,{once:true,signal});
  document.addEventListener('pointerdown',cancel,{capture:true,signal});
  document.addEventListener('keydown',cancel,{capture:true,signal});
  window.addEventListener('blur',cancel,{signal});
  const current = () => !signal.aborted && active() && document.activeElement === origin &&
    !origin.disabled && !document.querySelector('dialog[open]');
  try {
    await client.flush();
    if(!current())return;
    const source=state.sources[file],selections=editor.getSelections();
    const selection=selections?.length===1?selections[0]:null;
    const line=selection?editor.getPosition()?.lineNumber:null;
    const mixed = selection && !selection.isEmpty() && selection.getStartPosition().lineNumber !== selection.getEndPosition().lineNumber;
    const context = {
      client, generation, origin, identity: sessionIdentity(state), file, source, sources: clone(state.sources), main: state.project.main,
      selection: selection && !selection.isEmpty() ? [model.getOffsetAt(selection.getStartPosition()), model.getOffsetAt(selection.getEndPosition())] : null
    };
    const controls = await invoke('describe_adapters', { file, project: { main: context.main, sources: context.sources } });
    if(!current())return;
    if (context.identity !== sessionIdentity(state)) throw new StaleCandidate();
    if (!Array.isArray(controls)) throw Error('Invalid layout controls');
    layoutContext = context; $('controls-list').replaceChildren(); $('controls-message').textContent = '';
    const choice = $('controls-choice'); choice.replaceChildren(); choice.disabled = !controls.length;
    const onCaretLine = mixed ? [] : controls.filter(control => control.line === line);
    const gridOnLine = onCaretLine.filter(control => control.kind === 'table-grid');
    const initial = onCaretLine.length === 1 ? onCaretLine[0] :
      onCaretLine.length === 2 && gridOnLine.length === 1 &&
      onCaretLine.some(control => control.kind === 'table') ? gridOnLine[0] : null;
    if (controls.length && !initial) {
      const prompt = document.createElement('option'); prompt.value = ''; prompt.textContent = 'Choose a source parameter'; prompt.disabled = true;
      choice.append(prompt);
    }
    for (const control of controls) { const option = document.createElement('option'); option.value = String(control.id); option.textContent = control.label + ' · line ' + control.line; choice.append(option) }
    const renderControl = control => {
      $('controls-message').textContent = '';
      $('controls-list').replaceChildren(); if (!control) return;
      const group = document.createElement('fieldset'), legend = document.createElement('legend');
      legend.textContent = control.label + ' · line ' + control.line; group.append(legend);
      if (control.reason) { const reason = document.createElement('p'); reason.textContent = control.reason; group.append(reason) }
      if (control.kind === 'float' || control.kind === 'image') {
        const help = document.createElement('p');
        help.textContent = control.kind === 'float'
          ? 'LaTeX chooses the final position. Use h for here, t for top, b for bottom or p for a page of floats. Combine them, for example htbp.'
          : 'Adding a caption to a standalone image creates a floating figure. Move changes source order. LaTeX chooses the final page position.';
        group.append(help);
      }
      if (control.kind === 'table-grid') {
        renderTableControls(document, group, control, (key, value) =>
          applyLayoutControl(context, { control: control.id, key, value, selection: null }));
      } else if (control.kind === 'table') {
        const hint = document.createElement('p');
        hint.textContent = controls.some(other => other.kind === 'table-grid' && other.line === control.line)
          ? 'Choose Edit table for this line to change cells, rows, columns or captions.'
          : 'Cell editing supports simple tabular grids up to 8 × 8. Use source editing for larger tables, merged cells, math or custom commands.';
        group.append(hint);
      }
      for (const [index, parameter] of (control.kind === 'table-grid' ? [] : control.parameters).entries()) {
        if (['figure_earlier', 'figure_later'].includes(parameter.key)) {
          const move = document.createElement('button');
          move.type = 'button';
          move.textContent = parameter.label;
          move.disabled = !!(control.reason || parameter.reason);
          move.onclick = () => applyLayoutControl(context, { control: control.id, key: parameter.key, value: '', selection: null });
          group.append(move);
          continue;
        }
        const row = document.createElement('div');
        row.className = 'parameter-row';
        const input = document.createElement(parameter.key === 'keepaspectratio' ? 'select' : 'input');
        input.id = `layout-parameter-${index}`;
        const label = document.createElement('label');
        label.htmlFor = input.id;
        label.textContent = parameter.label;
        if (parameter.key === 'keepaspectratio') {
          for (const value of ['true', 'false']) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = value === 'true' ? 'Keep proportions' : 'Allow both dimensions';
            input.append(option);
          }
        }
        const parameterName = `${control.label} ${parameter.label}`;
        input.value = parameter.value;
        input.setAttribute('aria-label', parameterName);
        const apply = document.createElement('button');
        apply.type = 'button';
        apply.textContent = 'Apply';
        apply.setAttribute('aria-label', `Apply ${parameterName}`);
        input.disabled = apply.disabled = !!(control.reason || parameter.reason);
        input.title = parameter.reason || (parameter.key === 'break_length' ? 'Enter a number in the existing unit.' :
          parameter.key === 'factor' ? 'Line spacing multiplier between 0.5 and 3.' : 'Examples: 35mm, 2cm, 0.5\\linewidth');
        if (parameter.key === 'figure_caption') {
          input.title = 'Enter a single line of plain text. Existing labels stay with the figure.';
          input.placeholder = 'Enter caption';
        } else if (parameter.key === 'placement') input.title = 'LaTeX placement preferences, for example htbp';
        apply.onclick = () => applyLayoutControl(context, { control: control.id, key: parameter.key, value: input.value, selection: null });
        row.append(label, input, apply);
        group.append(row);
      }
      if (control.removable_image) {
        const remove = document.createElement('button');
        remove.type = 'button'; remove.textContent = 'Remove image reference';
        remove.title = 'Remove this use from the document and keep the image file.';
        remove.onclick = () => applyLayoutControl(context, { control: control.id, key: 'remove_image_reference', value: '', selection: null });
        group.append(remove);
      }
      const show = document.createElement('button'); show.type = 'button'; show.textContent = 'Show source';
      show.onclick = () => {
        if (layoutContext !== context || !$('controls-dialog').open) return;
        if (!active() || context.identity !== sessionIdentity(state))
          return layoutFeedback('The source changed. Reopen Layout controls.');
        $('controls-dialog').close();
        editor.setPosition({ lineNumber: control.line, column: 1 });
        editor.revealLineInCenter(control.line); editor.focus();
      };
      group.append(show);
      $('controls-list').append(group);
    };
    choice.onchange = () => {
      if (active() && layoutContext === context) renderControl(controls.find(control => String(control.id) === choice.value));
    };
    choice.value = String(initial?.id ?? ''); renderControl(initial);
    if (!controls.length) $('controls-message').textContent = 'No supported image, table, font or spacing parameters were found in this file.';
    $('controls-style-apply').disabled = !context.selection; $('controls-dialog').showModal();
  }catch(error){if(current())toast(message(error))}
  finally{cancel();caretListener.dispose()}
}
async function applyLayoutControl(context, edit) {
  const dialog=$('controls-dialog');
  if (!dialog.open || !context || context !== layoutContext) return;
  const current=()=>context&&context===layoutContext&&context.client===state.client&&context.file===state.file&&
    context.identity===sessionIdentity(state)&&context.generation===homeLauncher.generation;
  if(!current())
    return layoutFeedback('The source changed. Reopen Layout controls.');
  if (context.applying) return;
  if (!fresh()) return layoutFeedback('Compile the current source before applying a layout change.');
  const baselineBuildId = state.result.build_id;
  const request = { sources: context.sources, main: context.main, file: context.file, expected_source: context.source, ...edit };
  context.applying = true;
  layoutFeedback('Checking the layout change… Close this window to cancel.');
  try {
    const plan = await invoke('plan_adapter', { request });
    if (context !== layoutContext || !dialog.open) return;
    if(!current())throw new StaleCandidate();
    if (sameSources(plan.sources, context.sources)) { layoutFeedback('No change.'); return }
    const { control, selection, key, value } = edit;
    let intent;
    if (key === 'style') intent = { kind: 'style', selection, value };
    else if (key === 'remove_image_reference') intent = { kind: 'remove_image_reference', control };
    else intent = { kind: 'parameter', control, key, value };
    const operation = { kind: 'edit_adapter', file: context.file, expected_source: context.source, intent };
    const accepted = await commitSources(plan.sources, {
      file: context.file,
      operation,
      ownsTarget: () => layoutContext === context && dialog.open,
      expectedIdentity: context.identity,
      baselineBuildId
    });
    if (context !== layoutContext) return;
    if (accepted) {
      dialog.close();
    } else layoutFeedback(state.cancelRequested ? 'Layout change canceled.' : 'The layout change could not be verified. Check Compiler output or revise the value.');
  } catch (error) { if (context === layoutContext) layoutFeedback(message(error)) }
  finally { context.applying = false }
}
function scheduleCompile() {
  clearTimeout(state.compileTimer); const client = state.client, epoch = state.buildEpoch;
  if ($('auto').checked) state.compileTimer = setTimeout(() => {
    if ($('auto').checked && state.client === client && state.buildEpoch === epoch) compile('auto');
  }, 800);
}
// A refused PDF edit leaves the last compiled source and its PDF in place.
function failureBanner(error, session) {
  return message(error) + (session.compiled === session.revision ? ' The source was not changed.' :
    ' Visual editing is paused until the current source compiles. Read text is still available.');
}
function showFailure(error) {
  if (error instanceof CommittedPresentationFailure || error instanceof CommitStatusUnknown) {
    $('banner').textContent = error.message; $('banner').classList.remove('hidden'); return;
  }
  if (state.cancelRequested) { toast('Compilation cancelled.'); return }
  if (error.name === 'CompilationCancelled') { toast(error.message); return }
  if (error instanceof StaleCandidate) { toast(error.message); if (state.pending !== 'manual') state.pending = false; scheduleCompile(); return }
  renderDiagnostics(error.diagnostics || []);
  setupHelp.update(error);
  if (error.log) $('log').textContent = error.log;
  $('banner').textContent = failureBanner(error, state);
  $('banner').classList.remove('hidden');
}
function renderDiagnostics(diagnostics) {
  const client = state.client;
  const list = $('diagnostics');
  const focused = document.activeElement;
  const children = [...list.children];
  const focusKey = renderedDiagnosticClient === client && children.includes(focused)
    ? focused.dataset.diagnosticKey
    : undefined;
  renderedDiagnosticClient = client;

  const rows = diagnostics.map(({ severity, file, line, message }) => {
    const row = document.createElement(file ? 'button' : 'p');
    row.className = `diagnostic ${severity}`;
    row.textContent = file ? `${file}${line ? `:${line}` : ''} — ${message}` : message;
    if (file) {
      row.type = 'button';
      row.dataset.diagnosticKey = JSON.stringify([severity, file, line, message]);
      row.onclick = () => navigateProjectSource(client, file, line || 1);
    }
    return row;
  });

  if (focusKey !== undefined) {
    const matchesFocus = row => row.dataset.diagnosticKey === focusKey;
    const index = rows.findIndex(matchesFocus);
    if (index !== -1 && index === rows.findLastIndex(matchesFocus) &&
        children.findIndex(matchesFocus) === children.findLastIndex(matchesFocus)) {
      // Keep the focused node connected so an in-flight source jump keeps its origin.
      for (const child of children) {
        if (child !== focused) {
          child.remove();
        }
      }
      focused.before(...rows.slice(0, index));
      focused.after(...rows.slice(index + 1));
      focused.scrollIntoView({ block: 'nearest' });
      return;
    }
    $('log').focus({ preventScroll: true });
  }

  list.replaceChildren(...rows);
}
async function navigateProjectSource(client, file, line = null) {
  const owns = projectSessions.ownsActivation(), generation = homeLauncher.generation;
  const active = () => client && owns() && client === state.client && !state.opening &&
    !state.saving && !state.mutating && !homeLauncher.onHome && generation === homeLauncher.generation;
  if (!active()) return;
  const request = {}, origin = document.activeElement;
  const focus = new AbortController(), {signal} = focus;
  if (line !== null) origin?.addEventListener('blur', () => focus.abort(), {once:true, signal});
  sourceNavigation = request;
  const current = () => sourceNavigation === request && active();
  try {
    await client.flush();
    if (!current() || !Object.hasOwn(state.sources, file)) return;
    state.lastHistory = 0; activateSourceFile(file);
    if(line!==null){
      editor.setPosition({lineNumber:Math.min(line,model.getLineCount()),column:1});
      if(!signal.aborted&&document.activeElement===origin&&!document.querySelector('dialog[open]'))editor.focus();
    }
    sendSelection();
  }catch(error){if(current())syncFailed(error)}
  finally{focus.abort();if(sourceNavigation===request)sourceNavigation=null}
}
async function cancelCompile() {
  preliminary?.clear();
  const running=state.busy,client=state.client;
  const preview = projectSessions.active?.previewJob;
  if (preview) preview.cancelled = true;
  const compositionIdentity = sessionIdentity(state);
  state.cancelRequested = true; state.buildEpoch++; state.pending = false; clearTimeout(state.compileTimer);
  // Cancel invalidates the Compile request. A composition already bound to
  // the current passage can still settle against the same source and PDF.
  for (const context of inlineSessions) {
    clearTimeout(context.timer);
    context.timer = null;
    context.compileAfterComposition = null;
    const selection = context.compositionSelection;
    if (selection?.identity === compositionIdentity && selection.entry === context.entry)
      selection.identity = sessionIdentity(state);
  }
  updateControls();
  if (running || preview) {
    const ownsFeedback=previewFeedbackOwner(client);
    try{await client?.cancel()}catch(error){if(ownsFeedback()&&state.cancelRequested)toast(message(error))}
  }
}
function renderFiles() {
  if (!state.project) {
    renderedFileClient = null;
    $('file-list').replaceChildren();
    $('main-file').replaceChildren();
    return;
  }
  const list=$('file-list'),client=state.client,sameProject=client===renderedFileClient;
  const focused=list.contains(document.activeElement)?document.activeElement:null;
  const existing=sameProject?new Map([...list.children].map(button=>[button.dataset.sourceFile,button])):new Map();
  const buttons=Object.keys(state.sources).sort().map(name=>{
    let button=existing.get(name);
    if(!button){
      button=document.createElement('button');button.type='button';button.textContent=name;button.title=name;
      button.dataset.sourceFile=name;button.onclick=()=>navigateProjectSource(client,name);
    }
    button.classList.toggle('active', name === state.file);
    if(name===state.file)button.setAttribute('aria-current','true');else button.removeAttribute('aria-current');
    return button;
  });
  renderedFileClient=client;
  if(buttons.length!==list.children.length||buttons.some((button,index)=>button!==list.children[index])){
    list.replaceChildren(...buttons);
    if(sameProject&&focused&&document.activeElement===document.body)
      (focused.isConnected?focused:$('toggle-files')).focus();
  }
  $('main-file').replaceChildren();
  for (const name of Object.keys(state.sources).filter(n => n.endsWith('.tex'))) {
    const option = document.createElement('option'); option.value = name; option.textContent = name; $('main-file').append(option);
  }
  $('main-file').value=state.project?.main??'';$('engine').value=state.engine;
}
function captureProjectTransitionFocus({last=false}={}){
  const focused=document.activeElement;
  return focused?.closest(last?'#workspace-editor,#workspace-toolbar,#log-panel':
    '#preview-scroll,#object-selection,#file-list,#log-panel,#home-page,#editor-tab')?focused:null;
}
function settleProjectTransitionFocus(origin){
  if(!origin)return;
  const current=document.activeElement;
  // Canvas cleanup can already have moved an outgoing frame or inspector to the scroller.
  if(current===origin||current===document.body||current===surfaceElements.scroller&&
      (surfaceElements.scroller.contains(origin)||$('object-selection').contains(origin)||!origin.isConnected))
    projectTabs.focusDestination().focus();
}
function parkInlineDrafts() {
  clearPdfTextRange();
  const fragment = document.createDocumentFragment();
  const current = inlineEditContext;
  for (const context of inlineSessions) {
    // A clean input is a focus host, not an owned draft to park.
    if(!inlineDirty(context)){
      closeInlineEdit(context); continue;
    }
    clearTimeout(context.timer); context.timer = null;
    const input = context.surface.element;
    if(document.activeElement===input)surfaceElements.scroller.focus({preventScroll:true});
    input.contentEditable = 'false';
    if (input.id === 'inline-text') {
      // Leave the shared input template available for the next project.
      const template = input.cloneNode(false);
      template.hidden = true;
      template.classList.remove('pdf-typing-draft');
      template.removeAttribute('style');
      input.removeAttribute('id');
      input.before(template);
    }
    fragment.append(input);
  }
  const parked = {
    contexts: inlineSessions, current: inlineSessions.has(current) ? current : null,
    dirty: inlineSessions.size > 0, fragment, view: state.view,
    client: state.client, epoch: state.buildEpoch
  };
  inlineSessions = new Set(); inlineEditContext = null;
  return parked;
}

function restoreInlineDrafts(parked) {
  if (!parked?.contexts.size) return;
  inlineSessions = parked.contexts;
  surfaceElements.scroller.append(parked.fragment);
  inlineEditContext=parked.current||[...inlineSessions].at(-1)||null;
  for (const context of inlineSessions) {
    if (context.surface.unmapped) {
      continue;
    }
    // Parking changes the epoch to invalidate asynchronous work. A queued
    // cut or deletion is a draft, tied to the original source and PDF.
    const pending = context.pendingAdjacentDelete;
    if (pending && parked.client === state.client && parked.view === state.view &&
        pending.view === state.view && pending.buildId === state.result?.build_id &&
        pending.identity === sessionIdentity({ ...state, buildEpoch: parked.epoch })) {
      pending.identity = sessionIdentity(state);
    }
    const pageNumber = context.surface.page?.number ?? context.entry.page;
    const page = parked.view === state.view && state.view?.pages.find(page => page.number === pageNumber);
    if (page) context.surface.position(page, context.entry, state.view.scale, surfaceElements.scroller);
    if(page&&!closingTabs&&inlineDirty(context)&&!context.error)queueInlineEdit(context);
  }
  // Returning to the project does not authorize that draft to capture input.
  // Its browser focus is established only by an explicit caret action.
  editorReadOnly();
}

function endWorkspaceInput() {
  pdfModeRequest?.abort();
  pdfKeyboardEntry?.abort();
  keyboardPdfReturn = null;
  sourceNavigation = null;
  pdfSourceJump?.abort();
  pdfHistorySelection?.controller.abort();
  pdfHistorySelection = null;
  layoutRequest++;
  layoutContext = null;
  if ($('controls-dialog').open) $('controls-dialog').close();
  if (state.dialog) closeTextEditor(false);
  clearPdfTextRange();
  canvas.clear();
  sourceHighlight.clear();
}

function parkCurrentProject() {
  if (!state.project) return;
  endWorkspaceInput();
  const inline = parkInlineDrafts();
  const searchState = pdfSearch.suspend();
  canvas.bind(null);
  const display = {
    editor: editor.saveViewState(), inline,
    pdf: state.view ? parkPDFView(state.view, surfaceElements) : null,
    banner: $('banner').textContent, bannerHidden: $('banner').classList.contains('hidden'),
    log: $('log').textContent, logHidden: $('log-panel').classList.contains('hidden'),
    search: $('pdf-query').value, searchState, error: null,
    saveCopy: !$('save-copy').classList.contains('hidden'),
  };
  preliminary?.clear(); pdfNavigation.cancelZoom();
  clearTimeout(state.compileTimer);
  state.buildEpoch++;
  projectSessions.park(state, display);
}
function resetEmptyPreview() {
  const { pages, empty, count } = surfaceElements;
  pages.replaceChildren();
  empty.classList.remove('hidden');
  count.textContent = 'Not compiled';
}
function restoreProjectTab(id) {
  const display = projectSessions.activate(id, state);
  homeLauncher.showEditor();
  $('project-name').textContent = state.project.name;
  $('banner').textContent = display.banner;
  $('banner').classList.toggle('hidden', display.bannerHidden);
  $('log').textContent = display.log;
  setCompilerOutput(!display.logHidden);
  $('pdf-query').value = display.search;
  setupHelp.update(display.error); renderDiagnostics(display.error?.diagnostics || state.result?.diagnostics || []);
  renderSaveRecoveries();
  $('save-copy').classList.toggle('hidden', !display.saveCopy);
  syncEditor(); editor.restoreViewState(display.editor); setMode(state.mode);
  if (state.view) {
    state.view.mode = state.mode;
    returnPDFView(state.view, surfaceElements, display.pdf);
    canvas.bind(state.view);
    restoreInlineDrafts(display.inline);
    if (display.search.trim() && !inlineEditContext) void pdfSearch.restore(display.searchState);
    $('fit').textContent = state.zoom ? Math.round(state.view.scale * 100) + '%' : 'Fit';
  } else {
    resetEmptyPreview(); $('fit').textContent = 'Fit';
  }
  status(); updateControls();
}
function canSwitchTabs() {
  const job=projectSessions.active?.previewJob;
  return canParkProject(state,{preview:!!job&&!job.recovering})&&!inlineTransaction&&
    ![...inlineSessions].some(context=>context.composing);
}
function resumeProjectCompile() {
  if (closingTabs || state.busy) return;
  queueRecoveredInlineDrafts();
  if (state.pending) finishJob();
  else if (state.compiled !== state.revision) scheduleCompile();
}

async function switchProjectTab(id, { duringClose = false, schedule = true } = {}) {
  if (closingTabs && !duringClose) return false;
  if (projectSessions.active?.project.id === id) {
    if (homeLauncher.onHome || duringClose) {
      const focus = homeLauncher.onHome ? captureProjectTransitionFocus() : null;
      homeLauncher.showEditor();
      settleProjectTransitionFocus(focus);
    }
    return true;
  }
  if (!canSwitchTabs()) return toast('Wait for the current project operation to finish.');
  state.opening = true; editorReadOnly(); updateControls();
  try {
    await state.client?.flush();
    if (!projectSessions.items.has(id)) return false;
    const focus=captureProjectTransitionFocus();
    parkCurrentProject();restoreProjectTab(id);settleProjectTransitionFocus(focus);
  } catch (error) { toast(message(error)); return false }
  finally { state.opening = false; editorReadOnly(); updateControls() }
  sendSelection(); if (schedule) resumeProjectCompile();
  return true;
}

class MovedOpenProjectSource extends Error { }

async function openProject(path = null, supplied = null, { compileOnOpen = false, replaceRecovered = null } = {}) {
  if (closingTabs) return;
  if (inlineTransaction || [...inlineSessions].some(context => context.composing))
    return toast('Finish the current PDF edit before opening another project.');
  if (state.opening || (!supplied && (state.busy || state.saving || state.mutating || state.composing))) return toast('Wait for the current operation before opening another project.');
  state.opening = true; editorReadOnly(); updateControls();
  let client = null, project = null, reused = false;
  try {
    if (state.client && !state.client.error) await state.client.flush();
    preliminary?.clear();
    project = supplied || await invoke('open_project', { path });
    const duplicate = projectSessions.forWorkspace(project.workspace_key);
    const replaced = replaceRecovered === state.client ? projectSessions.active : null;
    if (duplicate && duplicate !== replaced) {
      await invoke('close_document', { projectId: project.id });
      if (project.restored) throw Error('Close the open tab for this folder before restoring its draft.');
      const workspace = projectSessions.stateFor(duplicate, state);
      if (!Object.hasOwn(workspace?.sources ?? {}, project.main)) {
        throw new MovedOpenProjectSource('Close the open tab for this folder before opening the moved source file.');
      }
      const focus=duplicate!==projectSessions.active||homeLauncher.onHome?captureProjectTransitionFocus():null;
      if (duplicate === projectSessions.active) homeLauncher.showEditor();
      else { parkCurrentProject(); restoreProjectTab(duplicate.project.id) }
      if (!inlineEditContext && Object.hasOwn(state.sources, project.main)) activateSourceFile(project.main);
      settleProjectTransitionFocus(focus);
      reused = true;
      return true;
    }
    const snapshot = await invoke('document_snapshot', { projectId: project.id });
    client = new DocumentClient(invoke, project.id, snapshot, {
      changed: next => { if (projectSessions.active?.client === client) acceptDocument(next) },
      failed: error => { if (projectSessions.active?.client === client) syncFailed(error) }
    });
    const focus=captureProjectTransitionFocus();
    if (replaced) for (const context of inlineSessions) closeInlineEdit(context);
    parkCurrentProject();
    const retired = replaced ? projectSessions.forget(replaced.project.id) : null;
    pdfNavigation.cancelZoom(); state.previewZooming = false; surfaceElements.pages.classList.remove('zooming');
    projectSessions.remember(project, client);
    Object.assign(state, {
      project, sources: { ...project.sources }, saved: { ...project.sources }, file: project.main,
      revision: snapshot.revision, compiled: -1, result: null, pdf: null, view: null, lastHistory: 0, canUndo: false, canRedo: false,
      busy: false, pending: false, cancelRequested: false, compileFeedback: null, zoom: 0, mode: 'inline',
      recovery: snapshot.recovery, restoredDirty: !!project.restored
    });
    state.savedProfile = { main: snapshot.main, engine: snapshot.engine }; state.compileApproved = !path && !supplied;
    state.client = client; acceptDocument(snapshot); homeLauncher.showEditor();
    setMode(state.mode);
    $('fit').textContent = 'Fit';
    $('pdf-query').value = '';
    surfaceElements.scroller.scrollTop = 0; surfaceElements.scroller.scrollLeft = 0;
    setupHelp.update(null);
    $('project-name').textContent = project.name; resetEmptyPreview();
    $('banner').classList.add('hidden'); setCompilerOutput(false); $('log').textContent = '';
    renderDiagnostics([]);
    syncEditor(); status(); updateControls();
    $('save-copy').classList.add('hidden');
    settleProjectTransitionFocus(focus);
    if (retired) await disposeRetiredProject(retired);
    renderSaveRecoveries();
    await typingRecovery?.refresh();
    if (project.restored) $('save-copy').classList.remove('hidden');
    if (project.source_only) {
      $('banner').textContent = 'The original project folder is missing. Recovered source is editable. Save a copy writes source files; images and other missing assets must be restored separately.';
      $('banner').classList.remove('hidden'); return;
    }
    if (!supplied && (project.recoveries?.length || project.recovery_error)) {
      $('save-copy').classList.remove('hidden');await showSaveRecovery({fromOpen:true});return;
    }
    if (!state.compileApproved) {
      // Projects' explicit existing-path open compiles after its lock releases.
      if (!compileOnOpen) { $('banner').textContent = 'Project source opened. Review it before choosing Compile. LaTeX runs locally and can access files using your account.'; $('banner').classList.remove('hidden') }
      return;
    }
  } catch (error) {
    if (!supplied && project && state.project?.id !== project.id) {
      await invoke('close_document', { projectId: project.id }).catch(() => { });
    }
    if (supplied && error instanceof MovedOpenProjectSource) throw error;
    toast(message(error));
    if (!state.project) {
      status('Could not open project');
      $('banner').textContent = 'Could not open a project: ' + message(error) + '. Choose Open project to try again.';
      $('banner').classList.remove('hidden');
    }
    return;
  } finally {
    state.opening = false; editorReadOnly(); updateControls();
    if (reused) { sendSelection(); resumeProjectCompile() }
    else if (client && state.client === client) sendSelection();
  }
  await compile('auto');
}
async function saveActiveProject(owns) {
  const generation = homeLauncher.generation;
  const visible = () => owns() && generation === homeLauncher.generation;
  if (waitingSave?.visible()) return;

  // Keep the intent on the tab activation. The original input element
  // can disappear while a split or join is being published.
  const request = {
    visible,
    label: hasInlineDrafts() ? 'Save queued for PDF edits' : 'Preparing to save…'
  };
  waitingSave = request;
  let acknowledged = false;
  const progress = phase => {
    if (waitingSave !== request || !visible()) return;
    if (phase === 'saved') {
      acknowledged = true;
      request.label = '';
    } else if (phase === 'writing') {
      request.label = 'Saving project…';
      status();
    } else if (phase === 'failed') {
      request.label = 'Save not confirmed';
      status();
    }
  };
  try {
    status();
    return await saveProject(progress, () => waitingSave === request && visible() && commands.can('save'));
  } finally {
    if (waitingSave === request) {
      if (visible() && !acknowledged) progress('failed');
      waitingSave = null;
      if (owns() && (acknowledged || !visible())) status();
    }
  }
}

function saveWorkspace() {
  const { client, project } = state;
  const owns = projectSessions.ownsActivation();
  const generation = homeLauncher.generation;
  return {
    client,
    project,
    current: () => owns() && state.client === client && state.project === project && homeLauncher.generation === generation,
  };
}

function saveProject(progress = null, admitted = () => true) {
  const trace = diagnostics.begin('save-project');
  const saving = saveProjectSources(progress, admitted, trace);
  if (!trace) return saving;
  return saving.catch(error => {
    trace.finish(performanceOutcome(error));
    throw error;
  }).finally(() => trace.finish('refused'));
}

async function saveProjectSources(progress, admitted, trace) {
  const { client, project, current } = saveWorkspace();
  const epoch = state.buildEpoch;
  const ownsRequest = () => client && project && current() && state.buildEpoch === epoch &&
    !state.saving && !state.opening && !state.composing && admitted();
  // A split or join can retire the active host before releasing the mutation
  // lock. Wait for its transaction and look up the remaining passages again.
  while (true) {
    if (!ownsRequest()) return;
    if (inlineTransaction) {
      if (!await inlineTransaction) return;
      continue;
    }
    if (state.mutating) return;
    if (!inlineEditContext && !inlineSessions.size) break;
    if (!await finishInlineEdit({ verify: true, keepFocus: true, current: ownsRequest })) return;
    // A focused passage may have received input while a sibling verified.
    if (!hasInlineDrafts()) break;
  }
  if (!ownsRequest() || state.mutating) return;
  if (state.busy) return toast('Wait for the current compilation before saving.');
  // Keep composition and input live. Drafts typed during the native write
  // remain unsaved and resume automatic verification after the lock clears.
  const focused = inlineEditContext;
  if (focused) focused.saving = true;
  state.saving = true;
  editorReadOnly();
  updateControls();
  try {
    await client.flush();
    trace?.mark('sync-flushed');
    if (!current() || state.buildEpoch !== epoch) return;
    if (hasInlineDrafts()) {
      toast('The PDF text changed before saving. Choose Save again.');
      return;
    }
    progress?.('writing');
    const saved = await client.save();
    trace?.mark('native-saved');
    trace?.finish('saved');
    if (state.client !== client || state.project !== project) return;
    state.saved = { ...saved.sources };
    state.savedProfile = { main: saved.main, engine: saved.engine };
    state.restoredDirty = false;
    project.draft_warning = null;
    progress?.('saved');
    status();
    if (current()) {
      toast(hasInlineDrafts() ? 'Project source saved. Newer PDF edits are still unsaved.' : 'Project source saved.');
    }
    return true;
  } catch (error) {
    trace?.finish(performanceOutcome(error));
    progress?.('failed');
    if (current()) {
      toast(message(error));
      $('save-copy').classList.remove('hidden');
      await refreshSaveRecoveries({ client, project, owns: current }).catch(() => {});
    }
  } finally {
    state.saving = false;
    editorReadOnly();
    updateControls();
    if (focused) {
      focused.saving = false;
      if (inlineSessions.has(focused) && !focused.composing && inlineDirty(focused)) {
        queueInlineEdit(focused);
      }
    }
  }
}
async function saveProjectCopy() {
  const { client, project, current } = saveWorkspace();
  if (!client || !project || state.saving || state.opening || state.mutating || state.composing) return;
  if (state.busy) return toast('Wait for the current compilation before saving a copy.');
  state.saving = true; editorReadOnly(); updateControls();
  try {
    await client.flush();
    if (!current()) return;
    const revision = client.snapshot.revision;
    const parent = await open({ directory: true, multiple: false, title: 'Choose a folder outside this project for its copy' });
    if (!parent || !current()) return;
    if (client.snapshot.revision !== revision) return toast('The source changed. Choose Save a copy again.');
    const path = await invoke('copy_document', { projectId: project.id, revision, parent });
    if (current()) {
      toast((project.source_only ? 'Recovered source files saved to ' : 'Project copy saved to ') + path + '. The original project remains open.');
    }
  } catch (error) {
    if (current()) toast(message(error));
  } finally {
    state.saving = false; editorReadOnly(); updateControls();
  }
}
function renderSaveRecoveries() {
  const saves = state.project?.recoveries || [];
  $('recover-save').classList.toggle('hidden', !saves.length && !state.project?.recovery_error);
  $('recovery-choice').replaceChildren();
  saves.forEach((draft, index) => {
    const option = document.createElement('option'); option.value = draft.id;
    option.textContent = 'Save draft ' + (index + 1) + ' · ' + draft.files.length + ' file' + (draft.files.length === 1 ? '' : 's'); $('recovery-choice').append(option)
  });
  renderRecoveryFiles();
}
function saveRecoveryDraftGuidance() {
  if (hasInlineDrafts()) {
    return 'To keep pending PDF edits, return to the editor, choose Compile, and save a project copy.';
  }
  return dirty() ? 'Save a project copy first to keep your unsaved source edits.' : '';
}
function renderRecoveryFiles() {
  const draft = state.project?.recoveries?.find(item => item.id === $('recovery-choice').value);
  $('recovery-files').textContent = draft?.files.join('\n') || '';
  const guidance = saveRecoveryDraftGuidance();
  $('recovery-warning').textContent = guidance ?
    `Recovery reopens files from disk and discards unsaved edits. ${guidance}` :
    'Choose whether to finish the previous Save or restore its earlier files. Your project will reopen afterward.';
}
async function refreshSaveRecoveries({client=state.client,project=state.project,
  owns=()=>state.client===client&&state.project===project}={}){
  if(!project||!owns())return [];
  try {
    const saves = await invoke('project_recoveries', { projectId: project.id });
    if(!owns())return [];
    project.recoveries = saves; project.recovery_error = null; renderSaveRecoveries(); return saves;
  } catch (error) {
    if(owns()){project.recovery_error=message(error);renderSaveRecoveries();$('save-copy').classList.remove('hidden')}
    throw error;
  }
}
let recoveryDialogContext=null,recoveryOpenRequest=null;
function ownsSaveRecovery(context){
  return !!context&&state.client===context.client&&state.project===context.project&&
    homeLauncher.generation===context.generation&&!homeLauncher.onHome;
}
function ownsSaveRecoveryDialog(context){
  return !!context&&context===recoveryDialogContext&&$('recovery-dialog').open&&ownsSaveRecovery(context);
}
function closeSaveRecovery({ reopened = false } = {}) {
  const dialog = $('recovery-dialog');
  if (!dialog.open) {
    return;
  }
  const restoreFocus = dialog.contains(document.activeElement) &&
    (reopened || ownsSaveRecovery(recoveryDialogContext));

  dialog.close();
  if (restoreFocus && document.activeElement === document.body &&
      !document.querySelector('dialog[open]')) {
    projectTabs.focusActive();
  }
}
async function showSaveRecovery({fromOpen=false}={}){
  recoveryOpenRequest?.abort();
  if(!state.client||!state.project||state.saving||state.opening!==fromOpen||homeLauncher.onHome||
      document.querySelector('dialog[open]'))return;
  const context={client:state.client,project:state.project,generation:homeLauncher.generation};
  const origin=document.activeElement,attempt=new AbortController(),{signal}=attempt,cancel=()=>attempt.abort();
  recoveryOpenRequest=attempt;
  origin?.addEventListener('blur',cancel,{once:true,signal});
  document.addEventListener('focusin',event=>{if(event.target!==origin)cancel()},{signal});
  document.addEventListener('pointerdown',cancel,{capture:true,signal});
  document.addEventListener('keydown',cancel,{capture:true,signal});
  window.addEventListener('blur',cancel,{signal});
  const owns=()=>!signal.aborted&&ownsSaveRecovery(context)&&document.activeElement===origin&&
    state.opening===fromOpen&&!state.saving&&!document.querySelector('dialog[open]');
  try {
    await context.client.flush();
    if(!owns())return;
    const saves=await refreshSaveRecoveries({...context,owns});
    if(!owns())return;
    if (!saves.length) return toast('No interrupted Save needs recovery.');
    renderRecoveryFiles();recoveryDialogContext=context;$('recovery-dialog').showModal();
  }catch(error){if(owns())toast('Save recovery could not be read. Your editor text is retained. '+message(error))}
  finally{cancel();if(recoveryOpenRequest===attempt)recoveryOpenRequest=null}
}
function selectedSaveRecovery() {
  const context=recoveryDialogContext;
  if(!ownsSaveRecoveryDialog(context)||state.saving||state.opening||state.mutating||state.composing||state.busy)return null;
  const draft=context.project.recoveries?.find(item=>item.id===$('recovery-choice').value);
  return draft?{context,draft,revision:state.revision}:null;
}
function stillSelectedSaveRecovery({context,draft,revision}){
  if(!ownsSaveRecoveryDialog(context))return false;
  if(state.revision===revision&&$('recovery-choice').value===draft.id&&context.project.recoveries?.includes(draft))return true;
  toast('The project or selected recovery draft changed. Reopen Save Recovery.');
  return false;
}
async function applySaveRecovery(finish) {
  const request=selectedSaveRecovery();if(!request)return;
  const {context,draft,revision}=request,{client,project}=context;
  let reopened = null; state.saving = true; editorReadOnly(); updateControls();
  try {
    const guidance = saveRecoveryDraftGuidance();
    if (guidance && !await confirm(
      `Recovery will reopen files from disk and discard your unsaved edits. ${guidance} Continue?`,
      { title: 'Reopen recovered files', kind: 'warning' }
    )) {
      return;
    }
    if(!stillSelectedSaveRecovery(request))return;
    await client.flush();
    if(!stillSelectedSaveRecovery(request))return;
    reopened=await invoke('recover_document',{projectId:project.id,revision,transactionId:draft.id,finish});
    if(!ownsSaveRecoveryDialog(context)){
      if(ownsSaveRecovery(context))toast('Files were recovered. Reopen the project to review them.');
      return;
    }
    await openProject(null, reopened, { replaceRecovered: client });
    if (state.project?.id !== reopened.id) throw Error('The recovered files could not be displayed. Reopen the project to review them.');
    closeSaveRecovery({ reopened: true });
    const outcome = finish ? 'The interrupted Save was completed.' : 'Earlier files restored. The recovery draft is retained until you discard it.';
    toast(outcome + ' Review the source and choose Compile to rebuild the PDF.');
  }catch(error){if(ownsSaveRecoveryDialog(context)||reopened&&state.project?.id===reopened.id)toast(message(error))}
  finally {
    if (reopened && state.project?.id !== reopened.id) await invoke('close_document', { projectId: reopened.id }).catch(() => { });
    state.saving = false; editorReadOnly(); updateControls();
  }
}
async function discardSaveRecovery() {
  const request=selectedSaveRecovery();if(!request)return;
  const {context,draft,revision}=request,{client,project}=context;
  state.saving = true; editorReadOnly(); updateControls();
  try {
    if (!await confirm('Keep the current project files and discard this recovery draft? Edits stored only in the draft will be removed.', { title: 'Discard save draft', kind: 'warning' })) return;
    if(!stillSelectedSaveRecovery(request))return;
    await client.flush();
    if(!stillSelectedSaveRecovery(request))return;
    project.recoveries=await invoke('discard_document_recovery',{projectId:project.id,revision,transactionId:draft.id});
    if(!ownsSaveRecoveryDialog(context))return;
    renderSaveRecoveries();
    if (!project.recoveries.length) {
      closeSaveRecovery();
    }
    toast('Save recovery draft discarded. Project files were kept.');
  }catch(error){if(ownsSaveRecoveryDialog(context))toast(message(error))}
  finally { state.saving = false; editorReadOnly(); updateControls() }
}
const selectionProofs = new WeakMap();
async function resolveSourceSelection({ buildId, page, points, hits, trace = null, owns = () => true }) {
  if (!fresh() || buildId !== state.result.build_id) throw new StaleCandidate();
  const identity = sessionIdentity(state), baseline = state.view, scale = baseline.scale, dpr = globalThis.devicePixelRatio || 1, client = state.client, seen = new Set();
  const assertCurrent = () => { if (!owns() || sessionIdentity(state) !== identity || state.view !== baseline || baseline.scale !== scale || (globalThis.devicePixelRatio || 1) !== dpr || state.previewZooming) throw new StaleCandidate() };
  const variants = [points, ...[0.5, 0.85].map(fraction => hits.map(h => ({ x: h.x + h.width * fraction, y: h.baseline - h.height * 0.35 })))];
  state.busy = true; state.cancelRequested = false; clearTimeout(state.compileTimer); updateControls();
  try {
    let lastError = null;
    const samples = variants.map(sample => ({ sample, candidate: 0 }));
    let attempts = 0;
    for (let sampleIndex = 0; sampleIndex < samples.length && attempts < 16; sampleIndex++) {
      const { sample, candidate: ordinal } = samples[sampleIndex];
      let token = null, prepared = null;
      try {
        assertCurrent();
        const resolved = await client.resolve(buildId, page, sample, ordinal);
        trace?.mark('mapping-resolved');
        assertCurrent();
        if (resolved.schema !== 1 || resolved.build_id !== buildId || resolved.revision !== state.revision) throw new StaleCandidate();
        const key = JSON.stringify([resolved.file, resolved.start, resolved.end]); if (seen.has(key)) continue; seen.add(key);
        attempts++;
        const cached = selectionProofs.get(baseline)?.get(key);
        if (cached && hits.every(h => h.runs.every(r => cached.runs.includes(r)))) {
          await client.verify(buildId); assertCurrent(); return { ...resolved, proof: cached };
        }
        const id = 'selection-' + crypto.randomUUID().slice(0, 8);
        const action = resolved.kind === 'paragraph' ? 'probe_paragraph' : 'wrap';
        const plan = await invoke('plan_text_object', {
          request: {
            sources: clone(state.sources), main: state.project.main, file: resolved.file,
            action, id, selection: [resolved.start, resolved.end], expected: resolved.content, dx: 0, dy: 0
          }
        });
        assertCurrent();
        await baseline.prepareSelectionProof(); assertCurrent();
        const candidate = await client.prepare(plan.sources, buildId); token = candidate.token;
        trace?.mark('native-prepared');
        const staged = await stageCandidate({
          revision: candidate.revision, identity, getIdentity: () => owns() ? sessionIdentity(state) : null,
          compile: () => client.compile(token), prepare: result => preparePDFView(pdfViewLibrary, result, { width: $('preview-scroll').clientWidth, zoom: baseline.scale, mode: state.mode }),
          requireVerified: true, verify: result => client.verify(result.build_id), trace
        });
        prepared = staged.prepared;
        const proof = validateSelectionProbe(baseline, prepared, id, hits, page);
        await client.verify(buildId); assertCurrent();
        let cache = selectionProofs.get(baseline); if (!cache) { cache = new Map(); selectionProofs.set(baseline, cache) }
        if (cache.size >= 64) cache.delete(cache.keys().next().value); cache.set(key, proof);
        return { ...resolved, proof };
      } catch (error) {
        if (error instanceof StaleCandidate || error.name === 'CompilationCancelled') throw error;
        assertCurrent(); lastError = error;
        // Only native hints are enumerated; every candidate still needs the
        // complete marker, glyph, geometry and exact-page appearance proof.
        if (ordinal < 15 && /mapped source does not produce all the clicked text/u.test(error.message)) samples.splice(sampleIndex + 1, 0, { sample, candidate: ordinal + 1 });
      } finally {
        if (prepared?.pdf) await prepared.pdf.destroy().catch(() => { });
        if (token) await client.discard(token).catch(() => { });
      }
    }
    throw lastError || new Error('This text could not be mapped safely. Use source editing.');
  } finally { finishJob() }
}
const inlinePublicationKinds = new Set(['inline-text', 'inline-soft-break', 'inline-list-split', 'inline-list-join', 'inline-paragraph-split', 'inline-continuation']);

function previewConfiguration() {
  return { main: state.project.main, width: $('preview-scroll').clientWidth, zoom: state.zoom, mode: state.mode };
}
async function prepareResult(result, workerStartup, sources = state.sources, policy = null, configuration = previewConfiguration(), savedSelection = null) {
  const { draftRecoveries = [] } = configuration;
  // Prepare the character map alongside PDF painting, before the page accepts input.
  const projection = invoke('inline_flows', { main: configuration.main, sources }).catch(error => ({ error: message(error) }));
  const view = await preparePDFView(pdfViewLibrary, result, { ...configuration, lazy: true, inlineGeometry: true, workerStartup });
  try {
    const flows = await projection;
    view.inlineIndex = buildInlineIndex(view, Array.isArray(flows) ? flows : [], sources, document.createElement('canvas').getContext?.('2d'));
    if (flows.error) view.inlineIndex.error = flows.error;
    if (result.verification_eligible !== false && Array.isArray(flows) && flows.length) {
      const pages = findBidiCandidates(view, flows);
      if (pages.size) {
        let pending = Promise.resolve(), disposed = false;
        const dispose = view.dispose;
        view.dispose = () => { disposed = true; dispose() };
        view.loadDirectionalPage = number => {
          const candidates = pages.get(number);
          if (!candidates) return Promise.resolve([]);
          pages.delete(number);
          const load = pending.then(async () => {
            if (disposed) return [];
            const { glyphs } = await invoke('inline_glyphs', { buildId: result.build_id, page: number });
            return disposed ? [] : bindBidiPage(view.inlineIndex, sources, document, candidates, glyphs,
              view.pages[number - 1]?.lines);
          }).catch(() => []);
          pending = load;
          return load;
        };
        const visibleEntries = [savedSelection?.caret?.entry, savedSelection?.range?.anchor.entry,
        savedSelection?.range?.head.entry, configuration.rebindEntry]
          .filter(entry => entry?.rows.some(row => row.clusters));
        const history = configuration.historySelection;
        const historyOffsets = history ? [history.anchor, history.head] : [];
        const priority = new Set([view.initialPaintPage ?? 1]);
        for (const [page, candidates] of pages) {
          if (candidates.some(({ file, flow }) =>
            policy?.file === file && (
              policy.start === flow.range[0] && policy.text === flow.text ||
              policy.secondStart === flow.range[0] && policy.second === flow.text
            ) || history?.file === file && historyOffsets.some(offset => flow.range[0] <= offset && offset <= flow.range[1]) ||
            draftRecoveries.some(draft => draft.file === file && draft.start === flow.range[0] && draft.text === flow.text) ||
            visibleEntries.some(entry => file === entry.file && flow.range[0] === entry.start &&
              flow.range[1] === entry.end && flow.text === entry.text))) priority.add(page);
        }
        for (const page of priority) await view.loadDirectionalPage(page);
      }
    }
    const recoveryEntries = new Set(), recoveryPages = new Set();
    for (const recovery of draftRecoveries) {
      const entry = findDraftRecoveryEntry(view, recovery);
      if (!entry || recoveryEntries.has(entry)) throw Error(draftRecoveryMatchFailure);
      recoveryEntries.add(entry);
      recoveryPages.add(entry.page);
    }
    if (view.lazy) for (const page of recoveryPages) await view.ensurePage(page);
    if (policy?.deleteEndPage && policy.text.trim()) {
      view.verifiedInlineDeletion = exactPdfParagraph(view.inlineIndex, policy.file, policy.start, policy.text);
      if (!view.verifiedInlineDeletion)
        throw Error('The joined paragraph could not be matched to its unchanged source position.');
    }
    if (policy?.emptyPlainParagraph && policy.caretAfter !== null) {
      const position = policy.caretAfter;
      view.caretAfterDeletion = literalPdfHistoryRange(view.inlineIndex,
        { file: policy.file, anchor: position, head: position })?.head;
    }
    if (policy?.kind === 'inline-paragraph-split') {
      view.verifiedParagraphSplit = exactPdfParagraphSplit(
        view.inlineIndex, policy.file, policy.start, policy.secondStart, policy.text, policy.second);
      if (!view.verifiedParagraphSplit) throw Error('Both new paragraphs must map to the compiled PDF.');
    }
    if (policy?.kind === 'inline-continuation') {
      if (policy.continuationKind === 'prose') {
        if (!exactPdfParagraph(view.inlineIndex, policy.file, policy.start, policy.text))
          throw Error('The preceding paragraph must map to the compiled PDF.');
      } else findInlineFlow(view, policy);
      if (policy.continuationKind === 'list-item') {
        const next = findInlineFlow(view, { ...policy, start: policy.secondStart, text: policy.second });
        if (next.entry.listItem) view.verifiedContinuation = { entry: next.entry, offset: 0 };
      } else view.verifiedContinuation = exactPdfParagraph(view.inlineIndex, policy.file, policy.secondStart, policy.second);
      if (!view.verifiedContinuation) throw Error('The new text must map to the compiled PDF.');
    }
    if (view.lazy && inlinePublicationKinds.has(policy?.kind)) {
      const target = policy.kind === 'inline-list-split' ? findSplitBullet(view, policy).entry :
        view.inlineIndex.bySource.get(policy.file)?.get(policy.start);
      await view.ensurePage(view.verifiedContinuation?.entry.page ?? view.verifiedParagraphSplit?.entry.page ?? view.caretAfterDeletion?.entry.page ?? view.verifiedInlineDeletion?.entry.page ?? target?.page ?? Math.min(policy.page, view.pageCount));
    }
  } catch (error) {
    try { view.dispose() } catch { }
    try { await view.pdf.destroy() } catch { }
    throw error;
  }
  return view;
}
function compiledFeedback(result, pages) {
  if (result.verification_eligible === false) return { label: 'Check compiler output', announcement: 'PDF compiled with unresolved diagnostics.' };
  return { label: '', announcement: `PDF compiled. ${pages} ${pages === 1 ? 'page' : 'pages'}.` };
}
function compileFailureFeedback(error, canceled, hasPreview) {
  if (canceled || error.name === 'CompilationCancelled') return { label: 'Compile canceled', announcement: 'Compilation canceled.' };
  if (error instanceof StaleCandidate) return null;
  return {
    label: 'Compile failed', announcement: hasPreview ?
      'Compilation failed. The previous PDF is still visible. Open Compiler output for details.' :
      'Compilation failed. Open Compiler output for details.'
  };
}
function previewFeedbackOwner(client){
  const generation=homeLauncher.generation,epoch=state.buildEpoch;
  return ()=>state.client===client&&state.buildEpoch===epoch&&!state.opening&&
    !homeLauncher.onHome&&homeLauncher.generation===generation;
}
function publishPrepared(prepared, result, { preserveAnchor = false, readingAnchor = null } = {}) {
  clearPdfTextRange();
  preliminary?.clear();
  const previous = state.pdf, previousView = state.view;
  const { scroller } = surfaceElements;
  const position = { anchor: null, top: scroller.scrollTop, left: scroller.scrollLeft };
  prepared.result = { ...result, pdf: [] }; prepared.mode = state.mode;
  let binding = false;
  try {
    // Page controls belong to the outgoing build. Do not infer a matching
    // line or frame from text, geometry or object IDs in a different view.
    if(surfaceElements.pages.contains(document.activeElement))scroller.focus({preventScroll:true});
    publishPDFView(prepared, surfaceElements, { preserveAnchor, readingAnchor });
    binding = true;
    canvas.bind(prepared);
  } catch (error) {
    try {
      if (previousView) returnPDFView(previousView, surfaceElements, position);
      else {
        resetEmptyPreview();
        scroller.scrollTop = position.top; scroller.scrollLeft = position.left;
      }
    } catch { }
    if (binding) { try { canvas.bind(previousView) } catch { } }
    throw error;
  }
  state.renderSerial++; state.renderAbort?.abort();
  state.pdf = prepared.pdf; state.result = prepared.result; state.compiled = state.revision;
  state.view = prepared; state.previewZooming = false;
  const client=state.client,ownsFeedback=previewFeedbackOwner(client);
  const report=error=>{if(ownsFeedback()&&state.view===prepared)toast(message(error))};
  try{previousView?.dispose?.()}catch(error){report(error)}
  if (previous && previous !== prepared.pdf) {
    try{Promise.resolve(previous.destroy()).catch(report)}catch(error){report(error)}
  }
  client.pin(result.build_id).catch(report);
  surfaceElements.pages.classList.remove('zooming');
  pdfSearch.reset();
  void pdfSearch.refreshFocused();
  $('fit').textContent = state.zoom ? Math.round(prepared.scale * 100) + '%' : 'Fit';
  $('log').textContent = result.log; $('banner').classList.add('hidden');
  renderDiagnostics(result.diagnostics || []);
  setupHelp.update(result.verification_eligible === false ? new CompilationFailure(result.log, result.diagnostics) : null);
  if (result.verification_eligible === false) { $('banner').textContent = 'PDF compiled with unresolved diagnostics. Resolve them before visual editing or export.'; $('banner').classList.remove('hidden') }
  status((dirty() ? 'Unsaved' : 'Saved') + ' · ' + result.engine);
}
function publishParkedPreview(session, target, prepared, result, readingAnchor) {
  const previous = target.pdf;
  try { target.view?.dispose() } catch { }
  const display = session.presentation;
  target.pdf = prepared.pdf;
  target.result = { ...result, pdf: [] };
  target.compiled = result.revision;
  target.compileFeedback = compiledFeedback(result, prepared.pageCount);
  prepared.result = target.result;
  target.view = prepared;
  display.pdf ??= { anchor: null, top: 0, left: 0 };
  if (readingAnchor) display.pdf.anchor = readingAnchor;
  display.log = result.log;
  display.error = result.verification_eligible === false ? new CompilationFailure(result.log, result.diagnostics) : null;
  display.banner = display.error ? 'PDF compiled with unresolved diagnostics. Resolve them before visual editing or export.' : '';
  display.bannerHidden = !display.error;
  session.client.pin(result.build_id).catch(() => { });
  if (previous && previous !== prepared.pdf) { try { Promise.resolve(previous.destroy()).catch(() => { }) } catch { } }
}

async function compile(reason = 'manual') {
  const selectionAbort = new AbortController();
  try {
    return await compilePreview(reason, selectionAbort);
  } finally {
    selectionAbort.abort();
  }
}

async function compilePreview(reason, selectionAbort) {
  if (closingTabs || !state.project) return; clearTimeout(state.compileTimer);
  if (state.saving || state.opening || state.mutating) return;
  if (state.composing) {
    if (reason === 'manual') { state.pending = 'manual'; updateControls() }
    return;
  }
  if (reason === 'auto' && !$('auto').checked) return;
  if (reason === 'manual' && !state.busy && state.pending === 'manual') {
    state.pending = false; updateControls();
  }
  let selection=null;
  let recoveringDrafts = [];
  if (inlineEditContext) {
    if (reason !== 'manual') return;
    const composing = [...inlineSessions].find(context => context.composing);
    if (composing) {
      composing.compileAfterComposition = { client: state.client, epoch: state.buildEpoch };
      updateControls();
      return;
    }
    if (hasInlineDrafts()) {
      recoveringDrafts = [...inlineSessions];
      if (!canRefreshInlineDrafts(recoveringDrafts)) {
        await finishInlineEdit({ verify: true, keepFocus: true });
        return;
      }
    } else {
      selection = capturePdfSelection();
      for (const context of inlineSessions) closeInlineEdit(context);
      if (selection && document.activeElement === surfaceElements.scroller) {
        watchPdfFocusReturn(selectionAbort);
      } else {
        selection = null;
      }
    }
  }
  if (!state.compileApproved && reason !== 'manual') return;
  if (reason === 'manual') state.compileApproved = true;
  if (state.busy) { if (reason === 'manual' || !state.pending) state.pending = reason; return }
  const client = state.client, epoch = state.buildEpoch;
  const ownsStartup = () =>
    !closingTabs &&
    !state.opening &&
    state.client === client &&
    state.buildEpoch === epoch;
  const recovering = recoveringDrafts.length > 0;
  const ownsDrafts = () => recovering ? canRefreshInlineDrafts(recoveringDrafts) : !inlineEditContext;
  const recoveringComposition = () => recoveringDrafts.find(context => inlineSessions.has(context) && context.composing);
  const trace = diagnostics.begin(reason === 'manual' ? 'compile-manual' : 'compile-auto');
    try { await client.flush(); trace?.mark('sync-flushed') } catch (error) {
      if (!ownsStartup()) {
        trace?.finish('superseded');
        return;
      }
      trace?.finish(performanceOutcome(error)); return syncFailed(error);
    }
    // Flushing yields to project/trust, cancellation, history and save actions.
    // A request made for the old client must never compile the newly opened one.
    if (!ownsStartup() || state.saving || state.mutating ||
      !ownsDrafts() ||
      !state.compileApproved || reason === 'auto' && !$('auto').checked) { trace?.finish('superseded'); return }
    const composingDraft = recoveringComposition();
    if (composingDraft) {
      composingDraft.compileAfterComposition = { client, epoch };
      updateControls(); trace?.finish('superseded'); return;
    }
    if (state.composing) {
      if (reason === 'manual') { state.pending = 'manual'; updateControls() }
      trace?.finish('superseded'); return;
    }
    if (state.busy) { trace?.finish('superseded'); if (reason === 'manual' || !state.pending) state.pending = reason; return }
  const session = projectSessions.active;
  if (!session || session.client !== client) {
    trace?.finish('superseded');
    return;
  }
  if (selection && selection.view !== state.view) {
    selectionAbort.abort();
  }

  const revision = state.revision, sources = { ...state.sources };
  const history = pdfHistorySelection;
  const historySelection = history?.client === client && history.identity === sessionIdentity(state) &&
    !history.controller.signal.aborted ? history.source : null;
  const draftRecoveries = recoveringDrafts.map(context => context.previewRecovery);
  const configuration = { ...previewConfiguration(), historySelection, draftRecoveries };
  const { main } = configuration, engine = state.engine;
  let settled;
  const done = new Promise(resolve => { settled = resolve });
  const job={cancelled:false,done,recovering};
  session.previewJob = job;
  const target = () => projectSessions.stateFor(session, state);
  const identity = { session, revision, main, engine };
  let interruptedByComposition = false;
  const getIdentity = () => {
    const destination = target(), snapshot = client.snapshot;
    if (session.previewJob !== job || job.cancelled || !destination) return null;
    if (destination.composing || (destination === state && recoveringComposition())) {
      interruptedByComposition = true;
      return null;
    }
    // A parked draft has no live input/placement host. Leave its last-good
    // view untouched instead of replacing the layout that owns the draft.
    const ownsPresentation=destination===state?ownsDrafts():!recovering&&!session.presentation?.inline?.dirty;
    return ownsPresentation&&!client.pending&&!client.error&&
      destination.revision === revision && snapshot.revision === revision &&
      snapshot.main === main && snapshot.engine === engine ? identity : null;
  };
  // Recovery and history have their own source-backed destinations.
  const readingRefresh = !recovering && !historySelection;
  const ownsReadingSelection = destination => selection && !selectionAbort.signal.aborted &&
    destination === state && state.buildEpoch === epoch && state.view === selection.view;
  let lastPosition = null;
  const readingAnchor = (destination, preparedView) => {
    const anchor = destination === state
      ? capturePDFScrollAnchor(surfaceElements)
      : session.presentation?.pdf?.anchor;
    if (!anchor || !preparedView || !destination.view || ownsReadingSelection(destination) || !readingRefresh) return anchor;
    const build = destination.result?.build_id;
    if (lastPosition && lastPosition.build === build &&
        lastPosition.page === anchor.page && lastPosition.fraction === anchor.fraction) {
      return lastPosition.resolved;
    }
    const resolved = reflowReadingAnchor(destination.view, preparedView, anchor);
    lastPosition = { build, page: anchor.page, fraction: anchor.fraction, resolved };
    return resolved;
  };
  const readingPage = (count, preparedView = null) => {
    if (getIdentity() !== identity) throw new StaleCandidate();
    const destination = target();
    if (!destination.view) return 1;
    if (ownsReadingSelection(destination)) {
      const caret = preparedView
        ? reprojectRangePoint(preparedView.inlineIndex, selection.caret)
        : selection.caret;
      const page = caret?.row?.line?.page ?? caret?.entry.page;
      if (Number.isSafeInteger(page) && page > 0) return Math.min(page, count);
    }
    const page = Number(readingAnchor(destination, preparedView)?.page);
    return Number.isSafeInteger(page) && page > 0 ? Math.min(page, count) : 1;
  };
  if (readingRefresh) configuration.initialPage = readingPage;
  state.busy = true; state.cancelRequested = false; state.compileFeedback = null; updateControls();
  let prepared = null, workerStartup = null, published = null;
  try {
    const candidate = await stageCandidate({
      revision, identity, getIdentity,
      compile: () => {
        const compilation = client.compile();
        workerStartup = startPDFWorker(pdfViewLibrary);
        return compilation;
      },
      prepare: result => prepareResult(result, workerStartup, sources, null, configuration,
        selectionAbort.signal.aborted ? null : selection),
      policy: null, requireVerified: recovering, verify: result => client.verify(result.build_id), trace
    });
    prepared = candidate.prepared;
    if (getIdentity() !== identity) throw new StaleCandidate();
    if (prepared.lazy && readingRefresh) {
      // A user can scroll or park the project during draw and verification.
      // Catch up once. Later scrolls belong to normal viewport observation.
      const latest = readingPage(prepared.pageCount, prepared);
      if (latest !== prepared.initialPaintPage) {
        if (prepared.loadDirectionalPage) {
          await prepared.loadDirectionalPage(latest);
          if (getIdentity() !== identity) throw new StaleCandidate();
        }
        await prepared.ensurePage(latest);
        if (getIdentity() !== identity) throw new StaleCandidate();
        await client.verify(candidate.result.build_id);
        if (getIdentity() !== identity) throw new StaleCandidate();
      }
    }
    const destination = target();
    const keepReadingPosition = readingRefresh && (destination.view?.lazy || prepared.lazy);
    const anchor = keepReadingPosition && !ownsReadingSelection(destination) ? readingAnchor(destination, prepared) : null;
    if (destination === state) {
      publishPrepared(prepared, candidate.result, {
        preserveAnchor: recovering || !!selection || keepReadingPosition,
        readingAnchor: anchor
      });
      const view = state.view;
      published = view;
      state.compileFeedback = compiledFeedback(candidate.result, view.pageCount);
      if (trace) {
        const buildEpoch = state.buildEpoch;
        const generation = homeLauncher.generation;
        trace.mark('published');
        trace.finish('published', {
          paint: !view.lazy,
          isCurrent: () =>
            state.view === view &&
            state.client === client &&
            state.revision === revision &&
            state.buildEpoch === buildEpoch &&
            homeLauncher.generation === generation &&
            !homeLauncher.onHome &&
            !job.cancelled,
        });
      }
    } else {
      publishParkedPreview(session, destination, prepared, candidate.result, anchor);
      trace?.finish('compiled-in-inactive-tab');
    }
  } catch (error) {
    const destination = target();
    if (prepared?.pdf && prepared.pdf === destination?.pdf) destination.compiled = -1;
    trace?.finish(performanceOutcome(error));
    if (destination === state) {
      if (client.error) return;
      if (interruptedByComposition && !job.cancelled && state.client === client && state.buildEpoch === epoch) {
        if (reason === 'manual') {
          const draft = recoveringComposition();
          if (draft) draft.compileAfterComposition = { client, epoch };
          else state.pending = 'manual';
        } else if (!state.composing) scheduleCompile();
        return;
      }
      if (prepared?.pdf && prepared.pdf === state.pdf) { try { canvas.clear() } catch { } }
      if (job.cancelled || destination.revision === revision) {
        state.compileFeedback = compileFailureFeedback(error, job.cancelled, !!state.pdf);
        showFailure(error);
      }
    }
    else if (destination && destination.revision === revision && !job.cancelled && error.name !== 'CompilationCancelled' && !(error instanceof StaleCandidate)) {
      destination.compileFeedback = compileFailureFeedback(error, false, !!destination.pdf);
      const display = session.presentation;
      display.error = error;
      if (error.log) display.log = error.log;
      display.banner = failureBanner(error, destination);
      display.bannerHidden = false;
    }
  } finally {
    try {
      if (prepared?.pdf && prepared.pdf !== target()?.pdf) {
        try { prepared.dispose?.() } catch { }
        try { await prepared.pdf.destroy() } catch { }
      }
    } finally {
      try { workerStartup?.dispose() } catch { }
      const destination = target();
      if (session.previewJob === job) session.previewJob = null;
      try {
        if (destination === state) {
          preliminary?.clear(); finishJob();
          if (selection && published && state.view === published && !job.cancelled && !selectionAbort.signal.aborted &&
            state.client === client && state.buildEpoch === epoch && state.revision === revision &&
              state.mode==='inline'&&!homeLauncher.onHome&&document.activeElement===surfaceElements.scroller&&
              !inlineEditContext&&fresh())
            restorePdfSelection(selection);
          if (published === state.view && fresh()) void restorePdfHistorySelection();
          else if (pdfHistorySelection?.client === client && pdfHistorySelection.identity === sessionIdentity(state)) {
            pdfHistorySelection.controller.abort();
            pdfHistorySelection = null;
          }
        } else if (destination) destination.busy = false;
      }finally{settled()}
    }
  }
}
function finishJob() {
  state.busy = false;
  queueRecoveredInlineDrafts();
  if (state.pending && !state.composing) {
    if (state.pending === 'manual') {
      const request = { client: state.client, epoch: state.buildEpoch };
      setTimeout(() => {
        if (!ownsDeferredCompile(request) || state.pending !== 'manual' || state.busy || state.composing) return;
        state.pending = false; updateControls();
        void compile();
      }, 0);
    } else { state.pending = false; scheduleCompile() }
  }
  updateControls();
}
async function commitSources(
  sources,
  {
    file = state.file,
    policy = null,
    operation = null,
    expectedIdentity = sessionIdentity(state),
    baselineBuildId,
    trace = null,
    historySelection,
    historyDestination = null,
    historyCaret = null,
    ownsTarget = () => true,
    documentOrder = null,
  } = {},
) {
  if (!ownsTarget() || !fresh() || sessionIdentity(state) !== expectedIdentity || state.result.build_id !== baselineBuildId) {
    return toast('The source or PDF changed. Start the edit again from the latest preview.');
  }
  const client = state.client, baseRevision = client.snapshot.revision;
  const previousPageCount = state.view.pageCount;
  const compositionEpoch = sourceCompositionEpoch;
  // A source composition can begin before Monaco reports changed bytes.
  // A native source write can also be pending before its revision is published.
  const getIdentity = () => ownsTarget() && (!documentOrder || documentOrder.current()) &&
    state.client === client && !state.opening && !state.composing &&
    sourceCompositionEpoch === compositionEpoch && !client.pending && !client.error && !client.unresolvedSourceIntent &&
    client.snapshot.revision === baseRevision && state.result?.build_id === baselineBuildId ?
    sessionIdentity(state) : null;
  let nativeCandidate = null, prepared = null, committed = false, commitAttempted = false;
  const rememberCommittedCaret = snapshot => {
    if (snapshot.revision > baseRevision &&
      snapshot.revision === nativeCandidate?.revision &&
      samePdfHistorySelection(historyCaret?.selection, historySelection)) {
      rememberPdfHistoryCaret(client, snapshot.revision, 'before', historyCaret);
    }
  };
  state.busy = true; state.cancelRequested = false; clearTimeout(state.compileTimer); updateControls();
  try {
    nativeCandidate = await client.prepare(sources, baselineBuildId, operation);
    trace?.mark('native-prepared');
    const candidate = await stageCandidate({
      revision: nativeCandidate.revision, identity: expectedIdentity, getIdentity,
      compile: () => client.compile(nativeCandidate.token), prepare: result => {
        const context = inlineEditContext;
        const entry = context?.entry;
        const rebindEntry = entry && context.surface.element === document.activeElement &&
          !context.composing && context.surface.value === entry.text && sources[entry.file] === entry.expected_source ?
          entry : null;
        return prepareResult(result, null, sources, policy, { ...previewConfiguration(), rebindEntry });
      }, policy, previousPageCount, requireVerified: true, verify: result => client.verify(result.build_id), trace
    });
    prepared = candidate.prepared;
    if (getIdentity() !== expectedIdentity) throw new StaleCandidate();
    state.mutating = true; editorReadOnly(); updateControls();
    let history;
    if (historySelection !== undefined) {
      const destination = historyDestination?.(prepared);
      const entry = destination?.entry;
      const after = entry?.file === file && entry.expected_source === sources[file] ?
        pdfSourceSelection(entry, destination.selection) : null;
      history = {
        before: historySelection ? { ...historySelection, secondary: [] } : null,
        after: after ? { ...after, secondary: [] } : null
      };
    }
    if (getIdentity() !== expectedIdentity) throw new StaleCandidate();
    commitAttempted = true;
    const snapshot = await client.commit(nativeCandidate.token, candidate.result.build_id, history);
    committed = true;
    rememberCommittedCaret(snapshot);
    trace?.mark('native-committed');
    state.file = file; state.lastHistory = 0; syncEditor();
    if (documentOrder && snapshot.selection?.file === file) {
      documentOrder.selection = snapshot.selection;
      const anchor = model.getPositionAt(snapshot.selection.anchor);
      const head = model.getPositionAt(snapshot.selection.head);
      editor.setSelection(new monaco.Selection(anchor.lineNumber, anchor.column, head.lineNumber, head.column));
      editor.revealPositionInCenter(head);
    }
    publishPrepared(prepared, candidate.result, { preserveAnchor: inlinePublicationKinds.has(policy?.kind) }); prepared = null;
    trace?.mark('published');
    return true;
  } catch (error) {
    // The validated replica can advance before its changed callback throws.
    const acknowledged = committed || commitAttempted && nativeCandidate && client.snapshot.revision > baseRevision &&
      client.snapshot.revision === nativeCandidate.revision && sameSources(client.snapshot.sources, sources);
    if (acknowledged) {
      if (!committed) {
        trace?.mark('native-committed');
        rememberCommittedCaret(client.snapshot);
      }
      try { acceptDocument(client.snapshot) } catch { }
      state.file = Object.hasOwn(state.sources, file) ? file : state.project.main; state.lastHistory = 0;
      state.compiled = -1;
      try { canvas.clear() } catch { }
      try { syncEditor() } catch { }
      const failure = new CommittedPresentationFailure(error);
      trace?.finish(performanceOutcome(failure)); showFailure(failure);
      // Callers must not report a refused insertion or select an incomplete view.
      throw failure;
    }
    if (error instanceof VisualCommitRefused) {
      trace?.finish('refused');
      showFailure(error);
      return false;
    }
    if (commitAttempted) {
      // An unusable/missing acknowledgement is not proof that native source
      // stayed unchanged. Do not retry or send newer writes from this replica.
      const failure = new CommitStatusUnknown(error); client.error = failure;
      state.compiled = -1;
      try { canvas.clear() } catch { }
      trace?.finish(performanceOutcome(failure)); showFailure(failure);
      throw failure;
    }
    trace?.finish(performanceOutcome(error));
    if (ownsTarget()) showFailure(error);
    return false;
  }
  finally {
    try {
      // A partially published PDF may already be the reading view. Keep it
      // alive, but stale, until the next successful compilation replaces it.
      if (prepared?.pdf && prepared.pdf !== state.pdf) {
        try { prepared.dispose?.() } catch { }
        try { await prepared.pdf.destroy() } catch { }
      }
      if (nativeCandidate) await client.discard(nativeCandidate.token).catch(() => { });
    } finally {
      state.mutating = false;
      try { editorReadOnly() } finally { finishJob() }
    }
  }
}
function isPositionedSelectionFrame(element, selection) {
  return selection?.kind === 'object' && element?.matches?.('.text-object-frame[data-object]') &&
    element.dataset.object === selection.id;
}

async function textOperation(selection, {
  dx, dy, content, literalEdits, spacingEdits, plain = false, detach = false,
  inlinePolicy = null, inlineFormat = null, historySelection, historyDestination = null, historyCaret = null,
  returnFrameFocus = false,
} = {}, trace = diagnostics.begin('text-edit')) {
  const ownsTarget = inlinePolicy ? () => true : () => canvas.selection === selection && !homeLauncher.onHome;
  if (!selection || !ownsTarget()) { trace?.finish('stale'); return false }
  if (!fresh()) { trace?.finish('refused'); return toast('Compile the current source before changing the canvas.') }
  if (selection.kind === 'source' && state.sources[selection.file] !== selection.expected_source) { trace?.finish('stale'); return toast('That source selection changed. Select it again.') }
  const identity = sessionIdentity(state);
  const baselineBuildId = state.result.build_id;
  const id = selection.kind === 'object' ? selection.id : 'text-' + crypto.randomUUID().slice(0, 8);
  const { client, mode } = state;
  if ((literalEdits || spacingEdits) && !literalEdits?.length && !spacingEdits?.length) { trace?.finish('refused'); return true }
  const isEdit = content !== undefined || literalEdits !== undefined || spacingEdits !== undefined || inlineFormat !== null;
  const direct = selection.kind === 'source';
  const action = inlinePolicy?.kind === 'inline-continuation' ? 'insert_inline_continuation' : inlinePolicy?.exactReplacement ? 'replace_plain_range' : inlinePolicy?.kind === 'inline-paragraph-split' ? 'split_plain_paragraph' : inlinePolicy?.exactDelete ? 'delete_plain_range' : inlinePolicy?.kind === 'inline-list-split' ? 'split_bullet_item' : inlinePolicy?.kind === 'inline-list-join' ? 'join_bullet_items' : inlinePolicy?.kind === 'inline-soft-break' ? 'insert_inline_soft_break' : inlinePolicy ? 'edit_plain_flow' : detach ? 'detach' : direct ? (isEdit ? 'replace_source' : 'move_source') : isEdit ? 'edit' : 'move';
  const focus = inlinePolicy ? null : captureSelectionFocus();
  const ownsActivation = projectSessions.ownsActivation();
  const { scroller } = surfaceElements;
  const departure = document.activeElement;
  const ownsFrameFocus = !direct && !detach &&
    (isPositionedSelectionFrame(departure, selection) || (returnFrameFocus && departure === scroller));
  const focusReturn = ownsFrameFocus ? new AbortController() : null;
  if (focusReturn) {
    watchPdfFocusReturn(focusReturn, departure === scroller ? null : departure);
  }

  let accepted = false;
  try {
    const request = {
      sources: clone(state.sources), main: state.project.main, file: selection.file,
      action, id, selection: selection.kind === 'source' ? [selection.start, selection.end] : null,
      expected: selection.content,
      inline_origin: inlinePolicy ? {
        page: inlinePolicy.page, x: inlinePolicy.line.x, y: inlinePolicy.line.baseline - inlinePolicy.line.height * 0.35,
        ...(selection.literalPunctuation ? { literal_punctuation: true } : {}),
        ...(inlinePolicy.deleteEndPage ? { delete_end_page: inlinePolicy.deleteEndPage } : {})
      } : null,
      ...(inlineFormat ? { inline_format: inlineFormat } : {}),
      dx: dx ?? selection.dx ?? 0, dy: dy ?? selection.dy ?? 0, content: content ?? null, literal_edits: literalEdits ?? null, spacing_edits: spacingEdits ?? null, plain
    };
    const plan = await invoke('plan_text_object', { request });
    trace?.mark('planned');
    if (!ownsTarget()) { trace?.finish('stale'); return false }
    if (!fresh() || sessionIdentity(state) !== identity || state.result.build_id !== baselineBuildId) {
      trace?.finish('stale');
      return toast('The source or PDF changed. Select the text again.');
    }
    const kind = detach ? 'detach' : spacingEdits?.length ? 'spacing' : isEdit ? 'edit' : 'move';
    let policy = inlinePolicy;
    if (policy?.kind === 'inline-paragraph-split' && policy.exactReplacement) {
      const changed = editorText(plan.sources[selection.file]), separator = changed.indexOf('\n\n', selection.start);
      if (separator < 0) throw Error('Texloom could not locate the second pasted paragraph.');
      policy.secondStart = separator + 2;
    }
    if (policy?.kind === 'inline-list-split' || policy?.continuationKind === 'list-item') {
      const updated = editorText(plan.sources[selection.file]);
      const separatorStart = policy.start + policy.text.length;
      const separator = /^\n[ \t]*\\item /u.exec(updated.slice(separatorStart))?.[0];
      if (!separator) throw Error('Texloom could not locate the new list item in the source.');
      policy.secondStart = separatorStart + separator.length;
    }
    if (!direct) {
      policy = { id, kind, unchangedRuns: null };
      if (kind === 'move') {
        const selectedRuns = new Set(selection.kind === 'object' ? state.view.objects.get(id)?.runs :
          selection.baselineRuns || canvas.hits.flatMap(line => line.runs));
        policy.unchangedRuns = state.view.pages.flatMap(page => page.runs).filter(run => !selectedRuns.has(run));
      }
    }
    let operation;
    if (action === 'move') {
      operation = { kind: 'move_positioned_object', file: request.file, id, dx: request.dx, dy: request.dy };
    } else if (action === 'move_source') {
      operation = {
        kind: 'move_source_text', file: request.file, selection: request.selection, expected: request.expected,
        dx: request.dx, dy: request.dy
      };
    } else if (action === 'detach') {
      operation = { kind: 'detach_positioned_object', file: request.file, id };
    } else if (action === 'replace_source' || action === 'edit') {
      const target = direct ? { kind: 'source', selection: request.selection } : { kind: 'positioned', id };
      const change = literalEdits || spacingEdits
        ? { kind: 'parameters', literal_edits: literalEdits ?? [], spacing_edits: spacingEdits ?? [] }
        : { kind: 'replacement', content: request.content, plain: request.plain };
      operation = { kind: 'edit_text', file: request.file, expected: request.expected, target, change };
    } else if (inlineFormat) {
      operation = {
        kind: 'format_inline', file: request.file, selection: request.selection, expected: request.expected,
        format: inlineFormat, page: request.inline_origin.page, x: request.inline_origin.x, y: request.inline_origin.y,
        literal_punctuation: request.inline_origin.literal_punctuation === true,
      };
    } else if (action === 'edit_plain_flow') {
      const { page, x, y, literal_punctuation } = request.inline_origin;
      operation = {
        kind: 'edit_inline_flow', file: request.file, selection: request.selection, expected: request.expected,
        content: request.content, page, x, y, literal_punctuation: literal_punctuation === true,
      };
    } else if (action === 'split_bullet_item' || action === 'join_bullet_items' ||
      action === 'insert_inline_soft_break' || action === 'insert_inline_continuation') {
      const { page, x, y, literal_punctuation } = request.inline_origin;
      operation = {
        kind: 'edit_inline_structure', action, file: request.file, selection: request.selection, expected: request.expected,
        content: request.content, page, x, y, literal_punctuation: literal_punctuation === true,
      };
    } else if (action === 'delete_plain_range' || action === 'replace_plain_range' || action === 'split_plain_paragraph') {
      const { page, x, y, literal_punctuation, delete_end_page } = request.inline_origin;
      operation = {
        kind: 'edit_plain_range', action, file: request.file, selection: request.selection, expected: request.expected,
        content: request.content, page, x, y, literal_punctuation: literal_punctuation === true,
        ...(delete_end_page === undefined ? {} : { delete_end_page }),
      };
    } else {
      throw Error('This PDF text edit has no native visual operation.');
    }
    const ok = await commitSources(plan.sources, {
      file: plan.file, expectedIdentity: identity, baselineBuildId,
      operation, trace, policy, historySelection, historyDestination, historyCaret, ownsTarget
    });
    accepted = !!ok;
    const returnToFrame = focusReturn && !focusReturn.signal.aborted && document.activeElement === scroller;
    if (ok && ownsActivation() && client === state.client && mode === state.mode && mode === 'select' &&
        !homeLauncher.onHome && (focus?.current() || returnToFrame)) {
      const restored = !detach && !direct && canvas.selectObject(id, { record: false, focus: !!returnToFrame });
      if (!returnToFrame) focus.restore(restored);
    }
    const view = state.view; trace?.finish(ok ? 'published' : 'refused', { paint: !!ok && !view.lazy, isCurrent: () => state.view === view && fresh() });
    return ok;
  } catch (error) {
    if (accepted) {
      state.compiled = -1;
      try { canvas.clear() } catch { }
      error = new CommittedPresentationFailure(error); showFailure(error);
    }
    trace?.finish(performanceOutcome(error));
    if (inlinePolicy && (error instanceof CommittedPresentationFailure || error instanceof CommitStatusUnknown)) throw error;
    if (!inlinePolicy && !accepted && !ownsTarget()) return false;
    toast(message(error)); return false;
  } finally {
    if (!accepted && focus && ownsTarget() && canvas.can('edit', selection)) focus.restore(selection);
    focus?.dispose();
    focusReturn?.abort();
  }
}

function captureSelectionFocus() {
  const focus = canvas.watchFocus();
  const origin = document.activeElement;
  const control = origin?.closest?.('#object-selection') ? origin.id : null;
  const fromFrame = origin?.classList?.contains('text-object-frame');
  return {
    current: focus.current,
    dispose: focus.dispose,
    restore(selection) {
      if (!focus.current() || (!control && !fromFrame)) return;
      if (selection && control && !$(control).disabled) $(control).focus({preventScroll:true});
      else if (selection) canvas.focusSelection(selection);
      else surfaceElements.scroller.focus({preventScroll:true});
    }
  };
}

function canReorderDocument() {
  return !homeLauncher.onHome && !closingTabs && fresh() && !hasInlineDrafts() && !!state.view && !inlineTransaction;
}

function sourceOrderSelection() {
  const selections = editor.getSelections();
  if (selections?.length !== 1) return null;
  const [range] = selections;
  return {
    file: state.file,
    anchor: model.getOffsetAt({ lineNumber: range.selectionStartLineNumber, column: range.selectionStartColumn }),
    head: model.getOffsetAt({ lineNumber: range.positionLineNumber, column: range.positionColumn })
  };
}

async function reorderDocumentUnit(earlier, context = null) {
  if (!canReorderDocument() || (!context && inlineEditContext)) return toast('Finish editing and compile the document before changing its order.');
  if (context && (context !== inlineEditContext || !hasCurrentPdfCaret() ||
      context.surface.element !== document.activeElement || context.entry.repeatedText || pdfTextRange)) {
    return toast('Select text within one mapped passage or use the source editor.');
  }
  const selection = context ? pdfSourceSelection(context.entry, context.surface.selection) : sourceOrderSelection();
  if (!selection || !selection.file.endsWith('.tex')) return toast('Choose a single paragraph or list item.');
  const { file, anchor, head } = selection;
  const { client, view, mode } = state;
  const identity = sessionIdentity(state), baselineBuildId = state.result.build_id;
  const generation = homeLauncher.generation;
  const request = {
    sources: clone(state.sources), main: state.project.main, file,
    action: 'reorder_paragraph', id: 'reorder-' + crypto.randomUUID().slice(0, 8),
    selection: [Math.min(anchor, head), Math.max(anchor, head)], before_neighbor: earlier
  };
  const historyCaret = context && capturePdfHistoryCaret(context);
  if (context) {
    closeInlineEdit(context);
    surfaceElements.scroller.focus({ preventScroll: true });
  }
  const controller = new AbortController(), { signal } = controller;
  const cancel = () => controller.abort();
  for (const type of ['pointerdown', 'keydown', 'wheel']) {
    document.addEventListener(type, cancel, { capture: true, passive: true, signal });
  }
  window.addEventListener('blur', cancel, { signal });
  const active = () => !signal.aborted && client === state.client && generation === homeLauncher.generation &&
    mode === state.mode && !homeLauncher.onHome;
  const documentOrder = {
    current: () => active() && view === state.view && identity === sessionIdentity(state) &&
      !hasInlineDrafts() && (context ? document.activeElement === surfaceElements.scroller :
        samePdfHistorySelection(selection, sourceOrderSelection()))
  };
  try {
    const plan = await invoke('plan_text_object', { request });
    if (!documentOrder.current() || !fresh()) return;
    const accepted = await commitSources(plan.sources, {
      file, operation: { kind: 'text', request }, expectedIdentity: identity,
      baselineBuildId, historySelection: selection, historyCaret, documentOrder
    });
    if (!accepted || !active()) return;
    toast(earlier ? 'Moved earlier in the document.' : 'Moved later in the document.');
  } catch (error) {
    if (active()) toast(message(error));
  } finally {
    if (context && active() && fresh() && document.activeElement === surfaceElements.scroller &&
        (documentOrder.selection || documentOrder.current())) {
      const source = documentOrder.selection || selection;
      if (literalPdfHistoryRange(state.view.inlineIndex, source)) {
        pdfHistorySelection?.controller.abort();
        pdfHistorySelection = { controller, client, source, identity: sessionIdentity(state), focus: document.activeElement };
        await restorePdfHistorySelection();
      } else if (documentOrder.selection) {
        editor.focus();
        toast('The selection moved in source. Its PDF position could not be confirmed.');
      }
    }
    controller.abort();
  }
}

async function reorderText(selection, { line, before, wholeParagraph = false }) {
  const ownsTarget = () => canvas.selection === selection && !homeLauncher.onHome;
  if (!ownsTarget() || !fresh() || selection.expected_source !== state.sources[selection.file]) return toast('Compile the current source and select the paragraph again.');
  const identity = sessionIdentity(state), buildId = state.result.build_id;
  const focus = captureSelectionFocus();
  const owns = projectSessions.ownsActivation();
  try {
    const neighbor = await resolveSourceSelection({
      buildId, page: selection.page, hits: [line], owns: ownsTarget,
      points: [{ x: line.x + Math.min(line.width / 2, 15), y: line.baseline - line.height * .35 }]
    });
    if (!ownsTarget() || !fresh() || identity !== sessionIdentity(state) || state.result.build_id !== buildId) throw new StaleCandidate();
    const edge = before ? neighbor.proof.lines[0] : neighbor.proof.lines.at(-1);
    if (neighbor.kind !== 'paragraph' || neighbor.file !== selection.file || (!wholeParagraph && edge !== line)) {
      return toast('Reorder needs a drop at the edge of a neighboring paragraph in the same source file.');
    }
    const request = {
      sources: clone(state.sources), main: state.project.main, file: selection.file,
      action: 'reorder_paragraph', id: 'reorder-' + crypto.randomUUID().slice(0, 8),
      selection: [selection.start, selection.end], expected: selection.content,
      neighbor: [neighbor.start, neighbor.end], before_neighbor: before
    };
    const plan = await invoke('plan_text_object', { request });
    const historySelection = { file: selection.file, anchor: selection.start, head: selection.end };
    const operation = {
      kind: 'reorder_paragraph', file: request.file, selection: request.selection, expected: request.expected,
      neighbor: request.neighbor, expected_neighbor: neighbor.content, before_neighbor: request.before_neighbor
    };
    if (!ownsTarget()) return;
    const accepted = await commitSources(plan.sources, {
      file: plan.file,
      operation,
      ownsTarget,
      expectedIdentity: identity,
      baselineBuildId: buildId,
      historySelection
    });
    if (accepted && owns() && !homeLauncher.onHome) focus.restore(null);
  } catch (error) { if (ownsTarget()) toast(message(error)) }
  finally {
    if (ownsTarget() && canvas.can('edit', selection)) focus.restore(selection);
    focus.dispose();
  }
}
function moveText(selection, dx, dy, trace = diagnostics.begin('text-move')) {
  if (!selection) { trace?.finish('refused'); return }
  if (selection.kind === 'source' && (selection.unitKind !== 'group' && (selection.baselineLines?.length ?? 0) > 1)) {
    trace?.finish('refused'); return toast('Free dragging supports single lines and groups with explicit line breaks.');
  }
  const proposed = { ...selection, x: selection.x + dx, y: selection.y + dy };
  if (!inside(proposed, state.view.pageSizes.get(selection.page))) { trace?.finish('refused'); return toast('Keep the selected text inside the page.') }
  return textOperation(selection, { dx: (selection.dx || 0) + dx, dy: (selection.dy || 0) + dy }, trace);
}
async function editText(selection) {
  if (state.dialog || document.querySelector('dialog[open]') || !canvas.can('edit', selection)) return;
  const identity = sessionIdentity(state), owner = editDialogOwner(document.activeElement);
  const focus = canvas.watchFocus(owner.origin);
  let textModel = null;
  try { textModel = await invoke('describe_text_edit', { content: selection.content, document: state.sources[state.project.main] }) } catch { }
  const current = focus.current();
  focus.dispose();
  if (!current || state.dialog || document.querySelector('dialog[open]') || identity !== sessionIdentity(state) ||
      owner.view !== state.view || owner.generation !== homeLauncher.generation || !canvas.can('edit', selection)) return;
  state.dialog = { ...owner, kind: 'text-object', selection, identity, literalInputs: [], spacingInputs: [] };
  const simple = typeof selection.plain_text === 'string';
  showEditor('Edit selected text', simple ? selection.plain_text : selection.content, simple, !simple);
  if (simple && textModel?.runs?.length === 1 && textModel.runs[0].text === selection.plain_text)
    applyTextInputAppearance($('edit-text'), { styles: textModel.runs[0].styles });
  if (textModel && ((!simple && textModel.runs?.length) || textModel.spacing?.length)) {
    state.dialog.literalMode = true;
    for (const run of textModel.runs) {
      const label = document.createElement('label'), title = document.createElement('span'), input = document.createElement('textarea');
      title.textContent = run.styles.length ? run.styles.join(' / ') : 'Text'; input.value = run.text; input.rows = 2;
      applyTextInputAppearance(input, { styles: run.styles });
      input.setAttribute('aria-label', title.textContent + ' ' + (run.id + 1)); label.className = 'literal-run-field'; label.append(title, input); $('literal-fields').append(label);
      state.dialog.literalInputs.push({ id: run.id, initial: run.text, input });
    }
    for (const gap of textModel.spacing || []) {
      const label = document.createElement('label'), title = document.createElement('span'), input = document.createElement('input');
      title.textContent = 'Extra line gap ' + (gap.id + 1) + (gap.value !== null ? ' (' + gap.unit + ')' : '');
      input.type = gap.value === null ? 'text' : 'number'; input.step = 'any'; input.value = gap.value === null ? gap.source : String(gap.value); input.disabled = gap.value === null;
      input.setAttribute('aria-label', title.textContent); if (gap.reason) input.title = gap.reason;
      label.className = 'literal-run-field'; label.append(title, input); $('spacing-fields').append(label);
      if (gap.value !== null) state.dialog.spacingInputs.push({ id: gap.id, initial: String(gap.value), input });
    }
    $('spacing-fields').classList.toggle('hidden', !textModel.spacing?.length);
    $('literal-fields').classList.remove('hidden'); $('edit-text').classList.add('hidden'); $('plain-label').classList.add('hidden'); $('edit-latex').classList.remove('hidden');
    renderProtectedCommands(document, $('protected-fields'), textModel.protected);
    $('edit-help').textContent = 'Edit the words below; listed commands stay unchanged. Line-gap changes may reflow following content. Check the PDF for exact appearance.';
    ((state.dialog.literalInputs[0]||state.dialog.spacingInputs[0])?.input||$('edit-latex')).focus();
  }
  positionTextEditor();
}
function literalChanges(context) { return context.literalInputs.filter(run => run.input.value !== run.initial).map(run => ({ id: run.id, text: run.input.value })) }
function spacingChanges(context) { return (context.spacingInputs || []).filter(run => !run.input.value.trim() || Number(run.input.value) !== Number(run.initial)).map(run => ({ id: run.id, value: run.input.value })) }
function editInputs(context) { return [...context.literalInputs, ...context.spacingInputs || []] }
function showObjectInspector(selection) {
  if(!selection&&$('object-selection').contains(document.activeElement))
    surfaceElements.scroller.focus({preventScroll:true});
  $('object-selection').classList.toggle('hidden', !selection);
  if (selection) {
    $('object-title').textContent = selection.kind === 'source' ? 'Selected ' + selection.unitKind : 'Movable text';
    $('object-summary').textContent = 'Source: ' + selection.file + '. Movement keeps its normal layout space.';
    $('object-dx').value = ((selection.dx || 0) / PT_PER_MM).toFixed(2);
    $('object-dy').value = ((selection.dy || 0) / PT_PER_MM).toFixed(2);
    $('object-preview').textContent = selection.plain_text ?? selection.content;
  }
  sourceHighlight.update(selection); updateControls();
}
function showSource(selection) {
  if (!selection) return;
  const target = selectionSourceRange(selection, state.sources);
  if (!fresh() || !target) return toast('Compile the current source and select the text again.');
  try { activateSourceFile(target.file) } catch (error) { toast(message(error)); return }
  const start = model.getPositionAt(target.start), end = model.getPositionAt(target.end);
  editor.setSelection(new monaco.Selection(start.lineNumber, start.column, end.lineNumber, end.column));
  editor.revealRangeInCenter(new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column)); editor.focus();
}
function hasCurrentPdfCaret() {
  const context = inlineEditContext;
  if (!context || !inlineSessions.has(context) || context.composing || hasInlineDrafts()) return false;
  const { entry } = context, line = entry.rows[0].line;
  return state.revision === state.compiled && state.mode === 'inline' && state.sources[entry.file] === entry.expected_source &&
    inlineLineItems(state.view?.inlineIndex, line).some(item => item.entry === entry);
}
function canZoom() {
  return !!state.pdf && !!state.result && !!state.view?.zoomTo && !state.busy && !state.opening &&
    !state.saving && !state.mutating && !closingTabs && !homeLauncher.onHome &&
    (!inlineEditContext || hasCurrentPdfCaret());
}
function zoomPDF(scale, origin, fit = false) {
  const view = state.view;
  if (!canZoom()) return;
  const context = inlineEditContext, range = pdfTextRange;
  if(!state.previewZooming){
    canvas.beginZoom();
    state.previewZooming=true;
    surfaceElements.pages.classList.add('zooming');
  }
  state.zoom = fit ? 0 : scale;
  // PDF.js stretches its existing canvas synchronously; no compilation or view replacement.
  view.zoomTo(scale, surfaceElements, origin);
  canvas.alignZoomFocus(view);
  if (context) {
    const { surface, entry } = context;
    surface.adoptPage(surface.page, entry, view.scale, surfaceElements.scroller);
    if (range?.view === view && range.revision === state.revision && range.owner === context) {
      surface.clearSelection();
      paintPdfTextRange(context, range.anchor, range.head, range.range, { reveal: false });
    }
  }
  $('fit').textContent = fit ? 'Fit' : Math.round(scale * 100) + '%'; updateControls();
  return true;
}
async function finishPDFZoom() {
  const view = state.view; if (!view?.finishZoom) return;
  try {
    if (!await view.finishZoom() || state.view !== view) return;
    state.previewZooming = false; surfaceElements.pages.classList.remove('zooming');
    canvas.bind(view); updateControls();
  } catch (error) {
    if (state.view !== view || /superseded|closed|Rendering cancelled/i.test(message(error))) return;
    // Keep layout commands fenced if the displayed geometry did not finish preparing.
    toast(message(error));
  }
}
function renderPDF(requestedZoom = state.zoom) {
  if (!canZoom()) return;
  const first = state.view.pageSizes.get(1);
  const scale = requestedZoom || Math.max(0.2, Math.min(1.5, (surfaceElements.scroller.clientWidth - 48) / first.width));
  if (!zoomPDF(scale, undefined, !requestedZoom)) return;
  pdfNavigation.cancelZoom();
  return finishPDFZoom();
}

let pdfSourceJump = null;
function beginPdfSourceJump() {
  const attempt = new AbortController(), { signal } = attempt;
  pdfSourceJump = attempt;
  const cancel = () => attempt.abort();
  // A delayed lookup yields to any later navigation in the workspace.
  document.addEventListener('pointerdown', cancel, { capture: true, signal });
  document.addEventListener('keydown', cancel, { capture: true, signal });
  document.addEventListener('wheel', cancel, { capture: true, passive: true, signal });
  window.addEventListener('blur', cancel, { signal });
  signal.addEventListener('abort', () => { if (pdfSourceJump === attempt) pdfSourceJump = null }, { once: true });
  return attempt;
}
async function revealPDFSource(line, page, x) {
  pdfSourceJump?.abort();
  if (inlineEditContext?.composing || hasInlineDrafts()) return toast('Finish the PDF draft before jumping to its source.');
  if (!fresh()) return toast('Compile the current source before jumping from the PDF.');
  const identity = sessionIdentity(state), client = state.client, view = state.view;
  const focus = document.activeElement, file = state.file;
  const attempt = beginPdfSourceJump();
  const { signal } = attempt;
  const current = () => !signal.aborted && fresh() && state.mode === 'inline' &&
    identity === sessionIdentity(state) && state.client === client && state.view === view &&
    state.file === file && document.activeElement === focus && !inlineEditContext?.composing && !hasInlineDrafts();
  try {
    const mapped = inlineLineItemAt(view.inlineIndex, line, x);
    const exact = mapped && !mapped.entry.repeatedText &&
      mapped.entry.expected_source === state.sources[mapped.entry.file];
    const point = exact && x >= mapped.row.line.x && rangePointAtRow(mapped.entry, mapped.row, x);
    const literal = point && sourceCaretForPdfPoint(point);
    if (literal) {
      if (!current()) return;
      if (literal.file !== state.file) activateSourceFile(literal.file);
      const position = model.getPositionAt(literal.position);
      editor.setPosition(position);
      editor.revealLineInCenter(position.lineNumber);
      editor.focus();
      return;
    }
    const target = await client.inverse(state.result.build_id, page.number, x, line.baseline - line.height * 0.35);
    if (!current()) return;
    if (target.file !== state.file) activateSourceFile(target.file);
    const generated = exact && mapped.entry.file === target.file ?
      generatedSourceUseAtRow(mapped.entry, mapped.row, x) : null;
    const command = generated === null ? null : model.getPositionAt(generated);
    editor.setPosition(command?.lineNumber === target.line ? command : { lineNumber: target.line, column: 1 });
    editor.revealLineInCenter(target.line);
    editor.focus();
  } catch (error) { if (current()) toast(message(error)) }
  finally { attempt.abort() }
}

async function showCurrentSourceInPDF() {
  pdfSourceJump?.abort();
  if (!fresh()) return;
  const identity = sessionIdentity(state), client = state.client, view = state.view;
  const file = state.file, line = editor.getPosition()?.lineNumber;
  if (!line || !file.endsWith('.tex')) return toast('Place the cursor on a typeset source line.');
  const attempt = beginPdfSourceJump();
  const current = () => !attempt.signal.aborted && fresh() && identity === sessionIdentity(state) &&
    state.client === client && state.view === view && state.file === file && editor.getPosition()?.lineNumber === line;
  try {
    const mapped = await client.forward(state.result.build_id, file, line);
    if (!current()) return;
    const page = view.pages[mapped.page - 1];
    if (!page) throw Error('Could not locate that source line in the PDF.');
    const scroller = surfaceElements.scroller;
    const offset = page.shell.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      + mapped.y * view.scale - scroller.clientHeight / 2;
    scroller.scrollTop += offset;
  } catch (error) { if (current()) toast(message(error)) }
  finally { attempt.abort() }
}
async function appendParagraph(context, content) {
  if (!fresh() || context.identity !== sessionIdentity(state)) return toast('Compile the current source before adding a paragraph.');
  const file = state.project.main;
  const baselineBuildId = state.result.build_id;
  const generation = homeLauncher.generation;
  const ownsTarget = () => generation === homeLauncher.generation && context.view === state.view;
  const id = 'text-' + crypto.randomUUID().slice(0, 8);
  const request = { sources: clone(state.sources), main: file, file, action: 'append_paragraph', id, content, plain: true };
  try {
    const plan = await invoke('plan_text_object', { request });
    if (!ownsTarget()) return;
    await commitSources(plan.sources, {
      file,
      ownsTarget,
      operation: { kind: 'append_paragraph', content },
      expectedIdentity: context.identity,
      baselineBuildId
    });
  } catch (error) { if (ownsTarget()) toast(message(error)) }
}
function positionTextEditor() {
  const dialog = $('edit-dialog'); if (!dialog.open) return;
  const selected = state.dialog?.selection;
  const page = selected && state.view?.pages.find(page => page.number === selected.page);
  let target = null;
  if (page && [selected.x, selected.y, selected.width, selected.height, state.view.scale].every(Number.isFinite)) {
    const box = page.shell.getBoundingClientRect(), scale = state.view.scale;
    target = {
      left: box.left + selected.x * scale, top: box.top + selected.y * scale,
      right: box.left + (selected.x + selected.width) * scale, bottom: box.top + (selected.y + selected.height) * scale
    };
  }
  positionDialogNear(dialog, target);
}
function currentTextEditor(context) {
  return !!context && state.dialog === context && $('edit-dialog').open &&
    context.view === state.view && context.identity === sessionIdentity(state) &&
    context.client === state.client && context.generation === homeLauncher.generation &&
    (context.kind === 'paragraph' ? commands.can('add') : canvas.can('edit', context.selection));
}
function closeTextEditor(restore = true, submit = false){
  const dialog=$('edit-dialog'),context=state.dialog;
  const canRestore = restore && currentTextEditor(context);
  const before = document.activeElement;
  const owned = dialog.contains(before) || before === document.body;
  state.dialog = null;
  if (dialog.open) dialog.close();
  clearDialogPosition(dialog);
  $('edit-latex').removeAttribute('aria-disabled');
  if (!owned || !canRestore || state.opening || homeLauncher.onHome || document.querySelector('dialog[open]')) return;
  const {origin}=context,active=document.activeElement;
  // Native close may have restored the trigger. Leave other focus alone.
  if(active!==document.body&&active!==origin)return;
  if(!submit&&context.view===state.view&&origin?.isConnected&&origin!==document.body&&
      !origin.matches(':disabled')&&!origin.closest('[inert],[hidden],.hidden')&&origin.getClientRects().length){
    if(active!==origin)origin.focus({preventScroll:true});
    if(document.activeElement===origin)return;
  }
  // Apply can disable the trigger or retire its canvas page. Use the stable
  // preview region rather than trying to identify a replacement hit.
  surfaceElements.scroller.focus({preventScroll:true});
}
function showEditor(title, value, plain, locked = false) {
  clearDialogPosition($('edit-dialog'));
  $('edit-latex').removeAttribute('aria-disabled');
  $('protected-fields').replaceChildren(); $('protected-fields').classList.add('hidden');
  $('spacing-fields').replaceChildren(); $('spacing-fields').classList.add('hidden');
  $('literal-fields').replaceChildren(); $('literal-fields').classList.add('hidden'); $('edit-latex').classList.add('hidden'); $('edit-text').classList.remove('hidden'); $('plain-label').classList.remove('hidden');
  $('edit-help').textContent = plain ? 'Edit the visible text. Supported formatting is retained; the PDF shows the typeset result.' : 'Edit the selected LaTeX fragment. Keep the commands needed for its formatting.';
  applyTextInputAppearance($('edit-text'), { plain });
  $('edit-title').textContent = title; $('edit-text').value = value; $('plain').checked = plain; $('plain').disabled = locked; $('edit-dialog').showModal(); $('edit-text').focus();
  positionTextEditor();
}
function editDialogOwner(origin){
  return {origin,view:state.view,client:state.client,generation:homeLauncher.generation};
}
function watchPdfFocusReturn(controller,departure=null){
  const {signal}=controller,scroller=surfaceElements.scroller;
  const view=state.view,{scrollTop,scrollLeft}=scroller;
  const cancel=()=>controller.abort();
  // The one allowed transfer is from the retiring PDF control to the stable region.
  departure?.addEventListener('blur',event=>{if(event.relatedTarget!==scroller)cancel()},{once:true,signal});
  scroller.addEventListener('blur',cancel,{once:true,signal});
  scroller.addEventListener('scroll',()=>{
    if(state.view===view&&(scroller.scrollTop!==scrollTop||scroller.scrollLeft!==scrollLeft))cancel();
  },{passive:true,signal});
    document.addEventListener('pointerdown', cancel, { capture: true, signal });
    document.addEventListener('wheel', cancel, { capture: true, passive: true, signal });
    document.addEventListener('keydown', cancel, { capture: true, signal });
    window.addEventListener('blur', cancel, { signal });
  }
// A queued join or range deletion has no native history entry yet. Cancel
// just that command, leaving ordinary text and the document history intact.
function canCancelPdfCommand(context) {
  return !!context && inlineSessions.has(context) && !context.composing && !context.inFlight &&
    !context.surface.unmapped && (!!context.pendingAdjacentDelete ||
      !!context.pendingJoin && context.surface.value === context.entry.text);
}
function cancelPdfCommand(context) {
  clearTimeout(context.timer);
  context.timer = null;
  context.pendingAdjacentDelete = null;
  context.pendingJoin = null;
  if (!inlineDirty(context) && document.activeElement !== context.surface.element) closeInlineEdit(context);
  else updateControls();
}
async function undo(redo, owns) {
  if (!redo && canCancelPdfCommand(inlineEditContext)) {
    cancelPdfCommand(inlineEditContext);
    return;
  }
  pdfHistorySelection?.controller.abort();
  pdfHistorySelection = null;
  const departure = inlineEditContext?.surface.element;
  const restore = departure && document.activeElement === departure && $('auto').checked;
  const departureClient=state.client,departureRevision=state.revision;
  const departing=restore&&hasCurrentPdfCaret()?capturePdfHistoryCaret(inlineEditContext):null;
  const controller = restore ? new AbortController() : null;
  if (controller) watchPdfFocusReturn(controller, departure);
  let ready = false;
  try {
    ready = (!inlineEditContext || await finishInlineEdit({ current: owns })) && owns() &&
      state.client === departureClient && commands.can(redo ? 'redo' : 'undo');
  } finally {
    if (!ready) controller?.abort();
  }
  if (!ready) return;
  preliminary?.clear();
  state.mutating = true; editorReadOnly(); updateControls();
  try {
    await departureClient.flush();
    if (!owns() || state.client !== departureClient || !(redo ? state.canRedo : state.canUndo)) return;
    const before = clone(state.sources), snapshot = await departureClient.history(redo);
    const changed = Object.keys(snapshot.sources).find(name => snapshot.sources[name] !== before[name]);
    state.file = snapshot.selection?.file || changed || (snapshot.sources[state.file] !== undefined ? state.file : snapshot.main);
    state.lastHistory = 0; syncEditor(); sourceChanged(snapshot.revision);
    if (snapshot.selection) {
      const selections = [snapshot.selection, ...(snapshot.selection.secondary || [])].map(range => {
        const anchor = model.getPositionAt(range.anchor), head = model.getPositionAt(range.head);
        return {
          selectionStartLineNumber: anchor.lineNumber, selectionStartColumn: anchor.column,
          positionLineNumber: head.lineNumber, positionColumn: head.column
        };
      });
      state.suppress = true; editor.setSelections(selections); state.suppress = false;
      editor.revealPositionInCenter(model.getPositionAt(snapshot.selection.head));
      if (controller && !controller.signal.aborted && !snapshot.selection.secondary?.length &&
          document.activeElement === surfaceElements.scroller && state.mode === 'inline' && !homeLauncher.onHome) {
        const revision = snapshot.visualEntryRevision;
        if (departureClient === state.client && snapshot.revision === departureRevision + 1) {
          rememberPdfHistoryCaret(state.client, revision, redo ? 'before' : 'after', departing);
        }
        const remembered = pdfHistoryCarets.get(state.client)?.get(revision)?.[redo ? 'after' : 'before'];
        pdfHistorySelection = {
          controller,
          source: snapshot.selection,
          identity: sessionIdentity(state),
          client: state.client,
          focus: document.activeElement,
          proof: samePdfHistorySelection(remembered?.selection, snapshot.selection) ? remembered.proof : null,
        };
      }
    }
  } catch (error) { syncFailed(error) } finally {
    if (pdfHistorySelection?.controller !== controller) controller?.abort();
    state.mutating = false; editorReadOnly(); updateControls();
  }
}

async function restorePdfHistorySelection() {
  const restore = pdfHistorySelection, view = state.view;
  if (!restore) return;
  const current = () => pdfHistorySelection === restore && !restore.controller.signal.aborted && fresh() &&
    state.view === view && state.client === restore.client && sessionIdentity(state) === restore.identity &&
    state.mode === 'inline' && !homeLauncher.onHome && document.activeElement === restore.focus;
  try {
    if (!current()) return;
    const { inlineIndex: index } = view;
    const saved = literalPdfHistoryRange(index, restore.source);
    if (!saved) return;
    const head = restore.proof
      ? restoreProvenBidiCaret(index, saved.head, restore.proof)
      : reprojectRangePoint(index, saved.head);
    const anchor = reprojectRangePoint(index, saved.anchor);
    if (!anchor || !head) return;
    const page = head.row.line.page ?? head.entry.page;
    if (view.lazy) await view.ensurePage(page);
    if (!current() || !focusMappedPdfPoint(head, { reveal: anchor.entry === head.entry })) return;
    const context = inlineEditContext;
    if (context?.entry !== head.entry) return;
    if (anchor.entry !== head.entry || anchor.entry.multiPage) {
      paintPdfTextRange(context, anchor, head, saved.range);
    } else {
      context.surface.select(head.offset, head.row, anchor.offset, null, head.affinity);
      context.surface.drawSelection();
    }
  } catch {/* Keep the source selection if the view changed during repaint. */ }
  finally {
    if (pdfHistorySelection === restore) pdfHistorySelection = null;
    restore.controller.abort();
  }
}

function isPdfSelectionOnly(entry) { return !!(entry.multiPage || entry.readOnly) }
function inlineDirty(context) {
  return !!(context.previewRecovery || context.pendingJoin || context.pendingSplit || context.pendingContinuation || context.pendingAdjacentDelete || context.surface.value !== context.entry.text);
}
function hasInlineDrafts() {
  return !!inlineTransaction || [...inlineSessions].some(context => context.composing || inlineDirty(context));
}
function rememberDraftRecovery(context, text, start = context.entry.start) {
  const { file } = context.entry;
  context.previewRecovery = {
    client: state.client, revision: state.revision, file, start,
    source: state.sources[file], text
  };
}
function rawSourceIndex(source, offset) {
  let index = offset + (source.startsWith('\uFEFF') ? 1 : 0);
  for (const match of source.matchAll(/\r\n/gu)) {
    if (match.index >= index) break;
    index++;
  }
  return index;
}
function unchangedSiblingStart(entry, edited, source) {
  const before = entry.expected_source;
  if (before === source) return entry.start;
  if (!edited || edited.file !== entry.file || edited.expected_source !== before || typeof source !== 'string') return null;
  if (entry.start < edited.end && entry.end > edited.start) return null;
  // The committed plain edit must leave both sides of its original passage
  // byte-for-byte intact. The following passage moves by the editor offset delta.
  const prefix = before.slice(0, rawSourceIndex(before, edited.start));
  const suffix = before.slice(rawSourceIndex(before, edited.end));
  if (source.length < prefix.length + suffix.length || !source.startsWith(prefix) || !source.endsWith(suffix)) return null;
  return entry.end <= edited.start ? entry.start : entry.start + editorText(source).length - editorText(before).length;
}
function retainUnchangedSiblingDrafts(context, error, edited) {
  for (const sibling of inlineSessions) {
    if (sibling === context) continue;
    const { entry, surface } = sibling;
    if (isPdfSelectionOnly(entry) || surface.value === entry.text ||
      sibling.composing || sibling.previewRecovery || sibling.pendingJoin || sibling.pendingSplit ||
      sibling.pendingPlainSplit || sibling.pendingSoftBreak || sibling.pendingContinuation ||
      sibling.pendingAdjacentDelete || sibling.pendingPlainDelete || sibling.pendingReplacement) continue;
    const start = unchangedSiblingStart(entry, edited, state.sources[entry.file]);
    if (start === null) continue;
    rememberDraftRecovery(sibling, entry.text, start);
    sibling.error = message(error);
  }
}
function handleInlinePublicationFailure(context, error, submitted, plainText = null) {
  if (error instanceof CommittedPresentationFailure) {
    context.pendingAdjacentDelete = null;
    if (!context.composing && context.surface.value === submitted) {
      // The native history already owns this edit. Release its draft so an
      // ordinary Compile can refresh the preview from the committed source.
      closeInlineEdit(context);
    } else {
      if (plainText) rememberDraftRecovery(context, plainText);
      context.error = message(error);
    }
    retainUnchangedSiblingDrafts(context, error, plainText ? context.entry : null);
    return false;
  }
  context.error = message(error);
  return false;
}
document.addEventListener('selectionchange', () => {
  if (!inlineEditContext) return;
  const { surface } = inlineEditContext;
  inlineEditContext.lastSelection = surface.selection || inlineEditContext.lastSelection;
  if (!pdfTextRange) surface.drawSelection();
  updatePdfInputCommands();
});

function closeInlineEdit(context) {
  if (!inlineSessions.delete(context)) return;
  if (pdfEditMenu.owner === context.surface.element) pdfEditMenu.hide(false);
  clearTimeout(context.compositionEnd);
  if (pdfTextRange?.owner === context) clearPdfTextRange();
  clearTimeout(context.timer);
  clearTimeout(context.compositionEnd);
  const node = context.surface.element;
  node.removeEventListener('compositionstart', context.onCompositionStart);
  node.removeEventListener('compositionend', context.onCompositionEnd);
  node.onblur = node.onfocus = node.oninput = node.onkeydown = null;
  node.oncopy = node.oncut = node.onpaste = node.onbeforeinput = null;
  if(document.activeElement===node&&!homeLauncher.onHome)surfaceElements.scroller.focus({preventScroll:true});
  context.surface.dispose();
  if (node.id === 'inline-text') { node.hidden = true; node.replaceChildren() } else node.remove();
  if (inlineEditContext === context) inlineEditContext = [...inlineSessions].at(-1) || null;
  editorReadOnly(); updateControls();
}

function openInlineEdit(line, page, x, { extend = false, drag = false, word = false, verticalX = null } = {}) {
  if (!(fresh() || inlineTransaction && state.revision === state.compiled) || state.mode !== 'inline') return;
  const index = state.view.inlineIndex, mapped = inlineLineItemAt(index, line, x);
  if (!mapped) return toast(index?.error || 'This text is read-only in the PDF. Ctrl+click to find its source line.');
  const { entry, row } = mapped;
  if (!Number.isFinite(x)) return;
  if (verticalX === null && !row.line.segment && row.line.originalLine && x < row.line.x) {
    if (row.line.prefixLength) return toast('This text is read-only in the PDF. Ctrl+click to find its source line.');
    return toast(entry.listItem
      ? 'Ctrl+click to find the list item in the source.'
      : 'Ctrl+click to find the heading source.');
  }
  const active = inlineEditContext;
  const previous = pdfTextRange?.owner === active && pdfTextRange?.view === state.view &&
    pdfTextRange?.revision === state.revision ? pdfTextRange : null;
  let originalAnchor;
  if (extend && !word && active && document.activeElement === active.surface.element && fresh() && !hasInlineDrafts()) {
    const anchorOffset = previous?.anchor.offset ?? active.surface.selection?.anchor;
    if (Number.isInteger(anchorOffset)) {
      const anchor = previous?.anchor ?? { entry: active.entry, offset: anchorOffset, row: active.surface.rowAt(anchorOffset) };
      if (anchor.entry !== entry || entry.multiPage) {
        const head = rangePointAtRow(entry, row, x);
        const range = head && inlineRangeParts(index, anchor, head);
        if (range) paintPdfTextRange(active, anchor, head, range);
        else toast('These passages cannot be selected together.');
        return true;
      }
      originalAnchor = anchorOffset;
    }
  }
  clearPdfTextRange();
  let context = [...inlineSessions].find(c => c.entry === entry);
  if (!context) {
    const template = $('inline-text'), node = template.hidden ? template : template.cloneNode(false);
    node.contentEditable = 'false';
    if (node !== template) { node.removeAttribute('id'); surfaceElements.scroller.append(node) }
    node.hidden = false;
    const selectionOnly = isPdfSelectionOnly(entry);
    node.tabIndex = -1;
    node.setAttribute('aria-readonly', String(!!selectionOnly));
    node.setAttribute('aria-describedby','pdf-typing-keys');
    node.setAttribute('aria-keyshortcuts',(selectionOnly?'':'Tab ')+'Shift+Tab F6 Shift+F10 Control+Shift+Enter');
    node.setAttribute('aria-controls','pdf-edit-menu');
    node.setAttribute('aria-haspopup','menu');
    const surface = new InlineSurface(node);
    context = { entry, surface, error: '', composing: false };
    inlineSessions.add(context);
    surface.initialize(entry);
    surface.position(page, entry, state.view.scale, surfaceElements.scroller);
    const ownsInput = () => inlineSessions.has(context) && document.activeElement === node;
    let draftKey = null;
    let draftInput = null;
    let latestDraftFeedback = null;
    let compositionEndNeedsBlur = false, finalCompositionText = null, sameHostCompositionInput = null;
    const matchesFinalCompositionInput = event => event.isTrusted && event.inputType === 'insertText' &&
      context.composing && context.compositionEnd != null && finalCompositionText !== null &&
      event.data === finalCompositionText && (!compositionEndNeedsBlur || context.compositionBlurred);
    const acceptsInput = event => ownsInput() || inlineSessions.has(context) && context.composing &&
      event.isTrusted && (event.isComposing || event.inputType === 'insertFromComposition' || matchesFinalCompositionInput(event));
    const releaseInput = () => {
      // Moving focus to a PDF hit can leave the browser selection in this
      // draft. Keep its DOM for Save and reopening, but disable native edits.
      const selection = document.getSelection();
      if (selection && node.contains(selection.anchorNode) && node.contains(selection.focusNode))
        selection.removeAllRanges();
      node.contentEditable = 'false';
    };
    const restoreVirtualDraft = () => {
      const { page, scale } = surface, { entry, lastSelection } = context;
      surface.initialize(entry);
      surface.position(page, entry, scale, surfaceElements.scroller);
      if (lastSelection && document.activeElement === node)
        surface.select(lastSelection.head, surface.rowAt(lastSelection.head), lastSelection.anchor);
      if (!pdfTextRange) surface.drawSelection();
    };
    node.onbeforeinput = event => {
      const key = draftKey;
      draftKey = null;
      draftInput = null;
      context.selectionInput = null;
      if (!acceptsInput(event)) { event.preventDefault(); return }
      if (!event.isComposing && !context.composing) capturePdfDraftSelection(context);
      if (selectionOnly || (surface.unmapped && !context.composing) || context.pendingAdjacentDelete || pdfTextRange?.owner === context) {
        event.preventDefault(); return;
      }
      if (key && event.isTrusted && event.inputType === 'insertText' && event.data === key.text &&
        !event.isComposing && !context.composing) {
        draftInput = key;
      }
      if (!event.isTrusted || event.inputType !== 'insertText' || !event.data || event.isComposing ||
        context.composing || !fresh() || hasInlineDrafts()) return;
      const selection = selectedInlineText(context);
      const change = selection && planPlainParagraphChange(context.entry, selection, { replacement: event.data });
      if (change) context.selectionInput = { entry: context.entry, selection, change, identity: sessionIdentity(state) };
    };
    node.oninput = event => {
      const key = draftInput;
      draftInput = null;
      latestDraftFeedback = null;
      context.diagnosticDraft = null;
      if (!acceptsInput(event)) return;
      if (matchesFinalCompositionInput(event)) finalCompositionText = null;
      if (context.composing && event.isTrusted && event.isComposing && event.inputType === 'insertCompositionText') {
        context.trustedCompositionInput = event.data ?? '';
        sameHostCompositionInput = ownsInput() ? { data: event.data, createdAt: event.timeStamp, observedAt: performance.now() } : null;
      }
      const captured = context.selectionInput;
      context.selectionInput = null;
      if (pdfTextRange?.owner === context || context.virtualComposition) {
        if (!event.isComposing && !context.composing) restoreVirtualDraft();
        return;
      }
      surface.verticalX = null;
      const trace = key && event.isTrusted && event.inputType === 'insertText' && event.data === key.text &&
        !event.isComposing && !context.composing && ownsInput() ?
        diagnostics.begin('pdf-draft-feedback', key.timeStamp) : null;
      const previousText = trace ? surface.boundaryText : null;
      trace?.mark('input-received');
      try {
        surface.refresh();
      } catch (error) {
        trace?.finish(performanceOutcome(error));
        throw error;
      }
      if (trace) {
        const text = surface.boundaryText;
        if (text === previousText) {
          trace.finish('unchanged');
        } else {
          const { client, revision, view } = state;
          const { entry } = context;
          const scale = view?.scale;
          latestDraftFeedback = trace;
          if (text !== entry.text) {
            context.diagnosticDraft = { timeStamp: key.timeStamp, entry, text };
          }
          trace.mark('feedback-updated');
          trace.finish('feedback', {
            paint: true,
            isCurrent: () => latestDraftFeedback === trace && ownsInput() && !homeLauncher.onHome &&
              state.mode === 'inline' && state.client === client && state.revision === revision &&
              state.view === view && view?.scale === scale && context.entry === entry &&
              surface.boundaryText === text,
          });
        }
      }
      if (surface.value === context.entry.text) {
        context.historyBefore = null;
        context.pendingPlainDelete = null;
        context.pendingPlainSplit = null;
        context.pendingContinuation = null;
      }
      else if (context.pendingPlainDelete && !context.inFlight && !event.isComposing && !context.composing) {
        // Resolve repeat deletions against the caret when the draft changed,
        // independent of where the user moves the caret before compilation.
        context.pendingPlainDelete = extendPlainParagraphDelete(context.entry, context.pendingPlainDelete,
          surface.value, surface.selection);
      }
      if (surface.value.split('\n').length <= context.entry.text.split('\n').length) {
        context.pendingSoftBreak = false;
        context.pendingSplit = null;
      }
      if (!event.isComposing && !context.composing) {
        if (captured && event.inputType === 'insertText' && event.data === captured.change.replacement &&
          context.entry === captured.entry && sessionIdentity(state) === captured.identity && surface.value === captured.change.text) {
          const { entry, selection, change } = captured;
          context.pendingReplacement = { entry, selection, change };
        } else if (!context.inFlight && context.pendingReplacement?.change.text !== surface.value) {
          extendInlineReplacement(context);
        }
        queueInlineEdit(context);
      }
    };
    context.onCompositionStart = event => {
      if (event?.isTrusted === false || !ownsInput()) return;
      draftKey = null;
      draftInput = null;
      latestDraftFeedback = null;
      context.diagnosticDraft = null;
      context.trustedCompositionInput = null;
      sameHostCompositionInput = null;
      context.compositionBlurred = false;
      finalCompositionText = null;
      context.selectionInput = null;
      capturePdfDraftSelection(context);
      clearTimeout(context.compositionEnd); context.compositionEnd = null;
      const baselineCurrent = fresh() || inlineTransaction && state.revision === state.compiled;
      const selection = event?.isTrusted && !selectionOnly && !pdfTextRange && baselineCurrent &&
        !inlineDirty(context) && state.sources[context.entry.file] === context.entry.expected_source ?
        surface.selection : null;
      context.compositionSelection = selection ?
        { selection, entry: context.entry, identity: sessionIdentity(state) } : null;
      context.composing = true;
      context.virtualComposition = selectionOnly || !!context.pendingAdjacentDelete || pdfTextRange?.owner === context;
      clearTimeout(context.timer); context.timer = null;
      updateControls();
    };
    context.onCompositionEnd = event => {
      if (!context.composing) return;
      const data = event?.data, cancelled = data === '';
      const corroboratedCancellation = cancelled && context.trustedCompositionInput === '';
      const input = sameHostCompositionInput;
      // Blink can queue the final input and compositionend together. The end
      // has the host window and is created after the trusted input event but
      // before its delivery. A later event echoing preedit has no such evidence.
      const sameHostCompletion = event?.isTrusted === false && !!data && ownsInput() &&
        event.view === node.ownerDocument.defaultView && input?.data === data &&
        input.createdAt <= event.timeStamp && event.timeStamp <= input.observedAt;
      const requiresBlur = !event?.isTrusted && !corroboratedCancellation && !sameHostCompletion;
      // Keep the separate focus-handoff path for completion during trusted blur.
      if (requiresBlur && (!data || data !== context.trustedCompositionInput ||
        context.compositionEnd != null && !compositionEndNeedsBlur)) return;
      // Chromium can send the final input event after compositionend.
      clearTimeout(context.compositionEnd);
      compositionEndNeedsBlur = requiresBlur;
      // The final trusted insertion can reach this host after focus has moved.
      // Match it to the pending completion rather than accepting later input here.
      finalCompositionText = data || null;
      context.compositionEnd = setTimeout(() => {
        context.compositionEnd = null;
        finalCompositionText = null;
        if (!inlineSessions.has(context)) return;
        if (sameHostCompletion && sameHostCompositionInput !== input) return;
        if (requiresBlur && (!context.compositionBlurred || ownsInput() || data !== context.trustedCompositionInput)) return;
        context.composing = false;
        context.trustedCompositionInput = null;
        sameHostCompositionInput = null;
        context.compositionBlurred = false;
        if (!ownsInput() || surface.unmapped) {
          releaseInput();
        }
        const request = context.compileAfterComposition;
        context.compileAfterComposition = null;
        const resume = ownsDeferredCompile(request);
        const original = context.compositionSelection;
        context.compositionSelection = null;
        if (surface.unmapped) {
          if (inlineDirty(context)) {
            surface.refresh();
            updateControls();
          } else {
            closeInlineEdit(context);
          }
          return;
        }
        if (context.virtualComposition) {
          context.virtualComposition = false;
          restoreVirtualDraft();
          updateControls();
          if (resume) return compile();
          return;
        }
        if (original && original.entry === context.entry && original.identity === sessionIdentity(state) &&
          state.sources[original.entry.file] === original.entry.expected_source) {
          const { selection, entry } = original;
          const start = Math.min(selection.anchor, selection.head), end = Math.max(selection.anchor, selection.head);
          const retained = entry.text.slice(0, start) + entry.text.slice(end);
          if (cancelled && (surface.value === retained || surface.value === entry.text)) {
            context.lastSelection = selection;
            restoreVirtualDraft();
          } else {
            const replacement = insertedAtInlineChange(retained, surface.value, start);
            const change = replacement ? planPlainParagraphChange(entry, selection, { replacement }) : null;
            if (change?.text === surface.value) context.pendingReplacement = { entry, selection, change };
          }
        }
        surface.refresh();
        if (resume) { updateControls(); return compile() }
        if (!inlineDirty(context) && !context.inFlight && document.activeElement !== node) {
          closeInlineEdit(context);
          return;
        }
        queueInlineEdit(context);
      }, 0);
    };
    // Chromium exposes these events through EventTarget listeners.
    node.addEventListener('compositionstart', context.onCompositionStart);
    node.addEventListener('compositionend', context.onCompositionEnd);
    node.onfocus = () => {
      context.compositionBlurred = false;
      if (!selectionOnly && !surface.unmapped) {
        node.contentEditable = 'plaintext-only';
      }
      inlineEditContext = context; updateControls();
    };
    node.onblur = event => {
      draftKey = null;
      draftInput = null;
      latestDraftFeedback = null;
      if (context.composing && event?.isTrusted) context.compositionBlurred = true;
      context.selectionInput = null;
      if (pdfTextRange?.owner === context) clearPdfTextRange();
      context.lastSelection = surface.selection || context.lastSelection;
      surface.clearSelection();
      // Let a composition that began here finish before disabling its host.
      if (!context.composing) releaseInput();
      updatePdfInputCommands();
      // Pointer focus can move to another passage while verification is pending.
      const epoch = state.buildEpoch;
      setTimeout(() => {
        if (!inlineSessions.has(context) || node.contains(document.activeElement) || context.composing || context.inFlight) {
          return;
        }
        if (!inlineDirty(context)) {
          closeInlineEdit(context);
        } else if (!context.error && state.buildEpoch === epoch) {
          queueInlineEdit(context);
        }
      }, 0);
    };
    node.onkeydown = event => {
      draftKey = diagnostics.isEnabled() && event.isTrusted && !event.defaultPrevented &&
        !event.isComposing && !context.composing && !event.ctrlKey && !event.metaKey &&
        !event.altKey && event.key.length === 1 && ownsInput() ?
        { text: event.key, timeStamp: event.timeStamp } : null;
      const result = inlineKeydown(event, context);
      if (event.defaultPrevented || result === false) draftKey = null;
      return result;
    };
    node.oncopy = event => copyInlineText(event, context);
    node.oncut = event => cutInlineText(event, context);
    node.onpaste = event => pasteInlineText(event, context);
  }
  inlineEditContext = context;
  if (entry.multiPage && context.surface.page !== page) context.surface.position(page, entry, state.view.scale, surfaceElements.scroller);
  const clusters = context.surface.mappedRow?.(row)?.clusters ?? row.clusters;
  const point = clusters ? bidiCaretAtX(clusters, x) : null;
  const offset = point?.offset ?? context.surface.offsetAt(row, x);
  if (offset === null) return;
  const { surface } = context;
  if (word && context.composing) return;
  const range = word ? surface.wordAt(row, x) : null;
  const head = range?.end ?? Math.min(offset, surface.value.length);
  const anchor = range?.start ?? originalAnchor ?? (extend && document.activeElement === surface.element ? surface.selection?.anchor : undefined) ?? head;
  const affinity = point?.offset === head ? point.affinity : null;
  surface.select(head, row, anchor, verticalX, affinity);
  if (entry.multiPage && anchor !== head) {
    const start = { entry, offset: anchor, row: surface.rowAt(anchor) }, end = { entry, offset: head, row: surface.rowAt(head) };
    const selection = inlineRangeParts(index, start, end);
    if (selection) paintPdfTextRange(context, start, end, selection, { reveal: false });
  } else surface.drawSelection();
  editorReadOnly(); updateControls();
  if (!drag) return true;
  const initialView = state.view, initialRevision = state.revision;
  const mappedPages = new WeakMap();
  const origin = { entry, offset: anchor, row, ...(anchor === head ? { affinity } : {}) };
  let lastHead = head, lastRow = row, lastAffinity = affinity;
  return (x, y, destination = page) => {
    if (state.view !== initialView || !inlineSessions.has(context) || context.entry !== entry ||
      state.revision !== initialRevision || state.opening || state.mode !== 'inline' ||
      state.previewZooming || document.activeElement !== surface.element) return false;
    const rows = surface.draftRows || entry.rowsByPage?.get(page.number) || entry.rows;
    const distance = row => Math.abs(y - (row.line.y + row.line.height / 2));
    const target = destination === page ? rows.reduce((nearest, row) => distance(row) < distance(nearest) ? row : nearest) : null;
    if (!surface.draftRows && fresh() && !hasInlineDrafts()) {
      if (!mappedPages.has(destination)) mappedPages.set(destination,
        (destination.lines || []).flatMap(line => inlineLineItems(index, line)));
      const neighbor = mappedPages.get(destination).reduce((nearest, hit) =>
        !nearest || distance(hit.row) < distance(nearest.row) ? hit : nearest, target ? { entry, row: target } : null);
      if (neighbor && (neighbor.entry !== entry || entry.multiPage)) {
        const end = rangePointAtRow(neighbor.entry, neighbor.row, x), previous = pdfTextRange?.owner === context ? pdfTextRange : null;
        if (end && previous && end.row === previous.head.row && end.offset === previous.head.offset &&
          end.affinity === previous.head.affinity) return true;
        const selection = end && inlineRangeParts(index, origin, end);
        if (selection) paintPdfTextRange(context, origin, end, selection, { reveal: false });
        // A drag may stop at a structural boundary between two source ranges.
        if (selection || previous) return true;
      }
    }
    if (!target) return true;
    if (pdfTextRange?.owner === context) {
      clearPdfTextRange();
      lastHead = null;
    }
    const caret = target.clusters ? bidiCaretAtX(target.clusters, x) : null;
    const offset = caret?.offset ?? surface.offsetAt(target, x);
    if (offset !== null) {
      const next = Math.min(offset, surface.value.length);
      const affinity = caret?.offset === next ? caret.affinity : null;
      if (next !== lastHead || target !== lastRow || affinity !== lastAffinity) {
        lastHead = next; lastRow = target; lastAffinity = affinity;
        surface.select(next, target, anchor, null, affinity);
        surface.drawSelection();
      }
    }
    return true;
  };
}

function revealInlineRow(page, line) {
  const scroller = surfaceElements.scroller, viewport = scroller.getBoundingClientRect();
  const top = page.shell.getBoundingClientRect().top + line.y * state.view.scale;
  const bottom = top + line.height * state.view.scale;
  if (top < viewport.top) scroller.scrollTop += Math.floor(top - viewport.top);
  else if (bottom > viewport.bottom) scroller.scrollTop += Math.ceil(bottom - viewport.bottom);
}

function pdfSourceSelection(entry, selection) {
  if (!selection) return null;
  const anchor = sourceCaretForPdfPoint({ entry, offset: selection.anchor });
  const head = sourceCaretForPdfPoint({ entry, offset: selection.head });
  return anchor && head ? { file: entry.file, anchor: anchor.position, head: head.position } : null;
}
function collapsedSelection(offset) { return { anchor: offset, head: offset } }
function samePdfHistorySelection(a,b){
  return !!(a&&b&&!b.secondary?.length&&a.file===b.file&&a.anchor===b.anchor&&a.head===b.head);
}
function rememberPdfHistoryCaret(client,revision,side,caret){
  if(revision===undefined||!caret)return;
  let history=pdfHistoryCarets.get(client);
  if(!history){history=new Map();pdfHistoryCarets.set(client,history)}
  const entry=history.get(revision)??{};
  if(entry[side]&&!samePdfHistorySelection(entry[side].selection,caret.selection))return;
  entry[side]=caret;
  history.set(revision,entry);
  if(history.size>120)history.delete(history.keys().next().value);
}
function capturePdfHistoryCaret({entry,surface},selection=surface.selection,source=pdfSourceSelection(entry,selection)){
  if(!source)return null;
  const {head}=selection;
  const proof=provenBidiCaret(state.view?.inlineIndex,{entry,offset:head,row:surface.rowAt(head),affinity:surface.affinityAt(head)});
  return proof?{selection:source,proof}:null;
}
function capturePdfDraftSelection(context, selection = context.surface.selection) {
  if (!selection || inlineDirty(context) || context.inFlight) return;
  const source=pdfSourceSelection(context.entry,selection);
  context.historyBefore={entry:context.entry,selection:source,caret:capturePdfHistoryCaret(context,selection,source)};
}
function selectedInlineText(context) {
  const selection = context.surface.selection;
  if (!selection || selection.anchor === selection.head) return null;
  const value = context.surface.value;
  const start = Math.min(selection.anchor, selection.head), end = Math.max(selection.anchor, selection.head);
  if (start < 0 || end > value.length) return null;
  const boundaries = context.surface.caretBoundaries;
  if (boundaries && (!boundaries.has(start) || !boundaries.has(end))) return null;
  return { ...selection, value, text: value.slice(start, end) };
}

function clearPdfTextRange() {
  if (!pdfTextRange) return;
  for (const { element } of pdfTextRange.layers.values()) element.remove();
  pdfTextRange = null;
  updateControls();
}

function drawPdfRangeLayer(element, rows, from, to, scale) {
  const marks = [];
  for (const row of rows) {
    const start = Math.max(row.start, from), end = Math.min(row.end, to);
    if (end > start) marks.push(inlineSelectionMark(document, row, start, end, scale));
  }
  element.replaceChildren(...marks);
}

function restoreInlineRangePage(view, page) {
  if (state.view !== view) return;
  const current = pdfTextRange;
  if (!current) {
    const surface = inlineEditContext?.surface;
    if (state.revision === state.compiled && surface?.page === page && document.activeElement === surface.element)
      surface.drawSelection();
    return;
  }
  if (current.view !== view || current.revision !== state.revision || current.scale !== view.scale) return;
  drawPdfRangePage(current, page);
}

function releaseInlineRangePage(view, page) {
  const current = pdfTextRange;
  if (state.view !== view || current?.view !== view) return;
  for (const { rows } of current.partsByPage.get(page.number) || []) {
    current.layers.get(rows[0])?.element.remove();
    current.layers.delete(rows[0]);
  }
}

// Reuse unchanged highlights during selection. Recompute them on a paint
// callback because PDF fonts can have settled since the last measurement.
function drawPdfRangePage(current, page, reusable = null) {
  for (const { rows, from, to } of current.partsByPage.get(page.number) || []) {
    const key = rows[0], old = reusable?.get(key);
    let layer = old?.from === from && old.to === to ? old : current.layers.get(key);
    if (!layer) {
      const element = document.createElement('div');
      element.className = 'pdf-typing-selection';
      element.setAttribute('aria-hidden', 'true');
      layer = { element, from, to };
    }
    if (layer !== old) drawPdfRangeLayer(layer.element, rows, from, to, current.scale);
    if (layer.element.parentNode !== page.shell) page.shell.append(layer.element);
    current.layers.set(key, layer);
  }
}

function paintPdfTextRange(context, anchor, head, range, { reveal = true } = {}) {
  if (anchor.entry === head.entry && anchor.offset === head.offset) {
    clearPdfTextRange();
    focusMappedPdfPoint(head, { reveal });
    return;
  }
  const { view, revision } = state, layers = new Map(), partsByPage = new Map();
  const previous = pdfTextRange;
  const reusable = previous?.view === view && previous.revision === revision && previous.scale === view.scale;
  if (previous?.owner !== context) context.surface.clearSelection();
  for (const { entry, from, to } of range.parts) {
    if (to <= from) continue;
    const pages = entry.rowsByPage || [[entry.page, entry.rows]];
    for (const [number, rows] of pages) {
      if (!rows.some(row => row.start < to && from < row.end)) continue;
      if (!partsByPage.has(number)) partsByPage.set(number, []);
      partsByPage.get(number).push({ rows, from, to });
    }
  }
  const current = { owner: context, view, revision, scale: view.scale, anchor, head, range, layers, partsByPage };
  for (const number of partsByPage.keys()) {
    const page = view.pages[number - 1];
    if (page && (!view.lazy || page.paintedVersion >= 0)) drawPdfRangePage(current, page, reusable ? previous.layers : null);
  }
  for (const [key, old] of previous?.layers || []) {
    if (layers.get(key) !== old) old.element.remove();
  }
  pdfTextRange = current;
  const row = head.row || head.entry.rows.find(row => row.start <= head.offset && head.offset <= row.end) || head.entry.rows.at(-1);
  const page = view.pages[(row.line.page ?? head.entry.page) - 1];
  if (reveal && page && row) revealInlineRow(page, row.line);
  updateControls();
}

function capturePdfSelection() {
  const context = inlineEditContext;
  if (!hasCurrentPdfCaret() || !fresh() || context.surface.element !== document.activeElement) return null;
  const { surface, entry } = context, own = surface.selection;
  if (!own) return null;
  const caret = {
    entry, offset: own.head, row: surface.rowAt(own.head),
    affinity: surface.affinityAt(own.head)
  };
  const range = pdfTextRange?.owner === context && pdfTextRange.view === state.view && pdfTextRange.revision === state.revision
    ? { anchor: pdfTextRange.anchor, head: pdfTextRange.head } : null;
  return { view: state.view, caret, anchor: { entry, offset: own.anchor }, range };
}

function restorePdfSelection(saved) {
  const index = state.view.inlineIndex;
  if (!index) return;
  const caret = reprojectRangePoint(index, saved.caret);
  const anchor = reprojectRangePoint(index, saved.anchor);
  if (!caret || !anchor) return;
  let start, end, range;
  if (saved.range) {
    start = reprojectRangePoint(index, saved.range.anchor);
    end = reprojectRangePoint(index, saved.range.head);
    range = start && end && inlineRangeParts(index, start, end);
    if (!range) return;
  }
  if (!focusMappedPdfPoint(caret, { reveal: !range }) || inlineEditContext?.entry !== caret.entry) return;
  if (range) paintPdfTextRange(inlineEditContext, start, end, range);
  else {
    const { surface } = inlineEditContext;
    surface.select(caret.offset, caret.row, anchor.offset, null, caret.affinity);
    surface.drawSelection();
  }
}

function focusMappedPdfPoint(point, { reveal = true } = {}) {
  const { entry, offset } = point;
  const placement = currentRangeCaret(state.view?.inlineIndex, point);
  if (!placement) return false;
  const { row, x, affinity } = placement;
  const page = state.view.pages.find(page => page.number === (row.line.page ?? entry.page));
  if (!page || !openInlineEdit(row.line, page, x) || inlineEditContext?.entry !== entry) return false;
  const { surface } = inlineEditContext;
  surface.select(offset, row, offset, point.column ?? null, affinity);
  surface.drawSelection();
  if (reveal) revealInlineRow(page, row.line);
  return true;
}

function ownsPdfPointerRange(attempt){
  return pdfPointerRange===attempt&&state.mode==='inline'&&!homeLauncher.onHome&&!closingTabs&&
    state.client===attempt.client&&state.revision===attempt.revision&&state.view===attempt.view&&
    attempt.view.scale===attempt.scale&&fresh()&&!hasInlineDrafts();
}
function clearPdfPointerRange(){
  const attempt=pdfPointerRange;
  pdfPointerRange=null;
  attempt?.controller.abort();
  pdfRangeButton.setAttribute('aria-pressed','false');
}
function togglePdfPointerRange(){
  if(pdfPointerRange){clearPdfPointerRange();updateControls();return}
  if(pdfRangeButton.disabled||document.querySelector('dialog[open]'))return;
  const controller=new AbortController(),{signal}=controller;
  const attempt={controller,client:state.client,revision:state.revision,view:state.view,scale:state.view.scale,
    anchor:null,context:null,placing:false};
  pdfPointerRange=attempt;
  const cancel=()=>{if(pdfPointerRange===attempt){clearPdfPointerRange();updateControls()}};
  pdfRangeButton.focus({preventScroll:true});
  if(document.activeElement!==pdfRangeButton){cancel();return}
  pdfRangeButton.setAttribute('aria-pressed','true');
  pdfRangeButton.addEventListener('blur',()=>{if(!attempt.placing)cancel()},{once:true,signal});
  document.addEventListener('pointerdown',event=>{
    if(event.target!==pdfRangeButton&&!surfaceElements.scroller.contains(event.target))cancel();
  },{capture:true,signal});
  document.addEventListener('keydown',event=>{
    if(event.target===pdfRangeButton&&(event.key==='Enter'||event.key===' '))return;
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();cancel();toast('Range selection canceled.');
    }else cancel();
  },{capture:true,signal});
  window.addEventListener('blur',cancel,{signal});
  updateControls();
}
function pickPdfPointerRange(line,page,x){
  const attempt=pdfPointerRange;
  if(!attempt)return;
  if(!ownsPdfPointerRange(attempt)||document.querySelector('dialog[open]')){
    clearPdfPointerRange();updateControls();return;
  }
  const {view,anchor,context}=attempt,index=view.inlineIndex;
  if(view.pages[page.number-1]!==page||!page.shell.isConnected)return;
  const mapped=inlineLineItemAt(index,line,x);
  const point=mapped&&Number.isFinite(x)&&x>=mapped.row.line.x&&!mapped.entry.repeatedText&&
    mapped.entry.expected_source===state.sources[mapped.entry.file]&&rangePointAtRow(mapped.entry,mapped.row,x);
  if(!point)return toast('Choose text that maps to a unique source passage.');
  if(!anchor){
    if(document.activeElement!==pdfRangeButton){clearPdfPointerRange();updateControls();return}
    attempt.placing=true;
    let placed=false;
    try{placed=focusMappedPdfPoint(point,{reveal:false})}
    finally{attempt.placing=false}
    if(!placed||!ownsPdfPointerRange(attempt)){
      clearPdfPointerRange();updateControls();return toast('Could not place the start of the range.');
    }
    attempt.anchor=point;attempt.context=inlineEditContext;
    const {signal}=attempt.controller;
    attempt.context.surface.element.addEventListener('blur',()=>{
      if(pdfPointerRange===attempt){clearPdfPointerRange();updateControls()}
    },{once:true,signal});
    updateControls();return;
  }
  if(inlineEditContext!==context||document.activeElement!==context.surface.element){
    clearPdfPointerRange();updateControls();return;
  }
  const range=inlineRangeParts(index,anchor,point);
  if(!range||range.parts.some(({entry})=>entry.repeatedText))return toast('These passages cannot be selected together.');
  clearPdfPointerRange();
  if(anchor.entry===point.entry&&!point.entry.multiPage){
    context.surface.select(point.offset,point.row,anchor.offset,null,point.affinity);
    context.surface.drawSelection();
    if(range.text)toast('Text selected. Use Copy or press Escape.');
  }else paintPdfTextRange(context,anchor,point,range,{reveal:false});
  updateControls();
}

function visualRangeEdge(entry, row, anchor, head, step) {
  if (!row?.clusters || row.start > Math.min(anchor, head) || Math.max(anchor, head) > row.end) return null;
  const edge = bidiRangeEdge(row.clusters, anchor, head, step);
  return edge ? { ...edge, entry, row } : null;
}

function handlePdfRangeKey(event, context) {
  const selected = pdfTextRange?.owner === context ? pdfTextRange : null;
  const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
  const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  const word = horizontal && event.ctrlKey && !event.metaKey && !event.altKey;
  if (selected && (selected.view !== state.view || selected.revision !== state.revision)) {
    clearPdfTextRange();
    return false;
  }
  if ((!horizontal && !vertical) || (!plain && !word)) return false;
  if (!event.shiftKey) {
    if (selected) {
      event.preventDefault();
      const { entry, offset, row } = selected.head;
      const anchor = selected.anchor;
      const visual = horizontal && !word && anchor.entry === entry && (!anchor.row || anchor.row === row)
        ? visualRangeEdge(entry, row, anchor.offset, offset, event.key === 'ArrowLeft' ? -1 : 1)
        : null;
      const rtl = isRTLLine((row || entry.rows.find(line => line.start <= offset && offset <= line.end))?.line);
      const start = vertical ? event.key === 'ArrowUp' : event.key === (rtl ? 'ArrowRight' : 'ArrowLeft');
      const point = visual ?? (start ? selected.range.start : selected.range.end);
      clearPdfTextRange();
      focusMappedPdfPoint(point);
      return true;
    }
    const index = state.view?.inlineIndex;
    const mapOwnRow = isPdfSelectionOnly(context.entry) || !!context.entry.bidiLayout;
    if ((!word && !mapOwnRow) || !index || !fresh() || hasInlineDrafts()) return false;
    const { surface, entry } = context, selection = surface.selection;
    if (!selection) return false;
    const row = surface.rowAt?.(selection.head) || entry.rows[0];
    const rtl = isRTLLine(row?.line);
    const step = event.key === (vertical ? 'ArrowUp' : !row?.clusters && rtl ? 'ArrowRight' : 'ArrowLeft') ? -1 : 1;
    const visualHorizontal = horizontal && !!row?.clusters;
    if (selection.anchor !== selection.head) {
      if (!visualHorizontal) return false;
      const edge = visualRangeEdge(entry, row, selection.anchor, selection.head, step);
      if (!edge) return false;
      event.preventDefault();
      focusMappedPdfPoint(edge);
      return true;
    }
    const point = { entry, offset: selection.head, row, affinity: surface.affinityAt(selection.head) };
    if (!mapOwnRow && selection.head !== (step < 0 ? 0 : entry.text.length)) return false;
    const target = pdfArrowPoint(index, point, step, { vertical, word, column: surface.verticalX });
    if (!target || target.entry === entry && !mapOwnRow || !focusMappedPdfPoint(target)) {
      if (visualHorizontal) event.preventDefault();
      return visualHorizontal;
    }
    event.preventDefault();
    return true;
  }
  const index = state.view?.inlineIndex;
  if (!index || !fresh() || hasInlineDrafts()) return false;
  const own = context.surface.selection;
  if (!selected && !own) return false;
  const head = selected?.head ?? { entry: context.entry, offset: own.head, row: context.surface.rowAt?.(own.head), affinity: context.surface.affinityAt(own.head) };
  const anchor = selected?.anchor ?? { entry: context.entry, offset: own.anchor };
  const rtl = isRTLLine(head.row?.line || head.entry.rows[0].line);
  const step = event.key === (vertical ? 'ArrowUp' : !head.row?.clusters && rtl ? 'ArrowRight' : 'ArrowLeft') ? -1 : 1;
  if (horizontal && !word && !selected && !isPdfSelectionOnly(head.entry) && !head.row?.clusters &&
    head.offset !== (step < 0 ? 0 : head.entry.text.length)) return false;
  const next = pdfArrowPoint(index, head, step, { vertical, word, column: head.column ?? context.surface.verticalX });
  const range = next && inlineRangeParts(index, anchor, next);
  if (!range) {
    const visualHorizontal = horizontal && !!head.row?.clusters;
    if (selected || visualHorizontal) event.preventDefault();
    return !!selected || visualHorizontal;
  }
  event.preventDefault();
  if (next.entry === context.entry && !next.entry.multiPage) {
    clearPdfTextRange();
    const row = next.row || context.surface.rowAt(next.offset);
    context.surface.select(next.offset, row, anchor.offset, next.column ?? null, next.affinity);
    context.surface.drawSelection();
    if (vertical) revealInlineRow(context.surface.page, row.line);
    return true;
  }
  paintPdfTextRange(context, anchor, next, range);
  return true;
}

function pdfArrowPoint(index, point, step, { vertical, word, column }) {
  if (vertical) return moveRangeRow(index, point, step, column);
  if (point.row?.clusters) {
    const stop = moveBidiCaret(point.row.clusters, point, step, word ? point.entry.text : null);
    return stop ? { entry: point.entry, row: point.row, offset: stop.offset, affinity: stop.affinity } : null;
  }
  return word ? moveRangeWord(index, point, step) : moveRangeHead(index, point, step);
}

function inlineClipboardSelection(context){
  const range=pdfTextRange?.owner===context?pdfTextRange:null;
  if(range)return range.view===state.view&&range.revision===state.revision?range.range:null;
  return selectedInlineText(context);
}
function activePdfClipboardContext(){
  const context=inlineEditContext;
  if(state.mode!=='inline'||homeLauncher.onHome||state.opening||closingTabs||
      !context||context.composing||!inlineSessions.has(context)||document.activeElement!==context.surface.element)
    return null;
  return context;
}
function canChangePdfClipboard(context){
  return !!context&&!context.surface.unmapped&&fresh()&&!context.inFlight&&!inlineTransaction&&!context.previewRecovery;
}
function ownsEditablePdfPassage(context){
  return !!context&&!context.surface.unmapped&&activePdfClipboardContext()===context&&pdfTextRange?.owner!==context&&!isPdfSelectionOnly(context.entry)&&
    state.sources[context.entry.file]===context.entry.expected_source&&
    state.view?.inlineIndex?.bySource.get(context.entry.file)?.get(context.entry.start)===context.entry;
}
function canChangeCleanPdfPassage(context){
  return ownsEditablePdfPassage(context)&&canChangePdfClipboard(context)&&!inlineCutPending&&!inlinePastePending&&!hasInlineDrafts();
}
function canDeletePdfSelection(context,selected){
  if(!selected?.text||!canChangePdfClipboard(context)||inlineCutPending||inlinePastePending)return false;
  if(pdfTextRange?.owner===context)return !hasInlineDrafts();
  return ownsEditablePdfPassage(context)&&!context.pendingAdjacentDelete&&!context.pendingJoin&&
    !context.pendingSplit&&!context.pendingPlainSplit&&!context.pendingContinuation;
}
function updatePdfInputCommands(){
  const context=activePdfClipboardContext(),range=!!context&&pdfTextRange?.owner===context;
  const canChange=canChangePdfClipboard(context),selection=context&&!context.surface.unmapped&&inlineClipboardSelection(context);
  const writable=typeof navigator.clipboard?.writeText==='function';
  for(const button of [pdfCopySelectionButton,pdfCutSelectionButton,pdfDeleteSelectionButton,pdfPasteButton,...pdfFormatButtons,
    pdfParagraphBreakButton,pdfLineBreakButton,pdfInsertTabButton,...pdfJoinButtons])
    button.classList.toggle('hidden',state.mode!=='inline');
  pdfCopySelectionButton.disabled=!writable||!selection?.text;
  pdfCutSelectionButton.disabled=!canChange||!writable||inlineCutPending||inlinePastePending||!selection?.text||
    !range&&isPdfSelectionOnly(context.entry);
  pdfDeleteSelectionButton.disabled=!canDeletePdfSelection(context,selection);
  pdfPasteButton.disabled=!canChange||typeof navigator.clipboard?.readText!=='function'||inlinePastePending||inlineCutPending||
    range||isPdfSelectionOnly(context.entry)||!context.surface.selection;
  const clean=canChangeCleanPdfPassage(context),canFormat=!!selection?.text&&clean;
  for(const button of pdfFormatButtons)button.disabled=!canFormat;
  const canBreak=canChange&&ownsEditablePdfPassage(context)&&!inlineCutPending&&!inlinePastePending&&
    !context.pendingSplit&&!context.pendingJoin&&!context.pendingContinuation&&!!context.surface.selection;
  pdfLineBreakButton.disabled=!canBreak||context.entry.fragment||!context.entry.listItem&&hasInlineDrafts();
  pdfParagraphBreakButton.disabled=!canBreak||context.entry.fragment||context.pendingSoftBreak||hasInlineDrafts()||
    context.entry.listItem&&!context.entry.ordinaryBullet&&!context.entry.numberedTail;
  pdfInsertTabButton.disabled=!canInsertPdfTab(context)||inlineCutPending||inlinePastePending;
  pdfJoinButtons.forEach((button,index)=>{button.disabled=!clean||!planPdfBoundaryJoin(context,pdfJoinKeys[index])});
}
function watchPdfClipboardInput(context){
  const controller=new AbortController(),{signal}=controller;
  const {entry,surface}=context,client=state.client,revision=state.revision,view=state.view,scale=view?.scale;
  const cancel=()=>controller.abort();
  surface.element.addEventListener('blur',cancel,{once:true,signal});
  document.addEventListener('pointerdown',cancel,{capture:true,signal});
  document.addEventListener('keydown',cancel,{capture:true,signal});
  window.addEventListener('blur',cancel,{signal});
  const owns=()=>!signal.aborted&&state.client===client&&state.revision===revision&&state.view===view&&
    view?.scale===scale&&context.entry===entry&&activePdfClipboardContext()===context;
  return {owns,cancel};
}
function copyInlineText(event, context) {
  const selected=inlineClipboardSelection(context);
  if (!selected || !event.clipboardData) return;
  event.clipboardData.setData('text/plain', selected.text);
  event.preventDefault();
}

async function cutInlineText(event, context) {
  event.preventDefault();
  if (context.surface.unmapped) {
    return toast(context.error);
  }
  if(!event.isTrusted||activePdfClipboardContext()!==context)return;
  const range = pdfTextRange?.owner === context ? pdfTextRange : null;
  if (!range && isPdfSelectionOnly(context.entry)) return toast('Use the source editor to change this passage.');
  const selected=inlineClipboardSelection(context);
  if (!selected?.text) return;
  if(inlineCutPending||inlinePastePending){toast('A clipboard action is still running. Try Cut again.');return}
  const {surface}=context,authority=watchPdfClipboardInput(context);
  inlineCutPending = true;
  updatePdfInputCommands();
  let owned=false;
  try {
    await navigator.clipboard.writeText(selected.text);
    owned=authority.owns();
  } catch {
    toast('Clipboard write failed. Use Copy and Delete separately.');
    return;
  }finally{authority.cancel();inlineCutPending=false;updatePdfInputCommands()}
  const current = surface.selection;
  const stillSelected = range ? pdfTextRange === range && range.view === state.view :
    surface.value === selected.value && current?.anchor === selected.anchor && current?.head === selected.head;
  if(!owned||!stillSelected){
    toast('Text copied. The selection changed before it could be cut.');
    return;
  }
  deletePdfSelection(context,selected,range,{cut:true});
}

function deletePdfSelection(context,selected,range,{cut=false}={}){
  const {entry,surface}=context;
  if (range) {
    const plan = fresh() && !hasInlineDrafts() && planAdjacentPdfDelete(state.view.inlineIndex, range, { key: 'Delete' });
    if(!plan)return toast(cut?'Text copied. Use the source editor to remove this range.':'Use the source editor to remove this range.');
    draftAdjacentPdfDelete(context,plan,{cut});
    return;
  }
  if(surface.caretBoundaries&&(!surface.caretBoundaries.has(selected.anchor)||!surface.caretBoundaries.has(selected.head)))
    return toast(cut?'Text copied. Select complete characters to cut.':'Select complete characters to delete.');
  const exact = selected.value === entry.text && planPlainParagraphDelete(entry, selected, { key: 'Delete' });
  if (exact) {
    if (!fresh() || hasInlineDrafts() || !applyPlainPdfChange(context, selected, exact)) {
      toast(cut?'Text copied. The PDF selection could not be cut.':'The PDF selection could not be deleted.');
      return;
    }
  } else {
    capturePdfDraftSelection(context,surface.selection);
    if (!surface.deleteSelection() || surface.value === selected.value) {
      toast(cut?'Text copied. The draft text could not be cut.':'The PDF draft selection could not be deleted.');
      return;
    }
  }
  context.cutDraft=cut?surface.value:null;
}

function pasteInlineText(event, context) {
  event.preventDefault();
  if (context.surface.unmapped) {
    return toast(context.error);
  }
  if (document.activeElement !== context.surface.element) return;
  if (isPdfSelectionOnly(context.entry)) return toast('Use the source editor to change this passage.');
  if (pdfTextRange?.owner === context) return toast('Select one editable PDF passage before pasting.');
  if (!event.isTrusted || context.composing) return;
  insertPdfClipboardText(context,event.clipboardData?.getData('text/plain'));
}
async function pastePdfFromClipboard(event){
  if(!event.isTrusted||pdfPasteButton.disabled)return;
  const context=activePdfClipboardContext();
  if(!canChangePdfClipboard(context)||isPdfSelectionOnly(context.entry)||pdfTextRange?.owner===context)return;
  const {surface}=context,selection=surface.selection,value=surface.value;
  if(!selection)return;
  const authority=watchPdfClipboardInput(context);
  inlinePastePending=true;updatePdfInputCommands();
  try{
    let text;
    try{text=await navigator.clipboard.readText()}
    catch{toast('Clipboard access was unavailable. Try Ctrl+V in the PDF preview.');return}
    const current=surface.selection;
    if(!authority.owns()||!canChangePdfClipboard(context)||surface.value!==value||current?.anchor!==selection.anchor||
        current?.head!==selection.head||pdfTextRange?.owner===context){
      toast('Paste canceled because the PDF caret or selection changed.');return;
    }
    insertPdfClipboardText(context,text);
  }finally{authority.cancel();inlinePastePending=false;updatePdfInputCommands()}
}
function insertPdfClipboardText(context,raw){
  const text=raw?.replace(/\r\n?/gu,'\n');
  if (!text) return;
  const { surface, entry } = context, selection = surface.selection;
  const exact = selection && surface.value === entry.text && planPlainParagraphChange(entry, selection, { replacement: text });
  if (exact) {
    if (!fresh() || hasInlineDrafts()) return toast('Wait for the current PDF edit to finish.');
    if (!applyPlainPdfChange(context, selection, exact)) toast('The PDF selection could not be replaced.');
  } else {
    capturePdfDraftSelection(context, selection);
    if (surface.insert(text) === false) toast('Texloom could not paste into this PDF passage.');
  }
}

function extendInlineReplacement(context) {
  const pending = context.pendingReplacement;
  if (!pending || pending.entry !== context.entry) return;
  const { entry, selection, change } = pending, { start, end } = change.displayRange;
  const retained = entry.text.slice(0, start) + entry.text.slice(end);
  const replacement = insertedAtInlineChange(retained, context.surface.value, start);
  const updated = replacement && planPlainParagraphChange(entry, selection, { replacement });
  if (updated?.text === context.surface.value) context.pendingReplacement = { entry, selection, change: updated };
  else if (context.surface.value === entry.text) context.pendingReplacement = null;
}

function applyPlainPdfChange(context, selection, change) {
  const { surface, entry } = context;
  if (change.separator) {
    const { start, end } = change.separator;
    surface.select(end, surface.rowAt(end), start);
  }
  if (change.replacement) surface.insert(change.replacement);
  else surface.deleteSelection(change.joined === '' ? change.text : undefined);
  if (surface.value !== change.text) {
    restoreUnchangedInlineSurface(context, selection);
    return false;
  }
  if (change.replacement) context.pendingReplacement = { entry, selection, change };
  else context.pendingPlainDelete = change;
  queueInlineEdit(context);
  return true;
}

function deletePlainPdfText(event, context, selection, deletion) {
  event.preventDefault();
  if (!fresh() || hasInlineDrafts()) return toast('Wait for the current PDF edit to finish.');
  if (!applyPlainPdfChange(context, selection, deletion)) toast('The PDF selection could not be deleted.');
}

function inlineContinuation(entry) {
  if (entry.headingAfter !== undefined || entry.ordinaryBullet || entry.numberedTail) return {
    kind: entry.listItem ? 'list-item' : 'heading', selection: entry, text: entry.text, line: entry.rows[0].line
  };
  const tail = tailPdfParagraph(entry);
  return tail && { kind: 'prose', ...tail };
}

function restoreUnchangedInlineSurface(context, selection) {
  clearTimeout(context.timer); context.timer = null;
  const { surface, entry } = context, { page, scale } = surface;
  surface.initialize(entry);
  surface.position(page, entry, scale, surfaceElements.scroller);
  surface.select(selection.head, surface.rowAt(selection.head), selection.anchor);
  surface.drawSelection();
}

function beginInlineContinuation(context, selection) {
  const { surface, entry } = context;
  const continuation = inlineContinuation(entry);
  if (!continuation) return toast('Use the source editor to add a paragraph in this context.');
  context.pendingContinuation = continuation;
  surface.insert('\n');
  if (!surface.value.startsWith(entry.text + '\n')) {
    context.pendingContinuation = null;
    restoreUnchangedInlineSurface(context, selection);
    return toast('The new passage could not be opened.');
  }
  queueInlineEdit(context);
}

function draftPlainParagraphSplit(context, selection, split) {
  const { surface } = context, { start, end } = split.displayRange;
  context.pendingPlainSplit = { ...split, selectionBefore: selection };
  surface.select(end, surface.rowAt(end), start);
  surface.insert('\n');
  if (surface.value === split.text) {
    queueInlineEdit(context);
    return;
  }
  context.pendingPlainSplit = null;
  restoreUnchangedInlineSurface(context, selection);
  toast('The PDF paragraph could not be split.');
}

function queueAdjacentPdfDelete(event, context) {
  if (event.key !== 'Backspace' && event.key !== 'Delete' || event.shiftKey || event.metaKey || event.altKey) return false;
  if (context.pendingAdjacentDelete) {
    event.preventDefault();
    return true;
  }
  const { entry, surface } = context, selected = pdfTextRange?.owner === context ? pdfTextRange : null;
  const own = surface.selection;
  if (!selected && !own) return false;
  const anchor = selected?.anchor ?? { entry, offset: own.anchor }, head = selected?.head ?? { entry, offset: own.head };
  const index = state.view?.inlineIndex;
  if (!index || !fresh() || hasInlineDrafts()) return false;
  const plan = planAdjacentPdfDelete(index, { anchor, head }, { key: event.key, word: event.ctrlKey });
  if (!plan) return false;
  event.preventDefault();
  draftAdjacentPdfDelete(context, plan);
  return true;
}

function draftAdjacentPdfDelete(context, plan, { cut = false } = {}) {
  context.pendingAdjacentDelete = {
    ...plan, view: state.view, buildId: state.result?.build_id, identity: sessionIdentity(state), cut
  };
  if (!$('auto').checked) toast(cut ? 'Text copied. Choose Compile or Save to apply the cut.' :
    'Choose Compile or Save to apply the pending PDF deletion.');
  queueInlineEdit(context);
  updateControls();
}

function planPdfBoundaryJoin(context,key){
  const {entry,surface}=context,selection=surface.selection;
  if(!selection||selection.anchor!==selection.head||surface.value!==entry.text)return null;
  const forward=key==='Delete',offset=selection.head,index=state.view.inlineIndex;
  const atEdge=offset===(forward?entry.text.length:0);
  if(entry.listItem){
    const bullets=atEdge&&planPdfBulletJoin(context,forward);
    return bullets?{bullets}:null;
  }
  if(atEdge){
    const point={entry,offset};
    const adjacent=planAdjacentPdfDelete(index,{anchor:point,head:point},{key});
    const range=adjacent?.deletion.displayRange;
    return range&&adjacent.entry.text.slice(range.start,range.end)==='\n'?{adjacent}:null;
  }
  if(entry.text[forward?offset:offset-1]!=='\n')return null;
  const deletion=planPlainParagraphDelete(entry,selection,{key});
  const range=deletion?.displayRange;
  return range&&entry.text.slice(range.start,range.end)==='\n'?{selection,deletion}:null;
}

function planPdfBulletJoin(context,forward){
  if(!fresh()||!ownsEditablePdfPassage(context))return null;
  const index=state.view.inlineIndex,join=adjacentBulletJoin(index,context.entry,forward);
  return join&&[join.first,join.second].every(entry=>!isPdfSelectionOnly(entry)&&
    index.bySource.get(entry.file)?.get(entry.start)===entry)?join:null;
}

function applyPdfBulletJoin(context,join){
  if(!$('auto').checked){
    context.pendingJoin=join;
    updateControls();
    toast('Choose Compile or Save to join these bullets.');
  }else void flushInlineEdit(context,null,{join});
}

async function commitAdjacentPdfDelete(context, automatic) {
  const pending = context.pendingAdjacentDelete;
  if (automatic && !$('auto').checked) return false;
  if (pending.view !== state.view || pending.buildId !== state.result?.build_id ||
      pending.identity !== sessionIdentity(state)) {
    context.pendingAdjacentDelete = null;
    context.error = pending.cut ? 'Text copied. The source changed before the cut could be applied.' :
      'The source changed. Select the range again.';
    toast(context.error);
    updateControls();
    return false;
  }
  // A timer can fire while switching projects. Leave the draft with its
  // tab until the same preview can accept the operation again.
  if (!fresh()) {
    if (!automatic) toast('Wait for the current operation before applying the PDF deletion.');
    return false;
  }
  const { entry, deletion } = pending;
  const policy = {
    kind: 'inline-text', file: entry.file, page: entry.page, line: deletion.line,
    start: deletion.endPage ? deletion.proofStart : entry.start, text: deletion.endPage ? deletion.joined : deletion.text,
    exactDelete: true, deleteEndPage: deletion.endPage
  };
  const destination = view => {
    const projected = view.verifiedInlineDeletion;
    if (projected) return { entry: projected.entry, selection: collapsedSelection(projected.offset + deletion.caretInParagraph) };
    const next = view.inlineIndex?.bySource.get(entry.file)?.get(entry.start);
    return next?.text === deletion.text ? { entry: next, selection: collapsedSelection(deletion.displayRange.start) } : null;
  };
  const draft = context.surface.value;
  context.inFlight = true;
  inlineTransaction = (async () => {
    if (!await textOperation(deletion.selection, {
      content: deletion.joined, plain: true,
      inlinePolicy: policy, historySelection: deletion.history, historyDestination: destination
    })) {
      context.pendingAdjacentDelete = null;
      context.error = pending.cut ? 'Text copied. The cut could not be verified.' :
        'The selected deletion could not be verified.';
      return false;
    }
    context.pendingAdjacentDelete = null;
    const active = inlineEditContext === context && document.activeElement === context.surface.element;
    const delta = deletion.selection.start - deletion.selection.end;
    for (const other of inlineSessions) {
      if (other === context) continue;
      const previous = other.entry;
      if (previous.file === entry.file && previous.start < entry.end && entry.start < previous.end) {
        if (!inlineDirty(other) && !other.composing) {
          closeInlineEdit(other);
        } else {
          retainUnmappedDraft(other);
        }
        continue;
      }
      const start = previous.file === entry.file && previous.start >= entry.end ? previous.start + delta : previous.start;
      rebindInlineContext(other, start, previous.text);
    }
    closeInlineEdit(context);
    if (active) {
      const projected = state.view.verifiedInlineDeletion;
      if (projected) focusMappedPdfPoint({ entry: projected.entry, offset: projected.offset + deletion.caretInParagraph });
      else {
        const next = state.view.inlineIndex.bySource.get(entry.file)?.get(entry.start);
        if (next) focusMappedPdfPoint({ entry: next, offset: deletion.displayRange.start });
      }
    }
    return true;
  })().catch(error => handleInlinePublicationFailure(context, error, draft)).finally(() => {
    inlineTransaction = null; context.inFlight = false; updateControls();
  });
  // textOperation can acquire its lock synchronously, before assignment.
  updateControls();
  return inlineTransaction;
}

function formatPdfSelection(context,style){
  const {surface}=context,selection=surface.selection;
  if(!selection||selection.anchor===selection.head)return toast('Select the PDF text to format.');
  if(!canChangeCleanPdfPassage(context))return toast('Formatting needs a current selection in one editable PDF passage.');
  const start=Math.min(selection.anchor,selection.head),end=Math.max(selection.anchor,selection.head);
  if(surface.caretBoundaries&&(!surface.caretBoundaries.has(start)||!surface.caretBoundaries.has(end)))
    return toast('Select complete characters to format.');
  void flushInlineEdit(context,{start,end,style});
}
function applyPdfBreak(context,soft){
  if(!ownsEditablePdfPassage(context))return toast('Choose one current editable PDF passage.');
  if(context.pendingSplit||context.pendingJoin||context.pendingContinuation)
    return toast('Apply the pending structural edit before adding another break.');
  if(context.entry.fragment)return toast('This text stays on one line. Add another line or entry in the source editor.');
  const {surface,entry}=context,selection=surface.selection;
  if(soft){
    if(!selection)return;
    if(!entry.listItem&&hasInlineDrafts())return toast('Wait for the current PDF edit to finish.');
    const value=surface.value;
    let start=Math.min(selection.anchor,selection.head),end=Math.max(selection.anchor,selection.head);
    if(!entry.listItem&&value.slice(start,end).trim())return toast('Place the caret inside the passage.');
    while(start>0&&value[start-1]===' ')start--;
    while(value[end]===' ')end++;
    if(surface.caretBoundaries&&(!surface.caretBoundaries.has(start)||!surface.caretBoundaries.has(end)))
      return toast('Place the break between complete characters.');
    const before=value.slice(0,start).split('\n').at(-1),after=value.slice(end).split('\n')[0];
    if(!before.trim()||!after.trim())return toast('A line break needs text on both sides.');
    capturePdfDraftSelection(context,selection);
    surface.select(end,surface.rowAt(end),start);
    if(!entry.listItem)context.pendingSoftBreak=true;
    surface.insert('\n');
    return;
  }
  if(context.pendingSoftBreak)return toast('Apply the pending line break before adding a paragraph.');
  if(entry.listItem){
    if(!entry.ordinaryBullet&&!entry.numberedTail)return toast('Use the source editor to change this list structure.');
    if(!selection||selection.anchor!==selection.head||
        (surface.caretBoundaries&&!surface.caretBoundaries.has(selection.head)))
      return toast('Put the caret inside the bullet text.');
    if(hasInlineDrafts())return toast('Wait for the current PDF edit to finish.');
    if(selection.head===entry.text.length){beginInlineContinuation(context,selection);return}
    if(!entry.ordinaryBullet)return toast('Put the caret at the end of the last numbered item.');
    const text=surface.value;
    if(!text.slice(0,selection.head).trim()||!text.slice(selection.head).trim())
      return toast('Place the caret between text within the bullet item.');
    context.pendingSplit={at:selection.head};
    surface.insert('\n');
    queueInlineEdit(context);
    return;
  }
  if(!fresh()||hasInlineDrafts())return toast('Wait for the current PDF edit to finish.');
  if(!selection)return;
  const atEnd=selection.anchor===entry.text.length&&selection.head===entry.text.length;
  if(entry.headingAfter!==undefined){
    if(!atEnd)return toast('Place the caret at the end of the heading to start a paragraph.');
    beginInlineContinuation(context,selection);
    return;
  }
  const split=planPlainParagraphChange(entry,selection,{key:'Enter'});
  if(split)draftPlainParagraphSplit(context,selection,split);
  else if(atEnd)beginInlineContinuation(context,selection);
  else toast('Choose a split with text on both sides of the paragraph.');
}
function canInsertPdfTab(context){
  return ownsEditablePdfPassage(context)&&!context.pendingAdjacentDelete&&!!context.surface.selection;
}
function insertPdfTab(context){
  if(!canInsertPdfTab(context))return toast('Place the caret in a current editable PDF passage to insert a tab.');
  capturePdfDraftSelection(context);
  context.surface.insert('\t');
}
function rememberPdfKeyboardReturn(){
  const selection=capturePdfSelection();
  keyboardPdfReturn=selection?{selection,identity:sessionIdentity(state)}:null;
}
function inlineKeydown(event, context) {
  const command = (event.ctrlKey || event.metaKey) && !event.altKey && !event.getModifierState?.('AltGraph');
  // Windows can report a Hebrew or Arabic letter with Ctrl held. Use the
  // physical shortcut key only for those command chords.
  const layoutKey = command && /^[\p{Script_Extensions=Arabic}\p{Script_Extensions=Hebrew}]+$/u.test(event.key)
    && /^Key[A-Z]$/.test(event.code);
  const key = (layoutKey ? event.code.slice(3) : event.key).toLowerCase();
  const workspaceCommand = workspaceShortcut(event, key);
  if (context.surface.unmapped) {
    if (event.isComposing || context.composing) return;
    const shortcut = command && !event.shiftKey;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeInlineEdit(context);
    } else if (shortcut && key === 'a') {
      event.preventDefault();
      document.getSelection()?.selectAllChildren(context.surface.element);
    } else if (workspaceCommand || (shortcut && (key === 'x' || key === 'v'))) {
      event.preventDefault();
      toast(context.error);
    }
    return;
  }
  const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
  if (!vertical || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
    context.surface.verticalX = null;
  if (event.isComposing || context.composing) return;
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
      (event.key === 'PageUp' || event.key === 'PageDown')) {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void reorderDocumentUnit(event.key === 'PageUp', context);
    return;
  }
  if(event.key==='Tab'&&event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
    rememberPdfKeyboardReturn();
    surfaceElements.scroller.focus({preventScroll:true});
    if(document.activeElement===surfaceElements.scroller)event.preventDefault();
    return;
  }
  if (handlePdfRangeKey(event, context)) return;
  if (context.pendingAdjacentDelete && !context.inFlight && key === 'escape') {
    event.preventDefault();
    cancelPdfCommand(context);
    return;
  }
  if (workspaceCommand === 'undo' && canCancelPdfCommand(context)) {
    event.preventDefault();
    if (context === inlineEditContext) void commands.run('undo');
    return;
  }
  if (queueAdjacentPdfDelete(event, context)) return;
  if (command && key === 'x' && pdfTextRange?.owner === context) {
    void cutInlineText(event, context); return;
  }
  if (isPdfSelectionOnly(context.entry) && !workspaceCommand && (key === 'backspace' || key === 'delete' || key === 'tab' || key === 'enter' ||
    command && ['b', 'i', 'u', 'v', 'x'].includes(key) || !command && !event.altKey && event.key.length === 1)) {
    if (key === 'tab') return;
    event.preventDefault();
    return toast('Use the source editor to change this passage.');
  }
  if (pdfTextRange?.owner === context && !workspaceCommand) {
    if (event.key === 'Escape') {
      event.preventDefault(); clearPdfTextRange(); context.surface.drawSelection();
    } else {
      event.preventDefault();
      if (command && key === 'c') {
        const text = pdfTextRange.range.text;
        void navigator.clipboard.writeText(text).catch(() => toast('Clipboard write failed. Try Copy again.'));
      } else if (key === 'backspace' || key === 'delete' || ['x', 'v'].includes(key) && command ||
        !command && !event.altKey && event.key.length === 1) {
        toast('Copy this range or select text in one editable PDF passage.');
      }
    }
    return;
  }
  const shortcut = command && !event.shiftKey;
  const style = shortcut ? inlineStyleShortcuts.get(key) : undefined;
  if (style) {
    event.preventDefault();
    formatPdfSelection(context,style);
    return;
  }
  if(event.key==='Enter'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
    event.preventDefault();
    applyPdfBreak(context,event.shiftKey);
    return;
  }
  if ((event.key === 'Backspace' || event.key === 'Delete') && context.entry.listItem &&
    !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const selection = context.surface.selection;
    const forward = event.key === 'Delete', boundary = forward ? context.surface.value.length : 0;
    if (selection?.anchor === boundary && selection.head === boundary) {
      event.preventDefault();
      if (inlineTransaction || hasInlineDrafts()) return toast('Wait for the current PDF edit to finish.');
      const join=planPdfBulletJoin(context,forward);
      if (!join) return toast(forward ? 'The next bullet cannot be joined here.' : 'The preceding bullet cannot be joined here.');
      applyPdfBulletJoin(context,join);
      return;
    }
  }
  if ((event.key === 'Backspace' || event.key === 'Delete') && !event.shiftKey && !event.metaKey && !event.altKey) {
    const { surface, entry } = context, selection = surface.selection;
    const deletion = selection && surface.value === entry.text &&
      planPlainParagraphDelete(entry, selection, { key: event.key, word: event.ctrlKey });
    if (deletion) { deletePlainPdfText(event, context, selection, deletion); return; }
  }
  if(event.key==='Tab'&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
    event.preventDefault();
    insertPdfTab(context);
    return;
  }
  if (workspaceCommand === 'compile' || workspaceCommand === 'save') {
    event.preventDefault(); void commands.run(workspaceCommand); return;
  }
  if ((workspaceCommand === 'undo' || workspaceCommand === 'redo') && !hasInlineDrafts()) {
    event.preventDefault(); void commands.run(workspaceCommand); return;
  }
  if (event.key === 'Escape' && !context.inFlight) {
    event.preventDefault(); closeInlineEdit(context); return;
  }
  const plainNavigation = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
  const lineEdge = !event.ctrlKey && !event.metaKey && !event.altKey && ['Home', 'End'].includes(event.key);
  const transition = lineEdge || (plainNavigation && vertical)
    ? context.surface.navigate(event.key, event.shiftKey) : false;
  if (transition === true) {
    event.preventDefault();
    if (vertical) revealInlineRow(context.surface.page, context.surface.preferredRow.line);
    return;
  }
  if (!plainNavigation) return;
  if (!vertical && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  let backwards = event.key === 'ArrowUp';
  if (vertical) {
    if (!Number.isFinite(transition?.edgeX)) return;
  } else {
    const { surface, entry } = context, selection = surface.selection;
    if (!selection || selection.anchor !== selection.head) return;
    const row = surface.rowAt?.(selection.head) || entry.rows[0];
    backwards = event.key === (isRTLLine(row.line) ? 'ArrowRight' : 'ArrowLeft');
    if (selection.head !== (backwards ? 0 : surface.value.length)) return;
  }
  const entries = state.view.inlineIndex?.entries;
  const i = entries?.indexOf(context.entry) ?? -1;
  if (i === -1) return;
  const neighbor = entries[i + (backwards ? -1 : 1)];
  if (!neighbor || (vertical && Math.abs(neighbor.page - context.entry.page) > 1)) return;
  const row = backwards ? neighbor.rows.at(-1) : neighbor.rows[0];
  if (!vertical && (backwards ? context.entry.rows[0].line.prefixLength : row.line.prefixLength)) return;
  if (!vertical) {
    const offset = backwards ? row.end : row.start;
    if (focusMappedPdfPoint({ entry: neighbor, offset, row })) event.preventDefault();
    return;
  }
  const page = state.view.pages.find(p => p.number === neighbor.page);
  if (!page) return;
  if (openInlineEdit(row.line, page, Math.max(row.line.x, transition.edgeX), { verticalX: transition.edgeX })) {
    event.preventDefault(); revealInlineRow(page, row.line);
  }
}

function queueInlineEdit(context) {
  if (!inlineSessions.has(context)) return;
  if (context.surface.unmapped || context.saving) {
    updateControls();
    return;
  }
  if (context.previewRecovery && !restoreDraftFromPreview(context)) { updateControls(); return }
  context.error = ''; updateControls();
  clearTimeout(context.timer);
  context.timer = null;
  // Keep an empty insertion point available for replacement typing until the user leaves.
  if ($('auto').checked && (context.surface.value.trim() || document.activeElement !== context.surface.element)) {
    const timer = setTimeout(() => {
      if (context.timer === timer) return flushInlineEdit(context, null, { automatic: true });
    }, 650);
    context.timer = timer;
  }
}
function restoreInlineCaret(context, original, editAt, target, targetAt, operation, {targetDraft=false}={}) {
  const { surface } = context;
  const active=document.activeElement===surface.element;
  const selection = surface.selection;
  const inserted = insertedAtInlineChange(original, surface.value, editAt);
  const other=target&&[...inlineSessions].find(candidate=>candidate!==context&&candidate.entry===target.entry);
  if (targetDraft && !context.composing && inserted === '') { closeInlineEdit(context); return }
  if(targetDraft||context.composing||inserted===null||(!active&&inserted)||
      (other&&(other.composing||inlineDirty(other)))){
    context.error = 'The ' + operation + ' completed. Your additional draft is still on the page.';
    return;
  }
  if(!active){closeInlineEdit(context);return}
  if(!target){
    if(inserted)context.error='The '+operation+' completed. Your additional draft is still on the page.';
    else {closeInlineEdit(context);toast('The '+operation+' completed, but the PDF caret could not be restored.')}
    return;
  }
  const page = target.page ?? state.view.pages.find(page => page.number === target.entry.page);
  const initial = target.entry.rows.find(row => row.start <= targetAt && targetAt <= row.end) || target.entry.rows[0];
  if (!page || !openInlineEdit(initial.line, page, initial.line.x)) {
    if (!inserted) closeInlineEdit(context);
    else context.error = 'The ' + operation + ' completed. Your additional draft is still on the page.';
    return;
  }
  const next = inlineEditContext, nextSurface = next.surface;
  nextSurface.select(targetAt, nextSurface.rowAt(targetAt));
  if (inserted) {
    nextSurface.insert(inserted);
    const expected = target.entry.text.slice(0, targetAt) + inserted + target.entry.text.slice(targetAt);
    if (nextSurface.value !== expected) {
      closeInlineEdit(next);
      if(document.activeElement===document.body)surface.element.focus({preventScroll:true});
      context.error = 'The ' + operation + ' completed. Your additional draft is still on the page.';
      return;
    }
    if (selection) {
      const offset = value => targetAt + Math.min(inserted.length, Math.max(0, value - editAt));
      const head = offset(selection.head);
      nextSurface.select(head, nextSurface.rowAt(head), offset(selection.anchor));
    }
  }
  nextSurface.drawSelection();
  if(document.activeElement===nextSurface.element)
    revealInlineRow(page,nextSurface.rowAt(nextSurface.selection?.head??targetAt).line);
  closeInlineEdit(context);
}

function currentDraftRecovery(context) {
  const recovery = context.previewRecovery;
  return recovery && recovery.client === state.client && recovery.revision === state.revision &&
    recovery.source === state.sources[recovery.file] ? recovery : null;
}
function canRefreshInlineDrafts(contexts) {
  return state.compiled !== state.revision && contexts.length === inlineSessions.size &&
    contexts.every(context => inlineSessions.has(context) && currentDraftRecovery(context));
}
function queueRecoveredInlineDrafts() {
  if (!fresh()) return;
  for (const context of inlineSessions) {
    if (context.previewRecovery) queueInlineEdit(context);
  }
}
const draftRecoveryMatchFailure = 'The refreshed PDF could not match this passage. Your additional draft is still available to copy.';
function findDraftRecoveryEntry(view, recovery) {
  const entry = view?.inlineIndex?.bySource.get(recovery.file)?.get(recovery.start);
  return entry && entry.text === recovery.text && entry.expected_source === recovery.source &&
    !isPdfSelectionOnly(entry) && view.pages.some(page => page.number === entry.page) ? entry : null;
}
function restoreDraftFromPreview(context) {
  const recovery = currentDraftRecovery(context);
  if (!recovery || context.composing || !fresh()) return false;
  const entry = findDraftRecoveryEntry(state.view, recovery);
  if (!entry || [...inlineSessions].some(other => other !== context && other.entry === entry)) {
    context.error = draftRecoveryMatchFailure;
    return false;
  }
  rebindInlineContext(context, entry.start, entry.text);
  context.previewRecovery = null;
  return true;
}
function retainUnmappedDraft(context) {
  clearTimeout(context.timer);
  context.timer = null;
  context.error = 'The PDF changed. Copy this draft, then press Escape to dismiss it.';
  const { surface } = context;
  // The old page canvas has been removed. Keep the actual text visible for
  // copying, and let any composition already in progress finish on its host.
  surface.unmapped = true;
  surface.element.setAttribute('aria-readonly', 'true');
  if (!context.composing) {
    surface.element.contentEditable = 'false';
  }
  surface.refresh();
}

function rebindInlineContext(context, start, text) {
  if (context.surface.unmapped) {
    return;
  }
  const previous = context.entry;
  const next = state.view.inlineIndex?.bySource.get(previous.file)?.get(start);
  // The input host was created with the original passage's editing permissions.
  // Reflow can split a sibling paragraph across pages or remove its mapping.
  if (!next || next.text !== text || isPdfSelectionOnly(next) !== isPdfSelectionOnly(previous)) {
    if (!context.composing && !inlineDirty(context)) {
      closeInlineEdit(context);
      return;
    }
    retainUnmappedDraft(context);
    return;
  }
  const { surface } = context;
  const page = state.view.pages.find(p => p.number === next.page);
  context.entry = next;
  if (context.historyBefore?.entry === previous) {
    const selection = context.historyBefore.selection;
    if (selection && previous.content === next.content && previous.text === next.text) {
      const shift = next.start - previous.start;
      context.historyBefore = {
        entry: next, selection: {
          ...selection,
          anchor: selection.anchor + shift, head: selection.head + shift
        }
      };
    } else {
      context.historyBefore = null;
    }
  }
  if (context.compositionSelection?.entry === previous && previous.text === next.text)
    context.compositionSelection = { ...context.compositionSelection, entry: next, identity: sessionIdentity(state) };
  const pending = context.pendingReplacement;
  if (pending?.entry === previous && previous.text === next.text) {
    const change = planPlainParagraphChange(next, pending.selection, { replacement: pending.change.replacement });
    context.pendingReplacement = change ? { ...pending, entry: next, change } : null;
  }
  if (previous.text === next.text) {
    const split = context.pendingPlainSplit;
    if (split) {
      const change = planPlainParagraphChange(next, split.selectionBefore, { key: 'Enter' });
      if (change?.text === split.text) context.pendingPlainSplit = { ...change, selectionBefore: split.selectionBefore };
    }
    const continuation = context.pendingContinuation;
    if (continuation) {
      const updated = inlineContinuation(next);
      if (updated?.kind === continuation.kind && updated.text === continuation.text) context.pendingContinuation = updated;
    }
    const join = context.pendingJoin;
    if (join) {
      const updated = adjacentBulletJoin(state.view.inlineIndex, next, join.first === previous);
      if (updated?.first.text === join.first.text && updated.second.text === join.second.text) context.pendingJoin = updated;
    }
  }
  const activeRow = surface.adoptPage(page, next, state.view.scale, surfaceElements.scroller, { composing: context.composing });
  if (activeRow) {
    const destination = next.multiPage ? state.view.pages.find(p => p.number === activeRow.line.page) : page;
    if (destination && destination !== page) {
      surface.position(destination, next, state.view.scale, surfaceElements.scroller);
    }
    revealInlineRow(destination ?? page, activeRow.line);
  }
}

async function flushInlineEdit(context,format=null,{automatic=false,splitAt=null,join=null,owns=()=>true}={}){
  if(!owns())return false;
  // Serialize source transactions. All active surfaces remain editable while
  // older drafts are being compiled and independently verified.
  const epoch = state.buildEpoch;
  while (inlineTransaction) {
    const samePassage = context.inFlight;
    const accepted = await inlineTransaction;
    if (!owns() || state.buildEpoch !== epoch || (!accepted && (samePassage || !automatic))) {
      return false;
    }
  }
  if(!owns())return false;
  clearTimeout(context.timer);
  context.timer=null;
  if (!inlineSessions.has(context)) return true;
  if (context.surface.unmapped) {
    toast(context.error);
    return false;
  }
  if (context.composing || context.previewRecovery) return false;
  if (context.pendingAdjacentDelete) return commitAdjacentPdfDelete(context, automatic);
  const entry = context.entry, draft = context.surface.value;
  const pendingSplit = context.pendingSplit, pendingJoin = context.pendingJoin, paragraphSplit = context.pendingPlainSplit;
  const continuation = context.pendingContinuation;
  let continuationBody = null;
  if (continuation) {
    const prefix = entry.text + '\n';
    continuationBody = draft.startsWith(prefix) ? draft.slice(prefix.length).replace(/\n+$/u, '') : null;
    if (continuationBody === null || continuationBody.includes('\n')) {
      context.error = 'Finish the new paragraph or item. Your draft is still on the page.';
      updateControls(); return false;
    }
    if (!continuationBody.trim()) {
      if (automatic) return false;
      context.pendingContinuation = null;
      closeInlineEdit(context);
      return true;
    }
  }
  if (pendingSplit) splitAt = pendingSplit.at;
  if (pendingJoin) join = pendingJoin;
  const split = splitAt !== null, structure = split || join || paragraphSplit || continuation;
  const deferred = !!(pendingSplit || pendingJoin || paragraphSplit || continuation);
  const pendingDelete = context.pendingPlainDelete;
  const candidateDelete = pendingDelete && extendPlainParagraphDelete(entry, pendingDelete, draft,
    context.surface.selection ?? context.lastSelection);
  if (candidateDelete?.joined === '' && candidateDelete.text !== draft) {
    context.error = 'Undo the additional changes before applying the paragraph deletion. Your draft is still on the page.';
    updateControls(); return false;
  }
  const deletion = candidateDelete;
  const pendingReplacement = context.pendingReplacement;
  const replacement = pendingReplacement?.entry === entry ? pendingReplacement.change : null;
  if (replacement && replacement.text !== draft) {
    context.error = 'Undo the additional changes before applying the replacement. Your draft is still on the page.';
    updateControls(); return false;
  }
  const exact = replacement || deletion;
  const multilineReplacement = replacement?.replacement.includes('\n');
  const text = exact?.text ?? (deferred ? entry.text : draft);
  const forwardJoin = join?.first === entry;
  const caretBase = continuation ? draft : paragraphSplit?.text ?? (pendingSplit ? text.slice(0, splitAt) + '\n' + text.slice(splitAt) : text);
  const caretBaseOffset = continuation ? entry.text.length + 1 + continuationBody.length :
    paragraphSplit ? paragraphSplit.displayRange.start + 1 : pendingSplit ? splitAt + 1 : split ? splitAt : forwardJoin ? text.length : 0;
  if (deferred) {
    const additionallyTyped = insertedAtInlineChange(caretBase, draft, caretBaseOffset);
    if (additionallyTyped === null || additionallyTyped.includes('\n')) {
      context.error = 'The pending structural edit has other changes. Your draft is still on the page.';
      updateControls(); return false;
    }
  }
  if ((format || structure) && text !== entry.text) return false;
  if (!format && !structure && text === entry.text) return true;
  if (automatic && !$('auto').checked) return false;
  if (isPdfSelectionOnly(entry) || state.view?.inlineIndex?.bySource.get(entry.file)?.get(entry.start) !== entry) {
    context.error = draftRecoveryMatchFailure;
    updateControls();
    return false;
  }
  if (!fresh() || state.sources[entry.file] !== entry.expected_source) {
    context.error = 'The source changed. Your draft is still on the page.'; updateControls(); return false;
  }
  const cut = context.cutDraft === text;
  const line = (continuation ?? paragraphSplit ?? exact)?.line ?? entry.rows[0].line;
  const policy = {
    kind: 'inline-text', file: entry.file, page: entry.page,
    line: line.prefixLength || line.segment ? line : (line.originalLine || line), start: entry.start, text
  };
  let content = format ? undefined : (exact?.joined ?? text);
  if (replacement) policy.exactReplacement = true;
  if (multilineReplacement) {
    const [first, second] = replacement.joined.split('\n');
    Object.assign(policy, { kind: 'inline-paragraph-split', start: replacement.proofStart, text: first, second });
  }
  if (!replacement && deletion) policy.exactDelete = true;
  if (policy.exactDelete && deletion?.joined === '') Object.assign(policy, { emptyPlainParagraph: true, caretAfter: deletion.caretAfter });
  if (context.pendingSoftBreak) policy.kind = 'inline-soft-break';
  if (split) {
    const left = text.slice(0, splitAt), right = text.slice(splitAt);
    if (!left.trim() || !right.trim()) return toast('Place the caret between text within the bullet item.');
    Object.assign(policy, { kind: 'inline-list-split', text: left.replace(/ +$/u, ''), second: right.replace(/^ +/u, '') });
    content = left + '\n' + right;
  }
  if (join) {
    Object.assign(policy, {
      kind: 'inline-list-join', start: join.first.start, page: join.first.page, line: join.first.rows[0].line,
      text: join.first.text + ' ' + join.second.text
    });
    content = policy.text;
  }
  if (paragraphSplit) {
    const [first, second] = paragraphSplit.joined.split('\n');
    Object.assign(policy, {
      kind: 'inline-paragraph-split', start: paragraphSplit.proofStart,
      secondStart: paragraphSplit.selection.start + 2, text: first, second
    });
    content = paragraphSplit.joined;
  }
  if (continuation) {
    const { kind, text, selection } = continuation;
    Object.assign(policy, {
      kind: 'inline-continuation', continuationKind: kind, start: selection.start, text,
      secondStart: (entry.headingAfter ?? selection.end) + 2, second: continuationBody
    });
    content = continuationBody;
  }
  const structuralCaret = continuation ? entry.end : split ? entry.start + splitAt :
    join ? forwardJoin ? join.first.end : join.second.start : null;
  const latestSelection = context.surface.selection ?? context.lastSelection;
  const recorded = structuralCaret !== null ? { file: entry.file, anchor: structuralCaret, head: structuralCaret } :
    format ? pdfSourceSelection(entry, latestSelection) :
      context.historyBefore?.entry === entry ? context.historyBefore.selection : null;
  const historySelection = (paragraphSplit ?? exact)?.history ?? recorded;
  const historyCaret=context.historyBefore?.entry===entry?context.historyBefore.caret:null;
  const afterSelection = latestSelection ? { anchor: latestSelection.anchor, head: latestSelection.head } : null;
  const historyDestination = view => {
    if (paragraphSplit || multilineReplacement) {
      const target = view.verifiedParagraphSplit;
      const tail = multilineReplacement ? replacement.replacement.split('\n').at(-1).length : 0;
      return target ? { entry: target.entry, selection: collapsedSelection(target.offset + tail) } : null;
    }
    if (continuation) {
      const target = view.verifiedContinuation;
      return target ? { entry: target.entry, selection: collapsedSelection(target.offset + continuationBody.length) } : null;
    }
    if (structure) return null;
    const next = view.inlineIndex?.bySource.get(entry.file)?.get(entry.start);
    return next?.text === text ? { entry: next, selection: afterSelection } : null;
  };
  // An exact edit can use the same recovery path when its proof still
  // describes the entire surviving passage at the original source start.
  const recoveryText = !format && policy.kind === 'inline-text' &&
    (!exact || exact.joined === text && !policy.emptyPlainParagraph) ? text : null;
  const measuredDraft = context.diagnosticDraft;
  const applyTrace = automatic && !format && !structure && policy.kind === 'inline-text' &&
    measuredDraft?.entry === entry && measuredDraft.text === draft ?
    diagnostics.begin('pdf-draft-apply', measuredDraft.timeStamp) : null;
  if (applyTrace) {
    context.diagnosticDraft = null;
    applyTrace.mark('draft-apply-started');
  }

  context.inFlight = true;
  inlineTransaction = (async () => {
    if (!await textOperation(continuation?.selection || paragraphSplit?.selection || exact?.selection || join?.selection || entry, {
      content, plain: true, inlinePolicy: policy, inlineFormat: format, historySelection, historyDestination, historyCaret
    }, applyTrace ?? undefined)) {
      if (!format) context.error = cut ? 'Text copied. The cut could not be verified. Your draft is still on the page.' :
        'Texloom could not verify this edit. Your draft is still on the page.';
      return false;
    }
    context.error = '';
    context.historyBefore = null;
    if (context.pendingPlainDelete === pendingDelete) context.pendingPlainDelete = null;
    if (context.pendingReplacement === pendingReplacement) context.pendingReplacement = null;
    if (context.cutDraft === text) context.cutDraft = null;
    if (policy.kind === 'inline-soft-break') context.pendingSoftBreak = false;
    if (deferred) { context.pendingSplit = null; context.pendingJoin = null; context.pendingPlainSplit = null; context.pendingContinuation = null; }
    const source = state.sources[entry.file], delta = editorText(source).length - editorText(entry.expected_source).length;
    let joinedDraft = false;
    for (const other of inlineSessions) {
      const old = other.entry;
      if ((structure || multilineReplacement) && other === context) continue;
      if (join && (old === join.first || old === join.second)) {
        if (other.surface.value === old.text && !other.composing) {
          closeInlineEdit(other);
        } else {
          joinedDraft = true;
          retainUnmappedDraft(other);
        }
        continue;
      }
      if (other === context && (policy.emptyPlainParagraph || !text.trim())) {
        if (other.surface.value !== draft) {
          other.error = 'The deletion completed. Your additional draft is still on the page.';
          continue;
        }
        const active = document.activeElement === other.surface.element;
        closeInlineEdit(other);
        if (active && state.view.caretAfterDeletion) focusMappedPdfPoint(state.view.caretAfterDeletion);
        continue;
      }
      const editedStart = join?.first.start ?? entry.start;
      const start = old.file === entry.file && old.start > editedStart ? old.start + delta : old.start;
      rebindInlineContext(other, start, other === context ? text : old.text);
      if (other === context && other.entry !== old && inlineDirty(other)) {
        const selection = pdfSourceSelection(other.entry, afterSelection);
        other.historyBefore = { entry: other.entry, selection };
      }
    }
    if(split)restoreInlineCaret(context,caretBase,caretBaseOffset,findSplitBullet(state.view,policy),0,'bullet split');
    if (join) {
      const joinedAt = join.first.text.length + (forwardJoin ? 0 : 1);
      restoreInlineCaret(context, text, caretBaseOffset, findInlineFlow(state.view, policy), joinedAt,
        'bullet join',{targetDraft:joinedDraft});
    }
    if (paragraphSplit) {
      const target = state.view.verifiedParagraphSplit;
      restoreInlineCaret(context,caretBase,caretBaseOffset,target,target?.offset,'paragraph split');
    }
    if (multilineReplacement) {
      const target = state.view.verifiedParagraphSplit;
      const insertedTail = replacement.replacement.split('\n').at(-1).length;
      const caret = replacement.displayRange.start + replacement.replacement.length;
      restoreInlineCaret(context,draft,caret,target,target&&target.offset+insertedTail,'paste');
    }
    if (continuation) {
      const target = state.view.verifiedContinuation;
      restoreInlineCaret(context,caretBase,caretBaseOffset,target,target&&target.offset+continuationBody.length,'new passage');
    }
    return !inlineSessions.has(context) || context.entry !== entry;
  })().catch(error => {
    if (error instanceof CommittedPresentationFailure && exact && recoveryText) {
      context.historyBefore = null;
      if (context.pendingPlainDelete === pendingDelete) context.pendingPlainDelete = null;
      if (context.pendingReplacement === pendingReplacement) context.pendingReplacement = null;
      if (context.cutDraft === text) context.cutDraft = null;
    }
    return handleInlinePublicationFailure(context, error, draft, recoveryText);
  }).finally(() => {
    inlineTransaction = null; context.inFlight = false; updateControls();
    if (!inlineSessions.has(context)) return;
    const latest = context.surface.value;
    const mapped = state.view?.inlineIndex?.bySource.get(context.entry.file)?.get(context.entry.start) === context.entry;
    if (context.composing) return;
    if (inlineDirty(context)) {
      if (state.buildEpoch === epoch && (!context.error || (latest !== draft && mapped && fresh()))) {
        queueInlineEdit(context);
      }
    } else if (!context.error && document.activeElement !== context.surface.element) {
      closeInlineEdit(context);
    }
  });
  updateControls();
  return inlineTransaction;
}

async function finishInlineEdit({ verify = false, keepFocus = false, current = () => true } = {}) {
  if (!current()) return false;
  if (!verify && hasInlineDrafts() && !$('auto').checked) {
    toast('Choose Compile or Save to apply the pending PDF edits.');
    return false;
  }
  for (const context of inlineSessions) {
    while (inlineSessions.has(context)) {
      if (!current()) return false;
      if (!await flushInlineEdit(context, null, { automatic: !verify, owns: current })) return false;
      if (!current()) return false;
      if (!inlineSessions.has(context)) break;
      if (context.composing) {
        return false;
      }
      if (context.surface.value === context.entry.text) {
        if (!keepFocus || document.activeElement !== context.surface.element) closeInlineEdit(context);
        break;
      }
    }
  }
  return true;
}

function canChooseMode() {
  return !!state.client && !closingTabs && !homeLauncher.onHome && !state.opening && !state.saving &&
    !state.mutating && !state.composing && ![...inlineSessions].some(context => context.composing);
}
let pdfModeRequest=null;
async function choosePdfMode(mode){
  pdfModeRequest?.abort();
  const active = projectSessions.ownsActivation();
  if(mode===state.mode||!canChooseMode()||document.querySelector('dialog[open]'))return;
  const origin=$(mode+'-mode'),client=state.client,generation=homeLauncher.generation;
  const from=state.mode;
  origin.focus({preventScroll:true});
  if(document.activeElement!==origin)return;
  const attempt=new AbortController(),{signal}=attempt,cancel=()=>attempt.abort();
  pdfModeRequest=attempt;
  origin.addEventListener('blur',cancel,{once:true,signal});
  document.addEventListener('pointerdown',cancel,{capture:true,signal});
  document.addEventListener('keydown',cancel,{capture:true,signal});
  document.addEventListener('wheel',cancel,{capture:true,passive:true,signal});
  window.addEventListener('blur',cancel,{signal});
  const owns=()=>active()&&canChooseMode()&&!signal.aborted&&pdfModeRequest===attempt&&state.client===client&&
    homeLauncher.generation===generation&&!homeLauncher.onHome&&!state.opening&&!closingTabs&&
    state.mode===from&&document.activeElement===origin&&!document.querySelector('dialog[open]');
  try{
    if(await finishInlineEdit({current: owns})&&owns())setMode(mode);
  }catch(error){if(owns())toast(message(error))}
  finally{cancel();if(pdfModeRequest===attempt)pdfModeRequest=null}
}

function setMode(value) {
  const changed = state.mode !== value;
  state.mode = value;
  if (changed) { pdfSourceJump?.abort(); pdfKeyboardEntry?.abort(); keyboardPdfReturn = null; clearPdfTextRange(); canvas.clear() }
  $('pages').classList.toggle('read-mode', value === 'read');
  $('pages').classList.toggle('inline-mode', value === 'inline');
  if (changed) pdfEditMenu.hide(false);
  $('pdf-edit-actions').classList.toggle('hidden', value !== 'inline');
  surfaceElements.scroller.setAttribute('aria-keyshortcuts', value === 'inline' ?
    'Control+G F6 Enter Shift+F10 Control+Shift+Enter' : value === 'read' ? 'Control+G F6' : 'Control+G F6 Enter');
  if (value === 'select') sourceHighlight.update(canvas.selection); else sourceHighlight.clear();
  for (const mode of ['select', 'inline', 'read']) {
    $(mode + '-mode').classList.toggle('active', value === mode);
    $(mode + '-mode').setAttribute('aria-pressed', String(value === mode));
  }
  updateControls();
}

editor.onDidChangeModelContent(event => {
  if (state.suppress || !state.project) return;
  preliminary?.clear();
  const trace = diagnostics.begin('source-feedback');
  if (!state.composing && Date.now() - state.lastHistory > 650) state.typingGroup++;
  state.lastHistory = Date.now();
  const changes = event.changes.map(c => ({ offset: c.rangeOffset, length: c.rangeLength, text: c.text }));
  state.client.edit(state.file, changes, state.typingGroup).catch(() => { }); sourceChanged();
  if (!trace) {
    return;
  }
  trace.mark('feedback-updated');
  const { client, file, revision, buildEpoch } = state;
  const generation = homeLauncher.generation;
  const modelVersion = model.getVersionId();
  trace.finish('feedback', {
    paint: true,
    isCurrent: () =>
      state.client === client &&
      state.file === file &&
      state.revision === revision &&
      state.buildEpoch === buildEpoch &&
      homeLauncher.generation === generation &&
      !homeLauncher.onHome &&
      editor.getModel() === model &&
      model.getVersionId() === modelVersion,
  });
});
// Monaco's context-menu and accessibility undo paths reach the model methods.
// Route those through the same native history as keyboard and toolbar actions.
model.undo = () => commands.run('undo');
model.redo = () => commands.run('redo');
editor.addAction({ id: 'texloom.undo', label: 'Undo', precondition: 'texloomCanUndo', contextMenuGroupId: '1_modification', contextMenuOrder: 1, run: model.undo });
editor.addAction({ id: 'texloom.redo', label: 'Redo', precondition: 'texloomCanRedo', contextMenuGroupId: '1_modification', contextMenuOrder: 2, run: model.redo });
for (const earlier of [true, false]) {
  editor.addAction({
    id: earlier ? 'texloom.moveEarlier' : 'texloom.moveLater',
    label: earlier ? 'Move paragraph or list item earlier' : 'Move paragraph or list item later',
    precondition: 'texloomCanReorder',
    contextMenuGroupId: '1_modification', contextMenuOrder: earlier ? 3 : 4,
    keybindings: [monaco.KeyMod.Alt | (earlier ? monaco.KeyCode.PageUp : monaco.KeyCode.PageDown)],
    run: () => reorderDocumentUnit(earlier)
  });
}
editor.onDidCompositionStart(() => {
  if (!state.composing) {
    state.typingGroup++;
    sourceCompositionEpoch++;
  }
  preliminary?.clear(); state.composing = true; state.lastHistory = 0; canvas.clear(); updateControls();
});
editor.onDidCompositionEnd(() => {
  state.composing = false; state.lastHistory = 0;
  if (!state.busy && state.pending) finishJob();
  else { scheduleCompile(); updateControls() }
});
editor.onDidChangeCursorPosition(() => { const position = editor.getPosition(); $('cursor').textContent = 'Ln ' + position.lineNumber + ', Col ' + position.column });
function sendSelection(selections = editor.getSelections()) {
  if (state.suppress || !state.client || state.opening || state.mutating || state.client.error) return;
  const ranges = (selections || []).map(s => ({
    anchor: model.getOffsetAt({ lineNumber: s.selectionStartLineNumber, column: s.selectionStartColumn }),
    head: model.getOffsetAt({ lineNumber: s.positionLineNumber, column: s.positionColumn })
  }));
  if (ranges.length) state.client.selection(state.file, ranges[0].anchor, ranges[0].head, ranges.slice(1)).catch(() => { });
}
editor.onDidChangeCursorSelection(event => {
  // Explicit cursor movement breaks a typing group; content-driven movement does not.
  if (event.reason === 3) state.lastHistory = 0;
  sendSelection([event.selection, ...event.secondarySelections]);
});
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => commands.run('save'));
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => commands.run('compile'));
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ, model.undo);
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ, model.redo);
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, model.redo);
$('edit-form').onsubmit = async event => {
  event.preventDefault(); const context = state.dialog; if (context?.switching) return;
  if (!currentTextEditor(context)) {
    if (context) toast('The selection changed. Reopen the editor from the current PDF.');
    return;
  }
  const text = $('edit-text').value, plain = $('plain').checked;
  const returnFrameFocus = isPositionedSelectionFrame(context.origin, context.selection);
  closeTextEditor(true, true);
  if (context?.kind === 'paragraph') return appendParagraph(context, text);
  if (context?.kind === 'text-object') {
    if (context.literalMode) return textOperation(context.selection, { literalEdits: literalChanges(context), spacingEdits: spacingChanges(context), returnFrameFocus });
    return textOperation(context.selection, { content: text, plain, returnFrameFocus });
  }

};
$('cancel-edit').onclick = () => closeTextEditor();
$('edit-dialog').addEventListener('cancel', event => {
  event.preventDefault();
  closeTextEditor();
});
$('edit-dialog').addEventListener('close', () => {
  if (!$('edit-dialog').open && state.dialog) closeTextEditor(false);
});
window.addEventListener('resize', positionTextEditor);
if (globalThis.ResizeObserver) new ResizeObserver(positionTextEditor).observe($('edit-dialog'));
$('plain').onchange = () => {
  const plain = $('plain').checked; applyTextInputAppearance($('edit-text'), { plain });
  $('edit-help').textContent = plain ? 'Special LaTeX characters are inserted as visible text. Check the PDF for the typeset result.' : 'Edit the LaTeX fragment, including its formatting commands.';
};
$('edit-latex').onclick = async () => {
  const context=state.dialog,dialog=$('edit-dialog'),button=$('edit-latex');
  const current=()=>dialog.open&&state.dialog===context;
  if(!currentTextEditor(context)||!context?.literalMode||context.switching)return;
  button.setAttribute('aria-disabled','true');
  context.switching = true; for (const run of editInputs(context)) run.input.disabled = true;
  try {
    const content = await invoke('preview_text_edit', { content: context.selection.content, document: state.sources[state.project.main], edits: literalChanges(context), spacingEdits: spacingChanges(context) });
    if(!current())return;
    if(!currentTextEditor(context))throw new StaleCandidate();
    const transfer=document.activeElement===button;
    context.literalMode = false; $('edit-text').value = content; $('edit-text').classList.remove('hidden'); $('literal-fields').classList.add('hidden'); $('spacing-fields').classList.add('hidden'); $('edit-latex').classList.add('hidden');
    $('protected-fields').classList.add('hidden'); applyTextInputAppearance($('edit-text'), { plain: false });
    positionTextEditor();
    $('plain-label').classList.remove('hidden');$('plain').checked=false;$('plain').disabled=true;$('edit-help').textContent='LaTeX mode: edit commands carefully. Changes are compiled before acceptance.';
    if(transfer)$('edit-text').focus({preventScroll:true});
  }catch(error){if(current())toast(message(error))}
  finally{
    context.switching=false;
    if(current()){
      for(const run of editInputs(context))run.input.disabled=false;
      button.removeAttribute('aria-disabled');
    }
  }
};
for (const name of ['compile', 'save', 'undo', 'redo']) $(name).onclick = () => commands.run(name);
$('save-copy').onclick = saveProjectCopy;
$('recover-save').onclick = showSaveRecovery;
$('show-pdf').onclick = () => commands.run('showPdf');
$('cancel-compile').onclick = cancelCompile;
$('open').onclick = async () => { try { const path = await open({ multiple: false, filters: [{ name: 'LaTeX document', extensions: ['tex'] }] }); if (typeof path === 'string') await openProject(path) } catch (error) { toast(message(error)) } };
$("export").onclick = async () => {
  const { client, revision } = state;
  const identity = sessionIdentity(state);
  const generation = homeLauncher.generation;
  const ownsWorkspace = () =>
    state.client === client &&
    !homeLauncher.onHome &&
    homeLauncher.generation === generation;
  const getIdentity = () =>
    ownsWorkspace() && !hasInlineDrafts() ? sessionIdentity(state) : null;
  const ready = () => {
    if (!ownsWorkspace()) {
      return false;
    }
    if (sessionIdentity(state) !== identity) {
      toast("The source changed. Choose Export again.");
      return false;
    }
    if (!canExport() || hasInlineDrafts()) {
      toast("Wait for the current operation before exporting.");
      return false;
    }
    return true;
  };
  if (!ready()) {
    return;
  }

  let prepared = null;
  let ownsJob = false;
  try {
    const path = await save({
      defaultPath: "document.pdf",
      filters: [{ name: "PDF document", extensions: ["pdf"] }],
    });
    if (!path || !ready()) {
      return;
    }
    await client.flush();
    if (!ready()) {
      return;
    }

    state.busy = true;
    state.cancelRequested = false;
    ownsJob = true;
    clearTimeout(state.compileTimer);
    updateControls();
    const candidate = await stageCandidate({
      revision,
      identity,
      getIdentity,
      compile: () => client.compile(null, "export"),
      prepare: prepareResult,
      policy: null,
      requireVerified: true,
      verify: (result) => client.verify(result.build_id),
    });
    prepared = candidate.prepared;
    if (getIdentity() !== identity) {
      throw new StaleCandidate();
    }

    state.mutating = true;
    editorReadOnly();
    updateControls();
    await client.exportBuild(candidate.result.build_id, path);
    if (ownsWorkspace()) {
      toast("PDF exported from a clean build of this source revision.");
    }
  } catch (error) {
    if (ownsWorkspace()) {
      showFailure(error);
    }
  } finally {
    try {
      try {
        prepared?.dispose?.();
      } catch {}
      try {
        if (prepared?.pdf) {
          await prepared.pdf.destroy();
        }
      } catch {}
    } finally {
      if (ownsJob && state.client === client) {
        state.mutating = false;
        try {
          editorReadOnly();
        } finally {
          finishJob();
        }
      }
    }
  }
};

function changeBuildProfile(main, engine) {
  if (!canChangeBuildProfile()) {
    $('main-file').value = state.project?.main ?? '';
    $('engine').value = state.engine;
    return;
  }
  state.project.main = main;
  state.engine = engine;
  state.client.profile(main, engine).catch(() => { });
  sourceChanged();
}
$('engine').onchange = () => changeBuildProfile(state.project?.main, $('engine').value);
$('main-file').onchange = () => changeBuildProfile($('main-file').value, state.engine);
const autoCompilePreference = 'texloom.autoCompile';
try {
  const saved = localStorage.getItem(autoCompilePreference);
  if (saved === 'on' || saved === 'off') $('auto').checked = saved === 'on';
} catch { }
$('auto').onchange = () => {
  const enabled = $('auto').checked;
  try { localStorage.setItem(autoCompilePreference, enabled ? 'on' : 'off') } catch { }
  if (!enabled) {
    clearTimeout(state.compileTimer);
    if (state.pending === 'auto') state.pending = false;
    for (const context of inlineSessions) { clearTimeout(context.timer); context.timer = null }
  } else if (hasInlineDrafts()) {
    for (const context of inlineSessions) {
      if (inlineDirty(context)) queueInlineEdit(context);
    }
  } else if (state.compiled !== state.revision) void compile('auto');
  updateControls();
};
function openParagraphEditor() {
  if (state.dialog || document.querySelector('dialog[open]')) return;
  state.dialog = { kind: 'paragraph', identity: sessionIdentity(state), ...editDialogOwner($('preview-scroll')) };
  showEditor('Add paragraph at end of document', '', true, true);
  $('plain-label').classList.add('hidden');
  $('edit-help').textContent = 'Enter one paragraph of plain text.';
}
for (const name of ['before', 'after', 'edit', 'source', 'detach', 'reset']) {
  $('object-' + name).onclick = () => canvas.command(name);
}
$('object-add-lines').onchange=event=>{
  if(event.currentTarget.checked)toast('Click another text line on this page to add it to the selection.');
};
$('object-apply').onclick = () => {
  const selection = canvas.selection;
  if (!selection) return;
  canvas.command('move', selection, Number($('object-dx').value) * PT_PER_MM - (selection.dx || 0),
    Number($('object-dy').value) * PT_PER_MM - (selection.dy || 0));
};
for (const mode of ['select', 'inline', 'read']) {
  $(mode+'-mode').onclick=()=>choosePdfMode(mode);
}
for (const id of ['compile', 'undo', 'redo', 'zoom-in', 'zoom-out', 'fit']) {
  $(id).addEventListener('mousedown', event => {
    if (event.button === 0 && document.activeElement === inlineEditContext?.surface.element && hasCurrentPdfCaret())
      event.preventDefault();
  });
}
function relayoutWorkspacePDF() {
  const view = state.view;
  if (!view || homeLauncher.onHome) return;
  if (!inlineSessions.size) {
    if (!state.zoom) void renderPDF();
    return;
  }
  // A width change moves the page shell. Keep the draft at its existing PDF coordinates.
  for (const { surface, entry } of inlineSessions) {
    if (surface.page && !surface.unmapped) {
      surface.position(surface.page, entry, view.scale, surfaceElements.scroller);
    }
  }
}
const paneDivider = $('pane-divider'), workspacePanes = $('workspace-panes');
const defaultSourceShare = 44, minSourceShare = 30, maxSourceShare = 70;
let sourceShare = defaultSourceShare, paneDrag = null, paneRelayoutFrame = null;
function applySourceShare(value, { settled = true } = {}) {
  const next = Math.max(minSourceShare, Math.min(maxSourceShare, Math.round(value)));
  if (next !== sourceShare) {
    sourceShare = next;
    workspacePanes.style.setProperty('--source-pane-share', next + '%');
    paneDivider.setAttribute('aria-valuenow', String(next));
  }
  // Update draft placement during the gesture. Fit calculations for a clean
  // preview run once after release, using the resulting width.
  if (!(settled || inlineSessions.size) || paneRelayoutFrame !== null) return;
  const view = state.view;
  if (!view) return;
  paneRelayoutFrame = requestAnimationFrame(() => {
    paneRelayoutFrame = null;
    if (view === state.view) relayoutWorkspacePDF();
  });
}
function finishPaneDrag(event, { cancel = false } = {}) {
  if (!paneDrag || event.pointerId !== paneDrag.pointerId) return;
  const drag = paneDrag; paneDrag = null;
  paneDivider.classList.remove('resizing');
  if (paneDivider.hasPointerCapture(drag.pointerId)) paneDivider.releasePointerCapture(drag.pointerId);
  applySourceShare(cancel ? drag.start : sourceShare);
}
paneDivider.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary || paneDrag || homeLauncher.onHome) return;
  event.preventDefault();
  if (document.activeElement !== inlineEditContext?.surface.element) paneDivider.focus({ preventScroll: true });
  paneDivider.setPointerCapture(event.pointerId);
  paneDrag = { pointerId: event.pointerId, start: sourceShare, x: event.clientX };
  paneDivider.classList.add('resizing');
};
paneDivider.onpointermove = event => {
  if (!paneDrag || event.pointerId !== paneDrag.pointerId) return;
  const width = workspacePanes.getBoundingClientRect().width;
  if (width > 0) applySourceShare(paneDrag.start + 100 * (event.clientX - paneDrag.x) / width, { settled: false });
};
paneDivider.onpointerup = event => finishPaneDrag(event);
paneDivider.onpointercancel = paneDivider.onlostpointercapture = event => finishPaneDrag(event, { cancel: true });
paneDivider.onkeydown = event => {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || paneDrag) return;
  const value = { ArrowLeft: sourceShare - 5, ArrowRight: sourceShare + 5, Home: minSourceShare, End: maxSourceShare }[event.key];
  if (!Number.isFinite(value)) return;
  event.preventDefault(); applySourceShare(value);
};
paneDivider.ondblclick = () => applySourceShare(defaultSourceShare);

const paneWidthDialog = $('pane-width-dialog'), sourceWidthControl = $('source-width');
sourceWidthControl.min = String(minSourceShare);
sourceWidthControl.max = String(maxSourceShare);
function showSourceWidthValue() {
  const value = sourceWidthControl.value + '%';
  $('source-width-value').textContent = value;
  sourceWidthControl.setAttribute('aria-valuetext', value);
}
$('pane-widths').onclick = event => {
  if (homeLauncher.onHome || paneDrag || document.querySelector('dialog[open]')) return;
  sourceWidthControl.value = String(sourceShare);
  showSourceWidthValue();
  event.currentTarget.focus({ preventScroll: true });
  paneWidthDialog.showModal();
};
sourceWidthControl.oninput = showSourceWidthValue;
$('pane-width-cancel').onclick = () => paneWidthDialog.close();
$('pane-width-form').onsubmit = event => {
  event.preventDefault();
  if (!paneWidthDialog.open) return;
  if (!homeLauncher.onHome) applySourceShare(sourceWidthControl.valueAsNumber);
  paneWidthDialog.close();
};
$('toggle-files').onmousedown = event => {
  if (event.button === 0 && document.activeElement === inlineEditContext?.surface.element) event.preventDefault();
};
$('toggle-files').onclick = () => {
  const toggle = $('toggle-files'), pane = $('project-files');
  const hidden = pane.classList.toggle('hidden');
  if (hidden && pane.contains(document.activeElement)) toggle.focus({ preventScroll: true });
  $('workspace-editor').classList.toggle('files-collapsed', hidden);
  toggle.setAttribute('aria-expanded', String(!hidden));
  toggle.title = hidden ? 'Show project files' : 'Hide project files';
  const view = state.view;
  if (view) requestAnimationFrame(() => { if (state.view === view) relayoutWorkspacePDF() });
};
$('zoom-in').onclick = () => renderPDF(Math.min(2.5, (state.zoom || state.view?.scale || 1) + 0.1));
$('zoom-out').onclick = () => renderPDF(Math.max(0.2, (state.zoom || state.view?.scale || 1) - 0.1));
$('fit').onclick = () => renderPDF(0);
let resizeTimer; window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(relayoutWorkspacePDF, 180) });
function syncCompilerOutput() {
  const panel = $('log-panel'), parked = homeLauncher.onHome;
  panel.inert = parked;
  panel.classList.toggle('home-parked', parked);
  $('log-toggle').setAttribute('aria-expanded', String(!parked && !panel.classList.contains('hidden')));
}
function setCompilerOutput(open, { focus = false } = {}) {
  $('log-panel').classList.toggle('hidden', !open);
  syncCompilerOutput();
  if (focus && !homeLauncher.onHome) $(open ? 'close-log' : 'log-toggle').focus({ preventScroll: true });
}
$('log-toggle').onclick = () => setCompilerOutput($('log-panel').classList.contains('hidden'), { focus: true });
$('close-log').onclick = () => setCompilerOutput(false, { focus: true });
$('banner').onclick = () => setCompilerOutput(true, { focus: true });
$('log-panel').onkeydown = event => {
  if (event.key !== 'Escape' || event.isComposing) return;
  event.preventDefault(); event.stopPropagation(); setCompilerOutput(false, { focus: true });
};
async function disposeRetiredProject(session) {
  try { session.snapshot.view?.dispose() } catch (error) { toast(message(error)) }
  try { await session.snapshot.pdf?.destroy() } catch (error) { toast(message(error)) }
  try {
    const reply = await invoke('close_document', {
      projectId: session.project.id,
      revision: session.client.snapshot.revision, discardRecovery: true
    });
    if (reply?.warning) toast(reply.warning);
  } catch (error) { toast(message(error)) }
}

async function stopTabPreview(session) {
  const job = session.previewJob;
  const target = projectSessions.stateFor(session, state);
  if (!job || !target) return;
  job.cancelled = true;
  target.pending = false; target.cancelRequested = true;
  if (target === state) { clearTimeout(state.compileTimer); preliminary?.clear() }
  await session.client.cancel();
  await job.done;
}
function captureCurrentEdits() {
  return captureCloseEdits(state, () => {
    const contexts = [...inlineSessions];
    if (inlineTransaction || inlineCutPending || contexts.some(context => context.composing)) return null;
    return contexts.filter(inlineDirty);
  });
}

function lockProjectForClose(locked) {
  // Ordinary Save permits more typing. A native close releases the document,
  // so stop new input for the final flush and close request only.
  state.saving = locked;
  surfaceElements.scroller.inert = locked;
  editorReadOnly();
  updateControls();
}

async function closeProjectTab(id, { duringClose = false, approved = null } = {}) {
  if (closingProjectTab || (closingTabs && !duringClose)) return false;
  const session = projectSessions.items.get(id);
  if (!session) return false;
  closingProjectTab = true;
  try {
    await stopTabPreview(session);
    const active = projectSessions.active?.project.id;
    const returnTo = !duringClose && active !== id ? active : null;
    const returnHome = !duringClose && homeLauncher.onHome;
    try { return await closeSelectedProjectTab(id, duringClose, approved, returnTo) }
    finally {
      if (returnTo && projectSessions.active?.project.id === id && projectSessions.items.has(returnTo)) {
        await switchProjectTab(returnTo);
      }
      if (returnHome && !homeLauncher.onHome) void homeLauncher.show();
    }
  } catch (error) { toast(message(error)); return false }
  finally {
    closingProjectTab = false;
    updateControls();
  }
}

async function closeSelectedProjectTab(id, duringClose, approved, returnTo) {
  if (projectSessions.active?.project.id !== id && !await switchProjectTab(id, { duringClose, schedule: false })) return false;
  const owns = projectSessions.ownsActivation();
  let current = approved ?? captureCurrentEdits();
  if (!canParkProject(state) || !current()) {
    toast('Finish the current edit before closing the project.'); return false
  }
  if (!approved && (dirty() || hasInlineDrafts())) {
    const action = await chooseUnsavedAction();
    if (!owns() || !current() || !canParkProject(state)) return false;
    if (action === 'save') {
      const saved = await saveProject();
      if (!saved || !owns() || dirty() || hasInlineDrafts()) return false;
      current = captureCurrentEdits();
    } else if (action !== 'discard') return false;
  }
  const client = state.client, project = state.project;
  if (!owns() || project?.id !== id || !canParkProject(state) || !current()) return false;
  lockProjectForClose(true);
  try {
    await client.flush();
    if (!owns() || !current()) throw Error('The edits changed before closing. Review them and try again.');
    const reply = await invoke('close_document', { projectId: id, revision: client.snapshot.revision, discardRecovery: true });
    if (reply?.warning) toast(reply.warning);
  } catch (error) { toast(message(error)); return false }
  finally { lockProjectForClose(false) }
  const oldView = state.view, oldPDF = state.pdf;
  const focus=captureProjectTransitionFocus({last:projectSessions.items.size===1});
  for (const context of inlineSessions) closeInlineEdit(context);
  parkCurrentProject(); projectSessions.forget(id);
  const next = projectSessions.items.has(returnTo) ? returnTo : [...projectSessions.items.keys()].at(-1);
  if (next) {
    restoreProjectTab(next); sendSelection();
    resumeProjectCompile();
  } else {
    Object.assign(state, {
      project: null, client: null, sources: {}, saved: {}, savedProfile: null, file: '', engine: 'auto',
      revision: 0, compiled: -1, result: null, pdf: null, view: null, recovery: null, restoredDirty: false, compileApproved: false, compileFeedback: null,
      canUndo: false, canRedo: false, mode: 'inline', pending: false, cancelRequested: false, zoom: 0
    });
    resetEmptyPreview();
    renderDiagnostics([]);
    renderSaveRecoveries();
    setupHelp.update(null);
    $('pdf-query').value = '';
    $('project-name').textContent = 'Document studio';
    $('save-copy').classList.add('hidden');
    $('log').textContent = '';
    $('banner').textContent = '';
    $('banner').classList.add('hidden');
    setCompilerOutput(false);
    syncEditor(); status(); updateControls(); void homeLauncher.show();
  }
  settleProjectTransitionFocus(focus);
  try { oldView?.dispose() } catch (error) { toast(message(error)) }
  if (oldPDF) try { await oldPDF.destroy() } catch (error) { toast(message(error)) }
  return true;
}
async function closeAllProjectTabs(mainId) {
  if (closingTabs) return;
  closingTabs = true;
  editorReadOnly();
  const onHome = homeLauncher.onHome;
  const decisions = new Map();
  let ready = false;
  try {
    // Gather choices before releasing any project. Cancel leaves every tab open.
    for (const id of [mainId, ...[...projectSessions.items.keys()].filter(id => id !== mainId)]) {
      if (!await switchProjectTab(id, { duringClose: true, schedule: false })) return;
      const current = captureCurrentEdits();
      if (!current()) return toast('Finish the current edit before closing the project.');
      const decision = dirty() || hasInlineDrafts() ? await chooseUnsavedAction() : 'discard';
      if (decision !== 'save' && decision !== 'discard') return;
      if (!current()) return toast('The edits changed. Review them before closing.');
      decisions.set(id, { decision, current });
    }
    // Run all requested saves before discarding any other tab.
    for (const [id, choice] of decisions) {
      if (choice.decision !== 'save') continue;
      if (!await switchProjectTab(id, { duringClose: true, schedule: false })) return;
      await stopTabPreview(projectSessions.active);
      if (!choice.current()) return toast('The edits changed. Review them before saving.');
      const saved = await saveProject();
      if (!saved || dirty() || hasInlineDrafts()) return;
      choice.current = captureCurrentEdits();
    }
    for (const [id, choice] of decisions) {
      if (!await closeProjectTab(id, { duringClose: true, approved: choice.current })) return;
    }
    ready = true;
  } finally {
    if (!ready && projectSessions.items.has(mainId)) {
      await switchProjectTab(mainId, { duringClose: true, schedule: false });
      if (onHome) void homeLauncher.show();
    }
    closingTabs = false;
    editorReadOnly(); updateControls();
    if (!ready) resumeProjectCompile();
  }
  await getCurrentWindow().close();
}

function chooseUnsavedAction() {
  const dialog = $('unsaved-close-dialog');
  $('unsaved-close-project').textContent = state.project?.name || '';
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.showModal();
    dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
  });
}
const closeController = new CloseController({
  getState: () => state, isDirty: () => dirty() || hasInlineDrafts(), confirm, invoke, notify: toast,
  ownsActivation: () => projectSessions.ownsActivation(),
  captureEdits: captureCurrentEdits,
  beforeClose: async () => {
    await stopTabPreview(projectSessions.active);
    if (state.busy || inlineTransaction) throw Error('Finish the current operation before closing.');
  },
  onClosed: () => {
    clearTimeout(state.compileTimer);
    state.client?.disconnect();
    endWorkspaceInput();
    canvas.destroy();
    projectTabs.dispose();
    pdfSearch.reset();
    pdfNavigation.dispose();
  },
  chooseUnsavedAction: draftRecoveryEnabled ? null : chooseUnsavedAction, saveProject,
  closeWindow: () => getCurrentWindow().close(),
  lock: () => lockProjectForClose(true),
  unlock: () => lockProjectForClose(false)
});
getCurrentWindow().onCloseRequested(event => {
  if (closingProjectTab) { event.preventDefault(); return }
  if (projectSessions.items.size > 1 || closingTabs) {
    event.preventDefault();
    if (!closingTabs) void closeAllProjectTabs(projectSessions.active?.project.id).catch(error => toast(message(error)));
    return;
  }
  if (inlineEditContext) {
    if (hasInlineDrafts()) {
      if (!$('auto').checked && !inlineTransaction && !draftRecoveryEnabled) return closeController.handle(event);
      event.preventDefault();
      if ($('auto').checked) void finishInlineEdit();
      toast(inlineTransaction ? 'Let the current PDF edit finish before closing.' :
        'Choose Compile or Save to apply the pending PDF edits before closing.');
      return;
    }
    closeInlineEdit(inlineEditContext);
  }
  return closeController.handle(event);
});
async function focusVisiblePdfCaret(scroller){
  if(!fresh()||!state.view)return toast('Compile the current source before typing in the PDF.');
  const view=state.view,identity=sessionIdentity(state),scale=view.scale;
  const {scrollTop,scrollLeft}=scroller;
  pdfKeyboardEntry?.abort();
  const attempt=new AbortController(),{signal}=attempt;
  pdfKeyboardEntry=attempt;
  const cancel=()=>attempt.abort();
  scroller.addEventListener('blur',cancel,{once:true,signal});
  document.addEventListener('pointerdown',cancel,{capture:true,signal});
  document.addEventListener('wheel',cancel,{capture:true,passive:true,signal});
  document.addEventListener('keydown',cancel,{capture:true,signal});
  window.addEventListener('blur',cancel,{signal});
  const current=()=>!signal.aborted&&!closingTabs&&!homeLauncher.onHome&&state.mode==='inline'&&
    state.view===view&&view.scale===scale&&sessionIdentity(state)===identity&&fresh()&&
    document.activeElement===scroller&&scroller.scrollTop===scrollTop&&scroller.scrollLeft===scrollLeft;
  const viewport=scroller.getBoundingClientRect();
  const insideViewport=({left,right,top,bottom})=>left<viewport.right&&right>viewport.left&&
    top<viewport.bottom&&bottom>viewport.top;
  try{
    const saved=keyboardPdfReturn;
    keyboardPdfReturn=null;
    if(saved?.selection.view===view&&saved.identity===identity){
      const point=saved.selection.range?.head??saved.selection.caret;
      const page=view.pages[(point.row?.line.page??point.entry.page)-1];
      const hit=point.row&&page?.inlineLineHits?.get(point.row.line.originalLine||point.row.line);
      if(hit?.isConnected&&insideViewport(hit.getBoundingClientRect())&&current()){
        restorePdfSelection(saved.selection);
        if(document.activeElement!==scroller)return;
      }
    }
    const parked = inlineEditContext;
    if (parked && parked.lastSelection && inlineSessions.has(parked)) {
      const { entry, surface, lastSelection: selection } = parked;
      if (!isPdfSelectionOnly(entry) && view.inlineIndex?.bySource.get(entry.file)?.get(entry.start) === entry) {
        const row = surface.rowAt(selection.head, entry.rows);
        const page = row && view.pages[(row.line.page ?? entry.page) - 1];
        const hit = row && page?.inlineLineHits?.get(row.line.originalLine || row.line);
        if (hit?.isConnected && surface.element.isConnected && insideViewport(hit.getBoundingClientRect()) &&
          current() && selection.anchor <= surface.value.length && selection.head <= surface.value.length) {
          if (surface.page !== page) surface.position(page, entry, view.scale, scroller);
          surface.select(selection.head, surface.rowAt(selection.head), selection.anchor,
            surface.verticalX, surface.affinityAt(selection.head));
          surface.drawSelection();
          if (document.activeElement === surface.element) return;
        }
      }
    }
    for(const page of pagesInVerticalRange(view.pages,viewport.top,viewport.bottom)){
      if(!insideViewport(page.shell.getBoundingClientRect()))continue;
      if(view.lazy){
        try{
          await view.ensurePage(page.number);
          if(!current())return;
          await view.loadDirectionalPage?.(page.number);
        }catch{if(!current())return;continue}
      }
      if(!current())return;
      for(const line of page.lines){
        const hit=page.inlineLineHits?.get(line),mapped=view.inlineIndex?.byLine.get(line);
        if(!hit?.isConnected||!insideViewport(hit.getBoundingClientRect())||
          !mapped||isPdfSelectionOnly(mapped.entry))continue;
        const {entry,row}=mapped;
        const point={entry,row,offset:row.start};
        if(focusMappedPdfPoint(point,{reveal:false}))return;
        const first=rangePointAtRow(entry,row,row.line.x);
        if(first&&focusMappedPdfPoint(first,{reveal:false}))return;
      }
    }
    if(current())toast('No editable PDF text is visible here. Scroll to a mapped passage or use the source editor.');
  }finally{
    attempt.abort();
    if(pdfKeyboardEntry===attempt)pdfKeyboardEntry=null;
  }
}
window.addEventListener('keydown',event=>{
  if(event.key!=='F6'||event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||
    event.altKey||event.shiftKey||!state.project||homeLauncher.onHome||closingTabs||state.composing||
    inlineEditContext?.composing||document.querySelector('dialog[open]'))return;
  const scroller=surfaceElements.scroller;
  if($('pdf-preview').contains(document.activeElement)){
    rememberPdfKeyboardReturn();
    event.preventDefault();
    editor.focus();
  }else if(editor.hasTextFocus()){
    event.preventDefault();
    scroller.focus({preventScroll:true});
  }
},true);
surfaceElements.scroller.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||
    homeLauncher.onHome||closingTabs)return;
  const scroller=surfaceElements.scroller,{target,key}=event;
  if(target===scroller&&key==='Enter'&&state.mode!=='read'){
    event.preventDefault();
    if(state.mode==='select')canvas.focusVisibleSelectionLine(scroller);
    else void focusVisiblePdfCaret(scroller);
    return;
  }
  if(state.mode!=='select')return;
  if(key==='Escape'&&target?.matches?.('.line-hit,.text-object-frame')){
    event.preventDefault();
    canvas.clear();
    scroller.focus({preventScroll:true});
  }else if((key==='ArrowUp'||key==='ArrowDown')&&target?.matches?.('.line-hit')&&
    canvas.focusAdjacentSelectionLine(target,key==='ArrowUp'?-1:1)){
    event.preventDefault();
  }
});
document.addEventListener('keydown', event => {
  const command = workspaceShortcut(event);
  if (!command || homeLauncher.onHome || editor.hasTextFocus() || document.querySelector('dialog[open]') ||
      event.target.closest?.('input,textarea,select,[contenteditable]')) return;
  event.preventDefault();
  void commands.run(command);
});
$('recovery-choice').onchange = renderRecoveryFiles;
$('layout-controls').onclick = () => commands.run('layout');
$('controls-close').onclick=()=>$('controls-dialog').close();
$('controls-dialog').addEventListener('close',()=>{
  if($('controls-dialog').open)return;
  const context=layoutContext;layoutContext=null;
  // This modal covers the toolbar, so closing it is the way to stop its compile.
  if(context?.applying&&state.client===context.client&&state.busy&&!state.mutating){
    void cancelCompile();toast('Layout change canceled.');
  }
  if(!context||document.activeElement!==document.body||state.client!==context.client||
      homeLauncher.onHome||homeLauncher.generation!==context.generation)return;
  if(!context.origin.disabled&&context.origin.isConnected)context.origin.focus({preventScroll:true});
  else editor.focus();
});
$('controls-style-apply').onclick = () => applyLayoutControl(layoutContext, { control: null, selection: layoutContext?.selection, key: 'style', value: $('controls-style').value });
$('recovery-finish').onclick = () => applySaveRecovery(true);
$('recovery-rollback').onclick = () => applySaveRecovery(false);
$('recovery-copy').onclick=()=>{if(ownsSaveRecoveryDialog(recoveryDialogContext))return saveProjectCopy()};
$('recovery-discard').onclick = discardSaveRecovery;
$('recovery-close').onclick = () => {
  if (!state.saving) {
    closeSaveRecovery();
  }
};
$('recovery-dialog').addEventListener('cancel', event => {
  event.preventDefault();
  if (!state.saving) {
    closeSaveRecovery();
  }
});
$('recovery-dialog').addEventListener('close',()=>{if(!$('recovery-dialog').open)recoveryDialogContext=null});
setMode('inline');
async function launchApp() {
  try {
    const path = await invoke('startup_project_path', {});
    if (path) await openProject(path);
  } catch (error) { toast(message(error)) }
  finally {
    for (const id of ['home-open', 'home-new', 'home-example']) $(id).disabled = false;
  }
  if (!state.project) await homeLauncher.show();
}
void launchApp();
