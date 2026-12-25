//! Native visual-operation authority. The UI proposes an operation; Rust
//! replans it against canonical bytes, compiles it, and owns the approval.
//! No IPC value can manufacture an Approval or turn a selection probe into one.
use super::*;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use texloom_core::adapters::ParameterEffect;
use texloom_core::document::{intent::IntentPlan, Patch, Session};
use texloom_build::{
    inspection_worker::{CheckedInspection, Worker},
    scheduler::{Cancellation, Lease},
    settled::Settled,
    snapshot::Fingerprint,
    verification::{self, rtl_codepoint, rtl_letter, rtl_mark, Inspection, Operation, Rect},
};
type Sources = BTreeMap<String, String>;
pub(super) mod pictures;
pub use pictures::{PicturePage, PictureRequest, PictureRaster, PictureRasterRequest};
#[cfg(feature = "typegen")]
pub use pictures::PictureTarget;

const MAX_INLINE_GLYPHS: usize = 8_192;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct InlineGlyphRequest {
    pub build_id: String,
    pub page: usize,
}

#[derive(Serialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct InlineGlyph {
    text: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Serialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct InlineGlyphPage {
    build_id: String,
    page: usize,
    glyphs: Vec<InlineGlyph>,
}

#[derive(Serialize,Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub enum VisualOperation {
    Adapter { request: super::AdapterRequest },
    EditAdapter {
        file: String,
        expected_source: String,
        #[cfg_attr(feature = "typegen", ts(type = "{ kind: 'parameter', control: number, key: string, value: string } | { kind: 'remove_image_reference', control: number } | { kind: 'insert_image', cursor: number, asset: string } | { kind: 'style', selection: [number, number], value: string }"))]
        intent: AdapterIntent,
    },
    Text {
        request: ObjectEditRequest,
    },
    MovePositionedObject {
        file: String,
        id: String,
        dx: f64,
        dy: f64,
    },
    MoveSourceText {
        file: String,
        selection: [usize; 2],
        expected: String,
        dx: f64,
        dy: f64,
    },
    DetachPositionedObject {
        file: String,
        id: String,
    },
    EditText {
        file: String,
        expected: String,
        #[cfg_attr(feature = "typegen", ts(type = "{ kind: 'source', selection: [number, number] } | { kind: 'positioned', id: string }"))]
        target: TextEditTarget,
        #[cfg_attr(feature = "typegen", ts(type = "{ kind: 'replacement', content: string, plain: boolean } | { kind: 'parameters', literal_edits: Array<LiteralEditRequest>, spacing_edits: Array<SpacingEditRequest> }"))]
        change: TextEditChange,
    },
    AppendParagraph {
        content: String,
    },
    ReorderParagraph {
        file: String,
        selection: [usize; 2],
        expected: String,
        neighbor: [usize; 2],
        expected_neighbor: String,
        before_neighbor: bool,
    },
    FormatInline {
        file: String,
        selection: [usize; 2],
        expected: String,
        format: visual::InlineFormat,
        page: usize,
        x: f64,
        y: f64,
        literal_punctuation: bool,
    },
    EditInlineFlow {
        file: String,
        selection: [usize; 2],
        expected: String,
        content: String,
        page: usize,
        x: f64,
        y: f64,
        literal_punctuation: bool,
    },
    EditInlineStructure {
        #[cfg_attr(feature = "typegen", ts(type = "'split_bullet_item' | 'join_bullet_items' | 'insert_inline_soft_break' | 'insert_inline_continuation'"))]
        action: InlineStructureAction,
        file: String,
        selection: [usize; 2],
        expected: String,
        content: String,
        page: usize,
        x: f64,
        y: f64,
        literal_punctuation: bool,
    },
    EditPlainRange {
        #[cfg_attr(feature = "typegen", ts(type = "'delete_plain_range' | 'replace_plain_range' | 'split_plain_paragraph'"))]
        action: PlainRangeAction,
        file: String,
        selection: [usize; 2],
        expected: String,
        content: String,
        page: usize,
        x: f64,
        y: f64,
        literal_punctuation: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "typegen", ts(optional))]
        delete_end_page: Option<usize>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AdapterIntent {
    Parameter { control: usize, key: String, value: String },
    RemoveImageReference { control: usize },
    InsertImage { cursor: usize, asset: String },
    Style { selection: [usize; 2], value: String },
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TextEditTarget {
    Source { selection: [usize; 2] },
    Positioned { id: String },
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TextEditChange {
    Replacement { content: String, plain: bool },
    Parameters {
        literal_edits: Vec<visual::LiteralEditRequest>,
        spacing_edits: Vec<visual::SpacingEditRequest>,
    },
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InlineStructureAction {
    SplitBulletItem,
    JoinBulletItems,
    InsertInlineSoftBreak,
    InsertInlineContinuation,
}

impl InlineStructureAction {
    fn as_str(self) -> &'static str {
        match self {
            Self::SplitBulletItem => "split_bullet_item",
            Self::JoinBulletItems => "join_bullet_items",
            Self::InsertInlineSoftBreak => "insert_inline_soft_break",
            Self::InsertInlineContinuation => "insert_inline_continuation",
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub enum PlainRangeAction {
    #[serde(rename = "delete_plain_range")]
    Delete,
    #[serde(rename = "replace_plain_range")]
    Replace,
    #[serde(rename = "split_plain_paragraph")]
    Split,
}

impl PlainRangeAction {
    fn as_str(self) -> &'static str {
        match self {
            Self::Delete => "delete_plain_range",
            Self::Replace => "replace_plain_range",
            Self::Split => "split_plain_paragraph",
        }
    }
}

pub(super) struct Plan {
    baseline: Arc<Build>,
    policy: Policy,
    settled: std::sync::OnceLock<Option<Settled>>,
}
enum Policy {
    Semantic,
    TextStyle,
    ParagraphSpacing,
    InsertRasterImage { asset: String },
    InsertImage { asset: String },
    ResizeRasterImage,
    Picture(Box<pictures::PictureProof>),
    RemoveImageReference,
    FigureCaption(String),
    FigureOrder,
    TableContent { before: Vec<String>, after: Vec<String>, caption: Option<String> },
    Move {
        marker: String,
        dx: f64,
        dy: f64,
    },
    Reflow {
        marker: String,
    },
    Detach {
        marker: String,
        dx: f64,
        dy: f64,
        zero: Sources,
    },
    Reorder {
        intent: Box<IntentPlan>,
        original_order: Vec<String>,
        new_order: Vec<usize>,
        starts_after_heading: bool,
        list_items: bool,
        before_probe: Sources,
        after_probe: Sources,
    },
    Underline {
        marker: String,
        rule_marker: String,
        retained_markers: Vec<String>,
        before_probe: Sources,
        after_probe: Sources,
        reference_probe: Sources,
        origin: visual::InlineOrigin,
        added: bool,
        list_item: bool,
    },
    DirectText {
        marker: String,
        retained_markers: Vec<String>,
        before_probe: Option<Sources>,
        after_probe: Option<Sources>,
        appended: bool,
        displacement: Option<(f64, f64)>,
        origin: Option<visual::InlineOrigin>,
        list_item: bool,
        style_change: bool,
        same_target_page: bool,
        delete_markers: Option<[String; 2]>,
        paired_after_markers: Option<[String; 2]>,
        preserve_first_target: bool,
        numbered_continuation: bool,
        heading_format: Option<bool>,
        bullet_labels: Option<(usize, usize)>,
    },
}
/// Retained only inside the pending native transaction. Artifacts are pinned
/// against cache eviction until commit/discard. Not serializable or cloneable.
pub(super) struct Approval {
    build_id: String,
    build: Arc<Build>,
    baseline: Arc<Build>,
    private_builds: Vec<Arc<Build>>,
    inline_probe: Option<RetainedInlineProbe>,
    cancel: Cancellation,
}
impl Approval {
    pub(super) fn retain_inline_probe(self) {
        if let Some(probe) = self.inline_probe {
            let _ = self.build.inline_probe.set(probe);
        }
    }

    pub(super) fn check(&self, project: &str, base: u64, build_id: &str) -> Result<()> {
        if self.build_id != build_id
            || self.build.project_id != project
            || self.baseline.project_id != project
            || self.baseline.revision != base
            || self.build.revision != base.checked_add(1).ok_or("Revision exhausted")?
            || !self.build.eligible
        {
            return Err("The visual approval belongs to a different transaction".into());
        }
        self.cancel.check()?;
        self.build.cancel.check()?;
        for build in std::iter::once(&self.baseline)
            .chain(&self.private_builds)
            .chain(self.inline_probe.iter().flat_map(|probe| {
                std::iter::once(&probe.build).chain(&probe.underline_reference)
            }))
            .chain(std::iter::once(&self.build))
        {
            build.receipt.verify()?;
        }
        self.cancel.check()
    }
}

fn verify_earlier_page_links(
    original: &[Vec<String>],
    candidate: &[Vec<String>],
    prefix: usize,
) -> Result<()> {
    let original = original
        .get(..prefix)
        .ok_or("Missing original earlier-page link evidence.")?;
    let candidate = candidate
        .get(..prefix)
        .ok_or("Missing candidate earlier-page link evidence.")?;
    if original != candidate {
        return Err("The text edit changed links on an earlier PDF page.".into());
    }
    Ok(())
}

fn object(sources: &Sources, file: &str, id: &str) -> Result<texloom_core::TextObject> {
    texloom_core::text_objects(sources.get(file).ok_or("Source file is missing")?)?
        .into_iter()
        .find(|o| o.id == id)
        .ok_or("Text object is missing".into())
}
fn source_receipt(build: &Build, sources: &Sources, main: &str) -> Result<()> {
    let mut expected = sources
        .iter()
        .map(|(n, s)| (n.clone(), Fingerprint::bytes(s.as_bytes())))
        .collect::<BTreeMap<_, _>>();
    expected
        .entry("texloom-objects.sty".into())
        .or_insert_with(|| Fingerprint::bytes(OBJECT_STYLE.as_bytes()));
    expected.extend(
        build
            .receipt
            .assets
            .iter()
            .map(|(n, a)| (n.clone(), a.fingerprint.clone())),
    );
    if build.main != main || build.receipt.inputs != expected {
        return Err("That PDF was compiled from different source bytes".into());
    }
    Ok(())
}
fn proof_request(request: &CompileRequest, sources: Sources) -> CompileRequest {
    CompileRequest {
        project_id: request.project_id.clone(),
        main: request.main.clone(),
        sources,
        engine: request.engine.clone(),
        revision: request.revision,
        purpose: "verification".into(),
    }
}
fn matching_inline_probe<'a>(
    baseline: &'a Build, marker: &str, sources: &Sources, main: &str,
) -> Option<&'a RetainedInlineProbe> {
    baseline.inline_probe.get().filter(|probe| {
        probe.marker == marker && matching_probe_artifact(baseline, &probe.build, sources, main)
    })
}

fn matching_probe_artifact(baseline: &Build, probe: &Build, sources: &Sources, main: &str) -> bool {
    probe.revision == baseline.revision
        && same_recipe(baseline, probe).is_ok()
        && source_receipt(probe, sources, main).is_ok()
        && probe.receipt.verify().is_ok()
}

fn adapter_approval(request: super::AdapterRequest) -> Result<(Sources, Policy)> {
    if request.key == "picture" {
        let (plan, proof) = pictures::plan(request)?;
        return Ok((plan.sources, Policy::Picture(Box::new(proof))));
    }
    let removes_image = request.key == "remove_image_reference";
    let styles_text = request.key == "style";
    let inserted_asset = (request.key == "insert_image").then(|| request.value.clone());
    let caption = (request.key == "figure_caption").then(|| request.value.trim().to_owned());
    let (plan, effect) = super::adapters::plan_with_policy(request)?;
    let policy = if effect == ParameterEffect::ParagraphSpacing {
        Policy::ParagraphSpacing
    } else if effect == ParameterEffect::LocalRasterResize {
        Policy::ResizeRasterImage
    } else if effect == ParameterEffect::FigureCaption {
        Policy::FigureCaption(caption.ok_or("Missing figure caption")?)
    } else if effect == ParameterEffect::FigureOrder {
        Policy::FigureOrder
    } else if let ParameterEffect::TableContent { before, after, caption } = effect {
        Policy::TableContent { before, after, caption }
    } else if removes_image {
        Policy::RemoveImageReference
    } else if let Some(asset) = inserted_asset {
        let raster = Path::new(&asset).extension().and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                ["png", "jpg", "jpeg"].iter().any(|format| extension.eq_ignore_ascii_case(format))
            });
        if raster {
            Policy::InsertRasterImage { asset }
        } else {
            Policy::InsertImage { asset }
        }
    } else if styles_text {
        Policy::TextStyle
    } else {
        Policy::Semantic
    };
    Ok((plan.sources, policy))
}

impl Plan {
    /// Typed text usually leaves TeX's auxiliary files as they were. Start its
    /// builds from the accepted build's files. Other operations start empty.
    pub(super) fn settled(&self) -> Option<&Settled> {
        if !matches!(self.policy, Policy::Underline { .. } | Policy::DirectText { origin: Some(_), .. }) {
            return None;
        }
        self.settled.get_or_init(|| {
            self.baseline.eligible.then(|| Settled::capture(&self.baseline.receipt)).flatten()
        }).as_ref()
    }
    /// Marked sources that a typed edit is sure to compile. A retained proof of
    /// the original passage is not compiled again.
    fn concurrent_proofs(&self, main: &str) -> Vec<&Sources> {
        let (marker, before, after, reusable) = match &self.policy {
            Policy::Underline { marker, before_probe, after_probe, .. } =>
                (marker, Some(before_probe), Some(after_probe), true),
            Policy::DirectText { marker, before_probe, after_probe, delete_markers, origin: Some(_), .. } =>
                (marker, before_probe.as_ref(), after_probe.as_ref(), delete_markers.is_none()),
            _ => return Vec::new(),
        };
        // LuaLaTeX can rewrite its shared font cache while it runs, which would
        // invalidate the inputs of another build. Leave small machines alone too.
        let shares_cache = self.baseline.compiler.file_stem().and_then(|name| name.to_str())
            .is_none_or(|name| name.to_ascii_lowercase().contains("lua"));
        if shares_cache || std::thread::available_parallelism().map_or(1, usize::from) < 4 {
            return Vec::new();
        }
        let retained = |sources: &Sources| {
            reusable && matching_inline_probe(&self.baseline, marker, sources, main).is_some()
        };
        before.filter(|sources| !retained(sources)).into_iter().chain(after).collect()
    }
    pub(super) fn reorder_intent(&self) -> Option<&IntentPlan> {
        let Policy::Reorder { intent, .. } = &self.policy else {
            return None;
        };
        Some(intent.as_ref())
    }

