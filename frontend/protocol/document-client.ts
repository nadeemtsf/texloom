/** Ordered browser replica. Rust owns text/history and visual approvals. */
import type { DocumentRequests, EditorChange, EditorRange, BuildPurpose, CompileResult, SourceLocation, SourceRectangle, SelectionPoint, ResolvedSelection, VisualSelectionRequest, DraftSourceIntent, SourceDraftReply, SourceTargetsReply, PreparedReply } from '../../web/generated/document-ipc.js';
import { acceptCompilation, acceptSourceLocation, acceptSourceRectangle, acceptResolvedSelection, assertSourceLine, BuildProtocolError, invokeUnit, requestBuild } from './build-protocol.js';
import type { CompileContext } from './build-protocol.js';
import {
  acceptReply, assertRevision, assertSnapshot, assertVisualCommitSnapshot, committedSnapshot, DocumentProtocolError, preparedReply,
  sourceTargetsReply, sourceDraftReply,
  assertSourceOperationId, assertDraftSourceIntent,
  sameSources,
} from './document-protocol.js';
import type { Command, NativeInvoke, Snapshot, Sources } from './document-protocol.js';
export { editorText, sameSources } from './document-protocol.js';
type Args<C extends Command> = Omit<DocumentRequests[C], 'projectId' | 'revision'>;
type Options = { changed?: (snapshot: Snapshot) => void; failed?: (error: Error) => void };
type HistorySnapshot = Snapshot & { visualEntryRevision?: number };
function errorOf(value: unknown): Error { return value instanceof Error ? value : new Error(String(value)); }
export class VisualCommitRefused extends Error {
  constructor(message: string) { super(message); this.name = 'VisualCommitRefused'; }
}
export class SourceIntentResolutionRequired extends Error {
  constructor(readonly operationId: string) { super('Source operation status is unresolved. Resolve it or reopen the project before editing.'); this.name = 'SourceIntentResolutionRequired'; }
}

