// Generated from Rust with ts-rs 11.1.0. Do not edit.
// IPC integers are numbers; runtime guards require safe integers.
// BuildReplies describes logical replies after compile-envelope decoding.

export type EditorChange = { offset: number, length: number, text: string, };

export type EditorRange = { anchor: number, head: number, };

export type EditorSelection = { file: string, anchor: number, head: number, secondary: Array<EditorRange>, };

export type RecoveryStatus = { draft_id: string | null, protected_revision: number | null, error: string | null, };

export type DocumentSnapshot = { revision: number, sources: { [key in string]?: string }, main: string, engine: string, can_undo: boolean, can_redo: boolean, selection: EditorSelection | null, recovery: RecoveryStatus, };

export type SourceEditReply = { kind: 'source_delta', base_revision: number, revision: number, sources: { [key in string]?: string }, main: string, engine: string, can_undo: boolean, can_redo: boolean, selection: EditorSelection | null, recovery: RecoveryStatus, };

export type SelectionReply = { revision: number, selection: EditorSelection | null, recovery: RecoveryStatus, };

export type RecoveryReply = { revision: number, recovery: RecoveryStatus, };

export type PreparedReply = { token: string, revision: number, };

export type CloseReply = { warning: string | null, };

export type RevisionRequest = { projectId: string, revision: number, };

export type EditRequest = { projectId: string, revision: number, file: string, changes: Array<EditorChange>, group: number | null, };

export type SelectionRequest = { projectId: string, revision: number, file: string, anchor: number, head: number, secondary: Array<EditorRange>, };

export type ProfileRequest = { projectId: string, revision: number, main: string, engine: string, };

export type HistoryRequest = { projectId: string, revision: number, redo: boolean, };

export type DocumentHistoryReply = DocumentSnapshot | { snapshot: DocumentSnapshot, visual_entry_revision: number, };

export type CommitRequest = { projectId: string, token: string, buildId: string, historySelection?: VisualSelectionRequest, };

export type CommitStatusRequest = { projectId: string, token: string, buildId: string, };

export type VisualSelectionRequest = { before: EditorSelection | null, after: EditorSelection | null, };

export type VisualCommitStatus = { "status": "committed", token: string, build_id: string, from_revision: number, revision: number, snapshot: DocumentSnapshot, } | { "status": "unknown" };

export type DraftParagraphPosition = "before" | "after";

export type DraftSourceIntent = { "kind": "replace_literal_paragraph", target: string, text: string, } | { "kind": "delete_paragraph_content", target: string, } | { "kind": "move_adjacent_paragraph", target: string, neighbor: string, position: DraftParagraphPosition, };

export type SourceDraftOutcome = { "status": "source_draft_applied", from_revision: number, revision: number, changed: boolean, render_verification: 'unresolved', } | { "status": "source_draft_refused", requested_revision: number, observed_revision: number, reason: SourceDraftRefusalReason, } | { "status": "protection_uncertain", from_revision: number, error: string, } | { "status": "unknown" };

export type SourceDraftRefusalReason = "revision_changed" | "target_unavailable" | "unsupported_target" | "empty_literal" | "paragraph_break" | "control_character" | "literal_too_large" | "paragraphs_not_adjacent" | "source_guard_rejected";

export type SourceDraftReply = { operation_id: string, outcome: SourceDraftOutcome,
/**
 * Always current. Cached receipts must never republish an old source/PDF.
 */
snapshot: DocumentSnapshot, };

export type SourceTarget = { handle: string, text: string,
/**
 * Informational editor UTF-16 coordinates; requests cannot supply ranges.
 */
start: number, end: number, };

export type SourceTargetsReply = { revision: number, file: string, targets: Array<SourceTarget>, };

export type SourceTargetsRequest = { projectId: string, revision: number, file: string, };

export type SourceIntentRequest = { projectId: string, revision: number, operationId: string, intent: DraftSourceIntent, };

export type SourceIntentStatusRequest = { projectId: string, operationId: string, };

export type SourceTargetsCommand = { request: SourceTargetsRequest, };

export type SourceIntentCommand = { request: SourceIntentRequest, };

export type SourceIntentStatusCommand = { request: SourceIntentStatusRequest, };