    pub(super) fn prepare(
        baseline: Arc<Build>,
        session: &Session,
        proposed: &Sources,
        operation: VisualOperation,
    ) -> Result<(Self, Option<Patch>)> {
        let before = session.sources();
        let main = session.profile().main.as_str();
        source_receipt(&baseline, before, main)?;
        let mut source_patch = None;
        let (expected, policy) = match operation {
            VisualOperation::MovePositionedObject { file, id, dx, dy } => {
                relative(&file)?;
                let old = object(before, &file, &id)?;
                let sources = visual::plan_object_edit(ObjectEditRequest {
                    sources: before.clone(), main: main.into(), file: file.clone(),
                    action: "move".into(), id: id.clone(), selection: None, expected: None,
                    dx: Some(dx), dy: Some(dy), content: None, plain: false,
                    literal_edits: None, spacing_edits: None, neighbor: None, before_neighbor: false,
                    inline_origin: None, inline_format: None,
                })?.sources;
                let next = object(&sources, &file, &id)?;
                let policy = Policy::Move {
                    marker: format!("Texloom_{id}"),
                    dx: next.dx - old.dx,
                    dy: next.dy - old.dy,
                };
                (sources, policy)
            }
            VisualOperation::Adapter { request } => {
                if request.sources != *before || request.main != main { return Err("The adapter request does not match the current document".into()); }
                adapter_approval(request)?
            }
            VisualOperation::EditAdapter { file, expected_source, intent } => {
                let (control, selection, key, value) = match intent {
                    AdapterIntent::Parameter { control, key, value } => {
                        if matches!(key.as_str(), "remove_image_reference" | "insert_image" | "style") {
                            return Err("Use the dedicated layout action.".into());
                        }
                        (Some(control), None, key, value)
                    }
                    AdapterIntent::RemoveImageReference { control } => {
                        (Some(control), None, "remove_image_reference".into(), String::new())
                    }
                    AdapterIntent::InsertImage { cursor, asset } => {
                        (None, Some([cursor, cursor]), "insert_image".into(), asset)
                    }
                    AdapterIntent::Style { selection, value } => {
                        if selection[0] >= selection[1] {
                            return Err("Select the source text to style.".into());
                        }
                        (None, Some(selection), "style".into(), value)
                    }
                };
                adapter_approval(super::AdapterRequest {
                    sources: before.clone(), main: main.into(), file, expected_source,
                    control, selection, key, value,
                })?
            }
            operation => {
                let flow_action = match &operation {
                    VisualOperation::EditInlineStructure { action, .. } => action.as_str(),
                    _ => "edit_plain_flow",
                };
                let mut request = match operation {
                    VisualOperation::Text { request } => {
                        if request.sources != *before || request.main != main {
                            return Err("The visual request does not match the current document".into());
                        }
                        if request.action == "move" {
                            return Err("Use the positioned object movement operation".into());
                        }
                        if request.inline_format.is_some() {
                            return Err("Use the dedicated inline format operation".into());
                        }
                        request
                    }
                    VisualOperation::MoveSourceText { file, selection, expected, dx, dy } => {
                        if selection[0] >= selection[1] || !dx.is_finite() || !dy.is_finite() {
                            return Err("Select current source text and provide a finite move.".into());
                        }
                        ObjectEditRequest {
                            sources: before.clone(), main: main.into(), file, action: "move_source".into(),
                            id: format!("move-{}", Uuid::new_v4().simple()), selection: Some(selection),
                            expected: Some(expected), dx: Some(dx), dy: Some(dy), content: None, plain: false,
                            literal_edits: None, spacing_edits: None, neighbor: None, before_neighbor: false,
                            inline_origin: None, inline_format: None,
                        }
                    }
                    VisualOperation::DetachPositionedObject { file, id } => ObjectEditRequest {
                        sources: before.clone(), main: main.into(), file, action: "detach".into(),
                        id, selection: None, expected: None, dx: None, dy: None, content: None,
                        plain: false, literal_edits: None, spacing_edits: None, neighbor: None,
                        before_neighbor: false, inline_origin: None, inline_format: None,
                    },
                    VisualOperation::EditText { file, expected, target, change } => {
                        let (action, id, selection) = match target {
                            TextEditTarget::Source { selection } => {
                                if selection[0] >= selection[1] {
                                    return Err("Select current source text before editing.".into());
                                }
                                ("replace_source", format!("edit-{}", Uuid::new_v4().simple()), Some(selection))
                            }
                            TextEditTarget::Positioned { id } => {
                                if object(before, &file, &id)?.content != expected {
                                    return Err("The selected object's text changed. Select it again.".into());
                                }
                                ("edit", id, None)
                            }
                        };
                        let (content, plain, literal_edits, spacing_edits) = match change {
                            TextEditChange::Replacement { content, plain } => (Some(content), plain, None, None),
                            TextEditChange::Parameters { literal_edits, spacing_edits } => {
                                if literal_edits.is_empty() && spacing_edits.is_empty() {
                                    return Err("Choose at least one text or spacing change.".into());
                                }
                                (None, false, Some(literal_edits), Some(spacing_edits))
                            }
                        };
                        ObjectEditRequest {
                            sources: before.clone(), main: main.into(), file, action: action.into(), id,
                            selection, expected: Some(expected), dx: None, dy: None, content, plain,
                            literal_edits, spacing_edits, neighbor: None, before_neighbor: false,
                            inline_origin: None, inline_format: None,
                        }
                    }
                    VisualOperation::AppendParagraph { content } => ObjectEditRequest {
                        sources: before.clone(), main: main.into(), file: main.into(),
                        action: "append_paragraph".into(), id: format!("append-{}", Uuid::new_v4().simple()),
                        selection: None, expected: None, dx: None, dy: None, content: Some(content),
                        plain: true, literal_edits: None, spacing_edits: None, neighbor: None,
                        before_neighbor: false, inline_origin: None, inline_format: None,
                    },
                    VisualOperation::ReorderParagraph { file, selection, expected, neighbor, expected_neighbor, before_neighbor } => {
                        if file != main || selection[0] >= selection[1] || neighbor[0] >= neighbor[1] {
                            return Err("Select two complete paragraphs in the main LaTeX file.".into());
                        }
                        let source = before.get(&file).ok_or("The main document is missing.")?;
                        let editor = EditorProjection::new(source);
                        let start = editor.source_offset(neighbor[0]).map_err(fail)?;
                        let end = editor.source_offset(neighbor[1]).map_err(fail)?;
                        if source.get(start..end) != Some(expected_neighbor.as_str()) {
                            return Err("The destination paragraph changed. Select it again.".into());
                        }
                        ObjectEditRequest {
                            sources: before.clone(), main: main.into(), file, action: "reorder_paragraph".into(),
                            id: format!("reorder-{}", Uuid::new_v4().simple()), selection: Some(selection),
                            expected: Some(expected), dx: None, dy: None, content: None, plain: false,
                            literal_edits: None, spacing_edits: None, neighbor: Some(neighbor), before_neighbor,
                            inline_origin: None, inline_format: None,
                        }
                    }
                    VisualOperation::FormatInline { file, selection, expected, format, page, x, y, literal_punctuation } => {
                        if page == 0 || !x.is_finite() || !y.is_finite() || selection[0] >= selection[1] {
                            return Err("Select a current passage in the displayed PDF before formatting.".into());
                        }
                        ObjectEditRequest {
                            sources: before.clone(), main: main.into(), file, action: "edit_plain_flow".into(),
                            id: String::new(), selection: Some(selection), expected: Some(expected),
                            dx: None, dy: None, content: None, plain: true, literal_edits: None,
                            spacing_edits: None, neighbor: None, before_neighbor: false,
                            inline_origin: Some(visual::InlineOrigin {
                                page, x, y, literal_punctuation: literal_punctuation.then_some(true), delete_end_page: None,
                            }),
                            inline_format: Some(format),
                        }
                    }
                    VisualOperation::EditInlineFlow { file, selection, expected, content, page, x, y, literal_punctuation } |
                    VisualOperation::EditInlineStructure { file, selection, expected, content, page, x, y, literal_punctuation, .. } => {
                        if page == 0 || !x.is_finite() || !y.is_finite() || selection[0] >= selection[1] {
                            return Err("Select a current passage in the displayed PDF before typing.".into());
                        }
                        ObjectEditRequest {
                            sources: before.clone(), main: main.into(), file, action: flow_action.into(),
                            id: String::new(), selection: Some(selection), expected: Some(expected),
                            dx: None, dy: None, content: Some(content), plain: true, literal_edits: None,
                            spacing_edits: None, neighbor: None, before_neighbor: false,
                            inline_origin: Some(visual::InlineOrigin {
                                page, x, y, literal_punctuation: literal_punctuation.then_some(true), delete_end_page: None,
                            }),
                            inline_format: None,
                        }
                    }
                    VisualOperation::EditPlainRange {
                        action, file, selection, expected, content, page, x, y,
                        literal_punctuation, delete_end_page,
                    } => {
                        let deletion = matches!(action, PlainRangeAction::Delete);
                        if page == 0 || !x.is_finite() || !y.is_finite() || selection[0] > selection[1]
                            || deletion && selection[0] == selection[1]
                        {
                            return Err("Select a current range in the displayed PDF.".into());
                        }
                        if delete_end_page.is_some_and(|end| !deletion || page.checked_add(1) != Some(end)) {
                            return Err("A page-boundary deletion needs consecutive PDF pages.".into());
                        }
                        ObjectEditRequest {
                            sources: before.clone(), main: main.into(), file, action: action.as_str().into(),
                            id: String::new(), selection: Some(selection), expected: Some(expected),
                            dx: None, dy: None, content: Some(content), plain: true, literal_edits: None,
                            spacing_edits: None, neighbor: None, before_neighbor: false,
                            inline_origin: Some(visual::InlineOrigin {
                                page, x, y, literal_punctuation: literal_punctuation.then_some(true), delete_end_page,
                            }),
                            inline_format: None,
                        }
                    }
                    _ => return Err("Unsupported text operation".into()),
                };
                if matches!(request.action.as_str(), "edit_plain_flow" | "split_bullet_item" | "join_bullet_items" | "insert_inline_soft_break" | "delete_plain_range" | "replace_plain_range" | "split_plain_paragraph" | "insert_inline_continuation") {
                    // The marker is private to this project session. Reusing its
                    // spelling lets the next edit request the exact same bytes.
                    request.id = format!("inline-{}", baseline.project_id);
                }
                let marker = format!("Texloom_{}", request.id);
                if request.action == "reorder_paragraph" {
                    let plan = visual::plan_paragraph_reorder_with_session(&request, session)?;
                    source_patch = Some(plan.intent.source_patch());
                    (plan.sources, Policy::Reorder {
                        intent: Box::new(plan.intent),
                        original_order: plan.original_order, new_order: plan.new_order,
                        starts_after_heading: plan.starts_after_heading,
                        list_items: plan.list_items,
                        before_probe: plan.before_probe, after_probe: plan.after_probe,
                    })
                } else if matches!(request.action.as_str(), "replace_source" | "append_paragraph" | "move_source" | "edit_plain_flow" | "split_bullet_item" | "join_bullet_items" | "insert_inline_soft_break" | "delete_plain_range" | "replace_plain_range" | "split_plain_paragraph" | "insert_inline_continuation") {
                    let origin = (matches!(request.action.as_str(), "edit_plain_flow" | "split_bullet_item" | "join_bullet_items" | "insert_inline_soft_break" | "delete_plain_range" | "replace_plain_range" | "split_plain_paragraph" | "insert_inline_continuation")).then(|| {
                        request.inline_origin.clone().ok_or("The edit needs a location in the displayed PDF")
                    }).transpose()?;
                    let plan = visual::plan_direct_text_with_session(&request, Some(session))?;
                    source_patch = plan.source_patch;
                    let retained_markers = (0..plan.retained_rules)
                        .map(|index| format!("TexloomUnderline_{}-existing-{index}", request.id))
                        .collect();
                    let policy = if let Some(underline) = plan.underline {
                        Policy::Underline {
                            marker,
                            rule_marker: format!("TexloomUnderline_{}", request.id),
                            retained_markers,
                            before_probe: plan.before_probe.ok_or("Missing underline source proof")?,
                            after_probe: plan.after_probe.ok_or("Missing underline candidate proof")?,
                            reference_probe: underline.reference,
                            origin: origin.ok_or("Missing underline source location")?,
                            added: underline.added,
                            list_item: plan.list_item,
                        }
                    } else { Policy::DirectText {
                        marker,
                        retained_markers,
                        before_probe: plan.before_probe,
                        after_probe: plan.after_probe,
                        appended: request.action == "append_paragraph",
                        displacement: plan.displacement,
                        origin,
                        list_item: plan.list_item,
                        style_change: request.inline_format.is_some(),
                        same_target_page: plan.exact_range_crosses_line_boundary,
                        delete_markers: plan.delete_markers,
                        paired_after_markers: plan.paired_after_markers,
                        preserve_first_target: plan.preserve_first_target,
                        numbered_continuation: plan.numbered_continuation,
                        heading_format: plan.heading_format,
                        bullet_labels: plan.bullet_labels,
                    }};
                    (plan.sources, policy)
                } else {
                    let planned = visual::plan_object_edit(request.clone())?;
                    let policy = match request.action.as_str() {
                        "edit" => Policy::Reflow { marker },
                        "detach" => {
                            let old = object(before, &request.file, &request.id)?;
                            let mut zero_request = request.clone();
                            zero_request.action = "move".into();
                            zero_request.dx = Some(0.0);
                            zero_request.dy = Some(0.0);
                            let zero = visual::plan_object_edit(zero_request)?.sources;
                            Policy::Detach {
                                marker,
                                dx: -old.dx,
                                dy: -old.dy,
                                zero,
                            }
                        }
                        _ => return Err("Unsupported text operation".into()),
                    };
                    (planned.sources, policy)
                }
            }
        };
        if expected != *proposed {
            return Err("The candidate differs from the native operation plan".into());
        }
        if expected == *before {
            return Err("This visual operation does not change the source".into());
        }
        Ok((Self { baseline, policy, settled: Default::default() }, source_patch))
    }
}

