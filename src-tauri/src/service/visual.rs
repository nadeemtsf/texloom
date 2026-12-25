//! Visual operations prepare source candidates; they never save a project.
use super::*;
use std::time::Instant;
use texloom_core::document::{
    intent::{append_paragraph_error, IntentPlan, RequiredProof, SourceIntent},
    Patch, Profile, Session,
};

#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct SelectionPoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Serialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct ResolvedSelection {
    pub schema: u32,
    pub unit_id: String,
    pub build_id: String,
    #[cfg_attr(feature = "typegen", ts(type = "number"))]
    pub revision: u64,
    pub file: String,
    pub expected_source: String,
    pub start: usize,
    pub end: usize,
    pub first_line: usize,
    pub last_line: usize,
    pub kind: String,
    pub content: String,
    pub plain_text: Option<String>,
    pub rectangles: Vec<SourceRectangle>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spacing_model_and_object_edit_change_only_the_explicit_length() {
        let content = "\\textbf{Name}\\\\[2pt]\r\nDepartment\\\\[3mm]\r\nUniversity\n";
        let model = describe_text_edit(content, content).unwrap();
        assert_eq!(model.spacing.len(), 2);
        assert_eq!(model.spacing[0].value, Some(2.0));
        let source=format!("\\documentclass{{article}}\n\\usepackage{{texloom-objects}}\n\\begin{{document}}\nBefore\n\\TexloomObject{{sig}}{{0}}{{0}}{{{content}}}\nAfter\n\\end{{document}}");
        let request:ObjectEditRequest=serde_json::from_value(json!({"sources":{"main.tex":source},"main":"main.tex","file":"main.tex","id":"sig","action":"edit","expected":content,"spacing_edits":[{"id":0,"value":"6"}]})).unwrap();
        assert_eq!(
            plan_object_edit(request).unwrap().sources["main.tex"],
            source.replacen("[2pt]", "[6pt]", 1)
        );
    }
    #[test]
    fn combined_text_and_spacing_keep_parameter_identity_and_refuse_stale_input() {
        let content = "A \\textbf{B}\\\\[2pt]C";
        let text = [LiteralEditRequest {
            id: 1,
            text: "D&E".into(),
        }];
        let gap = [SpacingEditRequest {
            id: 0,
            value: "5".into(),
        }];
        assert_eq!(
            preview_edit_parameters(content, content, content, &text, &gap).unwrap(),
            "A \\textbf{D\\&E}\\\\[5pt]C"
        );
        assert!(preview_edit_parameters(content, "old", content, &text, &gap).is_err());
    }
    #[test]
    fn protected_object_edits_preserve_every_command_and_unrelated_source_byte() {
        let source="\\documentclass{article}\r\n\\usepackage{texloom-objects}\r\n\\begin{document}\r\nBefore\r\n\\TexloomObject{name}{0}{0}{A \\textbf{B} C\n}\r\nAfter\r\n\\end{document}";
        let request: ObjectEditRequest=serde_json::from_value(json!({"sources":{"main.tex":source},"main":"main.tex","file":"main.tex","action":"edit","id":"name","expected":"A \\textbf{B} C\n","literal_edits":[{"id":1,"text":"D&E"}]})).unwrap();
        let plan = plan_object_edit(request).unwrap();
        assert_eq!(
            plan.sources["main.tex"],
            source.replace("\\textbf{B}", "\\textbf{D\\&E}")
        );
    }
    #[test]
    fn protected_models_refuse_stale_content_and_keep_macro_calls_locked() {
        let document="\\documentclass{article}\n\\newcommand{\\Person}{Name}\n\\begin{document}Text\\end{document}";
        let model = describe_text_edit("Hello \\Person \\textbf{world}", document).unwrap();
        assert_eq!(model.runs.len(), 2);
        assert!(model.protected.contains(&"\\Person".to_string()));
        assert_eq!(
            preview_text_edit(
                "A \\textbf{B}",
                document,
                &[LiteralEditRequest {
                    id: 1,
                    text: "C".into()
                }]
            )
            .unwrap(),
            "A \\textbf{C}"
        );
        let source = format!("{document}\\TexloomObject{{name}}{{0}}{{0}}{{A}}");
        let request: ObjectEditRequest=serde_json::from_value(json!({"sources":{"main.tex":source},"main":"main.tex","file":"main.tex","action":"edit","id":"name","expected":"old","literal_edits":[{"id":0,"text":"B"}]})).unwrap();
        assert!(plan_object_edit(request).err().unwrap().contains("changed"));
    }
    #[test]
    fn visual_ranges_use_the_editor_projection_without_rewriting_windows_source() {
        let source="\u{feff}\\documentclass{article}\r\n\\begin{document}\r\nBefore.\r\n\r\nDr. Example\\\\[2pt]\r\nDepartment\r\n\\end{document}\r\n";
        let projection = texloom_core::document::projection::EditorProjection::new(source);
        let start = source.find("Dr. Example").unwrap();
        let end = start + "Dr. Example".len();
        let request = ObjectEditRequest {
            sources: BTreeMap::from([("main.tex".into(), source.into())]),
            main: "main.tex".into(),
            file: "main.tex".into(),
            action: "wrap".into(),
            id: "windows".into(),
            selection: Some([
                projection.editor_offset(start).unwrap(),
                projection.editor_offset(end).unwrap(),
            ]),
            expected: Some("Dr. Example".into()),
            dx: Some(0.0),
            dy: Some(0.0),
            content: None,
            plain: false,
            literal_edits: None,
            spacing_edits: None,
            neighbor: None,
            before_neighbor: false,
            inline_origin: None,
            inline_format: None,
        };
        let plan = plan_object_edit(request).unwrap();
        let result = &plan.sources["main.tex"];
        assert!(
            result.contains("\\TexloomObject{windows}{0}{0}{Dr. Example\n}\\\\[2pt]\r\nDepartment")
        );
        let detached = texloom_core::unwrap_text_object(result, "windows").unwrap();
        assert_eq!(
            detached,
            texloom_core::ensure_objects_package(source).unwrap()
        );
        assert!(result.starts_with('\u{feff}'));
    }

    #[test]
    fn exact_delete_uses_the_verified_literal_punctuation_variant() {
        let main = "\\documentclass{article}\n\\begin{document}\n\\input{chapter}\n\\end{document}";
        let chapter = "Literal A--B.\r\n";
        let start = chapter.find("--").unwrap();
        let request = |literal| serde_json::from_value(json!({
            "sources": {"main.tex": main, "chapter.tex": chapter},
            "main": "main.tex", "file": "chapter.tex",
            "action": "delete_plain_range", "id": "literal-range", "plain": true,
            "selection": [start, start + 1], "expected": "-", "content": "Literal A-B.",
            "inline_origin": {"page":1,"x":1.0,"y":1.0,"literal_punctuation":literal}
        })).unwrap();
        let plan = plan_direct_text(&request(true)).unwrap();
        assert_eq!(plan.sources["chapter.tex"], "Literal A-B.\r\n");
        assert_eq!(plan.sources["main.tex"], main);
        assert!(plan_direct_text(&request(false)).is_err());
    }

    #[test]
    fn inline_punctuation_variant_controls_planning_against_the_same_source_range() {
        let main = "\\documentclass{article}\n\\begin{document}\n\\input{chapter}\n\\end{document}";
        let chapter = "Literal A--B.\r\n";
        let project = InlineProjectRequest {
            main: "main.tex".into(),
            sources: BTreeMap::from([
                ("main.tex".into(), main.into()),
                ("chapter.tex".into(), chapter.into()),
            ]),
        };
        let ranges = project_inline_flows(&project).unwrap();
        assert_eq!(ranges[0].file, "chapter.tex");
        let flow = &ranges[0].primary;
        assert_eq!(flow.text, "Literal A–B.");
        assert_eq!(flow.literal_text.as_deref(), Some("Literal A--B."));

        let request = |origin| serde_json::from_value(json!({
            "sources": project.sources, "main": "main.tex", "file": "chapter.tex",
            "action": "edit_plain_flow", "id": "literal-dashes", "plain": true,
            "selection": flow.range, "expected": flow.expected, "content": "Literal A-B.",
            "inline_origin": origin,
        })).unwrap();
        let literal = request(json!({"page": 1, "x": 1.0, "y": 1.0, "literal_punctuation": true}));
        let standard = request(json!({"page": 1, "x": 1.0, "y": 1.0}));
        let literal_plan = plan_direct_text(&literal).unwrap();
        assert_eq!(literal_plan.sources["main.tex"], main);
        assert_eq!(literal_plan.sources["chapter.tex"], "Literal A-B.\r\n");
        assert_eq!(plan_direct_text(&standard).unwrap().sources["chapter.tex"], "Literal A{}-{}B.\r\n");

        let mut stale = literal;
        stale.sources.insert("chapter.tex".into(), "Literal AA-B.\r\n".into());
        assert!(plan_direct_text(&stale).err().unwrap().contains("source changed"));
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct ObjectEditRequest {
    pub sources: BTreeMap<String, String>,
    pub main: String,
    pub file: String,
    pub action: String,
    pub id: String,
    #[serde(default)]
    pub selection: Option<[usize; 2]>,
    #[serde(default)]
    pub expected: Option<String>,
    #[serde(default)]
    pub dx: Option<f64>,
    #[serde(default)]
    pub dy: Option<f64>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub plain: bool,
    #[serde(default)]
    pub literal_edits: Option<Vec<LiteralEditRequest>>,
    #[serde(default)]
    pub spacing_edits: Option<Vec<SpacingEditRequest>>,
    #[serde(default)]
    pub neighbor: Option<[usize; 2]>,
    #[serde(default)]
    pub before_neighbor: bool,
    #[serde(default)]
    pub inline_origin: Option<InlineOrigin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub inline_format: Option<InlineFormat>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct InlineFormat {
    start: usize,
    end: usize,
    #[cfg_attr(feature = "typegen", ts(type = "'bold' | 'italic' | 'underline'"))]
    style: InlineFormatStyle,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum InlineFormatStyle {
    Bold,
    Italic,
    Underline,
}

impl InlineFormatStyle {
    fn as_str(self) -> &'static str {
        match self {
            Self::Bold => "bold",
            Self::Italic => "italic",
            Self::Underline => "underline",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct InlineOrigin {
    pub page: usize,
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub literal_punctuation: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub delete_end_page: Option<usize>,
}

#[derive(Clone, Serialize, Deserialize)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct SpacingEditRequest {
    pub id: usize,
    pub value: String,
}
#[derive(Serialize)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct SpacingView {
    pub id: usize,
    pub value: Option<f64>,
    pub unit: String,
    pub source: String,
    pub reason: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct LiteralEditRequest {
    pub id: usize,
    pub text: String,
}
#[derive(Serialize)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct LiteralRunView {
    pub id: usize,
    pub text: String,
    pub styles: Vec<String>,
}
#[derive(Serialize)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct TextEditModel {
    pub runs: Vec<LiteralRunView>,
    pub protected: Vec<String>,
    pub spacing: Vec<SpacingView>,
}
pub fn describe_text_edit(content: &str, document: &str) -> Result<TextEditModel> {
    let model = texloom_core::literal_text::describe(content, document)?;
    Ok(TextEditModel {
        runs: model
            .runs
            .into_iter()
            .enumerate()
            .map(|(id, run)| LiteralRunView {
                id,
                text: run.text,
                styles: run.styles,
            })
            .collect(),
        protected: model.protected,
        spacing: texloom_core::spacing::describe(content, document)?
            .into_iter()
            .enumerate()
            .map(|(id, p)| SpacingView {
                id,
                value: p.value,
                unit: p.unit,
                source: p.source,
                reason: p.reason,
            })
            .collect(),
    })
}
fn literal_edits(edits: &[LiteralEditRequest]) -> Vec<texloom_core::literal_text::LiteralEdit> {
    edits
        .iter()
        .map(|e| texloom_core::literal_text::LiteralEdit {
            id: e.id,
            text: e.text.clone(),
        })
        .collect()
}
#[cfg(test)]
fn preview_text_edit(
    content: &str,
    document: &str,
    edits: &[LiteralEditRequest],
) -> Result<String> {
    preview_edit_parameters(content, content, document, edits, &[])
}
pub fn preview_edit_parameters(
    content: &str,
    expected: &str,
    document: &str,
    edits: &[LiteralEditRequest],
    spacing: &[SpacingEditRequest],
) -> Result<String> {
    preview_edit_parameters_in_source(content, expected, document, edits, spacing, (content, 0))
}

fn preview_edit_parameters_in_source(
    content: &str,
    expected: &str,
    document: &str,
    edits: &[LiteralEditRequest],
    spacing: &[SpacingEditRequest],
    location: (&str, usize),
) -> Result<String> {
    let text = texloom_core::literal_text::apply_in_source(
        content,
        expected,
        document,
        &literal_edits(edits),
        location.0,
        location.1,
    )?;
    let changes = spacing
        .iter()
        .map(|e| texloom_core::spacing::Edit {
            id: e.id,
            value: e.value.clone(),
        })
        .collect::<Vec<_>>();
    texloom_core::spacing::apply_after_literal_edit(content, &text, document, &changes)
}

#[derive(Serialize)]
#[cfg_attr(feature="typegen",derive(ts_rs::TS))]
pub struct ObjectPlan {
    pub sources: BTreeMap<String, String>,
    pub object_id: String,
    pub file: String,
    pub operation: String,
}

pub(super) struct DirectTextPlan {
    pub(super) sources: BTreeMap<String, String>,
    pub(super) source_patch: Option<Patch>,
    pub(super) before_probe: Option<BTreeMap<String, String>>,
    pub(super) after_probe: Option<BTreeMap<String, String>>,
    pub(super) underline: Option<UnderlineProofSources>,
    pub(super) retained_rules: usize,
    pub(super) displacement: Option<(f64, f64)>,
    pub(super) list_item: bool,
    pub(super) heading_format: Option<bool>,
    pub(super) bullet_labels: Option<(usize, usize)>,
    pub(super) exact_range_crosses_line_boundary: bool,
    pub(super) delete_markers: Option<[String; 2]>,
    pub(super) paired_after_markers: Option<[String; 2]>,
    pub(super) preserve_first_target: bool,
    pub(super) numbered_continuation: bool,
}

pub(super) struct UnderlineProofSources {
    pub(super) added: bool,
    pub(super) reference: BTreeMap<String, String>,
}

fn mark_text_range(
    request: &ObjectEditRequest,
    source: &str,
    range: std::ops::Range<usize>,
) -> Result<BTreeMap<String, String>> {
    mark_text_ranges(request, source, &[(range, &request.id)], false)
}

fn mark_text_ranges(
    request: &ObjectEditRequest,
    source: &str,
    ranges: &[(std::ops::Range<usize>, &str)],
    anchor_paragraphs: bool,
) -> Result<BTreeMap<String, String>> {
    let document = &request.sources[&request.main];
    let mut marked = source.to_owned();
    for (range, id) in ranges {
        marked = texloom_core::wrap_text_object(&marked, range.clone(), id, 0.0, 0.0, document)?;
        if anchor_paragraphs {
            // Keep the opening PDF marker with the first line when TeX breaks a page here.
            marked.insert_str(range.start, "\\leavevmode ");
        }
    }
    prepare_text_probe(request, marked)
}

fn prepare_text_probe(request: &ObjectEditRequest, marked: String) -> Result<BTreeMap<String, String>> {
    let mut sources = request.sources.clone();
    sources.insert(request.file.clone(), marked);
    let main = texloom_core::ensure_objects_package(&sources[&request.main])?;
    let main = texloom_core::inline_flow::add_item_probe_support(&main)?;
    sources.insert(request.main.clone(), main);
    prepare_object_style(&mut sources)?;
    Ok(sources)
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct InlineRangeView {
    pub range: [usize; 2],
    pub expected: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub partial_start: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub literal_text: Option<String>,
    /// Normal display range, literal display start and authored command offset.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub generated_anchors: Option<Vec<[usize; 4]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub numbered_heading: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "typegen", ts(optional))]
    pub heading_after: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub list_item: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature="typegen", ts(optional))]
    pub ordinary_bullet: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "typegen", ts(optional))]
    pub numbered_tail: Option<bool>,
    /// Part of a line: a command argument, table cell or link label.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "typegen", ts(optional))]
    pub fragment: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct InlineFlowView {
    pub file: String,
    pub primary: InlineRangeView,
    pub paragraphs: Vec<InlineRangeView>,
}