export type Severity = "error" | "warning" | "info";

export type Diagnostic = { code: string, severity: Severity, message: string, file: string | null, line: number | null, };

export type MappedTextObject = { id: string, file: string, dx: number, dy: number, plain_text: string | null, content: string, line: number, start: number, end: number, };

export type CompileResult = { ok: boolean, build_id: string, revision: number, pdf: number[] | Uint8Array, objects: Array<MappedTextObject>, log: string, engine: string, seconds: number, verification_eligible: boolean, passes: number, diagnostics: Array<Diagnostic>, job_id: number, };

export type UnverifiedCompilePreview = { schema: number, phase: "first_pass", project_id: string, revision: number, request_id: number, engine: string, seconds: number, diagnostics: Array<Diagnostic>, pdf: number[] | Uint8Array, };

export type SourceLocation = { file: string, line: number, };

export type SourceRectangle = { page: number, x: number, y: number, width: number, height: number, };

export type BuildPurpose = "preview" | "visual" | "export";

export type CompileDocumentRequest = { projectId: string, revision: number, token: string | null, purpose: BuildPurpose | null, requestId: number, };

export type CancelCompilationRequest = { projectId: string, requestId: number, token: string | null, };

export type BuildIdRequest = { buildId: string, };

export type ProjectBuildRequest = { projectId: string, buildId: string, };

export type DiscardCandidateRequest = { projectId: string, token: string, };

export type ExportBuildRequest = { projectId: string, revision: number, buildId: string, path: string, };

export type ForwardMappingRequest = { buildId: string, file: string, line: number, };

export type InverseMappingRequest = { buildId: string, page: number, x: number, y: number, };

export type SelectionPoint = { x: number, y: number, };

export type ResolvedSelection = { schema: number, unit_id: string, build_id: string, revision: number, file: string, expected_source: string, start: number, end: number, first_line: number, last_line: number, kind: string, content: string, plain_text: string | null, rectangles: Array<SourceRectangle>, };

export type ResolveSelectionRequest = { projectId: string, revision: number, buildId: string, page: number, points: Array<SelectionPoint>, candidate: number, };

export type SaveState = "preparing" | "prepared" | "committing" | "complete" | "rolled_back";

export type PendingSave = { id: string, state: SaveState, files: Array<string>, };

export type Draft = { id: string, project: string, main: string, revision: number, source_bytes: number, files: number, warning: string | null, };

export type Inventory = { drafts: Array<Draft>, errors: Array<string>, };

export type Project = { id: string, name: string, main: string, sources: { [key in string]?: string }, recoveries: Array<PendingSave>, recovery_error: string | null, restored: boolean, draft_warning: string | null, source_only: boolean, workspace_key?: string, };

export type ProjectProfile = { schema: number, main: string, engine: string, };

export type RecentProject = { path: string, name: string, main: string, engine: string, opened: number, };

export type ImportedProject = { path: string, };

export type ImportedImage = { asset: string, sha256: string, };

export type EncodingIssue = { file: string, detected: string | null, bytes: number, sha256: string, };

export type EncodingReview = { root: string, fingerprint: string, files: Array<EncodingIssue>, };

export type EncodingChoice = { file: string, encoding: string, sha256: string, };

export type AdapterRequest = { sources: { [key in string]?: string }, main: string, file: string, expected_source: string, control: number | null, selection: [number, number] | null, key: string, value: string, };

export type AdapterControl = { id: number, kind: string, label: string, line: number, parameters: Array<AdapterParameter>, reason: string | null, removable_image?: boolean, };

export type AdapterParameter = { key: string, label: string, value: string, reason: string | null, };

export type AdapterPlan = { sources: { [key in string]?: string }, file: string, };

export type ObjectEditRequest = { sources: { [key in string]?: string }, main: string, file: string, action: string, id: string, selection: [number, number] | null, expected: string | null, dx: number | null, dy: number | null, content: string | null, plain: boolean, literal_edits: Array<LiteralEditRequest> | null, spacing_edits: Array<SpacingEditRequest> | null, neighbor: [number, number] | null, before_neighbor: boolean, inline_origin: InlineOrigin | null, inline_format?: InlineFormat, };

export type ObjectPlan = { sources: { [key in string]?: string }, object_id: string, file: string, operation: string, };