fn same_recipe(a: &Build, b: &Build) -> Result<()> {
    let environment = |build: &Build| -> Result<BTreeMap<String, String>> {
        let mut env = build.receipt.environment.clone();
        if let Some(output) = env.remove("TEXMFOUTPUT") {
            if output != build.directory.join(".out").to_string_lossy() {
                return Err("Compiler output environment escaped its build".into());
            }
        }
        for key in ["BIBINPUTS","BSTINPUTS"] {if let Some(value)=env.remove(key){if value!=texloom_build::engine::bibliography_search_path(&build.directory){return Err("Bibliography search path escaped its build".into())}}}
        Ok(env)
    };
    if a.project_id != b.project_id
        || a.main != b.main
        || a.receipt.compiler.path != b.receipt.compiler.path
        || a.receipt.compiler.fingerprint != b.receipt.compiler.fingerprint
        || a.receipt.engine_version != b.receipt.engine_version
        || a.receipt.arguments != b.receipt.arguments
        || a.receipt.auxiliary_tools.keys().collect::<Vec<_>>() != b.receipt.auxiliary_tools.keys().collect::<Vec<_>>()
        || a.receipt.auxiliary_tools.iter().any(|(name,tool)|b.receipt.auxiliary_tools.get(name).is_none_or(|other|tool.binary.path!=other.binary.path||tool.binary.fingerprint!=other.binary.fingerprint||tool.version!=other.version))
        || environment(a)? != environment(b)?
    {
        return Err("The compiler configuration changed during verification".into());
    }
    Ok(())
}
fn remaining_underline_windows(
    selected: usize, page_total: usize,
) -> impl Iterator<Item = (usize, usize)> {
    const BATCH: usize = 4;
    let batch = |range: std::ops::Range<usize>| {
        let end = range.end;
        range.step_by(BATCH).map(move |start| (start, (end - start).min(BATCH)))
    };
    batch(0..selected).chain(batch((selected + 1)..page_total))
}

#[cfg(test)]
#[test]
fn underline_windows_cover_first_middle_last_and_batch_edges() {
    for (selected, expected) in [
        (0, vec![(1, 4), (5, 4), (9, 1)]),
        (4, vec![(0, 4), (5, 4), (9, 1)]),
        (5, vec![(0, 4), (4, 1), (6, 4)]),
        (9, vec![(0, 4), (4, 4), (8, 1)]),
    ] {
        assert_eq!(remaining_underline_windows(selected, 10).collect::<Vec<_>>(), expected);
    }
    assert_eq!(remaining_underline_windows(0, 1).next(), None);
}

/// The checked first target glyph and the nearby glyphs that could make the
/// same click ambiguous. Coordinates are on the absolute physical PDF page.
struct InlineOriginEvidence {
    page: usize,
    first: Rect,
    visual_left: Rect,
    list_label: Option<Rect>,
    overlapping: Vec<Rect>,
}

// PDFium glyph order can start at the right of a Hebrew or Arabic row.
// The frontend's PDF rectangle starts at the visual left. Infer the anchor
// from the independently marked row and keep the overlap check at that anchor.
fn rtl_origin<'a>(
    glyphs: &'a [verification::Glyph], first: &verification::Glyph,
) -> Option<&'a verification::Glyph> {
    if !first.text.chars().any(rtl_letter) {
        return None;
    }
    let same_row = |glyph: &&verification::Glyph| {
        let a = first.bounds;
        let b = glyph.bounds;
        let overlap = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
        glyph.target && glyph.page == first.page && overlap > a.height.min(b.height) * 0.5
    };
    if glyphs.iter().filter(same_row).flat_map(|glyph| glyph.text.chars())
        .any(|ch| ch.is_numeric() || (ch.is_alphabetic() && !rtl_codepoint(ch)))
    {
        return None;
    }
    glyphs.iter().filter(same_row).min_by(|a, b| a.bounds.x.total_cmp(&b.bounds.x))
}

impl InlineOriginEvidence {
    fn from_window(glyphs: &[verification::Glyph], window_start: usize) -> Option<Self> {
        let mut first = glyphs.iter().find(|glyph| glyph.target)?;
        // PDFium may emit a vowel mark before its base. Its ink can be
        // entirely above the text row, so it cannot define row overlap.
        if !first.text.is_empty() && first.text.chars().all(rtl_mark) {
            let mark = first.bounds;
            let x = mark.x + mark.width / 2.0;
            let y = mark.y + mark.height / 2.0;
            let mut owners = glyphs.iter().filter(|glyph| {
                let base = glyph.bounds;
                glyph.target && glyph.page == first.page && glyph.text.chars().any(rtl_letter)
                    && base.height > 0.0 && base.x <= x && x <= base.x + base.width
                    && base.y - base.height <= y && y <= base.y + 2.0 * base.height
            });
            let owner = owners.next()?;
            if owners.next().is_some() { return None; }
            first = owner;
        }
        let a = rtl_origin(glyphs, first).unwrap_or(first).bounds;
        let visual_left = glyphs.iter().filter(|glyph| {
            let b = glyph.bounds;
            let vertical = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
            glyph.target && glyph.page == first.page && vertical > a.height.min(b.height) * 0.5
        }).map(|glyph| glyph.bounds).min_by(|left, right| left.x.total_cmp(&right.x)).unwrap_or(a);
        let overlapping = glyphs.iter().filter(|glyph| !glyph.target && glyph.page == first.page)
            .map(|glyph| glyph.bounds)
            .filter(|b| [a, visual_left].into_iter().any(|anchor| {
                let overlap_x = (anchor.x + anchor.width).min(b.x + b.width) - anchor.x.max(b.x);
                let overlap_y = (anchor.y + anchor.height).min(b.y + b.height) - anchor.y.max(b.y);
                overlap_x > anchor.width.min(b.width) * 0.5 && overlap_y > anchor.height.min(b.height) * 0.5
            })).collect();
        Some(Self { page: window_start.checked_add(first.page)?.checked_add(1)?, first: a, visual_left, list_label: None, overlapping })
    }

    fn verify(&self, origin: &visual::InlineOrigin) -> Result<()> {
        // PDF.js and PDFium report slightly different text bounds.
        let matches = |bounds: Rect| (bounds.x - origin.x).abs() <= 4.0
            && origin.y >= bounds.y - 4.0 && origin.y <= bounds.y + bounds.height + 4.0;
        let at_label = self.list_label.is_some_and(matches);
        if self.page != origin.page || (!matches(self.first) && !matches(self.visual_left) && !at_label) {
            return Err("The edit did not match the clicked text in the compiled PDF".into());
        }
        if self.overlapping.iter().copied().any(|bounds| at_label || matches(bounds)) {
            return Err("More than one passage overlaps the clicked text in the compiled PDF".into());
        }
        Ok(())
    }
}

fn is_rendered_bullet_label(text: &str) -> bool {
    let mut characters = text.chars();
    characters.next().is_some_and(|value| characters.next().is_none()
        && verification::is_supported_bullet_label(value))
}

enum ContinuationLabel {
    Bullet(String),
    Number(u32),
}

impl ContinuationLabel {
    fn precedes(&self, next: &Self) -> bool {
        match (self, next) {
            (Self::Bullet(a), Self::Bullet(b)) => a == b,
            (Self::Number(a), Self::Number(b)) => a.checked_add(1) == Some(*b),
            _ => false,
        }
    }
}

fn continuation_label(glyphs: &[verification::Glyph], numbered: bool) -> Option<(ContinuationLabel, f64)> {
    let mut targets = glyphs.iter().filter(|glyph| glyph.target);
    if !numbered {
        let first = targets.next()?;
        return is_rendered_bullet_label(&first.text)
            .then(|| (ContinuationLabel::Bullet(first.text.clone()), first.bounds.x + first.bounds.width));
    }
    let mut digits = String::new();
    for glyph in targets {
        if glyph.text == "." && !digits.is_empty() {
            return Some((ContinuationLabel::Number(digits.parse().ok()?), glyph.bounds.x + glyph.bounds.width));
        }
        if glyph.text.len() != 1 || !glyph.text.as_bytes()[0].is_ascii_digit() || digits.len() == 6 {
            return None;
        }
        digits.push_str(&glyph.text);
    }
    None
}

fn exclude_list_label(glyphs: &mut [verification::Glyph]) -> Result<Rect> {
    // The proof starts before TeX's generated label to preserve paragraph
    // layout. Keep that label in the protected, unedited evidence.
    let mut targets = glyphs.iter_mut().filter(|glyph| glyph.target);
    let first = targets.next().ok_or("The list proof has no visible label")?;
    let page = first.page;
    let label = first.bounds;
    let digit = |text: &str| text.len() == 1 && text.as_bytes()[0].is_ascii_digit();
    if digit(&first.text) {
        let mut period = false;
        for glyph in targets.by_ref().take(8) {
            if glyph.page != page || (!digit(&glyph.text) && glyph.text != ".") {
                break;
            }
            glyph.target = false;
            if glyph.text == "." {
                period = true;
                break;
            }
        }
        if !period {
            return Err("The numbered item has an unsupported label".into());
        }
    } else if !is_rendered_bullet_label(&first.text) {
        return Err("The bullet item has an unsupported label".into());
    }
    first.target = false;
    if !targets.next().is_some_and(|glyph| glyph.page == page && glyph.bounds.x > label.x) {
        return Err("The list label and editable text could not be separated".into());
    }
    Ok(label)
}


// A split or join preserves the ordered body glyphs on the same page. The
// only label that can change is a second bullet aligned with the first.
fn bullet_body_evidence(
    glyphs: &[verification::Glyph], label: Rect, page: usize, expected_labels: usize,
) -> Result<String> {
    let mut matching_labels = glyphs.iter().filter(|glyph| {
        let bounds = glyph.bounds;
        !glyph.target && glyph.page == page
            && is_rendered_bullet_label(&glyph.text)
            && [bounds.x, bounds.y, bounds.width, bounds.height].map(f64::to_bits)
                == [label.x, label.y, label.width, label.height].map(f64::to_bits)
    });
    let original = matching_labels.next().filter(|_| matching_labels.next().is_none())
        .ok_or("The original bullet label is missing or ambiguous")?;
    let target = glyphs.iter().filter(|glyph| glyph.target);
    let mut labels = 1;
    let mut body = String::new();
    for glyph in target {
        if glyph.page != original.page {
            return Err("Changing bullets across pages needs a separate verification policy.".into());
        }
        if (glyph.bounds.x - label.x).abs() <= 1.0 && glyph.text == original.text {
            if glyph.bounds.y <= label.y || body.is_empty() {
                return Err("The second bullet is not below the first.".into());
            }
            labels += 1;
        } else {
            body.push_str(&glyph.text);
        }
    }
    if labels != expected_labels || body.is_empty() {
        return Err("The edit did not produce the expected ordinary bullets.".into());
    }
    Ok(body)
}

fn protect_heading_number(glyphs: &mut [verification::Glyph]) -> Result<Rect> {
    let mut prefix = glyphs.iter_mut().filter(|glyph| glyph.target);
    let first = prefix.next().ok_or("The heading has no visible number")?;
    let digit = |glyph: &verification::Glyph| {
        glyph.text.len() == 1 && glyph.text.as_bytes()[0].is_ascii_digit()
    };
    if !digit(first) {
        return Err("This heading number needs a separate PDF formatting adapter".into());
    }
    let label = first.bounds;
    let mut right = label.x + label.width;
    first.target = false;
    for glyph in prefix {
        if glyph.bounds.x - right >= 4.0 {
            return Ok(label);
        }
        if !digit(glyph) && glyph.text != "." {
            break;
        }
        right = glyph.bounds.x + glyph.bounds.width;
        glyph.target = false;
    }
    Err("The heading number could not be separated from its title".into())
}

fn protect_underline_list_label<P>(
    checked: &mut CheckedInspection<P>, list_item: bool,
) -> Result<Option<Rect>> {
    if list_item && checked.target_instances > 0 {
        return exclude_list_label(&mut checked.view.glyphs).map(Some);
    }
    Ok(None)
}


fn reflow(old: &Inspection, new: &Inspection) -> Result<()> {
    verify_text_reflow(old, new, true)
}

fn verify_text_reflow(old: &Inspection, new: &Inspection, expect_target: bool) -> Result<()> {
    // Reflow may change page/line positions, but must not silently change the
    // content of unrelated text. Membership comes from inspected mark handles.
    let outside = |v: &Inspection| {
        let mut counts = BTreeMap::new();
        for g in v.glyphs.iter().filter(|g| !g.target) {
            *counts.entry(g.text.clone()).or_insert(0usize) += 1;
        }
        counts
    };
    if outside(old) != outside(new) {
        return Err("Text outside the edited object changed".into());
    }
    if old.graphics.len() != new.graphics.len() {
        return Err("A text edit changed non-text object count".into());
    }
    if expect_target && !new.glyphs.iter().any(|g| g.target) {
        return Err("The edited text has no visible target".into());
    }
    Ok(())
}

