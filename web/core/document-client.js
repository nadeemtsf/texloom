// Generated from frontend/protocol/document-client.ts. Run npm run protocol:emit; do not edit.
import { acceptCompilation, acceptSourceLocation, acceptSourceRectangle, acceptResolvedSelection, assertSourceLine, BuildProtocolError, invokeUnit, requestBuild } from './build-protocol.js';
import { acceptReply, assertRevision, assertSnapshot, assertVisualCommitSnapshot, committedSnapshot, DocumentProtocolError, preparedReply, sourceTargetsReply, sourceDraftReply, assertSourceOperationId, assertDraftSourceIntent, sameSources, } from './document-protocol.js';
export { editorText, sameSources } from './document-protocol.js';
function errorOf(value) { return value instanceof Error ? value : new Error(String(value)); }
export class VisualCommitRefused extends Error {
    constructor(message) { super(message); this.name = 'VisualCommitRefused'; }
}
export class SourceIntentResolutionRequired extends Error {
    operationId;
    constructor(operationId) {
        super('Source operation status is unresolved. Resolve it or reopen the project before editing.');
        this.operationId = operationId;
        this.name = 'SourceIntentResolutionRequired';
    }
}
export class DocumentClient {
    invoke;
    projectId;
    snapshot;
    pending = 0;
    outstanding = 0;
    error = null;
    unpublished = false;
    tail = Promise.resolve();
    compileSerial = 0;
    activeToken = null;
    queuedSelection = null;
    candidates = new Map();
    changed;
    failed;
    unresolvedSourceIntent = null;
    constructor(invoke, projectId, snapshot, options = {}) {
        this.invoke = invoke;
        this.projectId = projectId;
        assertSnapshot(snapshot);
        this.snapshot = snapshot;
        this.changed = options.changed ?? (() => { });
        this.failed = options.failed ?? (() => { });
    }
    disconnect() {
        this.changed = () => { };
        this.failed = () => { };
    }
    enqueue(name, args, fatal = true, mutating = true) {
        if (name !== 'document_selection')
            this.queuedSelection = null;
        this.outstanding++;
        if (mutating)
            this.pending++;
        const job = this.tail.then(async () => {
            if (this.queuedSelection?.args === args)
                this.queuedSelection = null;
            const blocked = this.error ?? (this.unresolvedSourceIntent
                ? new SourceIntentResolutionRequired(this.unresolvedSourceIntent) : null);
            if (blocked) {
                if (name === 'document_commit')
                    throw new VisualCommitRefused(blocked.message);
                throw blocked;
            }
            // Caller arguments cannot replace queue-owned project/revision identity.
            const request = { ...args, projectId: this.projectId };
            if (name !== 'document_commit')
                request.revision = this.snapshot.revision;
            const candidate = name === 'document_commit' && typeof request.token === 'string'
                ? this.candidates.get(request.token) : undefined;
            const compiled = candidate?.compiled;
            if (name === 'document_commit' && (!candidate?.committable ||
                candidate.base !== this.snapshot.revision || !compiled || compiled.buildId !== request.buildId ||
                compiled.requestId !== this.compileSerial)) {
                throw new VisualCommitRefused('The visual candidate build is no longer current.');
            }
            let accepted;
            try {
                accepted = acceptReply(name, request, await this.invoke(name, request), this.snapshot);
                if (candidate)
                    assertVisualCommitSnapshot(accepted.snapshot, this.snapshot, candidate.context);
            }
            catch (error) {
                if (!candidate || typeof request.token !== 'string')
                    throw error;
                // Ask about the exact commit while dependent writes are still queued.
                // Repeating the original mutation would lose the one-shot guarantee.
                try {
                    const lookup = { projectId: this.projectId, token: request.token, buildId: request.buildId };
                    const reply = await this.invoke('document_commit_status', lookup);
                    accepted = { snapshot: committedSnapshot(reply, request, this.snapshot, candidate.context), sourceChanged: true };
                }
                catch {
                    throw new DocumentProtocolError('The visual commit status is unresolved.');
                }
            }
            if (accepted.snapshot.revision !== this.snapshot.revision)
                this.candidates.clear();
            this.snapshot = accepted.snapshot;
            if (accepted.sourceChanged)
                this.unpublished = true;
            return accepted.visualEntryRevision === undefined ? this.snapshot :
                { ...this.snapshot, visualEntryRevision: accepted.visualEntryRevision };
        }).catch((value) => {
            const error = errorOf(value);
            if (!(error instanceof SourceIntentResolutionRequired) && (fatal || error instanceof DocumentProtocolError) && !this.error) {
                this.error = error;
                this.failed(error);
            }
            throw error;
        }).finally(() => {
            this.outstanding--;
            if (mutating)
                this.pending--;
            if (!this.outstanding && !this.error && this.unpublished) {
                this.unpublished = false;
                this.changed(this.snapshot);
            }
        });
        this.tail = job.catch(() => { });
        return job;
    }
    async flush() {
        for (;;) {
            const tail = this.tail;
            await tail;
            if (this.error)
                throw this.error;
            if (this.unresolvedSourceIntent)
                throw new SourceIntentResolutionRequired(this.unresolvedSourceIntent);
            if (tail === this.tail && !this.outstanding)
                return this.snapshot;
        }
    }
    async sourceTargets(file) {
        const snapshot = await this.flush();
        const reply = await this.invoke('document_source_targets', { request: { projectId: this.projectId, revision: snapshot.revision, file } });
        this.assertMappingCurrent(snapshot);
        return sourceTargetsReply(reply, snapshot, file);
    }
    sourceIntentJob(work) {
        this.queuedSelection = null;
        this.outstanding++;
        this.pending++;
        const job = this.tail.then(async () => { if (this.error)
            throw this.error; return work(); }).finally(() => {
            this.outstanding--;
            this.pending--;
            if (!this.outstanding && !this.error && this.unpublished) {
                this.unpublished = false;
                this.changed(this.snapshot);
            }
        });
        this.tail = job.catch(() => { });
        return job;
    }
    adoptSourceReply(reply) {
        assertSnapshot(reply.snapshot);
        const previous = this.snapshot, next = reply.snapshot;
        const changed = next.revision !== previous.revision || !sameSources(next.sources, previous.sources) ||
            next.main !== previous.main || next.engine !== previous.engine || next.can_undo !== previous.can_undo || next.can_redo !== previous.can_redo ||
            JSON.stringify(next.selection) !== JSON.stringify(previous.selection) ||
            next.recovery.draft_id !== previous.recovery.draft_id || next.recovery.protected_revision !== previous.recovery.protected_revision ||
            next.recovery.error !== previous.recovery.error;
        if (next.revision !== previous.revision)
            this.candidates.clear();
        if (changed) {
            this.snapshot = next;
            this.unpublished = true;
        }
    }
    sourceIntent(baseRevision, operationId, intent) {
        assertRevision(baseRevision);
        assertSourceOperationId(operationId);
        assertDraftSourceIntent(intent);
        const request = { projectId: this.projectId, revision: baseRevision, operationId, intent: { ...intent } };
        return this.sourceIntentJob(async () => {
            if (this.unresolvedSourceIntent)
                throw new SourceIntentResolutionRequired(this.unresolvedSourceIntent);
            this.unresolvedSourceIntent = operationId;
            // A rejected promise or malformed acknowledgement cannot establish that
            // native source stayed unchanged. There is deliberately no retry here.
            const reply = sourceDraftReply(await this.invoke('document_source_intent', { request }), operationId, this.snapshot, baseRevision);
            this.adoptSourceReply(reply);
            if (reply.outcome.status === 'source_draft_applied' || reply.outcome.status === 'source_draft_refused')
                this.unresolvedSourceIntent = null;
            return reply;
        });
    }
    resolveSourceIntent(operationId) {
        assertSourceOperationId(operationId);
        return this.sourceIntentJob(async () => {
            if (this.unresolvedSourceIntent && this.unresolvedSourceIntent !== operationId)
                throw new SourceIntentResolutionRequired(this.unresolvedSourceIntent);
            const reply = sourceDraftReply(await this.invoke('document_source_intent_status', { request: { projectId: this.projectId, operationId } }), operationId, this.snapshot);
            this.adoptSourceReply(reply);
            if ((reply.outcome.status === 'source_draft_applied' || reply.outcome.status === 'source_draft_refused') && this.unresolvedSourceIntent === operationId)
                this.unresolvedSourceIntent = null;
            if (reply.outcome.status === 'protection_uncertain')
                this.unresolvedSourceIntent = operationId;
            return reply;
        });
    }
    edit(file, changes, group = null) {
        return this.enqueue('document_edit', { file, changes, group });
    }
    profile(main, engine) { return this.enqueue('document_profile', { main, engine }); }
    history(redo) { return this.enqueue('document_history', { redo }); }
    save() { return this.enqueue('save_document', {}, false); }
    retryRecovery() { return this.enqueue('retry_typing_recovery', {}, false); }
    selection(file, anchor, head, secondary = []) {
        const args = { file, anchor, head, secondary: secondary.map(cursor => ({ ...cursor })) };
        if (this.queuedSelection) {
            Object.assign(this.queuedSelection.args, args);
            return this.queuedSelection.promise;
        }
        const promise = this.enqueue('document_selection', args, true, false);
        this.queuedSelection = { args, promise };
        return promise;
    }
    prepare(sources, baselineBuildId, operation = null) {
        const proposed = { ...sources };
        this.queuedSelection = null;
        const job = this.tail.then(async () => {
            if (this.error)
                throw this.error;
            if (this.unresolvedSourceIntent)
                throw new SourceIntentResolutionRequired(this.unresolvedSourceIntent);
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
                await this.discard(reply.token).catch(() => { });
                throw new DocumentProtocolError('The prepared revision does not describe the proposed source.');
            }
            this.candidates.set(reply.token, {
                base, context: { revision, sources: proposed, engine: this.snapshot.engine },
                committable: changed && operation !== null,
            });
            return reply;
        });
        this.tail = job.catch(() => { });
        return job;
    }
    async compile(token = null, purpose = 'preview') {
        const snapshot = this.snapshot, candidate = token === null ? null : this.candidates.get(token);
        if (token !== null && (!candidate || candidate.base !== snapshot.revision))
            throw new BuildProtocolError('The visual candidate is no longer current');
        const context = candidate?.context ?? { revision: snapshot.revision, sources: snapshot.sources, engine: snapshot.engine };
        this.activeToken = token;
        if (candidate)
            delete candidate.compiled;
        const requestId = ++this.compileSerial;
        assertRevision(requestId);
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
            if (requestId !== this.compileSerial) {
                const error = new Error('Compilation cancelled or superseded.');
                error.name = 'CompilationCancelled';
                throw error;
            }
        }
    }
    async cancel() {
        const requestId = this.compileSerial;
        assertRevision(this.compileSerial + 1);
        this.compileSerial++;
        const token = this.activeToken;
        if (token !== null)
            this.candidates.delete(token);
        return invokeUnit(this.invoke, 'cancel_compilation', { projectId: this.projectId, requestId, token });
    }
    async verify(buildId) { return invokeUnit(this.invoke, 'verify_build', { buildId }); }
    async pin(buildId) { return invokeUnit(this.invoke, 'pin_displayed_build', { projectId: this.projectId, buildId }); }
    async exportBuild(buildId, path) {
        const snapshot = await this.flush();
        return invokeUnit(this.invoke, 'export_document_build', { projectId: this.projectId, revision: snapshot.revision, buildId, path });
    }
    assertMappingCurrent(snapshot) {
        if (this.error || this.pending || snapshot.revision !== this.snapshot.revision)
            throw new BuildProtocolError('The source changed during navigation. Compile the current source.');
    }
    async forward(buildId, file, line) {
        const snapshot = await this.flush();
        assertSourceLine(snapshot.sources, file, line);
        const reply = await requestBuild(this.invoke, 'pdf_from_source', { buildId, file, line });
        this.assertMappingCurrent(snapshot);
        return acceptSourceRectangle(reply);
    }
    async inverse(buildId, page, x, y) {
        const snapshot = await this.flush();
        const reply = await requestBuild(this.invoke, 'source_from_pdf', { buildId, page, x, y });
        this.assertMappingCurrent(snapshot);
        return acceptSourceLocation(reply, snapshot.sources);
    }
    async resolve(buildId, page, points, candidate = 0) {
        if (!Number.isSafeInteger(candidate) || candidate < 0 || candidate >= 16)
            throw new BuildProtocolError('Invalid selection candidate');
        const snapshot = await this.flush();
        const reply = await requestBuild(this.invoke, 'resolve_text_selection', { projectId: this.projectId, revision: snapshot.revision, buildId, page, points, candidate });
        this.assertMappingCurrent(snapshot);
        return acceptResolvedSelection(reply, { snapshot, buildId, page });
    }
    commit(token, buildId, historySelection) {
        return this.enqueue('document_commit', { token, buildId, ...(historySelection ? { historySelection } : {}) }, false)
            .then(snapshot => { this.candidates.delete(token); return snapshot; });
    }
    async discard(token) {
        this.candidates.delete(token);
        await invokeUnit(this.invoke, 'document_discard', { projectId: this.projectId, token });
    }
}