export type LiteralEditRequest = { id: number, text: string, };

export type LiteralRunView = { id: number, text: string, styles: Array<string>, };

export type SpacingEditRequest = { id: number, value: string, };

export type SpacingView = { id: number, value: number | null, unit: string, source: string, reason: string | null, };

export type TextEditModel = { runs: Array<LiteralRunView>, protected: Array<string>, spacing: Array<SpacingView>, };

export type VisualOperation = { "kind": "adapter", request: AdapterRequest, } | { "kind": "edit_adapter", file: string, expected_source: string, intent: { kind: 'parameter', control: number, key: string, value: string } | { kind: 'remove_image_reference', control: number } | { kind: 'insert_image', cursor: number, asset: string } | { kind: 'style', selection: [number, number], value: string }, } | { "kind": "text", request: ObjectEditRequest, } | { "kind": "move_positioned_object", file: string, id: string, dx: number, dy: number, } | { "kind": "move_source_text", file: string, selection: [number, number], expected: string, dx: number, dy: number, } | { "kind": "detach_positioned_object", file: string, id: string, } | { "kind": "edit_text", file: string, expected: string, target: { kind: 'source', selection: [number, number] } | { kind: 'positioned', id: string }, change: { kind: 'replacement', content: string, plain: boolean } | { kind: 'parameters', literal_edits: Array<LiteralEditRequest>, spacing_edits: Array<SpacingEditRequest> }, } | { "kind": "append_paragraph", content: string, } | { "kind": "reorder_paragraph", file: string, selection: [number, number], expected: string, neighbor: [number, number], expected_neighbor: string, before_neighbor: boolean, } | { "kind": "format_inline", file: string, selection: [number, number], expected: string, format: InlineFormat, page: number, x: number, y: number, literal_punctuation: boolean, } | { "kind": "edit_inline_flow", file: string, selection: [number, number], expected: string, content: string, page: number, x: number, y: number, literal_punctuation: boolean, } | { "kind": "edit_inline_structure", action: 'split_bullet_item' | 'join_bullet_items' | 'insert_inline_soft_break' | 'insert_inline_continuation', file: string, selection: [number, number], expected: string, content: string, page: number, x: number, y: number, literal_punctuation: boolean, } | { "kind": "edit_plain_range", action: 'delete_plain_range' | 'replace_plain_range' | 'split_plain_paragraph', file: string, selection: [number, number], expected: string, content: string, page: number, x: number, y: number, literal_punctuation: boolean, delete_end_page?: number, };

export type InlineFormat = { start: number, end: number, style: 'bold' | 'italic' | 'underline', };

export type InlineOrigin = { page: number, x: number, y: number, literal_punctuation?: boolean, delete_end_page?: number, };

export type InlineFlowView = { file: string, primary: InlineRangeView, paragraphs: Array<InlineRangeView>, };

export type InlineProjectRequest = { main: string, sources: { [key in string]?: string }, };

export type InlineRangeView = { range: [number, number], expected: string, text: string, partial_start?: boolean, literal_text?: string,
/**
 * Normal display range, literal display start and authored command offset.
 */
generated_anchors?: Array<[number, number, number, number]>, numbered_heading?: boolean, heading_after?: number, list_item?: boolean, ordinary_bullet?: boolean, numbered_tail?: boolean,
/**
 * Part of a line: a command argument, table cell or link label.
 */
fragment?: boolean, };

export type InlineGlyph = { text: string, x: number, y: number, width: number, height: number, };

export type InlineGlyphPage = { build_id: string, page: number, glyphs: Array<InlineGlyph>, };

export type InlineGlyphRequest = { buildId: string, page: number, };

export type PictureTarget = { page: number, control: number, line: number, asset: string, figure: boolean, sizing: string, can_align: boolean, alignment: string, rotation: number, trim: [number, number, number, number], natural_width: number | null, natural_height: number | null, x: number, y: number, width: number, height: number, };

export type PicturePage = { build_id: string, pictures: Array<PictureTarget>, };

export type PictureRequest = { buildId: string, project: InlineProjectRequest, };

export type PictureRaster = { build_id: string, asset: string, width: number, height: number, data: string, };