fn verify_single_page_reflow_order(before: &Inspection, after: &Inspection) -> Result<()> {
    if before.pages.len() == 1
        && after.pages.len() == 1
        && !inspected_glyph_text(&before.glyphs, false).eq(inspected_glyph_text(&after.glyphs, false))
    {
        return Err("Surrounding text changed order during the text edit.".into());
    }
    Ok(())
}

type GraphicIdentity = (usize, i32, [u64; 4]);

fn graphic_identity(graphic: &verification::Graphic, start: usize) -> GraphicIdentity {
    let bounds = graphic.bounds;
    (
        start + graphic.page,
        graphic.kind,
        [bounds.x, bounds.y, bounds.width, bounds.height].map(f64::to_bits),
    )
}

fn record_retained_underlines(witnesses: &[Option<verification::Graphic>], seen: &mut [bool]) -> Result<()> {
    if witnesses.len() != seen.len() {
        return Err("The existing underline verification is incomplete".into());
    }
    for (witness, seen) in witnesses.iter().zip(seen) {
        if witness.is_some() && std::mem::replace(seen, true) {
            return Err("An existing underline has more than one rendered occurrence".into());
        }
    }
    Ok(())
}

fn require_retained_underlines(seen: &[bool]) -> Result<()> {
    if seen.iter().any(|seen| !seen) {
        return Err("An existing underline has no attributable visible stroke".into());
    }
    Ok(())
}

#[derive(Default)]
struct InlineEvidence {
    outside: BTreeMap<String,usize>,
    outside_order: Option<[u8; 32]>,
    link_target_order: Option<[u8; 32]>,
    first_target_order: Option<[u8; 32]>,
    target_pages: BTreeSet<usize>,
    graphics: usize,
    protected_graphics: Vec<GraphicIdentity>,
    targets: usize,
    origin: Option<InlineOriginEvidence>,
    target_page_raster: Option<(usize, verification::RasterDigest)>,
    earlier_pages: Vec<InlinePrefixPage>,
    heading_format: Option<bool>,
    heading_proof: Vec<Fingerprint>,
    bullet_body: Option<(usize, String)>,
}

struct InlinePrefixPage {
    raster: (usize, usize, verification::RasterDigest),
    links: [u8; 32],
}
fn record_outside_text(
    outside: &mut BTreeMap<String, usize>, order: &mut Option<Sha256>, text: String,
) {
    if let Some(order) = order {
        // TeX can move an otherwise unchanged word onto another line.
        for word in text.split_whitespace() {
            order.update(word.as_bytes());
        }
    }
    *outside.entry(text).or_default() += 1;
}

fn record_link_targets(
    order: &mut Sha256,
    inspection: &CheckedInspection<verification::RasterDigest>,
) -> Result<()> {
    let targets = inspection.link_targets.as_ref().ok_or("Missing PDF link target evidence.")?;
    for target in targets {
        order.update(target.as_bytes());
    }
    Ok(())
}

fn heading_window_fingerprint(
    ordinary: &CheckedInspection<verification::RasterDigest>,
    view: &Inspection<verification::RasterDigest>, start: usize,
) -> Result<Fingerprint> {
    let geometry = |bounds: Rect| [bounds.x, bounds.y, bounds.width, bounds.height];
    let title: Vec<_> = view.glyphs.iter().filter(|glyph| glyph.target)
        .map(|glyph| &glyph.text).collect();
    let glyphs: Vec<_> = view.glyphs.iter().filter(|glyph| !glyph.target)
        .map(|glyph| (glyph.page, &glyph.text, geometry(glyph.bounds))).collect();
    let graphics: Vec<_> = view.graphics.iter()
        .map(|graphic| (graphic.page, graphic.kind, geometry(graphic.bounds))).collect();
    let pages: Vec<_> = view.pages.iter()
        .map(|page| (page.width, page.height, page.crop, page.rotation, page.annotations)).collect();
    if start == 0 && ordinary.outline_sha256.is_none() {
        return Err("This PDF bookmark outline could not be checked for heading formatting".into());
    }
    let json = serde_json::to_vec(&(
        ordinary.page_total, &ordinary.links, &ordinary.outline_sha256, pages, title, glyphs, graphics,
    )).map_err(fail)?;
    Ok(Fingerprint::bytes(&json))
}

impl InlineEvidence {
    fn verify_outside_order(&self, after: &Self, required: bool) -> Result<()> {
        match (self.outside_order, after.outside_order) {
            (Some(before), Some(after)) if before == after => Ok(()),
            (Some(_), Some(_)) => Err("Surrounding text changed order during the text edit.".into()),
            _ if required => Err("Missing surrounding text order evidence.".into()),
            _ => Ok(()),
        }
    }

    fn record_prefix_pages(
        &mut self,
        start: usize,
        rasters: &[verification::Raster<verification::RasterDigest>],
        links: &[Vec<String>],
    ) -> Result<()> {
        if rasters.len() != links.len() {
            return Err("Missing earlier-page link evidence.".into());
        }
        let count = self.target_pages.first()
            .map_or(rasters.len(), |page| page.saturating_sub(start + 1));
        if count > 0 && self.earlier_pages.len() != start {
            return Err("Earlier PDF page evidence is not contiguous.".into());
        }
        self.earlier_pages.extend(rasters.iter().zip(links).take(count).map(|(page, links)| {
            let mut signature = Sha256::new();
            for link in links {
                signature.update((link.len() as u64).to_le_bytes());
                signature.update(link.as_bytes());
            }
            InlinePrefixPage {
                raster: (page.width, page.height, page.pixels.clone()),
                links: signature.finalize().into(),
            }
        }));
        Ok(())
    }

    fn verify_prefix(&self, after: &Self) -> Result<()> {
        let before_page = *self.target_pages.first().ok_or("Missing original text edit page")?;
        // A complete deletion has no new mark. The independently verified
        // original target still bounds which preceding pages must survive.
        let after_page = after.target_pages.first().copied().unwrap_or(before_page);
        let prefix = before_page.min(after_page).checked_sub(1).ok_or("Invalid text edit page")?;
        let old = self.earlier_pages.get(..prefix).ok_or("Missing original earlier-page proof")?;
        let new = after.earlier_pages.get(..prefix).ok_or("Missing candidate earlier-page proof")?;
        for (old, new) in old.iter().zip(new) {
            if old.raster != new.raster {
                return Err("The text edit changed the appearance of an earlier PDF page.".into());
            }
            if old.links != new.links {
                return Err("The text edit changed links on an earlier PDF page.".into());
            }
        }
        Ok(())
    }

    fn verify_origin(&self, origin: &visual::InlineOrigin) -> Result<()> {
        self.origin.as_ref().ok_or("The edit did not match the clicked text in the compiled PDF")?.verify(origin)
    }

    fn can_retain(&self) -> bool {
        // Preserve the reusable TeX artifact for large documents even when
        // their inspection summary is too large to keep between edits.
        self.origin.as_ref().is_some_and(|origin| origin.overlapping.len() <= 128)
            && self.earlier_pages.len() <= 128
            && self.protected_graphics.len() <= 128
            && self.outside.len() <= 2048
            && self.outside.keys().map(String::len).sum::<usize>() <= 16 * 1024
    }
}

#[derive(Clone)]
pub(super) struct RetainedInlineProbe {
    build: Arc<Build>,
    marker: String,
    evidence: Option<Arc<InlineEvidence>>,
    underline_reference: Option<Arc<Build>>,
}

// Compare the two independently marked occurrences. Counts retain repeated
// glyphs and the ordering check uses nonoverlapping physical line bounds.
fn reorder_bounds(view: &Inspection) -> Result<(usize, f64, f64)> {
    let mut glyphs = view.glyphs.iter().filter(|glyph| glyph.target);
    let first = glyphs.next().ok_or("The paragraph has no visible target")?;
    let mut top = first.bounds.y;
    let mut bottom = top + first.bounds.height;
    for glyph in glyphs {
        if glyph.page != first.page {
            return Err("Reordering across pages needs a separate verification policy".into());
        }
        top = top.min(glyph.bounds.y);
        bottom = bottom.max(glyph.bounds.y + glyph.bounds.height);
    }
    Ok((first.page, top, bottom))
}
fn verify_reorder_identity(
    before: &Inspection,
    after: &Inspection,
    changes_heading_slot: bool,
) -> Result<f64> {
    reflow(before, after)?;
    if !inspected_glyph_text(&before.glyphs, true).eq(inspected_glyph_text(&after.glyphs, true))
        || before.pages.len() != after.pages.len()
        || before.pages.iter().zip(&after.pages).any(|(old, new)| {
            old.width != new.width
                || old.height != new.height
                || old.crop != new.crop
                || old.rotation != new.rotation
                || old.annotations != 0
                || new.annotations != 0
        })
    {
        return Err("Reordering changed visible text or page structure".into());
    }
    verification::verify_reordered_glyph_geometry(before, after, changes_heading_slot).map_err(fail)
}

fn verify_reorder_graphics(before: &Inspection, after: &Inspection) -> Result<()> {
    let identities = |view: &Inspection| {
        let mut graphics: Vec<_> = view.graphics.iter().map(|graphic| graphic_identity(graphic, 0)).collect();
        graphics.sort_unstable();
        graphics
    };
    if identities(before) != identities(after) {
        return Err("Reordering changed the location or size of unrelated PDF paint".into());
    }
    Ok(())
}

fn inspected_glyph_text(glyphs: &[verification::Glyph], target: bool) -> impl Iterator<Item = &str> {
    glyphs
        .iter()
        .filter(move |glyph| glyph.target == target)
        .map(|glyph| glyph.text.as_str())
}

fn merge_reorder_targets(
    combined: &mut Option<Vec<verification::Glyph>>,
    inspected: Vec<verification::Glyph>,
) -> Result<()> {
    let Some(combined) = combined.as_mut() else {
        *combined = Some(inspected);
        return Ok(());
    };
    if combined.len() != inspected.len() {
        return Err("The paragraph inspections disagree on the PDF glyph sequence".into());
    }

    let geometry = |bounds: Rect| [bounds.x, bounds.y, bounds.width, bounds.height];
    for (known, glyph) in combined.iter_mut().zip(inspected) {
        if known.page != glyph.page
            || known.text != glyph.text
            || geometry(known.bounds) != geometry(glyph.bounds)
        {
            return Err("The paragraph inspections disagree on the PDF glyph sequence".into());
        }
        if known.target && glyph.target {
            return Err("The marked paragraphs overlap in the PDF".into());
        }
        known.target |= glyph.target;
    }
    Ok(())
}

fn verify_reorder_order(order: impl IntoIterator<Item = (usize, f64, f64)>) -> Result<()> {
    let mut order = order.into_iter();
    let Some((page, _, mut bottom)) = order.next() else {
        return Err("The PDF has no reordering evidence".into());
    };
    for (next_page, next_top, next_bottom) in order {
        if next_page != page || bottom > next_top {
            return Err("The PDF does not show the paragraphs in the expected order on one page".into());
        }
        bottom = next_bottom;
    }
    Ok(())
}

struct LayoutContentEvidence {
    picture_locations: Vec<(usize, Rect, bool)>,
    raster: Vec<verification::RasterDigest>,
    images: BTreeMap<(i64, i64), usize>,
    other_graphics: BTreeMap<i32, usize>,
    text: [u8; 32],
    reading_text: String,
    links: [u8; 32],
    outline: Option<String>,
}

fn append_reading_text(output: &mut String, text: &str) {
    for ch in text.chars().filter(|ch| !ch.is_whitespace()) {
        match ch {
            'ﬀ' => output.push_str("ff"),
            'ﬁ' => output.push_str("fi"),
            'ﬂ' => output.push_str("fl"),
            'ﬃ' => output.push_str("ffi"),
            'ﬄ' => output.push_str("ffl"),
            _ => output.push(ch),
        }
    }
}

fn verify_figure_change(before: &LayoutContentEvidence, after: &LayoutContentEvidence, caption: Option<&str>) -> Result<()> {
    if before.images.is_empty() || before.images != after.images || before.other_graphics != after.other_graphics ||
        before.links != after.links || before.outline.is_none() || before.outline != after.outline ||
        before.raster == after.raster
    {
        return Err("The figure change could not be isolated from other content or had no visible effect.".into());
    }
    if let Some(value) = caption {
        let mut expected = String::new();
        append_reading_text(&mut expected, value);
        if expected.is_empty() || before.reading_text == after.reading_text ||
            !after.reading_text.contains(expected.as_str())
        {
            return Err("The requested caption could not be confirmed in the typeset text.".into());
        }
    } else {
        // Source planning swaps two intact blocks. Numbering and caption
        // order may change but the visible character inventory must survive.
        let inventory = |text: &str| {
            let mut counts = BTreeMap::new();
            for ch in text.chars() {
                *counts.entry(ch).or_insert(0usize) += 1;
            }
            counts
        };
        if inventory(&before.reading_text) != inventory(&after.reading_text) {
            return Err("The move would change text outside the supported figure order.".into());
        }
    }
    Ok(())
}