#[derive(Deserialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct InlineProjectRequest {
    pub main: String,
    pub sources: BTreeMap<String,String>,
}

fn inline_range(source:&str, editor:&EditorProjection, flow:texloom_core::inline_flow::InlineFlow)
    -> Result<InlineRangeView> {
    let literal_text = texloom_core::inline_flow::literal_inline_text(source, &flow);
    let generated_anchors = texloom_core::inline_flow::inline_generated_anchors(source, &flow).into_iter()
        .map(|(display, literal, start)| {
            Ok([display.start, display.end, literal, editor.editor_offset(start).map_err(fail)?])
        })
        .collect::<Result<Vec<_>>>()?;
    let ordinary_bullet = texloom_core::inline_flow::is_editable_plain_bullet(source, &flow).then_some(true);
    let numbered_tail = texloom_core::inline_flow::is_editable_numbered_tail(source, &flow);
    Ok(InlineRangeView {
        range: [editor.editor_offset(flow.range.start).map_err(fail)?,
                editor.editor_offset(flow.range.end).map_err(fail)?],
        expected: source[flow.range].to_owned(),
        text: flow.text,
        partial_start: flow.partial_start.then_some(true),
        fragment: flow.fragment.then_some(true),
        literal_text,
        generated_anchors: (!generated_anchors.is_empty()).then_some(generated_anchors),
        numbered_heading: flow.heading.map(|heading| heading.numbered),
        heading_after: flow.heading.map(|heading| editor.editor_offset(heading.after)).transpose().map_err(fail)?,
        list_item: flow.list_item.then_some(true),
        ordinary_bullet,
        numbered_tail: numbered_tail.then_some(true),
    })
}