export class DocumentClient {
  snapshot: Snapshot;
  pending = 0;
  outstanding = 0;
  error: Error | null = null;
  private unpublished = false;
  private tail: Promise<unknown> = Promise.resolve();
  private compileSerial = 0;
  private activeToken: string | null = null;
  private queuedSelection: {args: Args<'document_selection'>; promise: Promise<Snapshot>} | null = null;
  private readonly candidates = new Map<string, {
    base: number; context: CompileContext; committable: boolean;
    compiled?: { buildId: string; requestId: number };
  }>();
  private changed: (snapshot: Snapshot) => void;
  private failed: (error: Error) => void;
  private unresolvedSourceIntent: string | null = null;
  constructor(private readonly invoke: NativeInvoke, readonly projectId: string, snapshot: unknown, options: Options = {}) {
    assertSnapshot(snapshot); this.snapshot = snapshot;
    this.changed = options.changed ?? (() => {}); this.failed = options.failed ?? (() => {});
  }
  disconnect(): void {
    this.changed = () => {};
    this.failed = () => {};
  }
  private enqueue<C extends Command>(name: C, args: Args<C>, fatal = true, mutating = true): Promise<HistorySnapshot> {
    if (name !== 'document_selection') this.queuedSelection = null;
    this.outstanding++; if (mutating) this.pending++;
    const job = this.tail.then(async () => {
      if (this.queuedSelection?.args === args) this.queuedSelection = null;
      const blocked = this.error ?? (this.unresolvedSourceIntent
        ? new SourceIntentResolutionRequired(this.unresolvedSourceIntent) : null);
      if (blocked) {
        if (name === 'document_commit') throw new VisualCommitRefused(blocked.message);
        throw blocked;
      }
      // Caller arguments cannot replace queue-owned project/revision identity.
      const request: Record<string, unknown> = { ...args, projectId: this.projectId };
      if (name !== 'document_commit') request.revision = this.snapshot.revision;
      const candidate = name === 'document_commit' && typeof request.token === 'string'
        ? this.candidates.get(request.token) : undefined;
      const compiled = candidate?.compiled;
      if (name === 'document_commit' && (!candidate?.committable ||
        candidate.base !== this.snapshot.revision || !compiled || compiled.buildId !== request.buildId ||
        compiled.requestId !== this.compileSerial)) {
        throw new VisualCommitRefused('The visual candidate build is no longer current.');
      }
      let accepted: ReturnType<typeof acceptReply>;
      try {
        accepted = acceptReply(name, request, await this.invoke(name, request), this.snapshot);
        if (candidate) assertVisualCommitSnapshot(accepted.snapshot, this.snapshot, candidate.context);
      } catch (error) {
        if (!candidate || typeof request.token !== 'string') throw error;
        // Ask about the exact commit while dependent writes are still queued.
        // Repeating the original mutation would lose the one-shot guarantee.
        try {
          const lookup = {projectId:this.projectId,token:request.token,buildId:request.buildId};
          const reply = await this.invoke('document_commit_status', lookup);
          accepted = { snapshot: committedSnapshot(reply, request, this.snapshot, candidate.context), sourceChanged: true };
        } catch {
          throw new DocumentProtocolError('The visual commit status is unresolved.');
        }
      }
      if (accepted.snapshot.revision !== this.snapshot.revision) this.candidates.clear();
      this.snapshot = accepted.snapshot;
      if (accepted.sourceChanged) this.unpublished = true;
      return accepted.visualEntryRevision === undefined ? this.snapshot :
        { ...this.snapshot, visualEntryRevision: accepted.visualEntryRevision };
    }).catch((value: unknown) => {
      const error = errorOf(value);
      if (!(error instanceof SourceIntentResolutionRequired) && (fatal || error instanceof DocumentProtocolError) && !this.error) { this.error = error; this.failed(error); }
      throw error;
    }).finally(() => {
      this.outstanding--; if (mutating) this.pending--;
      if (!this.outstanding && !this.error && this.unpublished) { this.unpublished = false; this.changed(this.snapshot); }
    });
    this.tail = job.catch(() => {});
    return job;
  }
  async flush(): Promise<Snapshot> {
    for (;;) {
      const tail = this.tail; await tail;
      if (this.error) throw this.error;
      if (this.unresolvedSourceIntent) throw new SourceIntentResolutionRequired(this.unresolvedSourceIntent);
      if (tail === this.tail && !this.outstanding) return this.snapshot;
    }
  }
  async sourceTargets(file: string): Promise<SourceTargetsReply> {
    const snapshot = await this.flush();
    const reply = await this.invoke('document_source_targets', {request:{projectId:this.projectId,revision:snapshot.revision,file}});
    this.assertMappingCurrent(snapshot);
    return sourceTargetsReply(reply,snapshot,file);
  }
  private sourceIntentJob<T>(work: () => Promise<T>): Promise<T> {
    this.queuedSelection=null;
    this.outstanding++; this.pending++;
    const job = this.tail.then(async () => { if (this.error) throw this.error; return work(); }).finally(() => {
      this.outstanding--; this.pending--;
      if (!this.outstanding && !this.error && this.unpublished) { this.unpublished=false; this.changed(this.snapshot); }
    });
    this.tail=job.catch(()=>{}); return job;
  }
  private adoptSourceReply(reply: SourceDraftReply): void {
    assertSnapshot(reply.snapshot);
    const previous=this.snapshot, next=reply.snapshot;
    const changed=next.revision !== previous.revision || !sameSources(next.sources,previous.sources) ||
      next.main !== previous.main || next.engine !== previous.engine || next.can_undo !== previous.can_undo || next.can_redo !== previous.can_redo ||
      JSON.stringify(next.selection) !== JSON.stringify(previous.selection) ||
      next.recovery.draft_id !== previous.recovery.draft_id || next.recovery.protected_revision !== previous.recovery.protected_revision ||
      next.recovery.error !== previous.recovery.error;
    if (next.revision !== previous.revision) this.candidates.clear();
    if (changed) { this.snapshot=next; this.unpublished=true; }
  }
  sourceIntent(baseRevision: number, operationId: string, intent: DraftSourceIntent): Promise<SourceDraftReply> {
    assertRevision(baseRevision); assertSourceOperationId(operationId); assertDraftSourceIntent(intent);
    const request = {projectId:this.projectId,revision:baseRevision,operationId,intent:{...intent}};
    return this.sourceIntentJob(async () => {
      if (this.unresolvedSourceIntent) throw new SourceIntentResolutionRequired(this.unresolvedSourceIntent);
      this.unresolvedSourceIntent=operationId;
      // A rejected promise or malformed acknowledgement cannot establish that
      // native source stayed unchanged. There is deliberately no retry here.
      const reply=sourceDraftReply(await this.invoke('document_source_intent',{request}),operationId,this.snapshot,baseRevision);
      this.adoptSourceReply(reply);
      if (reply.outcome.status === 'source_draft_applied' || reply.outcome.status === 'source_draft_refused') this.unresolvedSourceIntent=null;
      return reply;
    });
  }
  resolveSourceIntent(operationId: string): Promise<SourceDraftReply> {
    assertSourceOperationId(operationId);
    return this.sourceIntentJob(async () => {
      if (this.unresolvedSourceIntent && this.unresolvedSourceIntent !== operationId) throw new SourceIntentResolutionRequired(this.unresolvedSourceIntent);
      const reply=sourceDraftReply(await this.invoke('document_source_intent_status',{request:{projectId:this.projectId,operationId}}),operationId,this.snapshot);
      this.adoptSourceReply(reply);
      if ((reply.outcome.status === 'source_draft_applied' || reply.outcome.status === 'source_draft_refused') && this.unresolvedSourceIntent === operationId) this.unresolvedSourceIntent=null;
      if (reply.outcome.status === 'protection_uncertain') this.unresolvedSourceIntent=operationId;
      return reply;
    });
  }
  edit(file: string, changes: EditorChange[], group: number | null = null): Promise<Snapshot> {
    return this.enqueue('document_edit', { file, changes, group });
  }
  profile(main: string, engine: string): Promise<Snapshot> { return this.enqueue('document_profile', { main, engine }); }
  history(redo: boolean): Promise<HistorySnapshot> { return this.enqueue('document_history', { redo }); }
  save(): Promise<Snapshot> { return this.enqueue('save_document', {}, false); }
  retryRecovery(): Promise<Snapshot> { return this.enqueue('retry_typing_recovery', {}, false); }
  selection(file: string, anchor: number, head: number, secondary: EditorRange[] = []): Promise<Snapshot> {
    const args = { file, anchor, head, secondary: secondary.map(cursor => ({...cursor})) };
    if (this.queuedSelection) { Object.assign(this.queuedSelection.args, args); return this.queuedSelection.promise; }
    const promise = this.enqueue('document_selection', args, true, false);
    this.queuedSelection = {args, promise};
    return promise;
  }
  prepare(sources: Sources, baselineBuildId: string, operation: unknown = null): Promise<PreparedReply> {
    const proposed = { ...sources };
    this.queuedSelection = null;
    const job = this.tail.then(async () => {
      if (this.error) throw this.error;
      if (this.unresolvedSourceIntent) throw new SourceIntentResolutionRequired(this.unresolvedSourceIntent);
      const base = this.snapshot.revision;
      const changed = !sameSources(this.snapshot.sources, proposed);
      const revision = base + Number(changed);
      assertRevision(revision);
      // Native keeps one prepared candidate. A missing reply cannot keep
      // the earlier ticket eligible to commit.
      this.candidates.clear();
      const reply = preparedReply(await this.invoke('document_prepare', {
        projectId: this.projectId, revision: base, sources: proposed, baselineBuildId, operation,
      }), base);
      if (reply.revision !== revision) {
        await this.discard(reply.token).catch(() => {});
        throw new DocumentProtocolError('The prepared revision does not describe the proposed source.');
      }
      this.candidates.set(reply.token, {
        base, context: { revision, sources: proposed, engine: this.snapshot.engine },
        committable: changed && operation !== null,
      });
      return reply;
    });
    this.tail = job.catch(() => {});
    return job;
  }
  async compile(token: string | null = null, purpose: BuildPurpose = 'preview'): Promise<CompileResult> {
    const snapshot = this.snapshot, candidate = token === null ? null : this.candidates.get(token);
    if (token !== null && (!candidate || candidate.base !== snapshot.revision)) throw new BuildProtocolError('The visual candidate is no longer current');
    const context = candidate?.context ?? { revision: snapshot.revision, sources: snapshot.sources, engine: snapshot.engine };
    this.activeToken = token;
    if (candidate) delete candidate.compiled;
    const requestId = ++this.compileSerial; assertRevision(requestId);
    try {
      const result = await requestBuild(this.invoke, 'compile_document', { projectId: this.projectId, revision: snapshot.revision, token, purpose, requestId });
      const compiled = acceptCompilation(result, context);
      if (token !== null && candidate?.committable && this.candidates.get(token) === candidate &&
        requestId === this.compileSerial && compiled.ok && compiled.verification_eligible) {
        // Preview/export jobs use the same native project scheduler. A newer
        // request can supersede this approval even when it has no token.
        candidate.compiled = { buildId: compiled.build_id, requestId };
      }
      return compiled;
    }
    finally {
      if (requestId !== this.compileSerial) { const error = new Error('Compilation cancelled or superseded.'); error.name = 'CompilationCancelled'; throw error; }
    }
  }
  async cancel(): Promise<void> {
    const requestId = this.compileSerial; assertRevision(this.compileSerial + 1); this.compileSerial++;
    const token = this.activeToken;
    if (token !== null) this.candidates.delete(token);
    return invokeUnit(this.invoke, 'cancel_compilation', { projectId: this.projectId, requestId, token });
  }
  async verify(buildId: string): Promise<void> { return invokeUnit(this.invoke, 'verify_build', { buildId }); }
  async pin(buildId: string): Promise<void> { return invokeUnit(this.invoke, 'pin_displayed_build', { projectId: this.projectId, buildId }); }
  async exportBuild(buildId: string, path: string): Promise<void> {
    const snapshot = await this.flush();
    return invokeUnit(this.invoke, 'export_document_build', { projectId: this.projectId, revision: snapshot.revision, buildId, path });
  }
  private assertMappingCurrent(snapshot: Snapshot): void {
    if (this.error || this.pending || snapshot.revision !== this.snapshot.revision) throw new BuildProtocolError('The source changed during navigation. Compile the current source.');
  }
  async forward(buildId: string, file: string, line: number): Promise<SourceRectangle> {
    const snapshot = await this.flush(); assertSourceLine(snapshot.sources, file, line);
    const reply = await requestBuild(this.invoke, 'pdf_from_source', { buildId, file, line });
    this.assertMappingCurrent(snapshot); return acceptSourceRectangle(reply);
  }
  async inverse(buildId: string, page: number, x: number, y: number): Promise<SourceLocation> {
    const snapshot = await this.flush();
    const reply = await requestBuild(this.invoke, 'source_from_pdf', { buildId, page, x, y });
    this.assertMappingCurrent(snapshot); return acceptSourceLocation(reply, snapshot.sources);
  }
  async resolve(buildId: string, page: number, points: SelectionPoint[], candidate = 0): Promise<ResolvedSelection> {
    if (!Number.isSafeInteger(candidate) || candidate < 0 || candidate >= 16) throw new BuildProtocolError('Invalid selection candidate');
    const snapshot = await this.flush();
    const reply = await requestBuild(this.invoke, 'resolve_text_selection', { projectId: this.projectId, revision: snapshot.revision, buildId, page, points, candidate });
    this.assertMappingCurrent(snapshot); return acceptResolvedSelection(reply, { snapshot, buildId, page });
  }
  commit(token: string, buildId: string, historySelection?: VisualSelectionRequest): Promise<Snapshot> {
    return this.enqueue('document_commit', { token, buildId, ...(historySelection ? {historySelection} : {}) }, false)
      .then(snapshot => { this.candidates.delete(token); return snapshot; });
  }
  async discard(token: string): Promise<void> {
    this.candidates.delete(token);
    await invokeUnit(this.invoke, 'document_discard', { projectId: this.projectId, token });
  }
}
