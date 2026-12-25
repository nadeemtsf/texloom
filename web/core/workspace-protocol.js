// Generated from frontend/protocol/workspace-protocol.ts. Run npm run protocol:emit; do not edit.
import { assertSnapshot, editorText, preparedReply } from './document-protocol.js';
export class WorkspaceProtocolError extends Error {
    constructor(message) { super(message); this.name = 'WorkspaceProtocolError'; }
}
function require(ok, message = 'Invalid project acknowledgement') {
    if (!ok)
        throw new WorkspaceProtocolError(message);
}
function record(v, keys) {
    require(v !== null && typeof v === 'object' && !Array.isArray(v));
    if (keys)
        require(Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k)), 'Invalid project reply fields');
}
const text = (v) => typeof v === 'string';
const nonempty = (v) => text(v) && v.length > 0 && !v.includes('\0');
const integer = (v, min = 0) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const nullable = (v) => v === null || text(v);
const hash = (v) => text(v) && /^[0-9a-f]{64}$/u.test(v);
const engine = (v) => text(v) && ['auto', 'pdflatex', 'xelatex', 'lualatex'].includes(v);
function strings(v) { require(Array.isArray(v) && v.every(text)); }
function buffers(v) {
    record(v);
    require(Object.keys(v).length > 0 && Object.keys(v).length <= 600 && Object.entries(v).every(([k, s]) => nonempty(k) && text(s)));
}
function saves(v) {
    require(Array.isArray(v));
    const ids = new Set();
    for (const item of v) {
        record(item, ['id', 'state', 'files']);
        require(nonempty(item.id) && !ids.has(item.id) && text(item.state) && ['preparing', 'prepared', 'committing', 'complete', 'rolled_back'].includes(item.state));
        ids.add(item.id);
        strings(item.files);
        require(new Set(item.files).size === item.files.length);
    }
}
function project(v) {
    record(v);
    const hasWorkspace = Object.hasOwn(v, 'workspace_key');
    record(v, ['id', 'name', 'main', 'sources', 'recoveries', 'recovery_error', 'restored', 'draft_warning',
        'source_only', ...(hasWorkspace ? ['workspace_key'] : [])]);
    require(!hasWorkspace || (!v.source_only && text(v.workspace_key) && /^[0-9a-f]{64}$/u.test(v.workspace_key)));
    buffers(v.sources);
    saves(v.recoveries);
    require(nonempty(v.id) && nonempty(v.name) && text(v.main) && Object.hasOwn(v.sources, v.main) &&
        nullable(v.recovery_error) && nullable(v.draft_warning) && typeof v.restored === 'boolean' && typeof v.source_only === 'boolean');
}
function inventory(v) {
    record(v, ['drafts', 'errors']);
    strings(v.errors);
    require(Array.isArray(v.drafts) && v.drafts.length <= 32);
    const ids = new Set();
    for (const d of v.drafts) {
        record(d, ['id', 'project', 'main', 'revision', 'source_bytes', 'files', 'warning']);
        require(text(d.id) && /^[0-9a-f]{32}$/u.test(d.id) && !ids.has(d.id) && nonempty(d.project) && nonempty(d.main) &&
            integer(d.revision) && integer(d.source_bytes) && nullable(d.warning));
        ids.add(d.id);
        require(integer(d.files, 1) && d.files <= 600);
    }
}
function controls(v, source) {
    require(text(source) && Array.isArray(v) && v.length <= 2000);
    const lines = source.split('\n').length, ids = new Set();
    for (const c of v) {
        const removable = Object.hasOwn(c, 'removable_image');
        record(c, ['id', 'kind', 'label', 'line', 'parameters', 'reason', ...(removable ? ['removable_image'] : [])]);
        require(!removable || (c.kind === 'image' && c.reason === null && c.removable_image === true));
        require(integer(c.id) && !ids.has(c.id) && nonempty(c.kind) && nonempty(c.label) && integer(c.line, 1) && c.line <= lines &&
            nullable(c.reason) && Array.isArray(c.parameters) && c.parameters.length <= 65);
        ids.add(c.id);
        const keys = new Set();
        for (const p of c.parameters) {
            record(p, ['key', 'label', 'value', 'reason']);
            require(nonempty(p.key) && !keys.has(p.key) && nonempty(p.label) && text(p.value) && nullable(p.reason));
            keys.add(p.key);
        }
    }
}
function model(v) {
    record(v, ['runs', 'protected', 'spacing']);
    strings(v.protected);
    require(Array.isArray(v.runs) && Array.isArray(v.spacing));
    const ids = new Set();
    for (const r of v.runs) {
        record(r, ['id', 'text', 'styles']);
        require(integer(r.id) && !ids.has(r.id) && text(r.text));
        ids.add(r.id);
        strings(r.styles);
    }
    ids.clear();
    for (const s of v.spacing) {
        record(s, ['id', 'value', 'unit', 'source', 'reason']);
        require(integer(s.id) && !ids.has(s.id) && (s.value === null || typeof s.value === 'number' && Number.isFinite(s.value)) &&
            text(s.unit) && text(s.source) && nullable(s.reason));
        ids.add(s.id);
    }
}
const commands = new Set([
    'startup_project_path', 'open_project', 'open_recent', 'recent_projects', 'create_project', 'import_project_archive', 'export_project_archive', 'import_image',
    'review_encoding', 'preview_encoding', 'convert_encoding', 'copy_document', 'project_recoveries', 'recover_document',
    'discard_document_recovery', 'typing_drafts', 'open_typing_draft', 'discard_typing_draft', 'close_document', 'mark_clean_exit',
    'document_snapshot', 'document_prepare', 'describe_adapters', 'plan_adapter', 'plan_text_object', 'describe_text_edit', 'preview_text_edit', 'inline_flows', 'inline_glyphs', 'picture_targets', 'picture_raster',
]);
export function acceptWorkspaceReply(name, args, value) {
    const a = args;
    if (['open_project', 'open_recent', 'open_typing_draft', 'recover_document'].includes(name))
        project(value);
    else if (name === 'startup_project_path')
        require(value === null || nonempty(value) && value.endsWith('.tex'));
    else if (name === 'document_snapshot')
        assertSnapshot(value);
    else if (name === 'document_prepare') {
        require(integer(a.revision));
        preparedReply(value, a.revision);
    }
    else if (name === 'typing_drafts' || name === 'discard_typing_draft')
        inventory(value);
    else if (name === 'project_recoveries' || name === 'discard_document_recovery')
        saves(value);
    else if (name === 'mark_clean_exit' || name === 'export_project_archive')
        require(value === null, 'Invalid project acknowledgement: expected null');
    else if (name === 'close_document') {
        record(value, ['warning']);
        require(nullable(value.warning));
    }
    else if (name === 'preview_encoding' || name === 'copy_document' || name === 'preview_text_edit')
        require(text(value));
    else if (name === 'recent_projects') {
        require(Array.isArray(value) && value.length <= 20);
        const paths = new Set();
        for (const r of value) {
            record(r, ['path', 'name', 'main', 'engine', 'opened']);
            require(nonempty(r.path) && !paths.has(r.path) && nonempty(r.name) && nonempty(r.main) && engine(r.engine) && integer(r.opened));
            paths.add(r.path);
        }
    }
    else if (name === 'import_project_archive' || name === 'convert_encoding' || name === 'create_project') {
        record(value, ['path']);
        require(nonempty(value.path));
    }
    else if (name === 'import_image') {
        record(value, ['asset', 'sha256']);
        require(text(value.asset) && hash(value.sha256));
        const owned = /^images\/texloom-([0-9a-f]{64})\.(png|jpe?g|pdf)$/u.exec(value.asset);
        require(owned ? owned[1] === value.sha256 : /^images\/image-[0-9a-f]{32}\.(png|jpe?g|pdf)$/u.test(value.asset));
    }
    else if (name === 'review_encoding') {
        record(value, ['root', 'fingerprint', 'files']);
        require(nonempty(value.root) && hash(value.fingerprint) && Array.isArray(value.files));
        const files = new Set();
        for (const f of value.files) {
            record(f, ['file', 'detected', 'bytes', 'sha256']);
            require(nonempty(f.file) && !files.has(f.file) && nullable(f.detected) && integer(f.bytes) && hash(f.sha256));
            files.add(f.file);
        }
    }
    else if (name === 'describe_adapters') {
        if (a.project === undefined) {
            controls(value, a.source);
        }
        else {
            record(a.project, ['main', 'sources']);
            buffers(a.project.sources);
            const file = a.file, main = a.project.main;
            require(a.source === undefined && nonempty(file) && nonempty(main) &&
                Object.hasOwn(a.project.sources, main) && Object.hasOwn(a.project.sources, file));
            controls(value, a.project.sources[file]);
        }
    }
    else if (name === 'picture_raster') {
        record(value, ['build_id', 'asset', 'width', 'height', 'data']);
        require(nonempty(a.buildId) && value.build_id === a.buildId && nonempty(a.asset) &&
            value.asset === a.asset && /\.(png|jpe?g)$/i.test(a.asset) &&
            [value.width, value.height].every(n => typeof n === 'number' && Number.isFinite(n) && n > 0) &&
            nonempty(value.data) && value.data.length <= 27962028 && value.data.length % 4 === 0 &&
            (/\.png$/i.test(a.asset) ? value.data.startsWith('iVBORw0KGgo') : value.data.startsWith('/9j/')) &&
            !/[^A-Za-z0-9+/=]/u.test(value.data) &&
            value.data.indexOf('=') === (value.data.endsWith('==') ? value.data.length - 2 : value.data.endsWith('=') ? value.data.length - 1 : -1));
    }
    else if (name === 'picture_targets') {
        record(value, ['build_id', 'pictures']);
        require(nonempty(a.buildId) && a.buildId === value.build_id && Array.isArray(value.pictures) && value.pictures.length <= 64);
        const controls = new Set();
        for (const p of value.pictures) {
            record(p, ['page', 'control', 'line', 'asset', 'figure', 'sizing', 'can_align', 'alignment', 'rotation', 'trim', 'natural_width', 'natural_height', 'x', 'y', 'width', 'height']);
            require(integer(p.page, 1) && integer(p.control) && !controls.has(p.control) && integer(p.line, 1) &&
                nonempty(p.asset) && /^[a-z0-9_./-]+\.(png|jpe?g)$/i.test(p.asset) &&
                p.asset.split('/').every(segment => !['', '.', '..'].includes(segment)) &&
                typeof p.figure === 'boolean' && typeof p.can_align === 'boolean' &&
                text(p.sizing) && ['fixed', 'width', 'height', 'scale', 'contain'].includes(p.sizing) &&
                text(p.alignment) && ['', 'l', 'c', 'r'].includes(p.alignment) &&
                integer(p.rotation) && [0, 90, 180, 270].includes(p.rotation) &&
                Array.isArray(p.trim) && p.trim.length === 4 && p.trim.every(n => integer(n) && n <= 14400000) &&
                (p.natural_width === null) === (p.natural_height === null) &&
                [p.natural_width, p.natural_height].every(n => n === null || typeof n === 'number' && Number.isFinite(n) && n > 0) &&
                [p.x, p.y, p.width, p.height].every(n => typeof n === 'number' && Number.isFinite(n)) &&
                typeof p.width === 'number' && typeof p.height === 'number' && p.width > 0 && p.height > 0);
            controls.add(p.control);
        }
    }
    else if (name === 'inline_glyphs') {
        const request = a;
        record(value, ['build_id', 'page', 'glyphs']);
        require(nonempty(request.buildId) && integer(request.page, 1) && request.page <= 5000 &&
            request.buildId === value.build_id && request.page === value.page &&
            Array.isArray(value.glyphs) && value.glyphs.length <= 8192);
        for (const glyph of value.glyphs) {
            record(glyph, ['text', 'x', 'y', 'width', 'height']);
            require(nonempty(glyph.text) && Array.from(glyph.text).length === 1 &&
                [glyph.x, glyph.y, glyph.width, glyph.height].every(n => typeof n === 'number' && Number.isFinite(n)) &&
                typeof glyph.width === 'number' && glyph.width >= 0 && typeof glyph.height === 'number' && glyph.height >= 0);
        }
    }
    else if (name === 'inline_flows') {
        buffers(a.sources);
        require(nonempty(a.main) && Object.hasOwn(a.sources, a.main) && Array.isArray(value));
        // Text inside commands is a second ordered list over the same files.
        const passages = new Map(), fragments = new Map();
        for (const group of value) {
            record(group, ['file', 'primary', 'paragraphs']);
            require(text(group.file) && Object.hasOwn(a.sources, group.file) && Array.isArray(group.paragraphs));
            const buffer = a.sources[group.file];
            require(text(buffer));
            const source = editorText(buffer);
            const checkRange = (flow, previousEnd, limit) => {
                record(flow);
                const heading = Object.hasOwn(flow, 'numbered_heading');
                const headingAfter = Object.hasOwn(flow, 'heading_after');
                const item = Object.hasOwn(flow, 'list_item');
                const bullet = Object.hasOwn(flow, 'ordinary_bullet');
                const numberedTail = Object.hasOwn(flow, 'numbered_tail');
                const literal = Object.hasOwn(flow, 'literal_text');
                const partial = Object.hasOwn(flow, 'partial_start');
                const generated = Object.hasOwn(flow, 'generated_anchors');
                const fragment = Object.hasOwn(flow, 'fragment');
                record(flow, ['range', 'expected', 'text', ...(heading ? ['numbered_heading'] : []),
                    ...(headingAfter ? ['heading_after'] : []), ...(item ? ['list_item'] : []),
                    ...(bullet ? ['ordinary_bullet'] : []), ...(numberedTail ? ['numbered_tail'] : []), ...(literal ? ['literal_text'] : []), ...(partial ? ['partial_start'] : []), ...(generated ? ['generated_anchors'] : []), ...(fragment ? ['fragment'] : [])]);
                require(!fragment || (!heading && !item && !partial && flow.fragment === true));
                require(!literal || (nonempty(flow.literal_text) && flow.literal_text !== flow.text));
                require(!partial || (!heading && !item && flow.partial_start === true));
                require(!heading || typeof flow.numbered_heading === 'boolean');
                require(!item || (!heading && flow.list_item === true));
                require(!bullet || (item && flow.ordinary_bullet === true && flow.expected === flow.text));
                require(!numberedTail || (item && !bullet && flow.numbered_tail === true && flow.expected === flow.text));
                require(Array.isArray(flow.range) && flow.range.length === 2 && text(flow.expected) && text(flow.text));
                const [start, end] = flow.range;
                require(integer(start, previousEnd) && integer(end, start + 1) && end <= limit &&
                    source.slice(start, end) === flow.expected.replace(/\r\n?/gu, '\n'));
                require(!headingAfter || heading && integer(flow.heading_after, end + 1) && flow.heading_after <= source.length);
                if (generated) {
                    require(Array.isArray(flow.generated_anchors) && flow.generated_anchors.length > 0);
                    const literalText = literal ? flow.literal_text : flow.text;
                    require(text(literalText));
                    let displayEnd = 0, literalEnd = 0, lastCommand = start - 1;
                    for (const anchor of flow.generated_anchors) {
                        require(Array.isArray(anchor) && anchor.length === 4);
                        const [from, to, literalFrom, command] = anchor;
                        require(integer(from, displayEnd) && integer(to, from + 1) && to <= flow.text.length &&
                            integer(literalFrom, literalEnd) && literalFrom + to - from <= literalText.length &&
                            flow.text.slice(from, to) === literalText.slice(literalFrom, literalFrom + to - from) &&
                            integer(command, lastCommand + 1) && command < end && source[command] === '\\');
                        displayEnd = to;
                        literalEnd = literalFrom + to - from;
                        lastCommand = command;
                    }
                }
                return { start, end };
            };
            record(group.primary);
            const fragment = group.primary.fragment === true, ends = fragment ? fragments : passages;
            require(!fragment || group.paragraphs.length === 0);
            const { start, end } = checkRange(group.primary, ends.get(group.file) ?? 0, source.length);
            let previous = start;
            for (const part of group.paragraphs)
                previous = checkRange(part, previous, end).end;
            ends.set(group.file, end);
        }
    }
    else if (name === 'describe_text_edit')
        model(value);
    else if (name === 'plan_adapter' || name === 'plan_text_object') {
        record(value, name === 'plan_adapter' ? ['sources', 'file'] : ['sources', 'object_id', 'file', 'operation']);
        record(a.request);
        buffers(a.request.sources);
        buffers(value.sources);
        require(value.file === a.request.file && Object.hasOwn(value.sources, String(value.file)), 'Source plan changed its target');
        const direct = name === 'plan_text_object' && (a.request.action === 'replace_source' || a.request.action === 'append_paragraph' || a.request.action === 'move_source' || a.request.action === 'reorder_paragraph' || a.request.action === 'edit_plain_flow' || a.request.action === 'split_bullet_item' || a.request.action === 'join_bullet_items' || a.request.action === 'insert_inline_soft_break' || a.request.action === 'delete_plain_range' || a.request.action === 'replace_plain_range' || a.request.action === 'split_plain_paragraph' || a.request.action === 'insert_inline_continuation');
        const allowed = new Set([String(a.request.file)]);
        if (!direct) {
            allowed.add(String(a.request.main));
            allowed.add('texloom-objects.sty');
        }
        for (const [file, source] of Object.entries(a.request.sources))
            require(Object.hasOwn(value.sources, file) &&
                (allowed.has(file) || value.sources[file] === source), 'Source plan changed unrelated buffers');
        for (const file of Object.keys(value.sources))
            require(Object.hasOwn(a.request.sources, file) || allowed.has(file), 'Source plan added an unrelated file');
        if (name === 'plan_text_object')
            require(nonempty(value.object_id) && value.object_id === a.request.id && value.operation === a.request.action);
    }
    else
        throw new WorkspaceProtocolError('Missing project protocol validator');
    return value;
}
export async function invokeWorkspace(invoke, name, args) {
    return acceptWorkspaceReply(name, args, await invoke(name, args));
}
/** Existing document/build queues keep their own generated validators. */
export function createWorkspaceInvoke(native) {
    return async (name, args = {}) => {
        const value = await native(name, args);
        return commands.has(name) ? acceptWorkspaceReply(name, args, value) : value;
    };
}