type ProjectScan = for<'a> fn(&'a BTreeMap<String, String>, &str) -> Vec<(&'a str, texloom_core::inline_flow::InlineFlow)>;

fn project_views(request: &InlineProjectRequest, scan: ProjectScan) -> Result<Vec<InlineFlowView>> {
    if request.sources.len()>MAX_FILES || request.sources.values().any(|source|source.len()>4_000_000) {
        return Err("The source project exceeds the inline editing budget".into());
    }
    relative(&request.main)?;
    let mut editors=BTreeMap::new();
    scan(&request.sources,&request.main).into_iter().map(|(file,flow)|{
        let source=&request.sources[file];
        let editor=editors.entry(file).or_insert_with(||EditorProjection::new(source));
        let paragraphs=texloom_core::inline_flow::inline_paragraphs(source,&flow).into_iter()
            .map(|part|inline_range(source,editor,part)).collect::<Result<_>>()?;
        Ok(InlineFlowView {file:file.into(),paragraphs,primary:inline_range(source,editor,flow)?})
    }).collect()
}

pub fn project_inline_flows(request: &InlineProjectRequest) -> Result<Vec<InlineFlowView>> {
    project_views(request, texloom_core::inline_flow::project_inline_flows)
}

/// Whole passages, followed by the text inside commands and table cells.
pub fn project_editable_text(request: &InlineProjectRequest) -> Result<Vec<InlineFlowView>> {
    let mut flows = project_inline_flows(request)?;
    flows.extend(project_inline_fragments(request)?);
    Ok(flows)
}

/// Text that whole passages leave out, in source order.
pub fn project_inline_fragments(request: &InlineProjectRequest) -> Result<Vec<InlineFlowView>> {
    project_views(request, texloom_core::inline_flow::project_inline_fragments)
}

#[cfg(test)]
pub fn inline_flows(source: &str) -> Result<Vec<InlineRangeView>> {
    if source.len() > 4_000_000 { return Err("The source is too large for inline editing".into()); }
    let editor = EditorProjection::new(source);
    texloom_core::inline_flow::inline_flows(source).into_iter().map(|flow|inline_range(source,&editor,flow)).collect()
}

fn mark_inline_flow(
    request: &ObjectEditRequest,
    source: &str,
    range: std::ops::Range<usize>,
    heading: Option<texloom_core::inline_flow::InlineHeading>,
    list_item: bool,
    fragment: bool,
) -> Result<BTreeMap<String, String>> {
    if fragment {
        let mut sources = prepare_text_probe(request, texloom_core::inline_flow::mark_fragment_probe(source, range, &request.id)?)?;
        let main = texloom_core::inline_flow::add_fragment_probe_support(&sources[&request.main])?;
        sources.insert(request.main.clone(), main);
        return Ok(sources);
    }
    if let Some(heading) = heading {
        // A marker inside the title can change kerning or stretch the number-to-title gap.
        let marked = texloom_core::inline_flow::mark_heading_probe(source, heading, range.end, &request.id)?;
        return prepare_text_probe(request, marked);
    }
    if list_item {
        return prepare_text_probe(request, texloom_core::inline_flow::mark_list_item_probe(source, range, &request.id)?);
    }
    mark_text_ranges(request, source, &[(range, &request.id)], true)
}

fn mark_underline_flow(
    request: &ObjectEditRequest,
    source: &str,
    range: std::ops::Range<usize>,
    rule: Option<std::ops::Range<usize>>,
    list_item: bool,
) -> Result<BTreeMap<String, String>> {
    let marked = texloom_core::inline_flow::mark_inline_underline_probe(source, range, &request.id, rule, list_item)?;
    prepare_text_probe(request, marked)
}

pub(super) fn plan_direct_text(request: &ObjectEditRequest) -> Result<DirectTextPlan> {
    plan_direct_text_with_session(request, None)
}

fn request_source_session(request: &ObjectEditRequest) -> Result<Session> {
    Session::new(
        request.sources.clone(),
        Profile { main: request.main.clone(), engine: "auto".into() },
    ).map_err(fail)
}

pub(super) fn plan_direct_text_with_session(
    request: &ObjectEditRequest,
    session: Option<&Session>,
) -> Result<DirectTextPlan> {
    relative(&request.main)?;
    relative(&request.file)?;
    let document = request.sources.get(&request.main).ok_or("Main document is missing")?;
    let source = request.sources.get(&request.file).ok_or("Source file is missing")?;
    if !request.file.ends_with(".tex") || source.len() > 4_000_000 || request.sources.len() > MAX_FILES {
        return Err("Choose a supported LaTeX source file".into());
    }
    let dx = request.dx.unwrap_or(0.0);
    let dy = request.dy.unwrap_or(0.0);
    if request.inline_format.is_some() && request.action != "edit_plain_flow" {
        return Err("Apply formatting through the PDF text selection.".into());
    }
    if request.action != "move_source" && (dx != 0.0 || dy != 0.0) {
        return Err("Change text and position in separate operations".into());
    }
    let mut displacement = None;
    let mut heading = None;
    let mut list_item = false;
    let mut fragment = false;
    let mut underline = None;
    let mut retained_rules = 0;
    let mut exact_range_crosses_line_boundary = false;
    let mut delete_markers = None;
    let mut split_ranges = None;
    let mut continuation = None;
    let mut numbered_continuation = false;
    let mut source_patch = None;
    if request.action != "delete_plain_range" && request.inline_origin.as_ref().is_some_and(|origin| origin.delete_end_page.is_some()) {
        return Err("A second page coordinate applies only to an exact deletion.".into());
    }
    let (updated, range, before_probe) = match request.action.as_str() {
        "append_paragraph" => {
            if request.file != request.main || !request.plain || request.selection.is_some()
                || request.expected.is_some() || request.literal_edits.is_some()
                || request.spacing_edits.is_some() || request.neighbor.is_some()
                || request.before_neighbor || request.inline_origin.is_some()
            {
                return Err("Add Paragraph needs plain text and the current main document".into());
            }
            let text = request.content.as_deref().ok_or("Enter the paragraph text")?;
            let preview_session;
            let session = match session {
                Some(session) => session,
                None => {
                    preview_session = request_source_session(request)?;
                    &preview_session
                }
            };
            let plan = session.plan_source_intent(SourceIntent::AppendLiteralParagraph { text: text.into() })
                .map_err(append_paragraph_error)?;
            let RequiredProof::LiteralParagraphInsertion { range } = plan.required_proof() else {
                return Err("Missing paragraph insertion proof range".into());
            };
            let candidate = plan.candidate_source(session).map_err(fail)?;
            let inserted = candidate
                .get(range.clone())
                .ok_or("Missing inserted paragraph")?;
            texloom_core::literal_text::validate_generated_inline_commands(
                document,
                source,
                range.start,
                [inserted],
            )?;
            source_patch = Some(plan.source_patch());
            (candidate.into(), range.clone(), None)
        }
        "join_bullet_items" if request.plain && request.literal_edits.is_none() && request.spacing_edits.is_none() => {
            let [start, end] = request.selection.ok_or("Select two adjacent bullet items")?;
            let projection = EditorProjection::new(source);
            let range = projection.source_offset(start).map_err(fail)?
                ..projection.source_offset(end).map_err(fail)?;
            if source.get(range.clone()) != request.expected.as_deref() || request.expected.is_none() {
                return Err("The selected source changed. Select the bullets again.".into());
            }
            let flows = texloom_core::inline_flow::project_inline_flows(&request.sources, &request.main);
            let (first_index, (_, first)) = flows.iter().enumerate()
                .find(|(_, (file, flow))| *file == request.file && flow.range.start == range.start)
                .ok_or("The preceding bullet needs a unique project location.")?;
            let (_, second) = flows.get(first_index + 1)
                .filter(|(file, flow)| *file == request.file && flow.range.end == range.end)
                .ok_or("These bullets need to be adjacent in the same source file.")?;
            let (updated, new_range) = texloom_core::inline_flow::join_inline_bullets(source, first, second)?;
            if updated.get(new_range.clone()) != request.content.as_deref() {
                return Err("The joined text does not match the requested edit.".into());
            }
            list_item = true;
            let before = mark_inline_flow(request, source, range, None, list_item, false)?;
            (updated, new_range, Some(before))
        }
        "delete_plain_range" | "replace_plain_range" | "split_plain_paragraph" if request.plain && request.literal_edits.is_none()
            && request.spacing_edits.is_none() =>
        {
            let [start, end] = request.selection.ok_or("Select text in the PDF passage.")?;
            let projection = EditorProjection::new(source);
            let selection = projection.source_offset(start).map_err(fail)?
                ..projection.source_offset(end).map_err(fail)?;
            let expected = request.expected.as_deref().ok_or("Missing selected source.")?;
            if source.get(selection.clone()) != Some(expected) {
                return Err("The selected source changed. Select the text again.".into());
            }
            let split = request.action == "split_plain_paragraph";
            let replacement = match request.action.as_str() {
                "split_plain_paragraph" | "replace_plain_range" => Some(
                    request.content.as_deref().ok_or("Provide the visible draft text.")?
                ),
                _ => None,
            };
            let literal = request.inline_origin.as_ref().is_some_and(|origin| origin.literal_punctuation == Some(true));
            let edit = texloom_core::inline_flow::project_inline_flows(&request.sources, &request.main)
                .into_iter()
                .filter(|(file, _)| *file == request.file)
                .find_map(|(_, flow)| {
                    let flow = if literal {
                        texloom_core::inline_flow::literal_inline_flow(source, &flow)?
                    } else {
                        flow
                    };
                    if split {
                        texloom_core::inline_flow::split_plain_paragraph(source, &flow, &selection, replacement?)
                    } else {
                        texloom_core::inline_flow::edit_inline_paragraph_selection(source, &flow, &selection, replacement)
                    }
                })
                .ok_or("The edit needs a mapped selection in plain prose.")?;
            if request.content.as_deref() != Some(edit.visible.as_str()) {
                return Err("The resulting text does not match the selected edit.".into());
            }
            let inserted = edit
                .source
                .get(edit.replacement.clone())
                .ok_or("Missing inline replacement")?;
            texloom_core::literal_text::validate_generated_inline_commands(
                document,
                source,
                selection.start,
                [inserted],
            )?;
            exact_range_crosses_line_boundary = edit.crosses_line_boundary && edit.split_offsets.is_none();
            if let Some((left, right)) = edit.split_offsets {
                split_ranges = Some((edit.after.start..left, right..edit.after.end));
            }
            let before = if let Some(origin) = request.inline_origin.as_ref().filter(|origin| origin.delete_end_page.is_some()) {
                let end = origin.delete_end_page.unwrap();
                let [first, last] = edit.before_paragraphs.as_slice() else {
                    return Err("A page-boundary deletion needs two adjacent ordinary paragraphs.".into());
                };
                if origin.page.checked_add(1) != Some(end) {
                    return Err("A page-boundary deletion needs consecutive PDF pages.".into());
                }
                let first_marker = format!("{}-start", request.id);
                let last_marker = format!("{}-end", request.id);
                let probe = mark_text_ranges(request, source, &[
                    (last.clone(), last_marker.as_str()), (first.clone(), first_marker.as_str()),
                ], true)?;
                delete_markers = Some([format!("Texloom_{first_marker}"), format!("Texloom_{last_marker}")]);
                probe
            } else {
                mark_inline_flow(request, source, edit.before, None, false, false)?
            };
            (edit.source, edit.after, Some(before))
        }
        "insert_inline_continuation" if request.plain && request.literal_edits.is_none()
            && request.spacing_edits.is_none() =>
        {
            let [start, end] = request.selection.ok_or("Select a passage in the PDF.")?;
            let projection = EditorProjection::new(source);
            let range = projection.source_offset(start).map_err(fail)?..projection.source_offset(end).map_err(fail)?;
            if request.expected.is_none() || source.get(range.clone()) != request.expected.as_deref() {
                return Err("The selected passage changed. Select it again.".into());
            }
            let flow = texloom_core::inline_flow::project_inline_flows(&request.sources, &request.main)
                .into_iter().filter(|(file, _)| *file == request.file)
                .find_map(|(_, flow)| {
                    if flow.range == range { Some(flow) }
                    else { texloom_core::inline_flow::inline_paragraph_range(source, &flow, range.clone()) }
                }).ok_or("Select a uniquely mapped passage.")?;
            heading = flow.heading;
            list_item = flow.list_item;
            continuation = Some(range.clone());
            numbered_continuation =
                texloom_core::inline_flow::is_editable_numbered_tail(source, &flow);
            let (updated, body) =
                texloom_core::inline_flow::insert_inline_continuation_in_document(
                    source,
                    document,
                    &flow,
                    request
                        .content
                        .as_deref()
                        .ok_or("Type the new paragraph or item.")?,
                )?;
            (
                updated,
                body,
                Some(mark_inline_flow(
                    request, source, range, heading, list_item, false,
                )?),
            )
        }
        "edit_plain_flow" | "split_bullet_item" | "insert_inline_soft_break" if request.plain
            && request.literal_edits.is_none() && request.spacing_edits.is_none() =>
        {
            let [start, end] = request.selection.ok_or("Select the text to edit")?;
            let projection = EditorProjection::new(source);
            let range = projection.source_offset(start).map_err(fail)?
                ..projection.source_offset(end).map_err(fail)?;
            let old = request.expected.as_deref().ok_or("Missing selected text")?;
            if source.get(range.clone()) != Some(old) {
                return Err("The selected source changed. Select it again.".into());
            }
            let flow = texloom_core::inline_flow::project_inline_flows(&request.sources,&request.main).into_iter()
                .filter(|(file,_)|*file==request.file)
                .find_map(|(_,flow)| {
                    if flow.range==range {Some(flow)}
                    else {texloom_core::inline_flow::inline_paragraph_range(source,&flow,range.clone())}
                })
                .or_else(|| texloom_core::inline_flow::project_inline_fragments(&request.sources, &request.main)
                    .into_iter()
                    .find(|(file, flow)| *file == request.file && flow.range == range)
                    .map(|(_, flow)| flow))
                .ok_or("Select a current inline text flow with a unique project file")?;
            let flow = if request.inline_origin.as_ref().is_some_and(|origin| origin.literal_punctuation == Some(true)) {
                texloom_core::inline_flow::literal_inline_flow(source, &flow)
                    .ok_or("The selected literal punctuation changed. Select it again.")?
            } else {
                flow
            };
            let (updated, new_range) = match (&request.inline_format, request.content.as_deref()) {
                (None, Some(draft)) if request.action == "split_bullet_item" => {
                    texloom_core::inline_flow::split_inline_bullet_in_document(
                        source, document, &flow, draft,
                    )?
                }
                (None, Some(draft)) if request.action == "insert_inline_soft_break" => {
                    texloom_core::inline_flow::insert_inline_soft_break_in_document(
                        source, document, &flow, draft,
                    )?
                }
                (None, Some(draft)) => texloom_core::inline_flow::edit_inline_flow_in_document(
                    source, document, &flow, draft,
                )?,
                (Some(format), None) => {
                    let visible = EditorProjection::new(&flow.text);
                    let selection = visible.source_offset(format.start).map_err(fail)?
                        ..visible.source_offset(format.end).map_err(fail)?;
                    let (updated, updated_range, rule) =
                        texloom_core::inline_flow::plan_inline_format_in_document(
                            source,
                            document,
                            &flow,
                            selection,
                            format.style.as_str(),
                        )?;
                    underline = rule.map(|rule| (rule, range.clone()));
                    (updated, updated_range)
                }
                _ => return Err("Choose either a text edit or a style change.".into()),
            };
            heading = flow.heading;
            list_item = flow.list_item;
            // titlesec can draw a rule with the title. Mark only the title text
            // there so the rule remains outside the edited passage.
            let decorated = heading.is_some() && request.inline_format.is_none()
                && texloom_core::uses_package(document, "titlesec");
            fragment = flow.fragment || decorated;
            let current_rule = underline.as_ref().and_then(|(rule, _)| (!rule.added).then_some(&rule.range));
            let before_rules = texloom_core::inline_flow::inline_underline_ranges(source, range.clone())?;
            let after_rules = texloom_core::inline_flow::inline_underline_ranges(&updated, new_range.clone())?;
            let new_rule = underline.as_ref().and_then(|(rule, _)| rule.added.then_some(&rule.range));
            retained_rules = before_rules.iter().filter(|rule| Some(*rule) != current_rule).count();
            if retained_rules != after_rules.iter().filter(|rule| Some(*rule) != new_rule).count() {
                return Err("This edit would alter the existing underline commands.".into());
            }
            let before = if retained_rules > 0 || underline.is_some() {
                mark_underline_flow(request, source, range, current_rule.cloned(), list_item)?
            } else {
                mark_inline_flow(request, source, range, heading, list_item, fragment)?
            };
            (updated, new_range, Some(before))
        }
        "replace_source" | "move_source" => {
            let [start, end] = request.selection.ok_or("Select the text to edit")?;
            let projection = EditorProjection::new(source);
            let range = projection.source_offset(start).map_err(fail)?
                ..projection.source_offset(end).map_err(fail)?;
            let expected = request.expected.as_deref().ok_or("Missing selected text")?;
            if source.get(range.clone()) != Some(expected) {
                return Err("The selected source changed. Select it again.".into());
            }
            let before_probe = mark_text_range(request, source, range.clone())?;
            if request.action == "move_source" {
                if request.content.is_some() || request.literal_edits.is_some() || request.spacing_edits.is_some() {
                    return Err("Change text and position in separate operations".into());
                }
                let move_text = if expected.contains("\\\\") {
                    texloom_core::position_text_group
                } else {
                    texloom_core::position_text_range
                };
                let (updated, range, dx, dy) = move_text(source, range, dx, dy, document)?;
                if dx == 0.0 && dy == 0.0 {
                    return Err("The text position is unchanged".into());
                }
                displacement = Some((dx, dy));
                (updated, range, Some(before_probe))
            } else {
                let replacement = match request.content.as_deref() {
                    None => preview_edit_parameters_in_source(
                        expected, expected, document,
                        request.literal_edits.as_deref().unwrap_or(&[]),
                        request.spacing_edits.as_deref().unwrap_or(&[]),
                        (source, range.start),
                    )?,
                    Some(text) if request.literal_edits.is_none() && request.spacing_edits.is_none() => {
                        if request.plain {
                            texloom_core::replace_plain_text_in_source(
                                expected,
                                text,
                                document,
                                source,
                                range.start,
                            )?
                        } else {
                            text.to_owned()
                        }
                    }
                    Some(_) => return Err("Choose either a text edit or parameter changes".into()),
                };
                if replacement == expected {
                    return Err("The source is unchanged".into());
                }
                let new_range = range.start..range.start + replacement.len();
                let mut updated = source.clone();
                updated.replace_range(range, &replacement);
                (updated, new_range, Some(before_probe))
            }
        }
        _ => return Err("Unsupported direct text operation".into()),
    };
    let mut paired_after_markers = None;
    let after_probe = if let Some((left, right)) = split_ranges {
        let first = format!("{}-first", request.id);
        let second = format!("{}-second", request.id);
        let probe = mark_text_ranges(request, &updated, &[(right, &second), (left, &first)], true)?;
        paired_after_markers = Some([format!("Texloom_{first}"), format!("Texloom_{second}")]);
        Some(probe)
    } else if let Some(previous) = &continuation {
        let first = format!("{}-previous", request.id);
        let second = format!("{}-new", request.id);
        let probe = if list_item {
            let tagged = texloom_core::inline_flow::mark_list_item_probe(&updated, range.clone(), &second)?;
            prepare_text_probe(request, texloom_core::inline_flow::mark_list_item_probe(&tagged, previous.clone(), &first)?)?
        } else if let Some(heading) = heading {
            let mut tagged = texloom_core::wrap_text_object(
                &updated, range.clone(), &second, 0.0, 0.0, document,
            )?;
            tagged.insert_str(range.start, r"\leavevmode ");
            prepare_text_probe(request, texloom_core::inline_flow::mark_heading_probe(
                &tagged, heading, previous.end, &first,
            )?)?
        } else {
            mark_text_ranges(request, &updated, &[(range.clone(), &second), (previous.clone(), &first)], true)?
        };
        paired_after_markers = Some([format!("Texloom_{first}"), format!("Texloom_{second}")]);
        Some(probe)
    } else if retained_rules > 0 || underline.is_some() {
        let new_rule = underline.as_ref().and_then(|(rule, _)| rule.added.then(|| rule.range.clone()));
        Some(mark_underline_flow(request, &updated, range.clone(), new_rule, list_item)?)
    } else if matches!(request.action.as_str(), "edit_plain_flow" | "split_bullet_item" | "join_bullet_items" | "insert_inline_soft_break" | "delete_plain_range" | "replace_plain_range" | "split_plain_paragraph") {
        if request.content.as_deref().is_some_and(|draft| draft.trim().is_empty())
            && !heading.is_some_and(|heading| heading.numbered)
        {
            None
        } else {
            Some(mark_inline_flow(request, &updated, range.clone(), heading, list_item, fragment)?)
        }
    } else {
        Some(mark_text_range(request, &updated, range.clone())?)
    };
    let underline = underline.map(|(rule, old_range)| -> Result<_> {
        let (styled, passage) = if rule.added { (&updated, range) } else { (source, old_range) };
        let marked = texloom_core::inline_flow::mark_inline_underline_reference(
            styled, passage, &request.id, rule.range, list_item,
        )?;
        Ok(UnderlineProofSources { added: rule.added, reference: prepare_text_probe(request, marked)? })
    }).transpose()?;
    let mut sources = request.sources.clone();
    sources.insert(request.file.clone(), updated);
    let heading_format = heading.filter(|_| request.inline_format.is_some()).map(|heading| heading.numbered);
    let bullet_labels = match request.action.as_str() {
        "split_bullet_item" => Some((1, 2)),
        "join_bullet_items" => Some((2, 1)),
        _ => None,
    };
    Ok(DirectTextPlan { sources, source_patch, before_probe, after_probe, displacement, list_item, underline, retained_rules, heading_format, bullet_labels, exact_range_crosses_line_boundary, delete_markers, paired_after_markers, preserve_first_target: continuation.is_some(), numbered_continuation })
}

pub(super) struct ReorderPlan {
    pub(super) intent: IntentPlan,
    pub(super) sources: BTreeMap<String, String>,
    pub(super) before_probe: BTreeMap<String, String>,
    pub(super) after_probe: BTreeMap<String, String>,
    pub(super) original_order: Vec<String>,
    pub(super) new_order: Vec<usize>,
    pub(super) starts_after_heading: bool,
    pub(super) list_items: bool,
}

pub(super) fn plan_paragraph_reorder(request: &ObjectEditRequest) -> Result<ReorderPlan> {
    let session = request_source_session(request)?;
    plan_paragraph_reorder_with_session(request, &session)
}

pub(super) fn plan_paragraph_reorder_with_session(
    request: &ObjectEditRequest,
    session: &Session,
) -> Result<ReorderPlan> {
    use texloom_core::document::intent::ParagraphPosition;
    relative(&request.main)?;
    relative(&request.file)?;
    if request.file != request.main && request.neighbor.is_some() {
        return Err("Reorder currently supports neighboring paragraphs in the main LaTeX file".into());
    }
    if request.content.is_some() || request.literal_edits.is_some() || request.spacing_edits.is_some()
        || request.inline_origin.is_some() || request.inline_format.is_some()
        || request.dx.unwrap_or(0.0) != 0.0 || request.dy.unwrap_or(0.0) != 0.0
    {
        return Err("Reorder paragraphs separately from text, formatting, and position changes".into());
    }
    let source = session.sources().get(&request.file).ok_or("The reorder source file is missing")?;
    let editor = EditorProjection::new(source);
    let source_range = |range: Option<[usize; 2]>| -> Result<std::ops::Range<usize>> {
        let [start, end] = range.ok_or("Select two paragraphs to reorder")?;
        Ok(editor.source_offset(start).map_err(fail)?..editor.source_offset(end).map_err(fail)?)
    };
    let target = source_range(request.selection)?;
    let projection = session.source_projection(&request.file).map_err(fail)?;
    let reference = |range: &std::ops::Range<usize>| {
        projection.regions().iter().enumerate().find_map(|(index, region)| {
            (region.range() == *range).then(|| projection.entity_reference(index)).flatten()
        }).ok_or("Reorder requires two complete plain paragraphs")
    };
    let position = if request.before_neighbor { ParagraphPosition::Before } else { ParagraphPosition::After };
    let (plan, list) = if request.neighbor.is_none() && request.expected.is_none() {
        session.plan_adjacent_document_order(&request.file, target, position)
            .map_err(|_| "Choose text within one plain paragraph or list item with a compatible neighbor in the same file.")?
    } else {
        let neighbor = source_range(request.neighbor)?;
        if source.get(target.clone()) != request.expected.as_deref() {
            return Err("The selected paragraph changed. Select it again.".into());
        }
        let plan = session.plan_visual_paragraph_order(&reference(&target)?, &reference(&neighbor)?, position)
            .map_err(|_| "Reorder requires an uninterrupted run of up to eight plain paragraphs")?;
        (plan, false)
    };
    if !plan.intent.changed() {
        return Err("The paragraphs already have the requested source order or identical text".into());
    }
    let sources = plan.intent.candidate_sources(session).map_err(fail)?;
    let names: Vec<_> = (0..plan.original.len()).map(|index| format!("{}-{index}", request.id)).collect();
    let before_ranges: Vec<_> = plan.original.iter().zip(&names).rev()
        .map(|(range, name)| (range.clone(), name.as_str())).collect();
    let after_ranges: Vec<_> = plan.reordered.iter().rev()
        .map(|(index, range)| (range.clone(), names[*index].as_str())).collect();
    let mark = |text: &str, ranges: &[(std::ops::Range<usize>, &str)]| {
        if !list {
            return mark_text_ranges(request, text, ranges, true);
        }
        let mut marked = text.to_owned();
        for (range, id) in ranges {
            marked = texloom_core::wrap_list_probe(&marked, range.clone(), id, &request.sources[&request.main])?;
        }
        prepare_text_probe(request, marked)
    };
    let before_probe = mark(source, &before_ranges)?;
    let after_probe = mark(&sources[&request.file], &after_ranges)?;
    let starts_after_heading = projection.follows_standalone_heading(plan.original[0].start);
    Ok(ReorderPlan {
        intent: plan.intent,
        sources, before_probe, after_probe, starts_after_heading, list_items: list,
        original_order: names.into_iter().map(|name| format!("Texloom_{name}")).collect(),
        new_order: plan.reordered.into_iter().map(|(index, _)| index).collect(),
    })
}

pub fn plan_object_edit(mut request: ObjectEditRequest) -> Result<ObjectPlan> {
    if request.action == "reorder_paragraph" {
        let plan = plan_paragraph_reorder(&request)?;
        return Ok(ObjectPlan {
            sources: plan.sources, object_id: request.id, file: request.file, operation: request.action,
        });
    }
    if matches!(request.action.as_str(), "replace_source" | "append_paragraph" | "move_source" | "edit_plain_flow" | "split_bullet_item" | "join_bullet_items" | "insert_inline_soft_break" | "delete_plain_range" | "replace_plain_range" | "split_plain_paragraph" | "insert_inline_continuation") {
        let plan = plan_direct_text(&request)?;
        return Ok(ObjectPlan {
            sources: plan.sources, object_id: request.id, file: request.file, operation: request.action,
        });
    }
    relative(&request.main)?;
    relative(&request.file)?;
    let source = request
        .sources
        .get(&request.file)
        .ok_or("Source file is not in this project")?;
    let document = request
        .sources
        .get(&request.main)
        .ok_or("Main document is missing")?;
    if source.len() > 4_000_000 || request.sources.len() > MAX_FILES {
        return Err("Project source exceeds supported limits".into());
    }
    let updated = match request.action.as_str() {
        "wrap" | "probe_paragraph" => {
            let [start, end] = request.selection.ok_or("Select text before moving it")?;
            let projection = texloom_core::document::projection::EditorProjection::new(source);
            let range = projection.source_offset(start).map_err(fail)?
                ..projection.source_offset(end).map_err(fail)?;
            if source.get(range.clone()) != request.expected.as_deref() {
                return Err("The selected source has changed; select it again".into());
            }
            if request.action == "probe_paragraph" {
                let sources = mark_text_ranges(&request, source, &[(range, &request.id)], true)?;
                return Ok(ObjectPlan {
                    sources, object_id: request.id, file: request.file, operation: request.action,
                });
            }
            let content_start = range.start;
            let wrapped = texloom_core::wrap_text_object(
                source,
                range,
                &request.id,
                request.dx.unwrap_or(0.0),
                request.dy.unwrap_or(0.0),
                document,
            )?;
            if request.literal_edits.is_some() || request.spacing_edits.is_some() {
                let content = request
                    .expected
                    .as_deref()
                    .ok_or("Missing expected content")?;
                let updated = preview_edit_parameters_in_source(
                    content,
                    content,
                    document,
                    request.literal_edits.as_deref().unwrap_or(&[]),
                    request.spacing_edits.as_deref().unwrap_or(&[]),
                    (source, content_start),
                )?;
                texloom_core::update_text_object(
                    &wrapped,
                    &request.id,
                    None,
                    None,
                    Some(&updated),
                    document,
                )?
            } else if let Some(value) = request.content.as_deref() {
                let object = texloom_core::text_objects(&wrapped)?
                    .into_iter()
                    .find(|o| o.id == request.id)
                    .ok_or("Object is missing")?;
                let content = if request.plain {
                    texloom_core::replace_plain_text_in_source(
                        &object.content,
                        value,
                        document,
                        source,
                        content_start,
                    )?
                } else {
                    value.into()
                };
                texloom_core::update_text_object(
                    &wrapped,
                    &request.id,
                    None,
                    None,
                    Some(&content),
                    document,
                )?
            } else {
                wrapped
            }
        }
        "move" => texloom_core::update_text_object(
            source,
            &request.id,
            request.dx,
            request.dy,
            None,
            document,
        )?,
        "edit" => {
            if request.literal_edits.is_some() || request.spacing_edits.is_some() {
                let object = texloom_core::text_objects(source)?
                    .into_iter()
                    .find(|o| o.id == request.id)
                    .ok_or("Object is missing")?;
                let updated = preview_edit_parameters_in_source(
                    &object.content,
                    request
                        .expected
                        .as_deref()
                        .ok_or("Missing expected content")?,
                    document,
                    request.literal_edits.as_deref().unwrap_or(&[]),
                    request.spacing_edits.as_deref().unwrap_or(&[]),
                    (source, object.arguments[3].start),
                )?;
                let mut source = source.clone();
                source.replace_range(object.arguments[3].clone(), &updated);
                source
            } else {
                let value = request
                    .content
                    .as_deref()
                    .ok_or("Enter the object's text")?;
                let content = if request.plain {
                    let object = texloom_core::text_objects(source)?
                        .into_iter()
                        .find(|o| o.id == request.id)
                        .ok_or("Object is missing")?;
                    texloom_core::replace_plain_text_in_source(
                        &object.content,
                        value,
                        document,
                        source,
                        object.arguments[3].start,
                    )?
                } else {
                    value.into()
                };
                texloom_core::update_text_object(
                    source,
                    &request.id,
                    None,
                    None,
                    Some(&content),
                    document,
                )?
            }
        }
        "detach" => texloom_core::unwrap_text_object(source, &request.id)?,
        _ => return Err("Unsupported text-object operation".into()),
    };
    request.sources.insert(request.file.clone(), updated);
    let main = request
        .sources
        .get(&request.main)
        .ok_or("Main document is missing")?;
    request
        .sources
        .insert(request.main, texloom_core::ensure_objects_package(main)?);
    prepare_object_style(&mut request.sources)?;
    let mut ids = std::collections::HashSet::new();
    for (name, source) in &request.sources {
        if name.ends_with(".tex") {
            for object in texloom_core::text_objects(source)? {
                if !ids.insert(object.id) {
                    return Err("Text object IDs must be unique across the project".into());
                }
            }
        }
    }
    Ok(ObjectPlan {
        sources: request.sources,
        object_id: request.id,
        file: request.file,
        operation: request.action,
    })
}

impl Backend {
    pub fn resolve_text_selection(
        &self,
        project: &str,
        revision: u64,
        id: &str,
        page: usize,
        points: Vec<SelectionPoint>,
        candidate: usize,
    ) -> Result<ResolvedSelection> {
        if points.is_empty() || points.len() > 64 || candidate >= 16 {
            return Err("Select between one and 64 visible text lines".into());
        }
        self.verify_project_build(project, revision, id, true)?;
        let current = self.document_snapshot(project)?;
        if current.revision != revision {
            return Err("Compile the current source before selecting layout text".into());
        }
        let started = Instant::now();
        let build = self
            .builds
            .lock()
            .map_err(fail)?
            .get(id)
            .cloned()
            .ok_or("Compile the document first")?;
        let document =
            fs::read_to_string(build.directory.join(relative(&build.main)?)).map_err(fail)?;
        let mut file: Option<String> = None;
        let mut source = String::new();
        let mut lines = Vec::new();
        for point in points {
            if started.elapsed() > Duration::from_secs(15) {
                return Err(
                    "Selection mapping exceeded its time limit. Use source editing.".into(),
                );
            }
            let location = self.inverse(id, page, point.x, point.y)?;
            if file.as_ref().is_some_and(|name| name != &location.file) {
                return Err("A text group must come from one source file".into());
            }
            if file.is_none() {
                source = fs::read_to_string(build.directory.join(relative(&location.file)?))
                    .map_err(fail)?;
                if current.sources.get(&location.file) != Some(&source) {
                    return Err("The mapped source is not a current editable project file".into());
                }
                file = Some(location.file.clone());
            }
            lines.push(location.line);
        }
        // Validation uses the main preamble for simple macros in included files.
        let unit = texloom_core::resolve_selection_hint(&source, &lines, &document, candidate)?;
        texloom_core::validate_movable_text(&unit.content, &document)?;
        let plain_text = texloom_core::plain_text_preview(&unit.content, &document);
        if started.elapsed() > Duration::from_secs(15) {
            return Err("Selection mapping exceeded its time limit. Use source editing.".into());
        }
        self.verify_project_build(project, revision, id, true)?;
        if self.document_snapshot(project)?.revision != revision {
            return Err("The source changed during selection mapping".into());
        }
        let file = file.ok_or("No source file was found")?;
        let projection = texloom_core::document::projection::EditorProjection::new(&source);
        Ok(ResolvedSelection {
            schema: 1,
            unit_id: format!("{id}:{file}:{}:{}", unit.range.start, unit.range.end),
            build_id: id.into(),
            revision: build.revision,
            file,
            start: projection.editor_offset(unit.range.start).map_err(fail)?,
            end: projection.editor_offset(unit.range.end).map_err(fail)?,
            expected_source: source,
            first_line: unit.first_line,
            last_line: unit.last_line,
            kind: unit.kind.into(),
            content: unit.content,
            plain_text,
            rectangles: Vec::new(),
        })
    }
}

// Upgrade only an exact generated legacy file; never replace customized styles.
fn prepare_object_style(sources: &mut BTreeMap<String, String>) -> Result<()> {
    if let Some(existing) = sources.get("texloom-objects.sty") {
        let normalized = existing.replace("\r\n", "\n");
        if normalized == OBJECT_STYLE.replace("\r\n", "\n") { return Ok(()); }
        if normalized != LEGACY_OBJECT_STYLE.replace("\r\n", "\n") {
            return Err("This project has a customized texloom-objects.sty. Its contents were kept; review its version before visual editing.".into());
        }
    }
    sources.insert("texloom-objects.sty".into(), OBJECT_STYLE.into());
    Ok(())
}
#[cfg(test)]
mod object_style_migration_tests {
    use super::*;
    #[test]
    fn exact_legacy_style_upgrades_without_changing_other_sources() {
        let mut sources = BTreeMap::from([("main.tex".into(), "UNCHANGED".into()), ("texloom-objects.sty".into(), LEGACY_OBJECT_STYLE.into())]);
        prepare_object_style(&mut sources).unwrap();
        assert_eq!(sources["main.tex"], "UNCHANGED"); assert_eq!(sources["texloom-objects.sty"], OBJECT_STYLE);
    }
    #[test]
    fn customized_style_is_retained_and_refused() {
        let custom = format!("{LEGACY_OBJECT_STYLE}\n% owner customization\n");
        let mut sources = BTreeMap::from([("texloom-objects.sty".into(), custom.clone())]);
        assert!(prepare_object_style(&mut sources).is_err()); assert_eq!(sources["texloom-objects.sty"], custom);
    }
    #[test]
    fn current_style_with_different_line_endings_is_not_rewritten() {
        let current = OBJECT_STYLE.replace("\r\n", "\n").replace("\n", "\r\n");
        let mut sources = BTreeMap::from([("texloom-objects.sty".into(), current.clone())]);
        prepare_object_style(&mut sources).unwrap(); assert_eq!(sources["texloom-objects.sty"], current);
    }
}