fn verify_table_change(
    before: &LayoutContentEvidence,
    after: &LayoutContentEvidence,
    original: &[String],
    candidate: &[String],
    caption: Option<&str>,
) -> Result<()> {
    if before.images != after.images || before.links != after.links ||
        before.outline.is_none() || before.outline != after.outline {
        return Err("The table change would affect images, navigation or links.".into());
    }
    let normalize = |text: &str| {
        let mut result = String::new();
        append_reading_text(&mut result, text);
        result
    };
    if let Some(caption) = caption {
        if before.raster == after.raster || !after.reading_text.contains(&normalize(caption)) {
            return Err("The typeset table caption could not be confirmed.".into());
        }
        return Ok(());
    }
    // Inserting a blank final row need not move any ink. Other changes
    // must have the exact character delta derived from the parsed cells.
    if original.len() == candidate.len() && original != candidate && before.raster == after.raster {
        return Err("The requested table edit did not affect the rendered page.".into());
    }
    let mut delta = BTreeMap::new();
    let mut count = |text: &str, sign: i64| {
        for ch in text.chars() { *delta.entry(ch).or_insert(0i64) += sign; }
    };
    count(&before.reading_text, 1);
    count(&after.reading_text, -1);
    for value in original { count(&normalize(value), -1); }
    for value in candidate { count(&normalize(value), 1); }
    if delta.values().any(|n| *n != 0) {
        return Err("The visible text change does not match the table cells.".into());
    }
    Ok(())
}

fn removes_one_image(before: &BTreeMap<(i64, i64), usize>, after: &BTreeMap<(i64, i64), usize>) -> bool {
    before.values().sum::<usize>().checked_sub(1) == Some(after.values().sum())
        && after.iter().all(|(size, remaining)| before.get(size).is_some_and(|count| count >= remaining))
}

fn resizes_one_image(before: &BTreeMap<(i64, i64), usize>, after: &BTreeMap<(i64, i64), usize>) -> bool {
    before.values().sum::<usize>() == after.values().sum::<usize>()
        && before.iter().map(|(size, count)| {
            count.saturating_sub(after.get(size).copied().unwrap_or_default())
        }).sum::<usize>() == 1
}

impl Backend {
    /// Resource directory is obtained from the native Tauri host, never IPC.
    pub fn with_verification_resources(mut self, resources: PathBuf) -> Self {
        self.verifier = Some((|| {
            let hash = option_env!("TEXLOOM_WORKER_SHA256").filter(|s| !s.is_empty())
                .ok_or("This build has no packaged layout verifier. Rebuild the complete desktop package.")?;
            let root = resources.join("verification");
            Worker::new(
                root.join("pdfium_worker.exe"),
                hash.into(),
                root.join("pdfium.dll"),
                self.root
                    .join("inspections")
                    .join(Uuid::new_v4().simple().to_string()),
            )
        })());
        self.runtime_record = super::runtime_record::Recorder::opt_in(
            &self.root,
            &resources,
            matches!(&self.verifier, Some(Ok(_))),
        );
        self
    }
    pub(super) fn layout_build(&self, id: &str) -> Result<Arc<Build>> {
        self.builds
            .lock()
            .map_err(fail)?
            .get(id)
            .cloned()
            .ok_or("The compiled artifact expired".into())
    }
    /// Read one page of the immutable compiled build. This evidence only
    /// supplies caret geometry. It grants no permission to alter source.
    pub fn inline_glyphs(&self, request: InlineGlyphRequest) -> Result<InlineGlyphPage> {
        let page = request.page;
        if !(1..=5_000).contains(&page) {
            return Err("The glyph page is outside the reading limit".into());
        }
        let build = self.layout_build(&request.build_id)?;
        if !build.eligible {
            return Err("Compile the current document before mapping its glyphs".into());
        }
        build.receipt.verify()?;
        let sha = &build.receipt.outputs.get(".out/preview.pdf").ok_or("PDF receipt is missing")?.sha256;
        let verifier = self.verifier.as_ref().ok_or("Independent PDF geometry is unavailable")?
            .as_ref().map_err(Clone::clone)?;
        let inspection = verifier.inspect_digest_window(
            &build.directory.join(".out/preview.pdf"), sha, None, page - 1, 1, &build.cancel,
        )?;
        if inspection.view.glyphs.len() > MAX_INLINE_GLYPHS {
            return Err("The page exceeds the glyph mapping limit".into());
        }
        let glyphs = inspection.view.glyphs.into_iter().map(|glyph| {
            let Rect { x, y, width, height } = glyph.bounds;
            InlineGlyph { text: glyph.text, x, y, width, height }
        }).collect();
        build.receipt.verify()?;
        build.cancel.check()?;
        Ok(InlineGlyphPage { build_id: request.build_id, page, glyphs })
    }

    pub(super) fn plan_visual(
        &self,
        project: &str,
        revision: u64,
        baseline: &str,
        session: &Session,
        proposed: &Sources,
        operation: VisualOperation,
    ) -> Result<(Plan, Option<Patch>)> {
        let build = self.layout_build(baseline)?;
        if build.project_id != project || build.revision != revision || !build.eligible {
            return Err("Compile the current document before visual editing".into());
        }
        build.receipt.verify()?;
        Plan::prepare(build, session, proposed, operation)
    }
    fn layout_content_evidence(&self, build: &Build, cancel: &Cancellation) -> Result<LayoutContentEvidence> {
        self.collect_layout_content(build, cancel, false)
    }