export type PictureRasterRequest = { buildId: string, asset: string, };

export type EmptyRequest = Record<string, never>;

export type OpenProjectRequest = { path: string | null, };

export type PathRequest = { path: string, };

export type CreateProjectRequest = { template: string, name: string, parent: string | null, };

export type ProjectRequest = { projectId: string, };

export type DraftRequest = { draftId: string, };

export type SourceControlsRequest = { source?: string, project?: InlineProjectRequest, file?: string, };

export type AdapterCommandRequest = { request: AdapterRequest, };

export type ObjectCommandRequest = { request: ObjectEditRequest, };

export type TextModelRequest = { content: string, document: string, };

export type TextPreviewRequest = { content: string, document: string, edits: Array<LiteralEditRequest>, spacingEdits: Array<SpacingEditRequest> | null, };

export type EncodingPreviewRequest = { path: string, file: string, encoding: string, };

export type ConvertEncodingRequest = { path: string, parent: string, fingerprint: string, choices: Array<EncodingChoice>, };

export type CopyProjectRequest = { projectId: string, revision: number, parent: string, };

export type SaveRecoveryRequest = { projectId: string, revision: number, transactionId: string, finish: boolean, };

export type DiscardSaveRequest = { projectId: string, revision: number, transactionId: string, };

export type ProjectFileRequest = { projectId: string, revision: number, path: string, };

export type CloseProjectRequest = { projectId: string, revision: number | null, discardRecovery: boolean | null, };

export type PrepareVisualRequest = { projectId: string, revision: number, sources: { [key in string]?: string }, baselineBuildId: string, operation: VisualOperation | null, };

export interface DocumentRequests {
  document_edit: EditRequest;
  document_selection: SelectionRequest;
  document_profile: ProfileRequest;
  document_history: HistoryRequest;
  document_commit: CommitRequest;
  document_commit_status: CommitStatusRequest;
  save_document: RevisionRequest;
  retry_typing_recovery: RevisionRequest;
}

export interface DocumentReplies {
  document_edit: SourceEditReply;
  document_selection: SelectionReply;
  document_profile: DocumentSnapshot;
  document_history: DocumentHistoryReply;
  document_commit: DocumentSnapshot;
  document_commit_status: VisualCommitStatus;
  save_document: RecoveryReply;
  retry_typing_recovery: RecoveryReply;
}

export interface SourceIntentRequests {
  document_source_targets: SourceTargetsCommand;
  document_source_intent: SourceIntentCommand;
  document_source_intent_status: SourceIntentStatusCommand;
}

export interface SourceIntentReplies {
  document_source_targets: SourceTargetsReply;
  document_source_intent: SourceDraftReply;
  document_source_intent_status: SourceDraftReply;
}

export interface BuildRequests {
  compile_document: CompileDocumentRequest;
  cancel_compilation: CancelCompilationRequest;
  verify_build: BuildIdRequest;
  pin_displayed_build: ProjectBuildRequest;
  document_discard: DiscardCandidateRequest;
  export_document_build: ExportBuildRequest;
  source_from_pdf: InverseMappingRequest;
  pdf_from_source: ForwardMappingRequest;
  resolve_text_selection: ResolveSelectionRequest;
}

export interface BuildReplies {
  compile_document: { ok: boolean, build_id: string, revision: number, pdf: number[] | Uint8Array, objects: Array<MappedTextObject>, log: string, engine: string, seconds: number, verification_eligible: boolean, passes: number, diagnostics: Array<Diagnostic>, job_id: number, };
  cancel_compilation: null;
  verify_build: null;
  pin_displayed_build: null;
  document_discard: null;
  export_document_build: null;
  source_from_pdf: { file: string, line: number, };
  pdf_from_source: { page: number, x: number, y: number, width: number, height: number, };
  resolve_text_selection: { schema: number, unit_id: string, build_id: string, revision: number, file: string, expected_source: string, start: number, end: number, first_line: number, last_line: number, kind: string, content: string, plain_text: string | null, rectangles: Array<SourceRectangle>, };
}

export interface WorkspaceRequests {
  startup_project_path: EmptyRequest;
  open_project: OpenProjectRequest;
  open_recent: PathRequest;
  recent_projects: EmptyRequest;
  create_project: CreateProjectRequest;
  import_project_archive: PathRequest;
  export_project_archive: ProjectFileRequest;
  import_image: ProjectFileRequest;
  review_encoding: PathRequest;
  preview_encoding: EncodingPreviewRequest;
  convert_encoding: ConvertEncodingRequest;
  copy_document: CopyProjectRequest;
  project_recoveries: ProjectRequest;
  recover_document: SaveRecoveryRequest;
  discard_document_recovery: DiscardSaveRequest;
  typing_drafts: EmptyRequest;
  open_typing_draft: DraftRequest;
  discard_typing_draft: DraftRequest;
  close_document: CloseProjectRequest;
  mark_clean_exit: EmptyRequest;
  document_snapshot: ProjectRequest;
  document_prepare: PrepareVisualRequest;
  picture_targets: PictureRequest;
  picture_raster: PictureRasterRequest;
  inline_flows: InlineProjectRequest;
  inline_glyphs: InlineGlyphRequest;
  describe_adapters: SourceControlsRequest;
  plan_adapter: AdapterCommandRequest;
  plan_text_object: ObjectCommandRequest;
  describe_text_edit: TextModelRequest;
  preview_text_edit: TextPreviewRequest;
}

export interface WorkspaceReplies {
  startup_project_path: string | null;
  open_project: { id: string, name: string, main: string, sources: { [key in string]?: string }, recoveries: Array<PendingSave>, recovery_error: string | null, restored: boolean, draft_warning: string | null, source_only: boolean, workspace_key?: string, };
  open_recent: { id: string, name: string, main: string, sources: { [key in string]?: string }, recoveries: Array<PendingSave>, recovery_error: string | null, restored: boolean, draft_warning: string | null, source_only: boolean, workspace_key?: string, };
  recent_projects: Array<{ path: string, name: string, main: string, engine: string, opened: number, }>;
  create_project: { path: string, };
  import_project_archive: { path: string, };
  export_project_archive: null;
  import_image: { asset: string, sha256: string, };
  review_encoding: { root: string, fingerprint: string, files: Array<EncodingIssue>, };
  preview_encoding: string;
  convert_encoding: { path: string, };
  copy_document: string;
  project_recoveries: Array<{ id: string, state: SaveState, files: Array<string>, }>;
  recover_document: { id: string, name: string, main: string, sources: { [key in string]?: string }, recoveries: Array<PendingSave>, recovery_error: string | null, restored: boolean, draft_warning: string | null, source_only: boolean, workspace_key?: string, };
  discard_document_recovery: Array<{ id: string, state: SaveState, files: Array<string>, }>;
  typing_drafts: { drafts: Array<Draft>, errors: Array<string>, };
  open_typing_draft: { id: string, name: string, main: string, sources: { [key in string]?: string }, recoveries: Array<PendingSave>, recovery_error: string | null, restored: boolean, draft_warning: string | null, source_only: boolean, workspace_key?: string, };
  discard_typing_draft: { drafts: Array<Draft>, errors: Array<string>, };
  close_document: { warning: string | null, };
  mark_clean_exit: null;
  document_snapshot: { revision: number, sources: { [key in string]?: string }, main: string, engine: string, can_undo: boolean, can_redo: boolean, selection: EditorSelection | null, recovery: RecoveryStatus, };
  document_prepare: { token: string, revision: number, };
  picture_targets: { build_id: string, pictures: Array<PictureTarget>, };
  picture_raster: { build_id: string, asset: string, width: number, height: number, data: string, };
  inline_flows: Array<{ file: string, primary: InlineRangeView, paragraphs: Array<InlineRangeView>, }>;
  inline_glyphs: { build_id: string, page: number, glyphs: Array<InlineGlyph>, };
  describe_adapters: Array<{ id: number, kind: string, label: string, line: number, parameters: Array<AdapterParameter>, reason: string | null, removable_image?: boolean, }>;
  plan_adapter: { sources: { [key in string]?: string }, file: string, };
  plan_text_object: { sources: { [key in string]?: string }, object_id: string, file: string, operation: string, };
  describe_text_edit: { runs: Array<LiteralRunView>, protected: Array<string>, spacing: Array<SpacingView>, };
  preview_text_edit: string;
}