    fn collect_layout_content(&self, build: &Build, cancel: &Cancellation, retain_text: bool) -> Result<LayoutContentEvidence> {
        use sha2::{Digest, Sha256};
        build.receipt.verify()?;
        let sha = &build.receipt.outputs.get(".out/preview.pdf").ok_or("PDF receipt is missing")?.sha256;
        let pdf = build.directory.join(".out/preview.pdf");
        let verifier = self.verifier.as_ref().ok_or("Layout verification is unavailable in this build")?
            .as_ref().map_err(Clone::clone)?;
        let (mut images, mut other_graphics) = (BTreeMap::new(), BTreeMap::new());
        let mut picture_locations = Vec::new();
        let (mut text, mut links) = (Sha256::new(), Sha256::new());
        let mut reading_text = String::new();
        let mut raster = Vec::new();
        let (mut start, mut total, mut outline) = (0, None, None);
        loop {
            let window = verifier.inspect_digest_window(&pdf, sha, None, start, 4, cancel)?;
            if total.is_some_and(|previous| previous != window.page_total) || window.view.pages.is_empty() {
                return Err("The document changed during layout verification.".into());
            }
            if start == 0 {
                outline = window.outline_sha256;
            }
            total = Some(window.page_total);
            raster.extend(window.view.rasters.into_iter().map(|page| page.pixels));
            for glyph in window.view.glyphs {
                if retain_text {
                    append_reading_text(&mut reading_text, &glyph.text);
                    if reading_text.len() > 16 * 1024 * 1024 {
                        return Err("Typeset text exceeds the layout inspection budget.".into());
                    }
                }
                text.update((glyph.text.len() as u64).to_le_bytes());
                text.update(glyph.text);
            }
            for link in window.links.into_iter().flatten() {
                links.update((link.len() as u64).to_le_bytes());
                links.update(link);
            }
            for graphic in window.view.graphics {
                // PDFium's image object kind is 3. Other paint must stay
                // represented, even when the caption or surrounding text reflows.
                if graphic.kind == 3 {
                    let Rect {width, height, ..} = graphic.bounds;
                    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
                        return Err("A rendered image has unverifiable dimensions.".into());
                    }
                    let size = ((width * 10.0).round() as i64, (height * 10.0).round() as i64);
                    picture_locations.push((start + graphic.page, graphic.bounds, false));
                    *images.entry(size).or_default() += 1;
                } else {
                    // pdfTeX may wrap a clipped raster in a Form XObject. It
                    // stays ordinary non-image paint for every other policy.
                    if graphic.kind == 5 {
                        picture_locations.push((start + graphic.page, graphic.bounds, true));
                    }
                    *other_graphics.entry(graphic.kind).or_default() += 1;
                }
            }
            start += window.view.pages.len();
            if start == window.page_total {
                return Ok(LayoutContentEvidence {
                    images, picture_locations, other_graphics, text: text.finalize().into(), links: links.finalize().into(),
                    raster, outline, reading_text,
                });
            }
        }
    }

    fn verify_reflow_prefix_links(
        &self,
        original: &Build,
        candidate: &Build,
        prefix: usize,
        cancel: &Cancellation,
    ) -> Result<()> {
        if prefix == 0 {
            return Ok(());
        }

        let verifier = self
            .verifier
            .as_ref()
            .ok_or("Layout verification is unavailable in this build")?
            .as_ref()
            .map_err(Clone::clone)?;
        let pdf_output = ".out/preview.pdf";
        original.receipt.verify()?;
        candidate.receipt.verify()?;
        let original_sha = &original
            .receipt
            .outputs
            .get(pdf_output)
            .ok_or("Original PDF receipt is missing")?
            .sha256;
        let candidate_sha = &candidate
            .receipt
            .outputs
            .get(pdf_output)
            .ok_or("Candidate PDF receipt is missing")?
            .sha256;
        let original_pdf = original.directory.join(pdf_output);
        let candidate_pdf = candidate.directory.join(pdf_output);

        // Full raster inspections omit link signatures. Read sealed, per-page
        // evidence from the actual PDFs in bounded windows over the same prefix.
        const WINDOW_PAGES: usize = 4;
        for start in (0..prefix).step_by(WINDOW_PAGES) {
            let count = (prefix - start).min(WINDOW_PAGES);
            let before = verifier.inspect_digest_window(
                &original_pdf,
                original_sha,
                None,
                start,
                count,
                cancel,
            )?;
            let after = verifier.inspect_digest_window(
                &candidate_pdf,
                candidate_sha,
                None,
                start,
                count,
                cancel,
            )?;
            verify_earlier_page_links(&before.links, &after.links, count)?;
        }
        Ok(())
    }

    fn verify_reflow_link_targets(
        &self,
        original: (&Build, &Inspection),
        candidate: (&Build, &Inspection),
        prefix: usize,
        cancel: &Cancellation,
    ) -> Result<()> {
        const WINDOW_PAGES: usize = 4;
        let order = |(build, view): (&Build, &Inspection)| -> Result<[u8; 32]> {
            let trailing_pages = view.pages.get(prefix..).ok_or("Invalid reflow link page range")?;
            let mut order = Sha256::new();
            if trailing_pages.iter().all(|page| page.annotations == 0) {
                return Ok(order.finalize().into());
            }

            build.receipt.verify()?;
            let output = ".out/preview.pdf";
            let pdf = build.directory.join(output);
            let sha = &build.receipt.outputs.get(output).ok_or("PDF receipt is missing")?.sha256;
            let verifier = self.verifier.as_ref().ok_or("Layout verification is unavailable in this build")?
                .as_ref().map_err(Clone::clone)?;

            for (index, pages) in trailing_pages.chunks(WINDOW_PAGES).enumerate() {
                if pages.iter().all(|page| page.annotations == 0) {
                    continue;
                }
                let start = prefix + index * WINDOW_PAGES;
                let window = verifier.inspect_digest_window(&pdf, sha, None, start, pages.len(), cancel)?;
                if window.page_total != view.pages.len()
                    || window.view.pages.len() != pages.len()
                    || window.view.pages.iter().zip(pages).any(|(found, expected)| {
                        found.annotations != expected.annotations
                    })
                {
                    return Err("PDF annotation counts changed between inspections.".into());
                }
                record_link_targets(&mut order, &window)?;
            }
            Ok(order.finalize().into())
        };

        if order(original)? != order(candidate)? {
            return Err("The text edit changed PDF link destinations or annotation order.".into());
        }
        Ok(())
    }

    fn inspect_layout(
        &self,
        build: &Build,
        marker: Option<&str>,
        cancel: &Cancellation,
    ) -> Result<CheckedInspection> {
        build.receipt.verify()?;
        let sha = &build
            .receipt
            .outputs
            .get(".out/preview.pdf")
            .ok_or("PDF receipt is missing")?
            .sha256;
        self.verifier
            .as_ref()
            .ok_or("Layout verification is unavailable in this build")?
            .as_ref()
            .map_err(Clone::clone)?
            .inspect(
                &build.directory.join(".out/preview.pdf"),
                sha,
                marker,
                cancel,
            )
    }
    /// Compile an edit side by side with the private proof builds its approval
    /// needs. `private_layout_build` takes them, or builds any that is missing.
    pub(super) fn compile_candidate(
        &self,
        plan: &Plan,
        request: &CompileRequest,
        lease: &Lease,
    ) -> Result<CompileResult> {
        let proofs = lease.cancel.child();
        std::thread::scope(|scope| {
            let jobs: Vec<_> = plan.concurrent_proofs(&request.main).into_iter().filter_map(|sources| {
                let request = proof_request(request, sources.clone());
                let (settled, proofs) = (plan.settled(), &proofs);
                std::thread::Builder::new().spawn_scoped(scope, move || {
                    self.compile_inner(&request, lease.id, proofs, settled, None)
                }).ok()
            }).collect();
            let result = self.compile_inner(request, lease.id, &lease.cancel, plan.settled(), None);
            if !result.as_ref().is_ok_and(|result| result.ok && result.verification_eligible) {
                proofs.cancel();
            }
            for job in jobs {
                // Approval repeats a missing proof and reports its error.
                let _ = job.join();
            }
            result
        })
    }
    fn private_layout_build(
        &self,
        request: &CompileRequest,
        sources: Sources,
        settled: Option<&Settled>,
        lease: &Lease,
    ) -> Result<Arc<Build>> {
        let finished: Vec<_> = self.builds.lock().map_err(fail)?.values()
            .filter(|build| build.sequence == lease.id && build.purpose == "verification"
                && build.project_id == request.project_id && build.eligible)
            .cloned().collect();
        if let Some(build) = finished.into_iter().find(|build| {
            source_receipt(build, &sources, &request.main).is_ok() && build.receipt.verify().is_ok()
        }) {
            return Ok(build);
        }
        let request = proof_request(request, sources);
        let result = self.compile_inner(&request, lease.id, &lease.cancel, settled, None)?;
        if let Some(stall) = result.diagnostics.iter().find(|d| d.code == "compiler_stalled") {
            return Err(stall.message.clone());
        }
        if !result.ok || !result.verification_eligible {
            return Err("The private layout probe did not compile cleanly".into());
        }
        self.layout_build(&result.build_id)
    }
    fn equivalent_text_probe(
        &self,
        request: &CompileRequest,
        sources: &Sources,
        unmarked: &Build,
        lease: &Lease,
    ) -> Result<Arc<Build>> {
        let probe = self.private_layout_build(request, sources.clone(), None, lease)?;
        same_recipe(unmarked, &probe)?;
        let original = self.inspect_layout(unmarked, None, &lease.cancel)?;
        let marked = self.inspect_layout(&probe, None, &lease.cancel)?;
        verification::compare(&original.view, &marked.view, Operation::Identity).map_err(fail)?;
        Ok(probe)
    }
    /// A PDF mark cannot span page content streams. Inspect each complete
    /// paragraph independently and compare the text outside their union.
    fn paired_inline_evidence(
        &self, baseline: &Build, probe: &Build, markers: &[String; 2],
        origin: Option<&visual::InlineOrigin>, expected_pages: Option<[usize; 2]>,
        numbered_item: Option<bool>, cancel: &Cancellation,
    ) -> Result<InlineEvidence> {
        let verifier = self.verifier.as_ref().ok_or("Layout verification is unavailable in this build")?
            .as_ref().map_err(Clone::clone)?;
        baseline.receipt.verify()?;
        probe.receipt.verify()?;
        let pdf = baseline.directory.join(".out/preview.pdf");
        let marked_pdf = probe.directory.join(".out/preview.pdf");
        let sha = &baseline.receipt.outputs.get(".out/preview.pdf").ok_or("PDF receipt is missing")?.sha256;
        let marked_sha = &probe.receipt.outputs.get(".out/preview.pdf").ok_or("Probe receipt is missing")?.sha256;
        let mut evidence = InlineEvidence::default();
        let mut counts = [0, 0];
        let mut pages = [None, None];
        let mut first_glyph = [None, None];
        let mut outside_order = Some(Sha256::new());
        let mut link_target_order = Sha256::new();
        let mut first_target_order = Sha256::new();
        let mut original_label = None;
        let rect = |bounds: Rect| [bounds.x, bounds.y, bounds.width, bounds.height];
        let (mut start, mut total) = (0, None);
        loop {
            cancel.check()?;
            let plain = verifier.inspect_digest_window(&pdf, sha, None, start, 4, cancel)?;
            record_link_targets(&mut link_target_order, &plain)?;
            if total.replace(plain.page_total).is_some_and(|value| value != plain.page_total) {
                return Err("The PDF changed during paragraph verification.".into());
            }
            let mut targets = vec![false; plain.view.glyphs.len()];
            let mut reference: Option<Vec<verification::Glyph>> = None;
            for (index, marker) in markers.iter().enumerate() {
                let mut tagged = verifier.inspect_digest_window(&marked_pdf, marked_sha, Some(marker), start, 4, cancel)?;
                if tagged.page_total != plain.page_total || tagged.links != plain.links {
                    return Err("The paragraph probe changed the PDF pages or links.".into());
                }
                counts[index] += tagged.target_instances;
                if counts[index] > 1 {
                    return Err("The selected paragraph has several rendered copies.".into());
                }
                if let Some(numbered) = numbered_item.filter(|_| tagged.target_instances == 1) {
                    let (label, right) = continuation_label(&tagged.view.glyphs, numbered)
                        .ok_or("The new item needs a standard list label.")?;
                    if index == 0 {
                        original_label = Some((label, right));
                        exclude_list_label(&mut tagged.view.glyphs)?;
                    } else if original_label.as_ref().is_none_or(|(previous, before_right)| {
                        !previous.precedes(&label) || (right - before_right).abs() > 1.0
                    }) {
                        return Err("The new item must preserve the list's numbering or bullet and indentation.".into());
                    }
                }
                if index == 0 && tagged.target_instances == 1 {
                    let first = InlineOriginEvidence::from_window(&tagged.view.glyphs, start)
                        .ok_or("The first selected paragraph has no visible origin.")?;
                    if let Some(origin) = origin { first.verify(origin)?; }
                    evidence.origin = Some(first);
                }
                if tagged.view.glyphs.len() != plain.view.glyphs.len() {
                    return Err("The paragraph probe changed the glyph sequence.".into());
                }
                if reference.as_ref().is_some_and(|reference| {
                    tagged.view.glyphs.iter().zip(reference).any(|(glyph, original)| {
                        glyph.page != original.page || glyph.text != original.text || rect(glyph.bounds) != rect(original.bounds)
                    })
                }) {
                    return Err("The two inspections disagree on glyph identity.".into());
                }
                for (at, (is_selected, glyph)) in targets.iter_mut().zip(&mut tagged.view.glyphs).enumerate() {
                    if glyph.target {
                        first_glyph[index].get_or_insert((start, at));
                        let page = start + glyph.page + 1;
                        if *is_selected || *pages[index].get_or_insert(page) != page
                            || expected_pages.is_some_and(|expected| expected[index] != page)
                        {
                            return Err("The selected paragraph does not match its original PDF page.".into());
                        }
                        *is_selected = true;
                        if index == 0 { first_target_order.update(glyph.text.as_bytes()); }
                        evidence.target_pages.insert(page);
                        glyph.target = false;
                    }
                }
                verification::compare_inline_probe(&plain.view, &tagged.view).map_err(fail)?;
                if reference.is_none() { reference = Some(tagged.view.glyphs); }
            }
            let glyphs = reference.ok_or("The deletion probe did not return glyphs.")?;
            for (is_selected, glyph) in targets.into_iter().zip(glyphs) {
                if !is_selected {
                    record_outside_text(&mut evidence.outside, &mut outside_order, glyph.text);
                }
            }
            evidence.graphics += plain.view.graphics.len();
            evidence.record_prefix_pages(start, &plain.view.rasters, &plain.links)?;
            start += plain.view.pages.len();
            if Some(start) == total {break}
        }
        if counts != [1, 1] || pages.iter().any(Option::is_none) || pages[0] > pages[1]
            || first_glyph.iter().any(Option::is_none) || first_glyph[0] >= first_glyph[1]
        {
            return Err("Both paragraphs need unique PDF occurrences in document order.".into());
        }
        evidence.outside_order = outside_order.map(|value| value.finalize().into());
        evidence.link_target_order = Some(link_target_order.finalize().into());
        evidence.first_target_order = Some(first_target_order.finalize().into());
        Ok(evidence)
    }

    /// Fold contiguous windows into document-wide reflow evidence. Compare the
    /// visible raster digest and geometry of every tagged page with its own
    /// unmarked build before granting source authority.
    fn inline_evidence(&self,base:&Build,probe:Option<(&Build,&str)>,
                       origin:Option<&visual::InlineOrigin>,list_item:bool,
                       heading_format: Option<bool>, bullet_labels: Option<usize>,
                       retained_markers: &[&str], preserve_outside_order: bool,
                       cancel:&Cancellation) -> Result<InlineEvidence> {
        const BATCH:usize=4;
        let verifier=self.verifier.as_ref().ok_or("Layout verification is unavailable in this build")?
            .as_ref().map_err(Clone::clone)?;
        let bind=|build:&Build| -> Result<(PathBuf,String)> {
            build.receipt.verify()?;
            let output=build.receipt.outputs.get(".out/preview.pdf").ok_or("PDF receipt is missing")?;
            Ok((build.directory.join(".out/preview.pdf"),output.sha256.clone()))
        };
        let (baseline_pdf,baseline_sha)=bind(base)?;
        let tagged=probe.map(|(build,marker)|bind(build).map(|(pdf,sha)|(pdf,sha,marker))).transpose()?;
        let mut evidence = InlineEvidence { heading_format, ..InlineEvidence::default() };
        let mut outside_order = preserve_outside_order.then(Sha256::new);
        let mut link_target_order = Sha256::new();
        let mut first_target_order = preserve_outside_order.then(Sha256::new);
        let mut retained_seen = vec![false; retained_markers.len()];
        let (mut start,mut total)=(0,None);
        loop {
            cancel.check()?;
            let ordinary=verifier.inspect_digest_window(&baseline_pdf,&baseline_sha,None,start,BATCH,cancel)?;
            record_link_targets(&mut link_target_order, &ordinary)?;
            if total.is_some_and(|count|count!=ordinary.page_total) {
                return Err("PDF page count changed during inline verification".into());
            }
            if start == 0 && ordinary.page_total == 1 && outside_order.is_none() {
                // A single-page edit has no page-boundary changes or moved running labels.
                outside_order = Some(Sha256::new());
            }
            total=Some(ordinary.page_total);
            let count=ordinary.view.pages.len();
            if let Some((pdf,sha,marker))=&tagged {
                let mut marked = if retained_markers.is_empty() {
                    verifier.inspect_digest_window(pdf, sha, Some(marker), start, BATCH, cancel)?
                } else {
                    verifier.inspect_decorated_window(pdf, sha, marker, retained_markers, None, start, BATCH, list_item, cancel)?
                };
                record_retained_underlines(&marked.existing_underline_rules, &mut retained_seen)?;
                if marked.page_total!=ordinary.page_total || marked.links!=ordinary.links {
                    return Err("The inline probe changed the PDF page count or links".into());
                }
                evidence.targets+=marked.target_instances;
                if evidence.targets>1 {return Err("The selected source has more than one rendered occurrence".into())}
                if marked.target_instances == 1 {
                    let label = if heading_format == Some(true) {
                        Some(protect_heading_number(&mut marked.view.glyphs)?)
                    } else {
                        list_item.then(|| exclude_list_label(&mut marked.view.glyphs)).transpose()?
                    };
                    evidence.origin = InlineOriginEvidence::from_window(&marked.view.glyphs, start);
                    if let Some(origin_evidence) = &mut evidence.origin {
                        origin_evidence.list_label = label;
                        let page = origin_evidence.page;
                        let raster = ordinary.view.rasters.get(page - start - 1)
                            .ok_or("The target page raster is missing")?;
                        evidence.target_page_raster = Some((page, raster.pixels.clone()));
                    }
                    if let Some(origin) = origin { evidence.verify_origin(origin)?; }
                    if let Some(labels) = bullet_labels {
                        let label = label.ok_or("Missing ordinary bullet label")?;
                        let page = evidence.origin.as_ref().ok_or("Missing bullet position")?.page;
                        evidence.bullet_body = Some((page, bullet_body_evidence(&marked.view.glyphs, label, page - start - 1, labels)?));
                    }
                }
                evidence.graphics+=marked.view.graphics.len();
                if !retained_markers.is_empty() {
                    let rule_ids: Vec<_> = marked.existing_underline_rules.iter().flatten()
                        .map(|graphic| graphic_identity(graphic, start)).collect();
                    let non_rules = marked.view.graphics.iter().map(|graphic| graphic_identity(graphic, start))
                        .filter(|graphic| !rule_ids.contains(graphic));
                    evidence.protected_graphics.extend(non_rules);
                    if evidence.protected_graphics.len() + rule_ids.len() > 50_000
                        || rule_ids.iter().any(|id| marked.view.graphics.iter()
                            .filter(|graphic| graphic_identity(graphic, start) == *id).count() != 1)
                    {
                        return Err("An existing underline has ambiguous painted bounds".into());
                    }
                }
                if heading_format.is_some() {
                    if ordinary.outline_sha256 != marked.outline_sha256 {
                        return Err("The heading probe changed PDF bookmarks".into());
                    }
                    evidence.heading_proof.push(heading_window_fingerprint(&ordinary, &marked.view, start)?);
                }
                for glyph in &mut marked.view.glyphs {
                    if glyph.target {
                        if let Some(order) = &mut first_target_order { order.update(glyph.text.as_bytes()); }
                        evidence.target_pages.insert(start + glyph.page + 1);
                    } else {
                        record_outside_text(&mut evidence.outside, &mut outside_order, glyph.text.clone());
                    }
                    glyph.target=false;
                }
                if let Err(error) = verification::compare_inline_probe(&ordinary.view, &marked.view) {
                    // Pixels are needed only when the exact digests differ.
                    let xetex = base.compiler.file_stem().and_then(|name| name.to_str())
                        .is_some_and(|name| name.to_ascii_lowercase().contains("xelatex"));
                    if !xetex || marked.target_instances != 1 {
                        return Err(fail(error));
                    }
                    let plain = verifier.inspect_window(&baseline_pdf, &baseline_sha, None, start, BATCH, cancel)?;
                    let mut pixels = if retained_markers.is_empty() {
                        verifier.inspect_window(pdf, sha, Some(marker), start, BATCH, cancel)?
                    } else {
                        verifier.inspect_decorated_raster_window(pdf, sha, marker, retained_markers, start, BATCH, list_item, cancel)?
                    };
                    if list_item { exclude_list_label(&mut pixels.view.glyphs)?; }
                    verification::compare_rounded_inline_probe(&plain.view, &pixels.view).map_err(fail)?;
                }
            }else{
                if heading_format.is_some() {
                    return Err("Missing marked heading proof".into());
                }
                evidence.graphics+=ordinary.view.graphics.len();
                for glyph in ordinary.view.glyphs {
                    record_outside_text(&mut evidence.outside, &mut outside_order, glyph.text);
                }
            }
            evidence.record_prefix_pages(start, &ordinary.view.rasters, &ordinary.links)?;
            start+=count;
            if Some(start)==total {break}
        }
        if tagged.is_some()&&evidence.targets!=1{return Err("The edit has no unique visible target".into())}
        require_retained_underlines(&retained_seen)?;
        evidence.protected_graphics.sort_unstable();
        evidence.outside_order = outside_order.map(|order| order.finalize().into());
        evidence.link_target_order = Some(link_target_order.finalize().into());
        evidence.first_target_order = first_target_order.map(|order| order.finalize().into());
        Ok(evidence)
    }
    fn predict_layout(&self,build:&Build,marker:&str,dx:f64,dy:f64,cancel:&Cancellation)->Result<CheckedInspection>{
        let sha=&build.receipt.outputs.get(".out/preview.pdf").ok_or("PDF receipt is missing")?.sha256;
        self.verifier.as_ref().ok_or("Layout verification is unavailable in this build")?.as_ref().map_err(Clone::clone)?.predict_displacement(&build.directory.join(".out/preview.pdf"),sha,marker,dx,dy,cancel)
    }
    fn verify_underline(
        &self, original_build: &Build, candidate: &Build, before: &Build, after: &Build,
        marker: &str, rule_marker: &str, retained_markers: &[&str],
        origin: &visual::InlineOrigin, added: bool, list_item: bool,
        request: &CompileRequest, reference_probe: &Sources, lease: &Lease,
    ) -> Result<Option<Arc<Build>>> {
        let cancel = &lease.cancel;
        let page = origin.page.checked_sub(1).ok_or("The underline source page is invalid")?;
        let verifier = self.verifier.as_ref().ok_or("Layout verification is unavailable in this build")?
            .as_ref().map_err(Clone::clone)?;
        let bind = |build: &Build| -> Result<(PathBuf, String)> {
            build.receipt.verify()?;
            let output = build.receipt.outputs.get(".out/preview.pdf").ok_or("PDF receipt is missing")?;
            Ok((build.directory.join(".out/preview.pdf"), output.sha256.clone()))
        };
        let before = (bind(original_build)?, bind(before)?);
        let after = (bind(candidate)?, bind(after)?);
        // Determine whether a rule-free reference is needed before scanning the
        // rest of the document. This lets each window reuse its styled evidence.
        let (mut start, mut count) = (page, 1);
        let mut total = None;
        let (mut old_targets, mut new_targets, mut rules) = (0, 0, 0);
        let mut remaining_windows = None;
        let mut reference = None;
        let mut reference_targets = 0;
        let mut before_seen = vec![false; retained_markers.len()];
        let mut after_seen = before_seen.clone();
        let mut reference_seen = before_seen.clone();
        loop {
            cancel.check()?;
            let inspect = |((pdf, sha), (probe, probe_sha)): &( (PathBuf, String), (PathBuf, String) )| -> Result<_> {
                let ordinary = verifier.inspect_digest_window(pdf, sha, None, start, count, cancel)?;
                let mut tagged = verifier.inspect_decorated_window(
                    probe, probe_sha, marker, retained_markers, Some(rule_marker), start, count, list_item, cancel)?;
                if ordinary.page_total != tagged.page_total || ordinary.links != tagged.links {
                    return Err("The underline probe changed the PDF page count or links".into());
                }
                let targets: Vec<_> = tagged.view.glyphs.iter_mut().map(|glyph| std::mem::take(&mut glyph.target)).collect();
                verification::compare_inline_probe(&ordinary.view, &tagged.view)
                    .map_err(|error| format!("The underline verification probe changed the PDF. {error}"))?;
                for (glyph, target) in tagged.view.glyphs.iter_mut().zip(targets) {
                    glyph.target = target;
                }
                Ok(tagged)
            };
            let mut old = inspect(&before)?;
            record_retained_underlines(&old.existing_underline_rules, &mut before_seen)?;
            let list_label = protect_underline_list_label(&mut old, list_item)?;
            if old.target_instances > 0 {
                let mut evidence = InlineOriginEvidence::from_window(&old.view.glyphs, start)
                    .ok_or("The underline source has no visible text")?;
                evidence.list_label = list_label;
                evidence.verify(origin)?;
            }
            let mut new = inspect(&after)?;
            protect_underline_list_label(&mut new, list_item)?;
            record_retained_underlines(&new.existing_underline_rules, &mut after_seen)?;
            if old.page_total != new.page_total || old.links != new.links
                || total.is_some_and(|count| count != old.page_total) {
                return Err("The underline changed the PDF page count or links".into());
            }
            total = Some(old.page_total);
            old_targets += old.target_instances;
            new_targets += new.target_instances;
            if old_targets > 1 || new_targets > 1 {
                return Err("The selected source has more than one rendered occurrence".into());
            }
            let plain_page_total = old.page_total;
            let (plain, styled) = if added { (old, new) } else { (new, old) };
            if plain.underline_rule.is_some() {
                return Err("Unexpected rule on the plain side of the underline edit".into());
            }
            match (
                styled.underline_rule.as_ref(), styled.underline_without_rule_sha256.as_deref(),
            ) {
                (Some(rule), Some(digest)) => {
                    if styled.target_instances != 1 || rule.page + start + 1 != origin.page {
                        return Err("The underline is on a different page from the selected passage".into());
                    }
                    rules += 1;
                    if verification::compare_inline_rule(&plain.view, styled.view.clone(), rule, digest).is_err() {
                        if start != page || count != 1 || reference.is_some() {
                            return Err("The underline could not be independently attributed to the selected page".into());
                        }
                        let retained = original_build.inline_probe.get()
                            .filter(|probe| probe.marker == marker)
                            .and_then(|probe| probe.underline_reference.as_ref())
                            .filter(|probe| matching_probe_artifact(original_build, probe, reference_probe, &request.main));
                        let reference_build = match retained {
                            Some(probe) => Arc::clone(probe),
                            None => self.private_layout_build(request, reference_probe.clone(), None, lease)?,
                        };
                        same_recipe(original_build, &reference_build)?;
                        let bound = bind(&reference_build)?;
                        let mut checked = verifier.inspect_decorated_window(
                            &bound.0, &bound.1, marker, retained_markers, None, start, count, list_item, cancel,
                        )?;
                        protect_underline_list_label(&mut checked, list_item)?;
                        record_retained_underlines(&checked.existing_underline_rules, &mut reference_seen)?;
                        if checked.page_total != plain_page_total || checked.links != styled.links {
                            return Err("The rule-free underline reference changed the PDF pages or links".into());
                        }
                        reference_targets += checked.target_instances;
                        verification::compare_inline_rule(&checked.view, styled.view, rule, digest)
                            .map_err(|error| format!("Removing the marked rule did not match the independent reference. {error}"))?;
                        let plain_pdf = if added { &before.1 } else { &after.1 };
                        let mut original = verifier.inspect_decorated_raster_window(
                            &plain_pdf.0, &plain_pdf.1, marker, retained_markers, page, 1, list_item, cancel,
                        )?;
                        let mut boxed = verifier.inspect_decorated_raster_window(
                            &bound.0, &bound.1, marker, retained_markers, page, 1, list_item, cancel,
                        )?;
                        if original.target_instances != 1 || boxed.target_instances != 1 || original.links != boxed.links {
                            return Err("The rule-free reference changed the selected passage or links".into());
                        }
                        protect_underline_list_label(&mut original, list_item)?;
                        protect_underline_list_label(&mut boxed, list_item)?;
                        verification::compare_inline_underline_reference(&original.view, &boxed.view).map_err(fail)?;
                        reference = Some((reference_build, bound));
                    }
                }
                (None, None) if start == page => {
                    return Err("The edit needs one visible underline for one source passage".into());
                }
                (None, None) => {
                    verification::compare_inline_probe(&plain.view, &styled.view).map_err(fail)?;
                    if let Some((_, (path, sha))) = &reference {
                        let mut checked = verifier.inspect_decorated_window(
                            path, sha, marker, retained_markers, None, start, count, list_item, cancel,
                        )?;
                        protect_underline_list_label(&mut checked, list_item)?;
                        record_retained_underlines(&checked.existing_underline_rules, &mut reference_seen)?;
                        if checked.page_total != plain_page_total || checked.links != styled.links {
                            return Err("The rule-free underline reference changed the PDF pages or links".into());
                        }
                        reference_targets += checked.target_instances;
                        verification::compare_inline_probe(&checked.view, &styled.view).map_err(fail)?;
                    }
                }
                _ => return Err("The underline verification is incomplete".into()),
            }
            let windows = remaining_windows.get_or_insert_with(|| remaining_underline_windows(page, plain_page_total));
            let Some(next) = windows.next() else { break };
            (start, count) = next;
        }
        require_retained_underlines(&before_seen)?;
        require_retained_underlines(&after_seen)?;
        if reference.is_some() {
            require_retained_underlines(&reference_seen)?;
            if reference_targets != 1 {
                return Err("The independent reference needs one visible source passage".into());
            }
        }
        if old_targets != 1 || new_targets != 1 || rules != 1 {
            return Err("The edit needs one visible underline for one source passage".into());
        }
        Ok(reference.map(|(build, _)| build))
    }
    pub(super) fn approve_layout(
        &self,
        plan: &Plan,
        request: &CompileRequest,
        result: &CompileResult,
        lease: &Lease,
    ) -> Result<Approval> {
        lease.cancel.check()?;
        let build = self.layout_build(&result.build_id)?;
        if !result.ok
            || !result.verification_eligible
            || !build.eligible
            || build.project_id != request.project_id
            || build.revision != request.revision
            || build.sequence != lease.id
            || build.purpose != "visual"
        {
            return Err("The build does not belong to this visual job".into());
        }
        build.cancel.check()?;
        same_recipe(&plan.baseline, &build)?;
        source_receipt(&build, &request.sources, &request.main)?;
        if let Policy::InsertRasterImage { asset } | Policy::InsertImage { asset } = &plan.policy {
            if !build.receipt.assets.contains_key(asset) || !build.receipt.used_project_inputs.contains(asset) {
                return Err("The candidate PDF did not consume the requested image input.".into());
            }
        }
        let mut private_builds = Vec::new();
        let mut inline_probe = None;
        match &plan.policy {
            Policy::Picture(proof) => {
                let probes = self.verify_picture_edit(proof, &plan.baseline, &build, request, lease)?;
                private_builds.extend(probes);
            }
            Policy::Semantic => {
                // Other parameter edits permit reflow. The exact
                // source plan is rederived natively; no displacement claim is
                // made. Require independent readable page/paint evidence.
                let view = self.inspect_layout(&build, None, &lease.cancel)?;
                verification::validate(&view.view).map_err(fail)?;
            }
            Policy::TextStyle => {
                let before = self.inspect_layout(&plan.baseline, None, &lease.cancel)?;
                let after = self.inspect_layout(&build, None, &lease.cancel)?;
                if verification::same_raster_appearance(&before.view, &after.view).map_err(fail)? {
                    return Err("This style has no visible effect in the current document.".into());
                }
                self.verify_reflow_link_targets(
                    (&plan.baseline, &before.view),
                    (&build, &after.view),
                    0,
                    &lease.cancel,
                )?;
            }
            Policy::ParagraphSpacing => {
                let before = self.layout_content_evidence(&plan.baseline, &lease.cancel)?;
                let after = self.layout_content_evidence(&build, &lease.cancel)?;
                if before.text != after.text || before.links != after.links || before.outline != after.outline
                    || before.images != after.images || before.other_graphics != after.other_graphics
                {
                    return Err("The spacing change could not preserve the rendered document content.".into());
                }
                if before.raster == after.raster {
                    return Err("This length has no visible effect in the current document.".into());
                }
            }
            Policy::InsertImage { asset } => {
                if plan.baseline.receipt.used_project_inputs.contains(asset) {
                    return Err("This image is already used. Import a separate copy to verify another occurrence.".into());
                }
                let before = self.inspect_layout(&plan.baseline, None, &lease.cancel)?;
                let after = self.inspect_layout(&build, None, &lease.cancel)?;
                if verification::same_raster_appearance(&before.view, &after.view).map_err(fail)? {
                    return Err("The inserted image had no visible effect in the compiled PDF.".into());
                }
                self.verify_reflow_link_targets(
                    (&plan.baseline, &before.view),
                    (&build, &after.view),
                    0,
                    &lease.cancel,
                )?;
            }
            Policy::TableContent { before, after, caption } => {
                let original = self.collect_layout_content(&plan.baseline, &lease.cancel, true)?;
                let candidate = self.collect_layout_content(&build, &lease.cancel, true)?;
                verify_table_change(&original, &candidate, before, after, caption.as_deref())?;
            }
            Policy::FigureCaption(_) | Policy::FigureOrder => {
                let before = self.collect_layout_content(&plan.baseline, &lease.cancel, true)?;
                let after = self.collect_layout_content(&build, &lease.cancel, true)?;
                let caption = match &plan.policy {
                    Policy::FigureCaption(text) => Some(text.as_str()),
                    _ => None,
                };
                verify_figure_change(&before, &after, caption)?;
            }
            Policy::InsertRasterImage { .. } | Policy::ResizeRasterImage | Policy::RemoveImageReference => {
                let before = self.layout_content_evidence(&plan.baseline, &lease.cancel)?;
                let after = self.layout_content_evidence(&build, &lease.cancel)?;
                let (expected_change, refusal) = match &plan.policy {
                    Policy::InsertRasterImage { .. } => (
                        before.outline.is_some() && removes_one_image(&after.images, &before.images),
                        "Inserting the image would change other document content or could not be verified.",
                    ),
                    Policy::ResizeRasterImage => (
                        before.outline.is_some() && resizes_one_image(&before.images, &after.images),
                        "Resizing the image would change other document content or could not be verified.",
                    ),
                    Policy::RemoveImageReference => (
                        removes_one_image(&before.images, &after.images),
                        "Removing the image would change other document content or could not be verified.",
                    ),
                    _ => unreachable!(),
                };
                if !expected_change
                    || before.other_graphics != after.other_graphics
                    || before.text != after.text
                    || before.links != after.links
                    || before.outline != after.outline
                {
                    return Err(refusal.into());
                }
            }
            Policy::Reorder { original_order, new_order, starts_after_heading, list_items, before_probe, after_probe, .. } => {
                let before = self.equivalent_text_probe(request, before_probe, &plan.baseline, lease)?;
                let after = self.equivalent_text_probe(request, after_probe, &build, lease)?;
                let mut original_glyphs = None;
                let mut candidate_glyphs = None;
                let first_after = new_order[0];
                let exchanges_heading_slot = *starts_after_heading && first_after != 0;
                let compare_marker = |(index, marker): (usize, &String)| -> Result<_> {
                    let mut old = self.inspect_layout(&before, Some(marker), &lease.cancel)?;
                    let mut next = self.inspect_layout(&after, Some(marker), &lease.cancel)?;
                    if *list_items {
                        // Numbers and bullets belong to their slots. Keep them in the
                        // protected sequence when the item bodies exchange places.
                        exclude_list_label(&mut old.view.glyphs)?;
                        exclude_list_label(&mut next.view.glyphs)?;
                    }
                    let changes_heading_slot = exchanges_heading_slot && (index == 0 || index == first_after);
                    let indent_shift = verify_reorder_identity(&old.view, &next.view, changes_heading_slot)?;
                    let old_bounds = reorder_bounds(&old.view)?;
                    let new_bounds = reorder_bounds(&next.view)?;
                    if old_bounds.0 != new_bounds.0 {
                        return Err("This reorder would move the paragraph to another page".into());
                    }
                    if original_glyphs.is_none() {
                        verification::compare_outside_reorder_page(&old.view, &next.view, old_bounds.0).map_err(fail)?;
                        verify_reorder_graphics(&old.view, &next.view)?;
                    }
                    merge_reorder_targets(&mut original_glyphs, old.view.glyphs)?;
                    merge_reorder_targets(&mut candidate_glyphs, next.view.glyphs)?;
                    Ok((old_bounds, new_bounds, indent_shift))
                };
                let bounds = original_order.iter().enumerate().map(compare_marker)
                    .collect::<Result<Vec<_>>>()?;
                verify_reorder_order(bounds.iter().map(|(old, _, _)| *old))?;
                verify_reorder_order(new_order.iter().map(|index| bounds[*index].1))?;
                if exchanges_heading_slot {
                    verification::verify_reordered_heading_indents(bounds[0].2, bounds[first_after].2).map_err(fail)?;
                }

                let original = original_glyphs.ok_or("Missing original paragraph evidence")?;
                let reordered = candidate_glyphs.ok_or("Missing reordered paragraph evidence")?;
                if !inspected_glyph_text(&original, false).eq(inspected_glyph_text(&reordered, false)) {
                    return Err("Reordering changed the text order outside the marked paragraphs".into());
                }
                private_builds.extend([before, after]);
            }
            Policy::Underline { marker, rule_marker, retained_markers, before_probe, after_probe, reference_probe, origin, added, list_item } => {
                let retained_markers: Vec<_> = retained_markers.iter().map(String::as_str).collect();
                let before = match matching_inline_probe(&plan.baseline, marker, before_probe, &request.main) {
                    Some(retained) => Arc::clone(&retained.build),
                    None => self.private_layout_build(request, before_probe.clone(), plan.settled(), lease)?,
                };
                let after = self.private_layout_build(request, after_probe.clone(), plan.settled(), lease)?;
                same_recipe(&plan.baseline, &before)?;
                same_recipe(&build, &after)?;
                let reference = self.verify_underline(
                    &plan.baseline, &build, &before, &after, marker, rule_marker, &retained_markers,
                    origin, *added, *list_item, request, reference_probe, lease,
                )?;
                let underline_reference = if *added {
                    reference
                } else {
                    private_builds.extend(reference);
                    None
                };
                inline_probe = Some(RetainedInlineProbe {
                    build: after,
                    marker: marker.clone(),
                    evidence: None,
                    underline_reference,
                });
                private_builds.push(before);
            }
            Policy::DirectText { marker, retained_markers, before_probe, after_probe, origin: Some(origin), list_item, style_change, same_target_page, delete_markers, paired_after_markers, preserve_first_target, numbered_continuation, heading_format, bullet_labels, .. } => {
                let preserve_order = *same_target_page || paired_after_markers.is_some();
                let retained_markers: Vec<_> = retained_markers.iter().map(String::as_str).collect();
                let sources = before_probe.as_ref().ok_or("The inline edit is missing its source proof")?;
                let retained = if delete_markers.is_none() {
                    matching_inline_probe(&plan.baseline, marker, sources, &request.main)
                } else { None };
                let probe = match retained {
                    Some(probe) => Arc::clone(&probe.build),
                    None => self.private_layout_build(request, sources.clone(), plan.settled(), lease)?,
                };
                same_recipe(&plan.baseline, &probe)?;
                let verify_before = || -> Result<Arc<InlineEvidence>> {
                    if let Some(markers) = delete_markers {
                        let last = origin.delete_end_page.ok_or("The deletion is missing the second page")?;
                        return self.paired_inline_evidence(
                            &plan.baseline, &probe, markers, Some(origin), Some([origin.page, last]), None, &lease.cancel,
                        ).map(Arc::new);
                    }
                    if let Some(evidence) = retained.and_then(|probe| probe.evidence.as_ref()).filter(|evidence| bullet_labels.is_none() && evidence.heading_format == *heading_format
                        && evidence.link_target_order.is_some()
                        && (!preserve_order || evidence.outside_order.is_some())) {
                        lease.cancel.check()?;
                        plan.baseline.receipt.verify()?;
                        evidence.verify_origin(origin)?;
                        return Ok(Arc::clone(evidence));
                    }
                    self.inline_evidence(
                        &plan.baseline, Some((&probe, marker)), Some(origin), *list_item, *heading_format, bullet_labels.map(|(before, _)| before), &retained_markers, preserve_order, &lease.cancel,
                    ).map(Arc::new)
                };
                let (before, next) = if let Some(sources) = after_probe {
                    // Share the job's cancellation and keep the before PDFs
                    // pinned while the after probe is fetched or built.
                    std::thread::scope(|scope| -> Result<_> {
                        let inspection = std::thread::Builder::new().spawn_scoped(scope, || {
                            let result = verify_before();
                            if result.is_err() {
                                lease.cancel.cancel();
                            }
                            result
                        });
                        let (before, next) = match inspection {
                            Ok(inspection) => {
                                let next = self.private_layout_build(request, sources.clone(), plan.settled(), lease);
                                let before = inspection.join().map_err(|_| "Inline verification stopped unexpectedly")??;
                                (before, next?)
                            }
                            Err(_) => (verify_before()?, self.private_layout_build(request, sources.clone(), plan.settled(), lease)?),
                        };
                        Ok((before, Some(next)))
                    })?
                } else {
                    (verify_before()?, None)
                };
                private_builds.push(probe);
                if let Some(probe) = &next {
                    same_recipe(&build, probe)?;
                }
                let after = if let Some(markers) = paired_after_markers {
                    let probe = next.as_ref().ok_or("Missing paragraph split proof")?;
                    self.paired_inline_evidence(
                        &build, probe, markers, None, None, list_item.then_some(*numbered_continuation), &lease.cancel,
                    )?
                } else {
                    self.inline_evidence(
                        &build, next.as_ref().map(|probe| (probe.as_ref(), marker.as_str())), None,
                        *list_item, *heading_format, bullet_labels.map(|(_, after)| after), &retained_markers, preserve_order, &lease.cancel,
                    )?
                };
                before.verify_outside_order(&after, preserve_order)?;
                if before.link_target_order.is_none() || before.link_target_order != after.link_target_order {
                    return Err("The text edit changed PDF link destinations or annotation order.".into());
                }
                if *preserve_first_target && (before.first_target_order.is_none() ||
                    before.first_target_order != after.first_target_order)
                {
                    return Err("The preceding passage changed during the insertion.".into());
                }
                if paired_after_markers.is_some() {
                    let permissible = BTreeSet::from([origin.page, origin.page.saturating_add(1)]);
                    if before.target_pages != BTreeSet::from([origin.page]) || !after.target_pages.is_subset(&permissible) {
                        return Err("Both new paragraphs must fit on the original page or the next page.".into());
                    }
                }
                if *same_target_page {
                    let mut expected = BTreeSet::from([origin.page]);
                    if let Some(last) = origin.delete_end_page { expected.insert(last); }
                    let after_stayed = if after_probe.is_some() {
                        after.target_pages.len() == 1 && after.target_pages.is_subset(&expected)
                    } else {
                        after.target_pages.is_empty()
                    };
                    if before.target_pages != expected || !after_stayed {
                        return Err("The resulting paragraph must fit on one of the original PDF pages.".into());
                    }
                }
                if before.outside != after.outside || before.graphics != after.graphics
                    || before.protected_graphics != after.protected_graphics {
                    return Err("Text or graphics outside the edited passage changed".into());
                }
                if bullet_labels.is_some() && (before.bullet_body.is_none() || before.bullet_body != after.bullet_body) {
                    return Err("The bullet edit changed the typeset text or moved it to another page.".into());
                }
                if before.heading_proof != after.heading_proof {
                    return Err("The heading style changed surrounding layout or PDF bookmarks".into());
                }
                before.verify_prefix(&after)?;
                if *style_change {
                    let (Some(old_target), Some(new_target)) =
                        (&before.target_page_raster, &after.target_page_raster)
                    else {
                        return Err("The formatted passage has no target page raster.".into());
                    };
                    if old_target == new_target {
                        return Err("This style did not change the appearance of the selected text.".into());
                    }
                }
                inline_probe = next.filter(|_| paired_after_markers.is_none()).map(|build| RetainedInlineProbe {
                    build,
                    marker: marker.clone(),
                    evidence: (bullet_labels.is_none() && after.can_retain()).then(|| Arc::new(after)),
                    underline_reference: None,
                });
            }
            Policy::DirectText { marker, before_probe, after_probe, displacement, appended, origin:None, .. } => {
                let baseline = if let Some(sources) = before_probe {
                    let probe =
                        self.equivalent_text_probe(request, sources, &plan.baseline, lease)?;
                    private_builds.push(probe.clone());
                    probe
                } else {
                    plan.baseline.clone()
                };
                let before = self.inspect_layout(
                    &baseline, before_probe.as_ref().map(|_| marker.as_str()), &lease.cancel,
                )?;
                let after = if let Some(sources) = after_probe {
                    let probe = self.equivalent_text_probe(request, sources, &build, lease)?;
                    let inspection = self.inspect_layout(&probe, Some(marker), &lease.cancel)?;
                    private_builds.push(probe);
                    inspection
                } else {
                    self.inspect_layout(&build, None, &lease.cancel)?
                };
                if let Some((dx, dy)) = displacement {
                    let prediction = self.predict_layout(&baseline, marker, *dx, *dy, &lease.cancel)?;
                    verification::compare_prediction(&before.view, &after.view, *dx, *dy, &prediction.view)
                        .map_err(fail)?;
                } else {
                    verify_text_reflow(&before.view, &after.view, true)?;
                    verify_single_page_reflow_order(&before.view, &after.view)?;
                    let prefix = if *appended {
                        // Add Paragraph has no original passage to mark.
                        verification::compare_before_appended_text(&before.view, &after.view)
                    } else {
                        verification::compare_before_text_reflow(&before.view, &after.view)
                    }
                    .map_err(fail)?;

                    self.verify_reflow_prefix_links(
                        &plan.baseline,
                        &build,
                        prefix,
                        &lease.cancel,
                    )?;
                    self.verify_reflow_link_targets(
                        (&plan.baseline, &before.view),
                        (&build, &after.view),
                        prefix,
                        &lease.cancel,
                    )?;
                }
            }
            Policy::Move { marker, .. } | Policy::Reflow { marker } => {
                let tagged = &plan.baseline;
                let old = self.inspect_layout(tagged, Some(marker), &lease.cancel)?;
                let next = self.inspect_layout(&build, Some(marker), &lease.cancel)?;
                match &plan.policy {
                    Policy::Move { dx, dy, .. } => {
                        let prediction=self.predict_layout(tagged,marker,*dx,*dy,&lease.cancel)?;
                        verification::compare_prediction(
                            &old.view,
                            &next.view,
                            *dx,*dy,&prediction.view,
                        )
                        .map_err(fail)?;
                    }
                    Policy::Reflow { .. } => {
                        reflow(&old.view, &next.view)?;
                        verify_single_page_reflow_order(&old.view, &next.view)?;
                        let prefix = verification::compare_before_text_reflow(&old.view, &next.view)
                            .map_err(fail)?;
                        self.verify_reflow_prefix_links(
                            tagged,
                            &build,
                            prefix,
                            &lease.cancel,
                        )?;
                        self.verify_reflow_link_targets(
                            (tagged, &old.view),
                            (&build, &next.view),
                            prefix,
                            &lease.cancel,
                        )?;
                    }
                    _ => unreachable!(),
                }
            }
            Policy::Detach {
                marker,
                dx,
                dy,
                zero,
            } => {
                let probe = self.private_layout_build(request, zero.clone(), None, lease)?;
                same_recipe(&plan.baseline, &probe)?;
                let old = self.inspect_layout(&plan.baseline, Some(marker), &lease.cancel)?;
                let next = self.inspect_layout(&probe, Some(marker), &lease.cancel)?;
                let prediction=self.predict_layout(&plan.baseline,marker,*dx,*dy,&lease.cancel)?;
                verification::compare_prediction(
                    &old.view,
                    &next.view,
                    *dx,*dy,&prediction.view,
                )
                .map_err(fail)?;
                drop(old);
                drop(next);
                let unwrapped = self.inspect_layout(&build, None, &lease.cancel)?;
                let wrapped = self.inspect_layout(&probe, None, &lease.cancel)?;
                verification::compare(&unwrapped.view, &wrapped.view, Operation::Identity)
                    .map_err(fail)?;
                private_builds.push(probe);
            }
        }
        let approval = Approval {
            build_id: result.build_id.clone(),
            build,
            baseline: plan.baseline.clone(),
            private_builds,
            inline_probe,
            cancel: lease.cancel.clone(),
        };
        approval.check(
            &request.project_id,
            plan.baseline.revision,
            &result.build_id,
        )?;
        Ok(approval)
    }
}

#[cfg(test)]
mod tests;
