use super::*;
use serde_json::json;
use texloom_build::snapshot::Receipt;

mod fragment_workflow;
mod picture_workflow;

fn external_engine(engine: &str) -> Command {
    let mut command = Command::new(find_program(engine).unwrap());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // Match the app's console policy while running directly in the saved project.
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

struct Fixture {
    root: PathBuf,
    backend: Backend,
}
impl Fixture {
    fn new(source: &str) -> Self {
        let root =
            std::env::temp_dir().join(format!("texloom-layout-gate-{}", Uuid::new_v4().simple()));
        let project = root.join("project");
        fs::create_dir_all(&project).unwrap();
        fs::write(root.join("compiler"), b"test compiler identity").unwrap();
        fs::write(project.join("main.tex"), source).unwrap();
        // Source-receipt checks must also handle unchanged binary assets.
        fs::write(project.join("image.png"), b"fixture asset").unwrap();
        let backend = Backend::new(root.join("app"));
        backend.documents.lock().unwrap().insert(
            "project".into(),
            document::DocumentSlot::new(sources(source), "main.tex".into()).unwrap(),
        );
        backend
            .projects
            .lock()
            .unwrap()
            .insert("project".into(), project);
        Self { root, backend }
    }
    fn build(
        &self,
        sources: &Sources,
        revision: u64,
        pdf: &[u8],
        job: Option<&Lease>,
    ) -> (String, Arc<Build>) {
        let id = Uuid::new_v4().simple().to_string();
        let mut receipt = Receipt::capture(
            &self.root.join("project"),
            &self.root.join(&id),
            "main.tex",
            sources,
            &BTreeMap::from([
                ("texloom-objects.sty".into(), OBJECT_STYLE.into()),
            ]),
            &self.root.join("compiler"),
        )
        .unwrap();
        fs::write(receipt.directory.join(".out/preview.pdf"), pdf).unwrap();
        receipt.seal_outputs().unwrap();
        let build = Arc::new(Build {
            directory: receipt.directory.clone(),
            compiler: receipt.compiler.path.clone(),
            project_id: "project".into(),
            main: "main.tex".into(),
            revision,
            receipt,
            eligible: true,
            purpose: "visual".into(),
            cancel: job.map(|l| l.cancel.clone()).unwrap_or_default(),
            sequence: job.map(|l| l.id).unwrap_or(0),
            bytes: pdf.len() as u64,
            inline_probe: Default::default(),
        });
        self.backend
            .builds
            .lock()
            .unwrap()
            .insert(id.clone(), build.clone());
        (id, build)
    }
    fn request(&self, action: &str) -> ObjectEditRequest {
        serde_json::from_value(
            json!({"sources":self.backend.document_snapshot("project").unwrap().sources,
            "main":"main.tex","file":"main.tex","action":action,"id":"sig","dx":3,"dy":8}),
        )
        .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.backend.documents.get_mut().unwrap().clear();
        fs::remove_dir_all(&self.root).unwrap();
    }
}
fn sources(source: &str) -> Sources {
    BTreeMap::from([("main.tex".into(), source.into())])
}
fn document() -> &'static str {
    "\\documentclass{article}\n\\usepackage{texloom-objects}\n\\begin{document}\nBefore\n\n\\TexloomObject{sig}{0}{0}{First\\\\[2pt]Second}\n\nNeighbor\n\\end{document}\n"
}
fn result(id: &str) -> CompileResult {
    CompileResult {
        ok: true,
        build_id: id.into(),
        revision: 1,
        pdf: vec![],
        objects: vec![],
        log: String::new(),
        engine: "pdflatex".into(),
        seconds: 0.,
        verification_eligible: true,
        passes: 2,
        diagnostics: vec![],
        job_id: 1,
    }
}
fn compile_request(sources: Sources) -> CompileRequest {
    CompileRequest {
        project_id: "project".into(),
        main: "main.tex".into(),
        sources,
        engine: "auto".into(),
        revision: 1,
        purpose: "visual".into(),
    }
}

fn positioned_move(request: &ObjectEditRequest) -> VisualOperation {
    VisualOperation::MovePositionedObject {
        file: request.file.clone(),
        id: request.id.clone(),
        dx: request.dx.unwrap(),
        dy: request.dy.unwrap(),
    }
}

#[test]
fn native_plan_rejects_forged_candidates_sources_profiles_and_baselines() {
    let f = Fixture::new(document());
    let current = f.backend.document_snapshot("project").unwrap();
    let (baseline, _) = f.build(&current.sources, 0, b"PDF", None);
    let request = f.request("move");
    let proposed = visual::plan_object_edit(request.clone()).unwrap().sources;
    assert!(f
        .backend
        .document_prepare_visual(
            "project",
            0,
            proposed.clone(),
            &baseline,
            Some(positioned_move(&request))
        )
        .is_ok());
    let mut forged = proposed.clone();
    forged.get_mut("main.tex").unwrap().push_str("% unrelated");
    assert!(f
        .backend
        .document_prepare_visual(
            "project",
            0,
            forged,
            &baseline,
            Some(positioned_move(&request))
        )
        .is_err());
    let mut stale = request.clone();
    stale
        .sources
        .get_mut("main.tex")
        .unwrap()
        .push_str("% stale");
    assert!(f
        .backend
        .document_prepare_visual(
            "project",
            0,
            proposed.clone(),
            &baseline,
            Some(VisualOperation::Text { request: stale })
        )
        .is_err());
    assert!(f.backend.document_prepare_visual(
        "project", 0, proposed.clone(), &baseline, Some(VisualOperation::Text { request: request.clone() }),
    ).err().unwrap().contains("positioned object movement operation"));
    let mut wrong_main = request;
    wrong_main.main = "other.tex".into();
    assert!(f
        .backend
        .document_prepare_visual(
            "project",
            0,
            proposed.clone(),
            &baseline,
            Some(VisualOperation::Text {
                request: wrong_main
            })
        )
        .is_err());
    assert!(f
        .backend
        .document_prepare_visual("project", 1, proposed.clone(), &baseline, None)
        .is_err());
    let (unrelated, _) = f.build(&sources("Unrelated source"), 0, b"PDF", None);
    assert!(f
        .backend
        .document_prepare_visual(
            "project",
            0,
            proposed,
            &unrelated,
            Some(positioned_move(&f.request("move")))
        )
        .is_err());
    assert_eq!(
        f.backend.document_snapshot("project").unwrap().sources,
        current.sources
    );
    assert!(!f.backend.document_snapshot("project").unwrap().can_undo);
}

#[test]
fn typed_positioned_movement_rejects_mixed_payloads_and_uses_rounded_source_offsets() {
    let request = json!({
        "kind":"move_positioned_object", "file":"main.tex", "id":"sig", "dx":3.126, "dy":-8.495,
    });
    for (field, value) in [
        ("content", json!("Unrelated text")),
        ("selection", json!([0, 10])),
        ("dx", json!(null)),
    ] {
        let mut malformed = request.clone();
        malformed[field] = value;
        assert!(serde_json::from_value::<VisualOperation>(malformed).is_err(), "{field}");
    }
    let f = Fixture::new(document());
    let before = f.backend.document_snapshot("project").unwrap().sources;
    let (_, baseline) = f.build(&before, 0, b"PDF", None);
    let mut preview = f.request("move");
    preview.dx = Some(3.126);
    preview.dy = Some(-8.495);
    let proposed = visual::plan_object_edit(preview).unwrap().sources;
    assert!(!before.contains_key("texloom-objects.sty"));
    assert_eq!(proposed["texloom-objects.sty"], OBJECT_STYLE);
    let moved = object(&proposed, "main.tex", "sig").unwrap();
    let session = Session::new(before, texloom_core::document::Profile {
        main: "main.tex".into(),
        engine: "auto".into(),
    }).unwrap();
    let (plan, _) = Plan::prepare(
        baseline, &session, &proposed, serde_json::from_value(request).unwrap(),
    ).unwrap();
    assert_eq!(moved.dx, 3.13);
    assert!(matches!(plan.policy, Policy::Move { dx, dy, .. } if dx == moved.dx && dy == moved.dy));
}

#[test]
fn selection_probes_cannot_commit_even_with_an_eligible_compiled_pdf() {
    let f = Fixture::new(document());
    let original = f.backend.document_snapshot("project").unwrap();
    let proposed = visual::plan_object_edit(f.request("move")).unwrap().sources;
    let pending = f
        .backend
        .document_prepare("project", 0, proposed.clone())
        .unwrap();
    let (build, _) = f.build(&proposed, 1, b"PDF", None);
    assert!(f
        .backend
        .document_commit("project", &pending.token, &build)
        .err()
        .unwrap()
        .contains("no native"));
    assert_eq!(
        f.backend.document_snapshot("project").unwrap().sources,
        original.sources
    );
    assert!(!f.backend.document_snapshot("project").unwrap().can_undo);
}

#[test]
fn typed_adapter_style_replans_canonical_source_and_rejects_unrelated_intents() {
    use texloom_core::document::Profile;

    let source = "\\documentclass{article}\n\\begin{document}\nQuiet text.\n\\end{document}\n";
    let f = Fixture::new(source);
    let before = f.backend.document_snapshot("project").unwrap().sources;
    let (_, baseline) = f.build(&before, 0, b"PDF", None);
    let session = Session::new(before.clone(), Profile {
        main: "main.tex".into(),
        engine: "auto".into(),
    }).unwrap();
    let start = source.find("Quiet").unwrap();
    let end = start + "Quiet".len();
    let wire = json!({
        "kind": "edit_adapter", "file": "main.tex", "expected_source": source,
        "intent": {"kind": "style", "selection": [start, end], "value": "bold"},
    });
    let planned = super::super::adapters::plan_with_policy(super::super::AdapterRequest {
        sources: before.clone(), main: "main.tex".into(), file: "main.tex".into(),
        expected_source: source.into(), control: None, selection: Some([start, end]),
        key: "style".into(), value: "bold".into(),
    }).unwrap().0.sources;
    assert_eq!(planned["main.tex"], source.replace("Quiet", "\\textbf{Quiet\n}"));
    let (plan, _) = Plan::prepare(
        baseline.clone(), &session, &planned, serde_json::from_value(wire.clone()).unwrap(),
    ).unwrap();
    assert!(matches!(plan.policy, Policy::TextStyle));

    let mut mixed = wire.clone();
    mixed["intent"]["control"] = json!(0);
    assert!(serde_json::from_value::<VisualOperation>(mixed).is_err());

    for (field, value) in [
        ("expected_source", json!("Stale source")),
        ("file", json!("foreign.tex")),
        ("intent", json!({"kind": "style", "selection": [end, start], "value": "bold"})),
        ("intent", json!({"kind": "parameter", "control": 0, "key": "style", "value": "bold"})),
    ] {
        let mut bad = wire.clone();
        bad[field] = value;
        assert!(Plan::prepare(
            baseline.clone(), &session, &planned, serde_json::from_value(bad).unwrap(),
        ).is_err(), "{field}");
    }
    let mut collateral = planned;
    collateral.insert("unrelated.tex".into(), "Unexpected source".into());
    assert!(Plan::prepare(
        baseline, &session, &collateral, serde_json::from_value(wire).unwrap(),
    ).is_err());
}

#[test]
fn a_private_selection_wrapper_cannot_be_planned_as_a_saved_visual_move() {
    let source = "\\documentclass{article}\n\\begin{document}\nFirst\n\\end{document}";
    let f = Fixture::new(source);
    let current = f.backend.document_snapshot("project").unwrap();
    let (_, baseline) = f.build(&current.sources, 0, b"PDF", None);
    let start = source.find("First").unwrap();
    let mut request = f.request("wrap");
    request.selection = Some([start, start + "First".len()]);
    request.expected = Some("First".into());
    request.dx = Some(0.0);
    request.dy = Some(0.0);
    let probe = visual::plan_object_edit(request.clone()).unwrap().sources;
    assert!(probe.contains_key("texloom-objects.sty"));
    let session = Session::new(current.sources, texloom_core::document::Profile {
        main: "main.tex".into(),
        engine: "auto".into(),
    }).unwrap();
    assert!(Plan::prepare(
        baseline, &session, &probe, VisualOperation::Text { request },
    ).is_err());
}

#[test]
fn native_append_rederives_the_exact_patch_and_refuses_forged_or_mixed_payloads() {
    use texloom_core::document::{FileChange, Profile, Replacement, Revision};
    let source = "\u{feff}\\documentclass{article}\r\n\\begin{document}\r\nExisting paragraph.\r\n\\end{document}\r\n";
    let f = Fixture::new(source);
    let current = f.backend.document_snapshot("project").unwrap();
    let (baseline_id, baseline) = f.build(&current.sources, 0, b"PDF", None);
    let session = Session::new(current.sources.clone(), Profile {
        main: "main.tex".into(),
        engine: "auto".into(),
    }).unwrap();
    let wire = json!({
        "sources": current.sources, "main":"main.tex", "file":"main.tex",
        "action":"append_paragraph", "id":"direct-append", "content":"New & text.", "plain":true,
    });
    let request: ObjectEditRequest = serde_json::from_value(wire.clone()).unwrap();
    let planned = visual::plan_object_edit(request.clone()).unwrap().sources;
    let (_, patch) = Plan::prepare(
        baseline, &session, &planned, VisualOperation::Text { request: request.clone() },
    ).unwrap();
    let at = source.find("\\end{document}").unwrap();
    assert_eq!(patch, Some(Patch {
        base: Revision(0),
        files: vec![FileChange::Edit {
            file: "main.tex".into(),
            edits: vec![Replacement {
                range: at..at, expected: String::new(), text: "\r\n\r\nNew \\& text.\r\n\r\n".into(),
            }],
        }],
        profile: None,
    }));
    let mut forged = planned.clone();
    forged.get_mut("main.tex").unwrap().push_str("% collateral edit");
    assert!(f.backend.document_prepare_visual(
        "project", 0, forged, &baseline_id, Some(VisualOperation::Text { request }),
    ).err().unwrap().contains("differs from the native operation plan"));
    for (field, value) in [
        ("neighbor", json!([0, 1])),
        ("before_neighbor", json!(true)),
        ("inline_origin", json!({"page":1, "x":1, "y":1})),
        ("content", json!("one\ntwo")),
    ] {
        let mut malformed = wire.clone();
        malformed[field] = value;
        let request: ObjectEditRequest = serde_json::from_value(malformed).unwrap();
        assert!(visual::plan_object_edit(request.clone()).is_err(), "{field}");
        assert!(f.backend.document_prepare_visual(
            "project", 0, planned.clone(), &baseline_id, Some(VisualOperation::Text { request }),
        ).is_err(), "{field}");
    }
    let snapshot = f.backend.document_snapshot("project").unwrap();
    assert_eq!(snapshot.sources, sources(source));
    assert!(!snapshot.can_undo);
    assert!(f.backend.documents.lock().unwrap()["project"].pending.is_empty());
}

fn text_or_format_operation(request: ObjectEditRequest) -> VisualOperation {
    let Some(format) = request.inline_format else {
        return VisualOperation::Text { request };
    };
    let origin = request.inline_origin.unwrap();
    VisualOperation::FormatInline {
        file: request.file,
        selection: request.selection.unwrap(),
        expected: request.expected.unwrap(),
        format,
        page: origin.page,
        x: origin.x,
        y: origin.y,
        literal_punctuation: origin.literal_punctuation == Some(true),
    }
}

#[test]
fn typed_inline_format_binds_canonical_passage_and_rejects_mixed_fields() {
    let source = "\\documentclass{article}\n\\begin{document}\nA quiet passage.\n\\end{document}\n";
    let fixture = Fixture::new(source);
    let (baseline, _) = fixture.build(&sources(source), 0, b"PDF", None);
    let flow = visual::inline_flows(source).unwrap().remove(0);
    let request: ObjectEditRequest = serde_json::from_value(json!({
        "sources":sources(source), "main":"main.tex", "file":"main.tex",
        "action":"edit_plain_flow", "id":"format", "selection":flow.range,
        "expected":flow.expected, "plain":true,
        "inline_origin":{"page":1,"x":10.0,"y":10.0},
        "inline_format":{"style":"bold","start":2,"end":7},
    })).unwrap();
    let proposed = visual::plan_direct_text(&request).unwrap().sources;
    let wire = serde_json::to_value(text_or_format_operation(request.clone())).unwrap();
    let decode = |value| serde_json::from_value::<VisualOperation>(value);
    for (field, value) in [
        ("content", json!("Replacement")),
        ("sources", json!({"main.tex":"Wrong source"})),
        ("delete_end_page", json!(2)),
        ("selection", json!([1])),
        ("format", json!({"style":"strike","start":2,"end":7})),
    ] {
        let mut invalid = wire.clone();
        invalid[field] = value;
        assert!(decode(invalid).is_err(), "{field}");
    }
    for (field, value) in [("expected", json!("Different passage.")), ("page", json!(0)), ("selection", json!([0, 1]))] {
        let mut invalid = wire.clone();
        invalid[field] = value;
        assert!(fixture.backend.document_prepare_visual(
            "project", 0, proposed.clone(), &baseline, Some(decode(invalid).unwrap()),
        ).is_err(), "{field}");
    }
    assert!(fixture.backend.document_prepare_visual(
        "project", 0, proposed.clone(), &baseline, Some(VisualOperation::Text { request }),
    ).is_err());
    assert!(fixture.backend.document_prepare_visual(
        "project", 0, proposed, &baseline, Some(decode(wire).unwrap()),
    ).is_ok());
    assert_eq!(fixture.backend.document_snapshot("project").unwrap().sources, sources(source));
}

#[test]
fn typed_plain_range_operations_rederive_source_and_reject_mixed_or_stale_inputs() {
    let source = "\\documentclass{article}\n\\begin{document}\nFirst target remains.\n\\end{document}\n";
    let fixture = Fixture::new(source);
    let (baseline, _) = fixture.build(&sources(source), 0, b"PDF", None);
    let point = source.find(" target").unwrap();
    let decode = |value| serde_json::from_value::<VisualOperation>(value);
    for (action, start, expected, content, after) in [
        ("replace_plain_range", point + 1, "target", "First marker remains.", "First marker remains."),
        ("delete_plain_range", point, " target", "First remains.", "First remains."),
        ("split_plain_paragraph", point, " ", "First\ntarget remains.", "First\n\ntarget remains."),
    ] {
        let mut proposed = sources(source);
        proposed.insert("main.tex".into(), source.replace("First target remains.", after));
        let wire = json!({
            "kind":"edit_plain_range", "action":action, "file":"main.tex",
            "selection":[start,start+expected.len()], "expected":expected, "content":content,
            "page":1, "x":20.0, "y":40.0, "literal_punctuation":false,
        });
        for (field, value) in [
            ("action", json!("edit")),
            ("sources", json!(sources(source))),
            ("inline_format", json!({"style":"bold"})),
            ("selection", json!([1])),
        ] {
            let mut wrong = wire.clone();
            wrong[field] = value;
            assert!(decode(wrong).is_err(), "{action} {field}");
        }
        for (field, value) in [
            ("page", json!(0)),
            ("expected", json!("stale")),
            ("content", json!("unproved markup")),
            ("selection", json!([start + 1, start])),
            ("delete_end_page", json!(if action == "delete_plain_range" { 3 } else { 2 })),
        ] {
            let mut wrong = wire.clone();
            wrong[field] = value;
            assert!(fixture.backend.document_prepare_visual(
                "project", 0, proposed.clone(), &baseline, Some(decode(wrong).unwrap()),
            ).is_err(), "{action} {field}");
        }
        assert!(fixture.backend.document_prepare_visual(
            "project", 1, proposed.clone(), &baseline, Some(decode(wire.clone()).unwrap()),
        ).is_err(), "{action} stale revision");
        assert!(fixture.backend.document_prepare_visual(
            "project", 0, proposed, &baseline, Some(decode(wire).unwrap()),
        ).is_ok(), "{action}");
    }
    let snapshot = fixture.backend.document_snapshot("project").unwrap();
    assert_eq!(snapshot.sources, sources(source));
    assert_eq!(snapshot.revision, 0);
    assert!(!snapshot.can_undo);
}

#[test]
fn typed_inline_flow_rederives_current_source_and_rejects_mixed_or_stale_inputs() {
    let passage = "First target remains.";
    let source = format!("\\documentclass{{article}}\n\\begin{{document}}\n{passage}\n\\end{{document}}\n");
    let fixture = Fixture::new(&source);
    let (baseline, _) = fixture.build(&sources(&source), 0, b"PDF", None);
    let start = source.find(passage).unwrap();
    let content = "ZFirst target remains.";
    let proposed = sources(&source.replace(passage, content));
    let decode = serde_json::from_value::<VisualOperation>;
    let wire = json!({
        "kind":"edit_inline_flow", "file":"main.tex", "selection":[start,start+passage.len()],
        "expected":passage, "content":content, "page":1, "x":20.0, "y":40.0,
        "literal_punctuation":false,
    });
    for (field, value) in [
        ("action", json!("move")), ("sources", json!(sources(&source))), ("dx", json!(5)),
        ("inline_format", json!({"start":0,"end":3,"style":"bold"})), ("delete_end_page", json!(2)),
    ] {
        let mut invalid = wire.clone();
        invalid[field] = value;
        assert!(decode(invalid).is_err(), "{field}");
    }
    for (field, value) in [
        ("page", json!(0)), ("selection", json!([start,start])),
        ("selection", json!([start+1,start])), ("expected", json!("Different target remains.")),
        ("content", json!("Another edit.")), ("file", json!("missing.tex")),
    ] {
        let mut invalid = wire.clone();
        invalid[field] = value;
        assert!(fixture.backend.document_prepare_visual(
            "project", 0, proposed.clone(), &baseline, Some(decode(invalid).unwrap()),
        ).is_err(), "{field}");
    }
    assert!(fixture.backend.document_prepare_visual(
        "project", 1, proposed.clone(), &baseline, Some(decode(wire.clone()).unwrap()),
    ).is_err());
    fixture.backend.document_prepare_visual(
        "project", 0, proposed, &baseline, Some(decode(wire).unwrap()),
    ).unwrap();
    let snapshot = fixture.backend.document_snapshot("project").unwrap();
    assert_eq!(snapshot.sources, sources(&source));
    assert_eq!(snapshot.revision, 0);
    assert!(!snapshot.can_undo);
}

fn typed_inline_flow(request: ObjectEditRequest) -> VisualOperation {
    let origin = request.inline_origin.unwrap();
    VisualOperation::EditInlineFlow {
        file: request.file,
        selection: request.selection.unwrap(),
        expected: request.expected.unwrap(),
        content: request.content.unwrap(),
        page: origin.page,
        x: origin.x,
        y: origin.y,
        literal_punctuation: origin.literal_punctuation == Some(true),
    }
}

fn typed_plain_range(request: ObjectEditRequest, action: PlainRangeAction) -> VisualOperation {
    let origin = request.inline_origin.unwrap();
    VisualOperation::EditPlainRange {
        action,
        file: request.file,
        selection: request.selection.unwrap(),
        expected: request.expected.unwrap(),
        content: request.content.unwrap(),
        page: origin.page,
        x: origin.x,
        y: origin.y,
        literal_punctuation: origin.literal_punctuation == Some(true),
        delete_end_page: origin.delete_end_page,
    }
}

fn prepare_test_verifier(f: &mut Fixture) {
    let program = PathBuf::from(
        std::env::var_os("TEXLOOM_PDFIUM_TEST_WORKER").expect("Set checked worker path"),
    );
    let library =
        PathBuf::from(std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set pinned DLL path"));
    f.backend.verifier = Some(
        Worker::new(
            program.clone(),
            Fingerprint::file(&program).unwrap().sha256,
            library,
            f.root.join("evidence"),
        )
        .map_err(fail),
    );
}

#[test]
#[ignore = "requires the explicitly prepared Windows worker and PDFium"]
fn native_approvals_are_one_shot_cancelled_and_rechecked_before_history() {
    let mut f = Fixture::new(document());
    prepare_test_verifier(&mut f);
    let current = f.backend.document_snapshot("project").unwrap();
    let (baseline, _) = f.build(&current.sources, 0, &simple_pdf(0, 0, 180), None);
    let request = f.request("move");
    let proposed = visual::plan_object_edit(request.clone()).unwrap().sources;
    let candidate_pdf = simple_pdf(3, 8, 180);
    let prepared = f
        .backend
        .document_prepare_visual(
            "project",
            0,
            proposed.clone(),
            &baseline,
            Some(positioned_move(&request)),
        )
        .unwrap();
    let lease = f
        .backend
        .scheduler
        .request("project")
        .unwrap()
        .acquire()
        .unwrap();
    let (build_id, build) = f.build(&proposed, 1, &candidate_pdf, Some(&lease));
    let plan = f.backend.documents.lock().unwrap()["project"].pending[&prepared.token]
        .plan
        .clone()
        .unwrap();
    let approval = f
        .backend
        .approve_layout(
            &plan,
            &compile_request(proposed.clone()),
            &result(&build_id),
            &lease,
        )
        .unwrap();
    assert!(approval.check("other", 0, &build_id).is_err());
    assert!(approval.check("project", 1, &build_id).is_err());
    assert!(approval.check("project", 0, "different-build").is_err());
    fs::write(build.directory.join(".out/preview.pdf"), b"TAMPERED").unwrap();
    assert!(approval.check("project", 0, &build_id).is_err());
    fs::write(build.directory.join(".out/preview.pdf"), &candidate_pdf).unwrap();
    lease.cancel.cancel();
    assert!(approval.check("project", 0, &build_id).is_err());
    drop(lease);
    let lease = f
        .backend
        .scheduler
        .request("project")
        .unwrap()
        .acquire()
        .unwrap();
    assert!(f
        .backend
        .approve_layout(
            &plan,
            &compile_request(proposed.clone()),
            &result(&build_id),
            &lease
        )
        .is_err());
    let (build_id, _) = f.build(&proposed, 1, &candidate_pdf, Some(&lease));
    let approval = f
        .backend
        .approve_layout(
            &plan,
            &compile_request(proposed.clone()),
            &result(&build_id),
            &lease,
        )
        .unwrap();
    f.backend
        .documents
        .lock()
        .unwrap()
        .get_mut("project")
        .unwrap()
        .pending
        .get_mut(&prepared.token)
        .unwrap()
        .approval = Some(approval);
    assert!(f
        .backend
        .document_commit("project", &prepared.token, "wrong-build")
        .is_err());
    assert!(matches!(
        f.backend.document_commit_status("project", &prepared.token, &build_id).unwrap(),
        VisualCommitStatus::Unknown
    ));
    let committed = f
        .backend
        .document_commit("project", &prepared.token, &build_id)
        .unwrap();
    assert_eq!(committed.sources, proposed);
    assert!(committed.can_undo);
    let VisualCommitStatus::Committed { token, build_id: recorded_build, from_revision, revision, snapshot } =
        f.backend.document_commit_status("project", &prepared.token, &build_id).unwrap()
    else {
        panic!("the accepted visual commit should have a receipt");
    };
    assert_eq!(token, prepared.token);
    assert_eq!(recorded_build, build_id);
    assert_eq!((from_revision, revision, snapshot.revision), (0, 1, 1));
    assert_eq!(snapshot.sources, proposed);
    for (project, build) in [("other-project", build_id.as_str()), ("project", "wrong-build")] {
        assert!(matches!(
            f.backend.document_commit_status(project, &prepared.token, build).unwrap(),
            VisualCommitStatus::Unknown
        ));
    }
    assert!(f
        .backend
        .document_commit("project", &prepared.token, &build_id)
        .is_err());
    assert_eq!(
        f.backend
            .document_history("project", 1, false)
            .unwrap()
            .sources,
        current.sources
    );
    assert!(matches!(
        f.backend.document_commit_status("project", &prepared.token, &build_id).unwrap(),
        VisualCommitStatus::Unknown
    ), "Undo advances canonical revision beyond the visual receipt");
    assert_eq!(
        f.backend
            .document_history("project", 2, true)
            .unwrap()
            .sources,
        proposed
    );
    assert!(matches!(
        f.backend.document_commit_status("project", &prepared.token, &build_id).unwrap(),
        VisualCommitStatus::Unknown
    ), "Redo restores the bytes without reviving the old receipt");
}

#[test]
fn native_materialization_keeps_the_typed_candidate_on_refusal_and_allows_a_proof() {
    let original = "\\documentclass{article}\r\n\\begin{document}\r\nKeep this paragraph.\r\n\\end{document}\r\n";
    let f = Fixture::new(original);
    let current = f.backend.document_snapshot("project").unwrap();
    let (baseline, _) = f.build(&current.sources, 0, b"PDF", None);
    let make_request = || -> ObjectEditRequest {
        serde_json::from_value(json!({
            "sources": current.sources,
            "main": "main.tex",
            "file": "main.tex",
            "action": "append_paragraph",
            "id": "direct-append",
            "content": "Keep & append.",
            "plain": true,
        })).unwrap()
    };
    let proposed = visual::plan_object_edit(make_request()).unwrap().sources;
    let prepared = f.backend.document_prepare_visual(
        "project", 0, proposed.clone(), &baseline,
        Some(VisualOperation::Text { request: make_request() }),
    ).unwrap();
    assert_eq!(prepared.revision, 1);
    assert!(f.backend.documents.lock().unwrap()["project"].pending[&prepared.token].plan.is_some());
    let mut forged = proposed;
    forged.insert("added.sty".into(), "Unrelated file".into());
    assert!(f.backend.document_prepare_visual(
        "project", 0, forged, &baseline,
        Some(VisualOperation::Text { request: make_request() }),
    ).is_err());
    assert!(f.backend.documents.lock().unwrap()["project"].pending.contains_key(&prepared.token));
    let proof = f.backend.document_prepare_visual(
        "project", 0, current.sources.clone(), &baseline, None,
    ).unwrap();
    assert_eq!(proof.revision, 0);
    let unchanged = f.backend.document_snapshot("project").unwrap();
    assert_eq!(unchanged.sources, current.sources);
    assert_eq!(unchanged.engine, current.engine);
    assert_eq!(unchanged.main, current.main);
    assert!(!unchanged.can_undo);
    let docs = f.backend.documents.lock().unwrap();
    let pending = &docs["project"].pending;
    assert_eq!(pending.len(), 1);
    assert!(pending[&proof.token].plan.is_none());
}

fn simple_pdf(dx: i32, dy: i32, neighbor: i32) -> Vec<u8> {
    let stream=format!("q 1 0 0 1 {dx} {} cm /Texloom_sig BMC BT /F1 12 Tf 20 150 Td (First) Tj ET BT /F1 12 Tf 20 130 Td (Second) Tj ET EMC Q BT /F1 12 Tf {neighbor} 30 Td (Neighbor) Tj ET",-dy);
    let objects=["<< /Type /Catalog /Pages 2 0 R >>".into(),"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),format!("<< /Length {} >>\nstream\n{stream}\nendstream",stream.len())];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![0];
    for (i, o) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{o}\nendobj\n", i + 1).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for offset in offsets.iter().skip(1) {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    pdf
}

#[test]
#[ignore = "requires the explicitly prepared Windows worker and PDFium"]
fn independent_native_movement_approval_refuses_neighbor_drift_and_preserves_history() {
    let mut f = Fixture::new(document());
    prepare_test_verifier(&mut f);
    let current = f.backend.document_snapshot("project").unwrap();
    let (baseline, _) = f.build(&current.sources, 0, &simple_pdf(0, 0, 180), None);
    let request = f.request("move");
    let proposed = visual::plan_object_edit(request.clone()).unwrap().sources;
    let prepared = f
        .backend
        .document_prepare_visual(
            "project",
            0,
            proposed.clone(),
            &baseline,
            Some(positioned_move(&request)),
        )
        .unwrap();
    let lease = f
        .backend
        .scheduler
        .request("project")
        .unwrap()
        .acquire()
        .unwrap();
    let plan = f.backend.documents.lock().unwrap()["project"].pending[&prepared.token]
        .plan
        .clone()
        .unwrap();
    let (bad, _) = f.build(&proposed, 1, &simple_pdf(3, 8, 181), Some(&lease));
    assert!(f
        .backend
        .approve_layout(
            &plan,
            &compile_request(proposed.clone()),
            &result(&bad),
            &lease
        )
        .is_err());
    assert!(f
        .backend
        .document_commit("project", &prepared.token, &bad)
        .is_err());
    assert_eq!(
        f.backend.document_snapshot("project").unwrap().sources,
        current.sources
    );
    assert!(!f.backend.document_snapshot("project").unwrap().can_undo);
    let (good, _) = f.build(&proposed, 1, &simple_pdf(3, 8, 180), Some(&lease));
    let approval = f
        .backend
        .approve_layout(
            &plan,
            &compile_request(proposed.clone()),
            &result(&good),
            &lease,
        )
        .unwrap();
    f.backend
        .documents
        .lock()
        .unwrap()
        .get_mut("project")
        .unwrap()
        .pending
        .get_mut(&prepared.token)
        .unwrap()
        .approval = Some(approval);
    assert_eq!(
        f.backend
            .document_commit("project", &prepared.token, &good)
            .unwrap()
            .sources,
        proposed
    );
    assert_eq!(
        f.backend
            .document_history("project", 1, false)
            .unwrap()
            .sources,
        current.sources
    );
    assert_eq!(fs::read_dir(f.root.join("evidence")).unwrap().count(), 0);
}

#[test]
#[ignore = "requires the explicitly packaged Windows verifier resources"]
fn packaged_worker_is_bound_to_the_program_hash_embedded_in_the_desktop() {
    let f = Fixture::new(document());
    let program = PathBuf::from(
        std::env::var_os("TEXLOOM_PDFIUM_TEST_WORKER").expect("Set checked worker path"),
    );
    let library =
        PathBuf::from(std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set pinned DLL path"));
    let resources = f.root.join("resources");
    let verifier = resources.join("verification");
    fs::create_dir_all(&verifier).unwrap();
    fs::copy(&program, verifier.join("pdfium_worker.exe")).unwrap();
    fs::copy(&library, verifier.join("pdfium.dll")).unwrap();
    assert_eq!(
        option_env!("TEXLOOM_WORKER_SHA256"),
        Some(Fingerprint::file(&program).unwrap().sha256.as_str())
    );
    let backend = Backend::new(f.root.join("packaged-app")).with_verification_resources(resources);
    let (_, build) = f.build(&sources(document()), 0, &simple_pdf(0, 0, 180), None);
    let checked = backend
        .inspect_layout(&build, Some("Texloom_sig"), &Cancellation::default())
        .unwrap();
    assert!(checked.view.glyphs.iter().any(|g| g.target));
    drop(checked);
    use std::io::Write;
    fs::OpenOptions::new()
        .append(true)
        .open(verifier.join("pdfium_worker.exe"))
        .unwrap()
        .write_all(b"changed executable")
        .unwrap();
    assert!(backend
        .inspect_layout(&build, Some("Texloom_sig"), &Cancellation::default())
        .is_err());
    assert_eq!(f.backend.document_snapshot("project").unwrap().revision, 0);
}

#[test]
fn matching_recipe_normalizes_only_the_checked_private_output_directory() {
    let f = Fixture::new(document());
    let (_, a) = f.build(&sources(document()), 0, b"PDF", None);
    let (_, b) = f.build(&sources(document()), 1, b"PDF", None);
    let mut a = (*a).clone();
    let mut b = (*b).clone();
    a.receipt.environment.insert(
        "TEXMFOUTPUT".into(),
        a.directory.join(".out").to_string_lossy().into(),
    );
    b.receipt.environment.insert(
        "TEXMFOUTPUT".into(),
        b.directory.join(".out").to_string_lossy().into(),
    );
    assert!(same_recipe(&a, &b).is_ok());
    b.receipt
        .environment
        .insert("TEXINPUTS".into(), "different-fonts-and-packages".into());
    assert!(same_recipe(&a, &b).is_err());
    b.receipt.environment.remove("TEXINPUTS");
    b.receipt
        .environment
        .insert("TEXMFOUTPUT".into(), f.root.to_string_lossy().into());
    assert!(same_recipe(&a, &b).is_err());
}

#[test]
fn direct_text_plans_keep_packages_out_of_the_candidate_and_refuse_stale_text() {
    let source = "\u{feff}\\documentclass{article}\r\n\\begin{document}\r\nFirst.\r\n\r\nA \\textbf{word}.\r\n\\end{document}\r\n";
    let f = Fixture::new(source);
    let mut request = f.request("replace_source");
    request.sources.insert("custom.sty".into(), "% Keep me".into());
    let projection = EditorProjection::new(source);
    let content = "A \\textbf{word}.";
    let start = source.find(content).unwrap();
    request.selection = Some([
        projection.editor_offset(start).unwrap(),
        projection.editor_offset(start + content.len()).unwrap(),
    ]);
    request.expected = Some(content.into());
    request.dx = None;
    request.dy = None;
    request.literal_edits = Some(vec![LiteralEditRequest { id: 1, text: "phrase & text".into() }]);
    let plan = visual::plan_direct_text(&request).unwrap();
    assert_eq!(plan.sources["main.tex"], source.replace("word", "phrase \\& text"));
    assert_eq!(plan.sources["custom.sty"], "% Keep me");
    assert_eq!(plan.sources.len(), 2);
    assert!(plan.before_probe.unwrap()["main.tex"].contains("\\TexloomObject"));
    assert!(plan.after_probe.unwrap()["main.tex"].contains("\\TexloomObject"));
    request.expected = Some("Stale text".into());
    assert!(visual::plan_direct_text(&request).is_err());
    request.expected = Some(content.into());
    request.dx = Some(1.0);
    assert!(visual::plan_direct_text(&request).is_err());
}

#[test]
fn inline_origin_rejects_overlapping_unrelated_occurrences() {
    let first = verification::Glyph {
        text: "R".into(), page: 0, target: true,
        bounds: verification::Rect { x: 12.0, y: 20.0, width: 6.0, height: 11.0 },
    };
    let mut other = first.clone();
    other.target = false;
    other.bounds.y += 15.0;
    let mut glyphs = [first, other];
    let origin = visual::InlineOrigin { page: 5, x: 11.5, y: 24.0, literal_punctuation: None, delete_end_page: None };
    let evidence = InlineOriginEvidence::from_window(&glyphs, 4).unwrap();
    assert!(evidence.verify(&origin).is_ok());
    let wrong_line = visual::InlineOrigin { y: 39.0, ..origin.clone() };
    assert!(evidence.verify(&wrong_line).is_err());
    let wrong_page = visual::InlineOrigin { page: 6, ..origin.clone() };
    assert!(evidence.verify(&wrong_page).is_err());
    glyphs[1].bounds.y = 21.0;
    glyphs[1].bounds.x = 12.5;
    assert!(InlineOriginEvidence::from_window(&glyphs, 4).unwrap().verify(&origin).unwrap_err().contains("overlaps"));
}

#[test]
fn marked_arabic_inline_origin_requires_a_unique_nearby_base() {
    let glyph = |text: &str, x, y, width, height| verification::Glyph {
        text: text.into(),
        page: 0,
        target: true,
        bounds: verification::Rect { x, y, width, height },
    };
    // PDFium emits the fatha first. Its box does not overlap the visual-left
    // Arabic base enough to identify the row without the mark's owner.
    let mark = glyph("َ", 440.83, 128.58, 1.66, 1.13);
    let owner = glyph("م", 439.38, 130.61, 4.25, 2.73);
    let left = glyph("د", 381.30, 129.19, 2.90, 4.15);
    let targets = [
        mark,
        owner.clone(),
        glyph("A", 412.71, 127.52, 6.66, 7.24),
        glyph("1", 394.40, 127.49, 2.63, 7.27),
        left.clone(),
    ];
    let origin = visual::InlineOrigin {
        page: 5,
        x: left.bounds.x - 3.9,
        y: 131.0,
        literal_punctuation: None,
        delete_end_page: None,
    };
    let evidence = InlineOriginEvidence::from_window(&targets, 4).unwrap();
    assert_eq!(evidence.visual_left.x, left.bounds.x);
    assert!(evidence.verify(&origin).is_ok());
    assert!(evidence.verify(&visual::InlineOrigin { x: origin.x - 0.2, ..origin.clone() }).is_err());

    let mut distant = targets.clone();
    distant[1].bounds.y += 20.0;
    assert!(InlineOriginEvidence::from_window(&distant, 4).is_none());
    let mut competing = targets.to_vec();
    competing.push(owner);
    assert!(InlineOriginEvidence::from_window(&competing, 4).is_none());

    let mut overlapping = targets.to_vec();
    overlapping.push(verification::Glyph { target: false, ..left });
    let evidence = InlineOriginEvidence::from_window(&overlapping, 4).unwrap();
    assert!(evidence.verify(&origin).unwrap_err().contains("overlaps"));
}


#[test]
#[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and the pinned Windows verifier"]
fn inline_caret_real_engine_workflow() {
    let line = "Change red text.";
    let source = format!("\\documentclass{{article}}\n\\pagestyle{{empty}}\n\\begin{{document}}\n{line}\n\n{line}\n\\end{{document}}\n");
    let marker = "selection-1a2b3c4d";
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut f = Fixture::new(&source);
        prepare_test_verifier(&mut f);
        let path = f.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = f.backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = f.backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
        let start = source.find(line).unwrap();
        let end = source.rfind(line).unwrap() + line.len();
        let original = &source[start..end];
        let mut request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources, "main":"main.tex", "file":"main.tex",
            "action":"probe_paragraph", "id":marker, "selection":[start,end], "expected":original,
        })).unwrap();
        let planned = visual::plan_object_edit(request.clone()).unwrap();
        let token = f.backend.document_prepare_visual(id, 0, planned.sources, &baseline.build_id, None).unwrap().token;
        let probe = f.backend.compile_document(id, 0, Some(&token), None, 2).unwrap();
        let marked = f.backend.layout_build(&probe.build_id).unwrap();
        let inspected = f.backend.inspect_layout(&marked, Some(&format!("Texloom_{marker}")), &Cancellation::default()).unwrap();
        let starts: Vec<_> = inspected.view.glyphs.iter().filter(|glyph| glyph.text == "C" && glyph.target).collect();
        assert_eq!(starts.len(), 2, "{engine} did not mark both paragraphs");
        assert!(starts[0].bounds.y < starts[1].bounds.y, "{engine} reversed the paragraph order");
        let points = starts.iter().map(|glyph| SelectionPoint {
            x: glyph.bounds.x + 15.0, y: glyph.bounds.y + glyph.bounds.height / 2.0,
        }).collect();
        let mapped = f.backend.resolve_text_selection(id, 0, &baseline.build_id, 1, points, 0).unwrap();
        assert_eq!(mapped.kind, "group", "{engine} did not resolve the page text as one run");
        assert_eq!(mapped.content, original, "{engine} mapped a different source range");
        f.backend.document_discard(id, &token).unwrap();
        assert_eq!(f.backend.document_snapshot(id).unwrap().sources, sources(&source));

        request.action = "edit_plain_flow".into();
        let bounds = starts[0].bounds;
        request.inline_origin = Some(visual::InlineOrigin { page: 1, x: bounds.x, y: bounds.y + bounds.height / 2.0, literal_punctuation: None, delete_end_page: None });
        let wrong_row = visual::InlineOrigin { page: 1, x: bounds.x, y: starts[1].bounds.y, literal_punctuation: None, delete_end_page: None };
        assert!(InlineOriginEvidence::from_window(&inspected.view.glyphs, 0).unwrap().verify(&wrong_row).is_err());
        request.id = "inline-caret-edit".into();
        let joined = format!("{line}\t{line}");
        request.content = Some(joined);
        request.plain = true;
        let mut expected = source.clone();
        expected.replace_range(start..end, &format!(r"{line}\mbox{{\ \ \ \ }}{line}"));
        let planned = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(planned.sources, sources(&expected));
        let sequence = if engine == "pdflatex" {
            let mut mismatched = request.clone();
            mismatched.inline_origin = Some(wrong_row);
            let rejected = f.backend.document_prepare_visual(
                id, 0, planned.sources.clone(), &baseline.build_id,
                Some(typed_inline_flow(mismatched)),
            ).unwrap();
            let error = f.backend.compile_document(id, 0, Some(&rejected.token), None, 3)
                .err().expect("A build of the after probe cannot approve the wrong clicked row");
            assert!(error.contains("did not match the clicked text"), "{error}");
            let snapshot = f.backend.document_snapshot(id).unwrap();
            assert_eq!(snapshot.revision, 0);
            assert_eq!(snapshot.sources, sources(&source));
            assert!(!snapshot.can_undo);
            f.backend.document_discard(id, &rejected.token).unwrap();
            4
        } else {
            3
        };
        let prepared = f.backend.document_prepare_visual(
            id, 0, planned.sources, &baseline.build_id, Some(typed_inline_flow(request)),
        ).unwrap();
        let result = f.backend.compile_document(id, 0, Some(&prepared.token), None, sequence).unwrap();
        assert!(baseline.passes >= 2);
        assert_eq!(result.passes, 1, "{engine}: the accepted auxiliary files already fit this edit");
        assert!(f.backend.builds.lock().unwrap().values()
            .filter(|build| build.sequence == result.job_id).all(|build| build.receipt.passes == 1));
        let committed = f.backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        assert_eq!(committed.sources, sources(&expected));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        assert_eq!(f.backend.document_history(id, committed.revision, false).unwrap().sources, sources(&source));
        println!("{engine}: source range, origin check, join with Tab spacing, and Undo");
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and the pinned Windows verifier"]
fn direct_text_real_engine_workflow() {
    let source = "\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\nFirst paragraph.\n\nA \\textbf{word}.\n\nLast paragraph.\n\\end{document}\n";
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut f = Fixture::new(source);
        prepare_test_verifier(&mut f);
        // Use the normal project-open path so Save has a disk fingerprint.
        let path = f.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = f.backend.open_project_with_profile(
            Some(path.clone()), Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: engine.into() }),
        ).unwrap();
        let id = &project.id;
        let mut expected = source.to_owned();
        for (base, action) in [(0, "replace_source"), (1, "append_paragraph")] {
            let current = f.backend.document_snapshot(id).unwrap();
            let baseline = f.backend.compile_document(id, base, None, None, base * 2 + 1).unwrap();
            assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
            let selected = "A \\textbf{word}.";
            let start = source.find(selected).unwrap();
            let request: ObjectEditRequest = if action == "replace_source" {
                expected = expected.replace("\\textbf{word}", "\\textbf{phrase}");
                serde_json::from_value(json!({
                    "sources": current.sources, "main":"main.tex", "file":"main.tex",
                    "action":action, "id":"direct-edit", "selection":[start,start+selected.len()],
                    "expected":selected, "literal_edits":[{"id":1,"text":"phrase"}],
                })).unwrap()
            } else {
                expected = expected.replace("\\end{document}", "\n\nAn \\& sign.\n\n\\end{document}");
                serde_json::from_value(json!({
                    "sources":current.sources,"main":"main.tex","file":"main.tex",
                    "action":action,"id":"direct-append","content":"An & sign.","plain":true,
                })).unwrap()
            };
            let planned = visual::plan_object_edit(request.clone()).unwrap();
            assert_eq!(planned.sources, sources(&expected), "{engine} {action}");
            let prepared = f.backend.document_prepare_visual(
                id, base, planned.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
            ).unwrap();
            let result = f.backend.compile_document(id, base, Some(&prepared.token), None, base * 2 + 2)
                .unwrap_or_else(|error| panic!("{engine} {action}: {error}"));
            assert!(result.ok && result.verification_eligible, "{engine} {action}: {}", result.log);
            assert!(result.objects.is_empty(), "{engine} {action} published a private marker");
            let compiled = f.backend.layout_build(&result.build_id).unwrap();
            let rendered = f.backend.inspect_layout(&compiled, None, &Cancellation::default()).unwrap();
            let text: String = rendered.view.glyphs.iter().map(|glyph| glyph.text.as_str()).collect();
            let text: String = text.chars().filter(|ch| !ch.is_whitespace()).collect();
            assert!(text.contains("Aphrase."), "{engine} {action}: {text}");
            if base == 1 { assert!(text.contains("An&sign."), "{engine}: {text}"); }
            assert_eq!(fs::read_to_string(&path).unwrap(), source);
            f.backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        }
        let undone = f.backend.document_history(id, 2, false).unwrap();
        assert_eq!(undone.sources, sources(&source.replace("\\textbf{word}", "\\textbf{phrase}")));
        let redone = f.backend.document_history(id, undone.revision, true).unwrap();
        assert_eq!(redone.sources, sources(&expected));
        f.backend.save_document(id, redone.revision).unwrap();
        let reopened = f.backend.open_project(Some(path)).unwrap();
        assert_eq!(reopened.sources, sources(&expected));
        // Invoke the installed engine directly from the saved project. The
        // app's private build snapshots and bundled files are outside this path.
        let saved_pdf = f.root.join("external");
        fs::create_dir(&saved_pdf).unwrap();
        let checked = external_engine(engine)
            .args(["-no-shell-escape", "-halt-on-error", "-interaction=nonstopmode"])
            .arg(format!("-output-directory={}", saved_pdf.display()))
            .arg("main.tex").current_dir(f.root.join("project")).output().unwrap();
        assert!(checked.status.success(), "{engine}: {}", String::from_utf8_lossy(&checked.stdout));
        assert!(saved_pdf.join("main.pdf").is_file(), "{engine}");
        println!("{engine}: approved edit and insertion, Undo/Redo, Save/reopen and external build");
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and the pinned Windows verifier"]
fn direct_drag_real_engine_workflow() {
    let source = "\\documentclass[12pt]{article}\n\\begin{document}\nThe PDF starts here on the first page.\n\nThis neighboring paragraph should stay put.\n\n\\newpage\nThis text belongs to the second page.\n\n\\newpage\nThe cursor should take you to this sentence on page three.\n\\end{document}\n";
    let content = "The PDF starts here on the first page.";
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut f = Fixture::new(source);
        prepare_test_verifier(&mut f);
        let path = f.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = f.backend.open_project_with_profile(
            Some(path.clone()), Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: engine.into() }),
        ).unwrap();
        let id = &project.id;
        let mut expected = source.to_owned();
        for (base, dx, dy, total_dx, total_dy) in [(0, 88, 70, 88, 70), (1, -15, 5, 73, 75)] {
            let current = f.backend.document_snapshot(id).unwrap();
            let baseline = f.backend.compile_document(id, base, None, None, base * 2 + 1).unwrap();
            assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
            let unit=texloom_core::resolve_text_unit(&expected, 3).unwrap();
            assert_eq!(unit.content, content);
            let request: ObjectEditRequest = serde_json::from_value(json!({
                "sources": current.sources, "main":"main.tex", "file":"main.tex",
                "action":"move_source", "id":"drag-test", "selection":[unit.range.start,unit.range.end],
                "expected": content, "dx": dx, "dy": dy,
            })).unwrap();
            expected = source.replace(content, &format!(
                "\\raisebox{{-{total_dy}bp}}[\\height][\\depth]{{\\kern{total_dx}bp\\relax {content}\\kern-{total_dx}bp\\relax}}"
            ));
            let planned = visual::plan_object_edit(request.clone()).unwrap();
            assert_eq!(planned.sources, sources(&expected), "{engine}");
            let prepared = f.backend.document_prepare_visual(
                id, base, planned.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
            ).unwrap();
            let result = f.backend.compile_document(id, base, Some(&prepared.token), None, base * 2 + 2)
                .unwrap_or_else(|error| panic!("{engine} move {base}: {error}"));
            assert!(result.ok && result.verification_eligible, "{engine}: {}", result.log);
            assert!(result.objects.is_empty(), "{engine} published a private marker");
            assert_eq!(fs::read_to_string(&path).unwrap(), source);
            f.backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        }
        let undone = f.backend.document_history(id, 2, false).unwrap();
        assert!(undone.sources["main.tex"].contains("\\raisebox{-70bp}"));
        let redone = f.backend.document_history(id, undone.revision, true).unwrap();
        assert_eq!(redone.sources, sources(&expected));
        f.backend.save_document(id, redone.revision).unwrap();
        assert_eq!(f.backend.open_project(Some(path)).unwrap().sources, sources(&expected));
        let checked = external_engine(engine)
            .args(["-no-shell-escape", "-halt-on-error", "-interaction=nonstopmode", "main.tex"])
            .current_dir(f.root.join("project")).output().unwrap();
        assert!(checked.status.success(), "{engine}: {}", String::from_utf8_lossy(&checked.stdout));
        println!("{engine}: two source-native drags and history, Save/reopen, external compile");
    }
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn explicit_line_group_real_engine_workflow() {
    let engine_source = r#"\documentclass[11pt]{article}
\usepackage[margin=25mm]{geometry}
\pagestyle{empty}
\newcommand{\PersonName}{Dr. Example Researcher}

\begin{document}
Unchanged heading.

The text before the chosen unit stays in place.

\noindent
% proof:begin
\textbf{Dr. Example Researcher}\\[2pt]
Head of the Example Department\\[2pt]
Example University
% proof:end


\par\vspace{25mm}
The text after the chosen unit stays in place.
\end{document}
"#;
    let rows = [r"\textbf{Dr. Example Researcher}", "Head of the Example Department", "Example University"];
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(engine_source);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = fixture.backend.open_project_with_profile(Some(path), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = fixture.backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
        let start = engine_source.find(rows[0]).unwrap();
        let end = engine_source.find(rows[2]).unwrap() + rows[2].len();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources": sources(&engine_source), "main":"main.tex", "file":"main.tex",
            "action":"move_source", "id":"group-drag", "selection":[start,end],
            "expected": &engine_source[start..end], "dx": 6, "dy": 12,
        })).unwrap();
        let mut expected = engine_source.to_owned();
        for row in rows {
            expected = expected.replace(row, &format!(
                "\\raisebox{{-12bp}}[\\height][\\depth]{{\\kern6bp\\relax {row}\\kern-6bp\\relax}}"
            ));
        }
        let planned = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(planned.sources, sources(&expected), "{engine}");
        let prepared = fixture.backend.document_prepare_visual(
            id, 0, planned.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = fixture.backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} group move: {error}"));
        assert!(result.ok && result.verification_eligible, "{engine}: {}", result.log);
        assert_eq!(fixture.backend.document_commit(id, &prepared.token, &result.build_id).unwrap().sources, sources(&expected));
    }
}

fn reorder_request(source: &str, first: &str, second: &str, before: bool) -> ObjectEditRequest {
    let range = |text: &str| {
        let start = source.find(text).unwrap();
        [start, start + text.len()]
    };
    serde_json::from_value(json!({
        "sources": sources(source), "main":"main.tex", "file":"main.tex",
        "action":"reorder_paragraph", "id":"drag-reorder", "selection":range(first),
        "neighbor":range(second), "expected":first, "before_neighbor":before,
    })).unwrap()
}

#[test]
fn reorder_rotates_a_plain_run_and_rejects_structural_and_noop_destinations() {
    let source = "\\documentclass{article}\n\\begin{document}\nOne.\n\nTwo.\n\n\nThree.\n\\end{document}\n";
    let plan = visual::plan_paragraph_reorder(&reorder_request(source, "One.", "Three.", false)).unwrap();
    assert_eq!(plan.sources["main.tex"], source.replace("One.\n\nTwo.\n\n\nThree.", "Two.\n\nThree.\n\n\nOne."));
    assert_eq!(plan.new_order, vec![1, 2, 0]);
    let plan = visual::plan_paragraph_reorder(&reorder_request(source, "One.", "Three.", true)).unwrap();
    assert_eq!(plan.new_order, vec![1, 0, 2]);
    let plan = visual::plan_paragraph_reorder(&reorder_request(source, "Three.", "One.", false)).unwrap();
    assert_eq!(plan.new_order, vec![0, 2, 1]);
    assert!(visual::plan_paragraph_reorder(&reorder_request(source, "One.", "Two.", true)).is_err());
    let separated = source.replace("\n\nTwo.", "\n\n\\section{Boundary}\n\nTwo.");
    assert!(visual::plan_paragraph_reorder(&reorder_request(&separated, "One.", "Three.", false)).is_err());
    let duplicate = source.replace("Three.", "Two.");
    let request = reorder_request(&duplicate, "One.", "Two.", false);
    let mut later = request.clone();
    let last = duplicate.rfind("Two.").unwrap();
    later.neighbor = Some([last, last + "Two.".len()]);
    let plan = visual::plan_paragraph_reorder(&later).unwrap();
    assert_eq!(plan.new_order, vec![1, 2, 0]);
}

#[test]
fn native_reorder_keeps_a_source_caret_in_an_unchanged_paragraph_separator() {
    use texloom_core::document::{FileChange, Origin, Profile, Selection};
    let source = "\\documentclass{article}\n\\begin{document}\nFirst paragraph is long.\n\nSecond.\n\\par\nThird paragraph.\n\\end{document}\n";
    let f = Fixture::new(source);
    let (_, baseline) = f.build(&sources(source), 0, b"PDF", None);
    let mut session = Session::new(sources(source), Profile {
        main: "main.tex".into(),
        engine: "auto".into(),
    }).unwrap();
    let caret = source.find("\\par").unwrap() + 2;
    session.set_selection(Selection {
        file: "main.tex".into(),
        anchor: caret,
        head: caret,
        secondary: vec![],
    }).unwrap();
    let request = reorder_request(source, "First paragraph is long.", "Third paragraph.", false);
    let planned = visual::plan_object_edit(request.clone()).unwrap().sources;
    let mut mixed = request.clone();
    mixed.content = Some("Unrelated replacement.".into());
    assert!(visual::plan_object_edit(mixed.clone()).is_err());
    assert!(Plan::prepare(
        baseline.clone(), &session, &planned, VisualOperation::Text { request: mixed },
    ).is_err());
    let (_, patch) = Plan::prepare(
        baseline, &session, &planned, VisualOperation::Text { request },
    ).unwrap();
    let patch = patch.unwrap();
    let [FileChange::Edit { edits, .. }] = patch.files.as_slice() else {
        panic!("reorder should edit one source file");
    };
    assert_eq!(
        edits.iter().map(|edit| edit.expected.as_str()).collect::<Vec<_>>(),
        ["First paragraph is long.", "Second.", "Third paragraph."]
    );
    let prepared = session.prepare(patch).unwrap();
    session.commit(prepared, Origin::Canvas, None).unwrap();
    let expected = planned["main.tex"].find("\\par").unwrap() + 2;
    assert_ne!(expected, caret);
    assert_eq!(session.selection().unwrap().anchor, expected);
    assert_eq!(session.selection().unwrap().head, expected);
    assert!(session.undo().unwrap());
    assert_eq!(session.selection().unwrap().anchor, caret);
    assert!(session.redo().unwrap());
    assert_eq!(session.selection().unwrap().anchor, expected);
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn caret_list_move_real_engine_workflow_verifies_reading_order_and_history() {
    let original = concat!(
        "\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\n",
        "Before the list.\n\\begin{enumerate}\n",
        "\\item First item.\n% keep this separator\n\\item Second item.\n",
        "\\end{enumerate}\nAfter the list.\n\\end{document}\n"
    );
    let changed = original.replace(
        "First item.\n% keep this separator\n\\item Second item.",
        "Second item.\n% keep this separator\n\\item First item.",
    );
    let mut fixture = Fixture::new(original);
    prepare_test_verifier(&mut fixture);
    let path = fixture.root.join("project/main.tex");
    let backend = &fixture.backend;
    let project = backend.open_project_with_profile(
        Some(path.to_string_lossy().into_owned()),
        Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: "pdflatex".into() }),
    ).unwrap();
    let id = &project.id;
    let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
    assert!(baseline.ok && baseline.verification_eligible, "{}", baseline.log);
    let caret = original.find("Second").unwrap() + 2;
    let request: ObjectEditRequest = serde_json::from_value(json!({
        "sources": project.sources, "main": "main.tex", "file": "main.tex",
        "action": "reorder_paragraph", "id": "list-caret", "selection": [caret, caret],
        "before_neighbor": true
    })).unwrap();
    let plan = visual::plan_object_edit(request.clone()).unwrap();
    assert_eq!(plan.sources, sources(&changed));
    let prepared = backend.document_prepare_visual(
        id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
    ).unwrap();
    let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2).unwrap();
    assert!(result.ok && result.verification_eligible, "{}", result.log);
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    let committed = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
    assert_eq!(committed.sources, sources(&changed));
    let undo = backend.document_history(id, committed.revision, false).unwrap();
    assert_eq!(undo.sources, sources(original));
    let redo = backend.document_history(id, undo.revision, true).unwrap();
    assert_eq!(redo.sources, sources(&changed));
    backend.save_document(id, redo.revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), changed);
}

#[test]
#[ignore = "requires the installed TeX engines and the pinned Windows verifier"]
fn verified_reorder_real_engine_workflow() {
    let long = "First paragraph wraps across PDF lines. ".repeat(5).trim_end().to_owned();
    let middle = "This intervening paragraph stays ahead of the destination.";
    let short = "The destination paragraph is shorter.";
    let prefix = "\\documentclass[12pt]{report}\n\\begin{document}\n\\part{Main matter}\n\\chapter{First chapter}\\label{ch:first}\nText before heading.\n\\section[Order]{Ordering}\n\\label{sec:ordering}\n";
    let suffix = "\n\\subsection*{Next scope}\nA neighboring paragraph stays here.\n\n\\input{parts/notes.tex}\n\nA paragraph follows the included file.\n\\newpage\nA paragraph stays on this later page.\n\\end{document}\n";
    let source = format!("{prefix}{long}\n\n{middle}\n\\par\n{short}{suffix}");
    let swapped = format!("{prefix}{middle}\n\n{short}\n\\par\n{long}{suffix}");
    let included = "Included notes stay in their own file.\n\nA second included paragraph.\n";
    let with_input = |main: &str| {
        let mut project_sources = sources(main);
        project_sources.insert("parts/notes.tex".into(), included.into());
        project_sources
    };
    let request_with_input = |main: &str, target: &str, neighbor: &str, before: bool| {
        let mut request = reorder_request(main, target, neighbor, before);
        request.sources = with_input(main);
        request
    };
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut f = Fixture::new(&source);
        fs::create_dir(f.root.join("project/parts")).unwrap();
        fs::write(f.root.join("project/parts/notes.tex"), included).unwrap();
        prepare_test_verifier(&mut f);
        let path = f.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = f.backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        for (base, input, expected, neighbor, before) in [(0, &source, &swapped, short, false), (1, &swapped, &source, middle, true)] {
            let baseline = f.backend.compile_document(id, base, None, None, base * 2 + 1).unwrap();
            assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
            let crossing = request_with_input(input, &long, "Text before heading.", false);
            assert!(visual::plan_object_edit(crossing).is_err());
            let across_input = request_with_input(
                input, "A neighboring paragraph stays here.", "A paragraph follows the included file.", false,
            );
            assert!(visual::plan_object_edit(across_input).is_err());
            let across_page_break = request_with_input(
                input, "A paragraph follows the included file.", "A paragraph stays on this later page.", false,
            );
            assert!(visual::plan_object_edit(across_page_break).is_err());
            for text in [long.as_str(), neighbor] {
                let offset = input.find(text).unwrap();
                let line = input[..offset].bytes().filter(|byte| *byte == b'\n').count() + 1;
                let selected = texloom_core::resolve_text_unit(input, line).unwrap();
                assert_eq!(selected.content, text, "{engine}: PDF selection source unit");
            }
            let request = request_with_input(input, &long, neighbor, before);
            let planned = visual::plan_object_edit(request.clone()).unwrap();
            assert_eq!(planned.sources, with_input(expected), "{engine}");
            let prepared = f.backend.document_prepare_visual(
                id, base, planned.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
            ).unwrap();
            let result = f.backend.compile_document(id, base, Some(&prepared.token), None, base * 2 + 2)
                .unwrap_or_else(|error| panic!("{engine} reorder {base}: {error}"));
            assert!(result.ok && result.verification_eligible, "{engine}: {}", result.log);
            assert!(result.objects.is_empty());
            assert_eq!(f.backend.document_commit(id, &prepared.token, &result.build_id).unwrap().sources, with_input(expected));
        }
        let undone = f.backend.document_history(id, 2, false).unwrap();
        assert_eq!(undone.sources, with_input(&swapped));
        let redone = f.backend.document_history(id, undone.revision, true).unwrap();
        assert_eq!(redone.sources, with_input(&source));
        let swapped_again = f.backend.document_history(id, redone.revision, false).unwrap();
        f.backend.save_document(id, swapped_again.revision).unwrap();
        assert_eq!(f.backend.open_project(Some(path)).unwrap().sources, with_input(&swapped));
        assert_eq!(fs::read_to_string(f.root.join("project/parts/notes.tex")).unwrap(), included);
        let result = external_engine(engine)
            .args(["-no-shell-escape", "-halt-on-error", "-interaction=nonstopmode", "main.tex"])
            .current_dir(f.root.join("project")).output().unwrap();
        assert!(
            result.status.success(),
            "{engine} external compile exited with {}.\nstdout: {}\nstderr: {}",
            result.status,
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        let aux = fs::read_to_string(f.root.join("project/main.aux")).unwrap();
        assert!(aux.contains(r"\newlabel{sec:ordering}{"), "{engine}: section label missing");
        assert!(aux.contains("Order}"), "{engine}: short title missing from auxiliary output");
        println!("{engine}: verified reorder, static input boundaries, unchanged included source and external compile");
    }
}

#[test]
#[ignore = "requires the installed TeX engines and the pinned Windows verifier"]
fn later_page_paragraph_real_engine_workflow() {
    let leading = "Delta starts the second page.";
    let next = "Echo is the next paragraph.";
    let source = format!(
        "\\documentclass[12pt]{{article}}\n\\usepackage[textheight=48pt]{{geometry}}\n\\begin{{document}}\n\
         Alpha opens the first page.\n\nBravo is next.\n\nCharlie ends the first page.\n\n\
         {leading}\n\n{next}\n\nFoxtrot ends the document.\n\\end{{document}}\n"
    );
    let expected = source.replace(&format!("{leading}\n\n{next}"), &format!("{next}\n\n{leading}"));
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut f = Fixture::new(&source);
        prepare_test_verifier(&mut f);
        let path = f.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = f.backend.open_project_with_profile(Some(path), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = f.backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
        let request = reorder_request(&source, leading, next, false);
        let mut probe = request.clone();
        probe.action = "probe_paragraph".into();
        probe.neighbor = None;
        let probe_sources = visual::plan_object_edit(probe).unwrap().sources;
        let prepared = f.backend.document_prepare_visual(id, 0, probe_sources, &baseline.build_id, None).unwrap();
        let selected = f.backend.compile_document(id, 0, Some(&prepared.token), None, 2).unwrap();
        assert!(selected.ok && selected.verification_eligible, "{engine}: {}", selected.log);
        let marked = f.backend.layout_build(&selected.build_id).unwrap();
        let baseline_build = f.backend.layout_build(&baseline.build_id).unwrap();
        let cancel = Cancellation::default();
        let baseline_pdf = f.backend.inspect_layout(&baseline_build, None, &cancel).unwrap();
        let probe_pdf = f.backend.inspect_layout(&marked, None, &cancel).unwrap();
        verification::compare(&baseline_pdf.view, &probe_pdf.view, Operation::Identity).unwrap();
        let probe_pdf = f.backend.inspect_layout(&marked, Some("Texloom_drag-reorder"), &cancel).unwrap();
        assert_eq!(reorder_bounds(&probe_pdf.view).unwrap().0, 1, "{engine}: selected page");
        let marked_text = probe_pdf.view.glyphs.iter().filter(|glyph| glyph.target)
            .flat_map(|glyph| glyph.text.chars()).filter(|ch| !ch.is_whitespace()).collect::<String>();
        assert_eq!(marked_text, leading.replace(' ', ""), "{engine}: selected glyphs");
        assert!(f.backend.document_commit(id, &prepared.token, &selected.build_id).is_err());
        f.backend.document_discard(id, &prepared.token).unwrap();

        let planned = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(planned.sources, sources(&expected), "{engine}");
        let prepared = f.backend.document_prepare_visual(
            id, 0, planned.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let reordered = f.backend.compile_document(id, 0, Some(&prepared.token), None, 3)
            .unwrap_or_else(|error| panic!("{engine} later-page reorder: {error}"));
        assert!(reordered.ok && reordered.verification_eligible, "{engine}: {}", reordered.log);
        assert_eq!(
            f.backend.document_commit(id, &prepared.token, &reordered.build_id).unwrap().sources,
            sources(&expected),
        );
        println!("{engine}: selected the first paragraph on page two and reordered it below its neighbor");
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and the pinned Windows verifier"]
fn structured_inline_caret_shipped_real_engine_workflow() {
    let source = crate::service::EXAMPLE;
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(source);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = fixture.backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let backend = &fixture.backend;
        let id = &project.id;
        let mut expected = source.to_owned();
        let mut previous_build = None;
        for revision in 0..5 {
            let (prefix, first_glyph) = if revision < 2 { ("Best regards,", "B") }
                else if revision == 2 { ("Unchanged heading.", "U") }
                else { ("The paragraph after", "T") };
            let current = backend.document_snapshot(id).unwrap();
            let flows = visual::inline_flows(&current.sources["main.tex"]).unwrap();
            let flow = flows.iter().find(|flow| flow.text.starts_with(prefix)).unwrap();
            let draft = match revision {
                0 => {
                    assert_eq!(flow.text, "Best regards,\nDr. Example Researcher\nHead of the Example Department\nExample University");
                    expected = expected.replace(r"\textbf{\PersonName}", r"\textbf{Dr. Sample Researcher}");
                    flow.text.replace("Dr. Example", "Dr. Sample")
                }
                1 => {
                    expected = expected.replace("\\\\[2pt]\nHead", "Head");
                    flow.text.replace("Researcher\nHead", "ResearcherHead")
                }
                2 => {
                    expected = expected.replace("Unchanged heading.", r"Unchanged heading.\ \&\ \textbackslash{}");
                    flow.text.replace("Unchanged heading.", "Unchanged heading. & \\")
                }
                3 => {
                    expected = expected.replace(&flow.expected, &format!("{}\n\n\\mbox{{}}\n\nCafé.", flow.expected));
                    format!("{}\n\nCafé.", flow.text)
                }
                _ => {
                    expected = expected.replace(&flow.expected, r"\mbox{}");
                    String::new()
                }
            };
            let baseline = match previous_build.take() {
                Some(build_id) => build_id,
                None => backend.compile_document(id, revision, None, None, revision * 3 + 1).unwrap().build_id,
            };
            let artifact = backend.layout_build(&baseline).unwrap();
            let damaged_probe = revision == 1 && engine == "lualatex";
            if damaged_probe {
                let retained = artifact.inline_probe.get().unwrap();
                fs::write(retained.build.directory.join(".out/preview.pdf"), b"changed probe").unwrap();
            }
            let inspection = backend.inspect_layout(&artifact, None, &Cancellation::default())
                .unwrap_or_else(|error| panic!("{engine} revision {revision} baseline inspection: {error}"));
            let glyph = inspection.view.glyphs.iter().find(|glyph| glyph.text == first_glyph).unwrap();
            let request: ObjectEditRequest = serde_json::from_value(json!({
                "sources": current.sources, "main":"main.tex", "file":"main.tex", "action":"edit_plain_flow",
                "id":"structured-inline", "selection":flow.range, "expected":flow.expected, "content":draft, "plain":true,
                "inline_origin":{"page":glyph.page+1, "x":glyph.bounds.x, "y":glyph.bounds.y+glyph.bounds.height/2.0},
            })).unwrap();
            let planned = visual::plan_object_edit(request.clone()).unwrap();
            // The source may express spaces differently, but the edit cannot introduce TeX commands.
            if revision != 2 { assert_eq!(planned.sources, sources(&expected)); }
            else {
                assert!(planned.sources["main.tex"].contains(r"heading. \& \textbackslash{}"));
                expected = planned.sources["main.tex"].clone();
            }
            if revision == 1 && engine == "pdflatex" {
                assert!(artifact.inline_probe.get().and_then(|probe| probe.evidence.as_ref()).is_some());
                let mut mismatched = request.clone();
                mismatched.inline_origin.as_mut().unwrap().y += 100.0;
                let rejected = backend.document_prepare_visual(
                    id, revision, planned.sources.clone(), &baseline,
                    Some(VisualOperation::Text { request: mismatched }),
                ).unwrap();
                let error = backend.compile_document(id, revision, Some(&rejected.token), None, revision * 3 + 2)
                    .err().expect("Retained inspection cannot approve a different click");
                assert!(error.contains("did not match the clicked text"), "{error}");
                let unchanged = backend.document_snapshot(id).unwrap();
                assert_eq!(unchanged.revision, revision);
                assert_eq!(unchanged.sources, current.sources);
                backend.document_discard(id, &rejected.token).unwrap();
            }
            let prepared = backend.document_prepare_visual(
                id, revision, planned.sources, &baseline, Some(VisualOperation::Text { request }),
            ).unwrap();
            let candidate = backend.compile_document(id, revision, Some(&prepared.token), None, revision * 3 + 3)
                .unwrap_or_else(|error| panic!("{engine} revision {revision} {error}"));
            let probe_count = backend.builds.lock().unwrap().values()
                .filter(|build| build.sequence == candidate.job_id && build.purpose == "verification")
                .count();
            assert_eq!(
                probe_count,
                if revision == 4 || (revision == 1 && !damaged_probe) { 1 } else { 2 },
                "{engine} revision {revision}",
            );
            let edited = backend.layout_build(&candidate.build_id).unwrap();
            assert!(edited.inline_probe.get().is_none());
            let committed = backend.document_commit(id, &prepared.token, &candidate.build_id).unwrap();
            assert_eq!(edited.inline_probe.get().is_some(), revision != 4);
            assert_eq!(committed.sources, sources(&expected));
            assert_eq!(fs::read_to_string(&path).unwrap(), source);
            if revision < 2 {
                previous_build = Some(candidate.build_id);
            }
        }
        assert_eq!(backend.document_history(id, 5, false).unwrap().revision, 6);
        println!("{engine}: shipped signature macro, hard-break join, literal punctuation, blank lines, and deletion");
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and the pinned Windows verifier"]
fn inline_heading_real_engine_workflow() {
    let source = "\\documentclass[10pt,a4paper]{article}\n\\usepackage[T1]{fontenc}\n\
                  \\usepackage{lmodern,microtype,hyperref}\n\\setlength{\\parindent}{0pt}\n\\pagestyle{empty}\n\
                  \\begin{document}\n\\section{A section}\nA paragraph precedes the heading.\n\
                  \\subsection{Supported operations and explicit boundaries}\\label{sec:title}\n\
                  See section \\ref{sec:title} for details.\n\\end{document}\n";
    let draft = "Supported operations and explicit scope";
    let expected = source.replace("Supported operations and explicit boundaries", draft);
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(source);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = fixture.backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let backend = &fixture.backend;
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible,"{engine}: {}",baseline.log);
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let inspected = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let first_title = inspected.view.glyphs.iter().find(|glyph| glyph.text == "S").unwrap();
        let initial = inspected.view.glyphs.iter().find(|glyph|
            glyph.text == "1" && glyph.page == first_title.page && glyph.bounds.x < first_title.bounds.x
                && (glyph.bounds.y - first_title.bounds.y).abs() < 2.0
        ).unwrap();
        let title = visual::inline_flows(source).unwrap().into_iter()
            .find(|flow| flow.numbered_heading == Some(true) && flow.text.starts_with("Supported")).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources, "main":"main.tex", "file":"main.tex",
            "action":"edit_plain_flow", "id":"numbered-title", "selection":title.range,
            "expected":title.expected, "content":draft, "plain":true,
            "inline_origin":{"page":initial.page+1,"x":initial.bounds.x,
                "y":initial.bounds.y+initial.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&expected));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let after = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} heading proof: {error}"));
        assert!(after.ok && after.verification_eligible, "{engine}: {}", after.log);
        let accepted = backend.document_commit(id, &prepared.token, &after.build_id).unwrap();
        assert_eq!(accepted.sources, sources(&expected));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        assert_eq!(backend.document_history(id, accepted.revision, false).unwrap().sources, sources(source));
        println!("{engine}: heading offset, bookmark-safe proof, exact source and Undo passed");
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and the pinned Windows verifier"]
fn inline_list_item_real_engine_workflow() {
    for (engine, list) in [("pdflatex", "enumerate"), ("xelatex", "itemize"), ("lualatex", "enumerate")] {
        let label = if list == "enumerate" { "\\label{it:target}" } else { "" };
        let reference = if list == "enumerate" { " See item~\\ref{it:target}." } else { "" };
        let source = format!(
            "\\documentclass{{article}}\n\\usepackage{{lmodern,microtype,hyperref}}\n\\pagestyle{{empty}}\n\
             \\begin{{document}}\n\\begin{{{list}}}\n\\item{label} Quiet draft text.\n\
             \\item Neighbour content.\n\\end{{{list}}}\nBody after the list.{reference}\n\\end{{document}}\n"
        );
        let expected = source.replace("Quiet draft text.", "Quiet revised item.");
        let mut fixture = Fixture::new(&source);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let inspected = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let first = inspected.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let label_glyph = inspected.view.glyphs.iter().find(|glyph| {
            (glyph.text == "1" || is_rendered_bullet_label(&glyph.text))
                && glyph.bounds.x < first.bounds.x
                && (glyph.bounds.y - first.bounds.y).abs() < 7.0
        }).unwrap();
        let anchor = if engine == "lualatex" { first } else { label_glyph };
        let item = visual::inline_flows(&source).unwrap().into_iter()
            .find(|flow| flow.list_item == Some(true) && flow.text.starts_with("Quiet")).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources, "main":"main.tex", "file":"main.tex",
            "action":"edit_plain_flow", "id":"list-item", "selection":item.range,
            "expected":item.expected, "content":"Quiet revised item.", "plain":true,
            "inline_origin":{"page":anchor.page+1,"x":anchor.bounds.x,
                "y":anchor.bounds.y+anchor.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&expected));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} list proof: {error}"));
        assert!(result.ok && result.verification_eligible, "{engine}: {}", result.log);
        let accepted = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        assert_eq!(accepted.sources, sources(&expected));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        assert_eq!(backend.document_history(id, accepted.revision, false).unwrap().sources, sources(&source));
    }
}

#[test]
#[ignore = "requires the pinned native PDFium verifier and three local TeX engines"]
fn inline_format_real_engine_workflow() {
    // Construct the override at TeX runtime so this fixture still exercises the
    // rendered proof when the source guard cannot identify the command name.
    for (engine, style, command, preamble) in [
        ("pdflatex", "bold", r"\textbf", ""),
        ("xelatex", "italic", r"\textit", ""),
        ("lualatex", "bold", r"\textbf", ""),
        ("pdflatex", "bold", r"\textbf", "\\expandafter\\def\\csname textbf\\endcsname#1{#1}\n"),
    ] {
        let source = format!(
            "\\documentclass{{article}}\n\\usepackage{{lmodern,microtype}}\n{preamble}\
             \\begin{{document}}\nBefore the edit at 256~MiB over 2\\textendash{{}}4 pages.\n\nFormat these words.\n\n\
             After the edit.\n\\end{{document}}\n"
        );
        let expected = source.replace("these words", &format!("{command}{{these words}}"));
        let mut fixture = Fixture::new(&source);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let before = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let flow = visual::inline_flows(&source).unwrap().into_iter()
            .find(|flow| flow.text.contains("Format these words")).unwrap();
        let initial = flow.text.chars().next().unwrap().to_string();
        let first = before.view.glyphs.iter().find(|glyph| glyph.text == initial).unwrap();
        let byte_start = flow.text.find("these words").unwrap();
        let start = flow.text[..byte_start].encode_utf16().count();
        let end = start + "these words".encode_utf16().count();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources, "main":"main.tex", "file":"main.tex",
            "action":"edit_plain_flow", "id":"inline-format", "selection":flow.range,
            "expected":flow.expected, "plain":true,
            "inline_format":{"start":start,"end":end,"style":style},
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,
                "y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&expected));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(text_or_format_operation(request)),
        ).unwrap();
        let compiled = backend.compile_document(id, 0, Some(&prepared.token), None, 2);
        if !preamble.is_empty() {
            assert!(compiled.err().unwrap().contains("did not change the appearance"));
            assert_eq!(backend.document_snapshot(id).unwrap().sources, sources(&source));
            continue;
        }
        let result = compiled
            .unwrap_or_else(|error| panic!("{engine} formatting proof: {error}"));
        assert!(result.ok && result.verification_eligible, "{engine}: {}", result.log);
        let artifact = backend.layout_build(&result.build_id).unwrap();
        let after = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        assert!(before.view.glyphs.iter().zip(&after.view.glyphs).all(|(a,b)| a.text == b.text));
        assert_eq!(before.view.glyphs.len(), after.view.glyphs.len());
        assert_ne!(before.view.rasters[0].pixels, after.view.rasters[0].pixels);
        let accepted = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        assert_eq!(accepted.sources, sources(&expected));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        assert_eq!(backend.document_history(id, accepted.revision, false).unwrap().sources, sources(&source));
    }
}


#[test]
#[ignore = "requires installed XeLaTeX and the pinned Windows verifier"]
fn mixed_direction_glyph_page_real_engine_workflow_is_bound_to_unchanged_compiled_bytes() {
    const SOURCE: &str = concat!(
        "\\documentclass{article}\n\\usepackage{fontspec,polyglossia}\n",
        "\\setdefaultlanguage{english}\n\\setotherlanguage{hebrew}\n",
        "\\setmainfont{Arial}\n\\newfontfamily\\hebrewfont[Script=Hebrew]{Arial}\n",
        "\\pagestyle{empty}\n\\begin{document}\n",
        "Left \\texthebrew{שלום 123 (456) עולם} right.\n\\end{document}\n",
    );
    let mut fixture = Fixture::new(SOURCE);
    prepare_test_verifier(&mut fixture);
    let backend = &fixture.backend;
    let path = fixture.root.join("project/main.tex");
    let project = backend.open_project_with_profile(
        Some(path.to_string_lossy().into_owned()),
        Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: "xelatex".into() }),
    ).unwrap();
    let before = backend.document_snapshot(&project.id).unwrap();
    let compiled = backend.compile_document(&project.id, before.revision, None, None, 1).unwrap();
    assert!(compiled.ok && compiled.verification_eligible, "{}", compiled.log);
    let request = |page| InlineGlyphRequest { build_id: compiled.build_id.clone(), page };
    let reply = backend.inline_glyphs(request(1)).unwrap();
    assert_eq!(reply.build_id, compiled.build_id);
    assert_eq!(reply.page, 1);
    let mut glyphs = reply.glyphs;
    glyphs.sort_by(|a, b| a.x.total_cmp(&b.x));
    assert_eq!(glyphs.into_iter().map(|glyph| glyph.text).collect::<String>(),
        "Leftםלוע)456(123םולשright.");
    assert!(backend.inline_glyphs(request(2)).is_err());
    assert!(backend.inline_glyphs(request(0)).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), SOURCE);
    assert_eq!(backend.document_snapshot(&project.id).unwrap().revision, before.revision);
    assert!(!backend.document_snapshot(&project.id).unwrap().can_undo);
    let build = backend.layout_build(&compiled.build_id).unwrap();
    fs::write(build.directory.join(".out/preview.pdf"), b"changed bytes in isolated build").unwrap();
    assert!(backend.inline_glyphs(request(1)).is_err());
}

#[test]
#[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and the pinned Windows verifier"]
fn inline_underline_real_engine_workflow() {
    const MAIN: &str = "\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\n\
                        Neighbor text stays here.\n\n\\input{parts/notes.tex}\n\n\
                        Another paragraph stays here.\n\\end{document}\n";
    const INCLUDED: &str = "Mark this target word today.\n";
    const FILE: &str = "parts/notes.tex";
    for (engine, damage_reference) in [("pdflatex", false), ("pdflatex", true), ("xelatex", false), ("lualatex", false)] {
        let mut fixture = Fixture::new(MAIN);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex");
        let included_path = fixture.root.join("project").join(FILE);
        fs::create_dir(included_path.parent().unwrap()).unwrap();
        fs::write(&included_path, INCLUDED).unwrap();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(
            Some(path.to_string_lossy().into_owned()),
            Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: engine.into() }),
        ).unwrap();
        let id = &project.id;
        let original = project.sources;
        let mut styled = original.clone();
        styled.insert(FILE.into(), INCLUDED.replace("target", r"\underline{target}"));
        let mut baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
        let mut reference = None;
        for (base, expected) in [(0, &styled), (1, &original)] {
            let snapshot = backend.document_snapshot(id).unwrap();
            let source = &snapshot.sources[FILE];
            let flow = visual::project_inline_flows(&visual::InlineProjectRequest {
                main: "main.tex".into(), sources: snapshot.sources.clone(),
            }).unwrap().into_iter().find(|flow| flow.file == FILE).unwrap().primary;
            let offset = flow.text.find("target").unwrap();
            let build = backend.layout_build(&baseline.build_id).unwrap();
            let inspection = backend.inspect_layout(&build, None, &Cancellation::default()).unwrap();
            let glyph = |text: &str| inspection.view.glyphs.iter().find(|glyph| glyph.text == text).unwrap();
            let bounds = glyph("M").bounds;
            let request: ObjectEditRequest = serde_json::from_value(json!({
                "sources":snapshot.sources, "main":"main.tex", "file":FILE,
                "action":"edit_plain_flow", "id":"selected-underline",
                "selection":flow.range, "expected":flow.expected, "plain":true,
                "inline_format":{"style":"underline","start":offset,"end":offset+"target".len()},
                "inline_origin":{"page":1,"x":bounds.x,"y":bounds.y+bounds.height/2.0},
            })).unwrap();
            let planned = visual::plan_direct_text(&request).unwrap();
            assert_eq!(&planned.sources, expected, "{engine}: replacement changed unrelated bytes");

            let reference_sources = &planned.underline.as_ref().unwrap().reference;
            if base == 0 {
                reference = Some(reference_sources.clone());
            } else {
                assert_eq!(reference.as_ref().unwrap(), reference_sources,
                    "{engine}: both toggle directions must bind the same rule-free passage");
            }

            if engine == "pdflatex" && base == 0 {
                let mut stale = request.clone();
                stale.expected = Some("Stale source.".into());
                assert!(backend.document_prepare_visual(
                    id, base, planned.sources.clone(), &baseline.build_id,
                    Some(text_or_format_operation(stale)),
                ).is_err());
                let mut wrong = request.clone();
                let wrong_bounds = glyph("N").bounds;
                let origin = wrong.inline_origin.as_mut().unwrap();
                origin.x = wrong_bounds.x;
                origin.y = wrong_bounds.y + wrong_bounds.height / 2.0;
                let rejected = backend.document_prepare_visual(
                    id, base, planned.sources.clone(), &baseline.build_id,
                    Some(text_or_format_operation(wrong)),
                ).unwrap();
                let error = backend.compile_document(id, base, Some(&rejected.token), None, 2)
                    .err().expect("A click on the neighboring paragraph cannot underline this one");
                assert!(error.contains("did not match the clicked text"), "{error}");
                let current = backend.document_snapshot(id).unwrap();
                assert_eq!(current.revision, base);
                assert_eq!(current.sources, original);
                assert!(!current.can_undo);
                assert_eq!(&current.sources[FILE], source);
                assert_eq!(fs::read_to_string(&included_path).unwrap(), INCLUDED);
                backend.document_discard(id, &rejected.token).unwrap();
            }

            let previous = backend.layout_build(&baseline.build_id).unwrap();
            let retained = previous.inline_probe.get();
            assert_eq!(retained.is_some(), base == 1);
            let reference_artifact = retained.and_then(|probe| probe.underline_reference.as_ref());
            if engine == "pdflatex" && base == 1 {
                assert!(reference_artifact.is_some(), "This passage needs a boxed comparison");
            }
            let damaged_reference = base == 1 && damage_reference;
            if damaged_reference {
                let path = reference_artifact.unwrap().directory.join(".out/preview.pdf");
                fs::write(path, b"damaged reference").unwrap();
            }
            let damaged = base == 1 && engine == "lualatex";
            if damaged {
                fs::write(retained.unwrap().build.directory.join(".out/preview.pdf"), b"damaged").unwrap();
            }
            let approved = backend.document_prepare_visual(
                id, base, planned.sources, &baseline.build_id,
                Some(text_or_format_operation(request)),
            ).unwrap();
            let result = backend.compile_document(id, base, Some(&approved.token), None, base + 3)
                .unwrap_or_else(|error| panic!("{engine}: underline at revision {base}: {error}"));
            if let Some(probe) = retained {
                let rebuilt = backend.builds.lock().unwrap().values().any(|build| {
                    build.sequence == result.job_id && build.purpose == "verification"
                        && build.receipt.inputs == probe.build.receipt.inputs
                });
                assert_eq!(rebuilt, damaged, "{engine}: rebuild the previous marked PDF only on a cache miss");
            }
            if let Some(artifact) = reference_artifact {
                let rebuilt = backend.builds.lock().unwrap().values().any(|build| {
                    build.sequence == result.job_id && build.purpose == "verification"
                        && build.receipt.inputs == artifact.receipt.inputs
                });
                assert_eq!(rebuilt, damaged_reference, "{engine}: rebuild only an invalid reference PDF");
                println!("{engine}: boxed reference {} after the reverse toggle",
                    if rebuilt { "rebuilt" } else { "reused" });
            }
            let committed = backend.document_commit(id, &approved.token, &result.build_id).unwrap();
            assert_eq!(&committed.sources, expected);
            assert_eq!(fs::read_to_string(&path).unwrap(), MAIN);
            assert_eq!(fs::read_to_string(&included_path).unwrap(), INCLUDED);
            baseline = result;
        }

        let undo = backend.document_history(id, 2, false).unwrap();
        assert_eq!(undo.sources, styled);
        backend.save_document(id, undo.revision).unwrap();
        assert_eq!(fs::read_to_string(&included_path).unwrap(), styled[FILE]);
        let undo = backend.document_history(id, undo.revision, false).unwrap();
        assert_eq!(undo.sources, original);
        backend.save_document(id, undo.revision).unwrap();
        assert_eq!(fs::read_to_string(&included_path).unwrap(), INCLUDED);
        assert_eq!(fs::read_to_string(&path).unwrap(), MAIN);
        assert_eq!(fs::read(fixture.root.join("project/image.png")).unwrap(), b"fixture asset");
        println!("{engine}: native underline apply and removal, included-file Save, and exact Undo");
    }
}


#[test]
#[ignore = "requires installed XeLaTeX and the pinned Windows verifier"]
fn inline_underline_shaped_arabic_real_engine_workflow() {
    const WORD: &str = "كَلِمَة";
    const PASSAGE: &str = "قبل كَلِمَة ABC 123 بعد";
    const SOURCE: &str = concat!(
        "\\documentclass{article}\n\\usepackage{fontspec,polyglossia}\n",
        "\\setdefaultlanguage{arabic}\n\\setmainfont{Arial}\n",
        "\\newfontfamily\\arabicfont[Script=Arabic]{Arial}\n",
        "\\pagestyle{empty}\n\\begin{document}\n",
        "قبل كَلِمَة ABC 123 بعد\n\\end{document}\n",
    );
    let styled = SOURCE.replace(WORD, &format!(r"\underline{{{WORD}}}"));
    let mut fixture = Fixture::new(SOURCE);
    prepare_test_verifier(&mut fixture);
    let backend = &fixture.backend;
    let path = fixture.root.join("project/main.tex");
    let project = backend.open_project_with_profile(
        Some(path.to_string_lossy().into_owned()),
        Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: "xelatex".into() }),
    ).unwrap();
    let id = &project.id;
    let mut baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
    assert!(baseline.ok && baseline.verification_eligible, "{}", baseline.log);
    for (base, expected) in [(0, styled.as_str()), (1, SOURCE)] {
        let snapshot = backend.document_snapshot(id).unwrap();
        let flow = visual::inline_flows(&snapshot.sources["main.tex"]).unwrap().into_iter()
            .find(|flow| flow.text == PASSAGE).unwrap();
        let start = flow.text[..flow.text.find(WORD).unwrap()].encode_utf16().count();
        let end = start + WORD.encode_utf16().count();
        let page = backend.inline_glyphs(InlineGlyphRequest {
            build_id: baseline.build_id.clone(),
            page: 1,
        }).unwrap();
        let first = page.glyphs.iter().filter(|glyph| glyph.text.chars().any(rtl_letter))
            .min_by(|a, b| a.x.total_cmp(&b.x)).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":snapshot.sources, "main":"main.tex", "file":"main.tex",
            "action":"edit_plain_flow", "id":"marked-arabic-underline",
            "selection":flow.range, "expected":flow.expected, "plain":true,
            "inline_format":{"style":"underline","start":start,"end":end},
            "inline_origin":{"page":1,"x":first.x,"y":first.y+first.height/2.0},
        })).unwrap();
        let planned = visual::plan_direct_text(&request).unwrap();
        assert_eq!(planned.sources, sources(expected));
        let pending = backend.document_prepare_visual(
            id, base, planned.sources, &baseline.build_id, Some(text_or_format_operation(request)),
        ).unwrap();
        let result = backend.compile_document(id, base, Some(&pending.token), None, base + 2)
            .unwrap_or_else(|error| panic!("Arabic underline at revision {base}: {error}"));
        assert!(result.ok && result.verification_eligible, "{}", result.log);
        let committed = backend.document_commit(id, &pending.token, &result.build_id).unwrap();
        assert_eq!(committed.revision, base + 1);
        assert_eq!(committed.sources, sources(expected));
        assert_eq!(fs::read_to_string(&path).unwrap(), SOURCE);
        baseline = result;
    }
    let restored = backend.document_history(id, 2, false).unwrap();
    assert_eq!(restored.sources, sources(&styled));
    backend.save_document(id, restored.revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), styled);
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn inline_underline_no_op_override_real_engine_workflow() {
    let source = "\\documentclass{article}\n\\expandafter\\def\\csname underline\\endcsname#1{#1}\n\
                  \\pagestyle{empty}\n\\begin{document}\nMark this word today.\n\
                  \nAnother paragraph contains \\rule{12pt}{0.4pt} near text.\n\\end{document}\n";
    let mut fixture = Fixture::new(source);
    prepare_test_verifier(&mut fixture);
    let path = fixture.root.join("project/main.tex");
    let backend = &fixture.backend;
    let project = backend.open_project_with_profile(
        Some(path.to_string_lossy().into_owned()),
        Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: "pdflatex".into() }),
    ).unwrap();
    let id = &project.id;
    let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
    assert!(baseline.ok && baseline.verification_eligible, "{}", baseline.log);
    let original = backend.document_snapshot(id).unwrap().sources;
    let flow = visual::inline_flows(source).unwrap().into_iter()
        .find(|flow| flow.text.starts_with("Mark this")).unwrap();
    let build = backend.layout_build(&baseline.build_id).unwrap();
    let inspection = backend.inspect_layout(&build, None, &Cancellation::default()).unwrap();
    let bounds = inspection.view.glyphs.iter().find(|glyph| glyph.text == "M").unwrap().bounds;
    let request: ObjectEditRequest = serde_json::from_value(json!({
        "sources":original, "main":"main.tex", "file":"main.tex", "action":"edit_plain_flow",
        "id":"no-op-underline", "selection":flow.range, "expected":flow.expected, "plain":true,
        "inline_format":{"style":"underline","start":10,"end":14},
        "inline_origin":{"page":1,"x":bounds.x,"y":bounds.y+bounds.height/2.0},
    })).unwrap();
    let planned = visual::plan_direct_text(&request).unwrap();
    assert_eq!(planned.sources["main.tex"], source.replace("this word", r"this \underline{word}"));
    let prepared = backend.document_prepare_visual(
        id, 0, planned.sources, &baseline.build_id, Some(text_or_format_operation(request)),
    ).unwrap();
    let error = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
        .err().expect("An unrelated rule cannot stand in for an invisible underline");
    assert!(error.to_lowercase().contains("underline"), "{error}");
    let snapshot = backend.document_snapshot(id).unwrap();
    assert_eq!(snapshot.revision, 0);
    assert!(!snapshot.can_undo);
    assert_eq!(snapshot.sources, original);
    assert_eq!(fs::read_to_string(&path).unwrap(), source);
    backend.document_discard(id, &prepared.token).unwrap();
}


#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn inline_underline_retained_strokes_real_engine_workflow() {
    let original = "This sentence singles out quiet text.";
    let source = format!(
        "\\documentclass{{article}}\n\\usepackage[T1]{{fontenc}}\n\\usepackage{{lmodern}}\n\
         \\pagestyle{{empty}}\n\\begin{{document}}\n{original}\n\\end{{document}}\n"
    );
    let mut fixture = Fixture::new(&source);
    prepare_test_verifier(&mut fixture);
    let path = fixture.root.join("project/main.tex");
    let backend = &fixture.backend;
    let project = backend.open_project_with_profile(
        Some(path.to_string_lossy().into_owned()),
        Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: "pdflatex".into() }),
    ).unwrap();
    let id = &project.id;
    let mut previous = backend.compile_document(id, 0, None, None, 1).unwrap();
    assert!(previous.ok && previous.verification_eligible, "{}", previous.log);
    let mut history = vec![source.clone()];
    for (index, (word, draft, expected)) in [
        (Some("quiet"), None, r"This sentence singles out \underline{quiet} text."),
        (None, Some("This sentence singles out quies text."), r"This sentence singles out \underline{quies} text."),
        (None, Some("This sentence singles out quies texs."), r"This sentence singles out \underline{quies} texs."),
        (Some("texs"), None, r"This sentence singles out \underline{quies} \underline{texs}."),
        (Some("texs"), None, r"This sentence singles out \underline{quies} texs."),
    ].into_iter().enumerate() {
        let base = index as u64;
        let snapshot = backend.document_snapshot(id).unwrap();
        let flow = visual::inline_flows(&snapshot.sources["main.tex"]).unwrap().remove(0);
        let build = backend.layout_build(&previous.build_id).unwrap();
        let inspection = backend.inspect_layout(&build, None, &Cancellation::default()).unwrap();
        let bounds = inspection.view.glyphs.iter().find(|glyph| glyph.text == "T").unwrap().bounds;
        let mut request = json!({
            "sources":snapshot.sources, "main":"main.tex", "file":"main.tex",
            "action":"edit_plain_flow", "id":"retained-underline",
            "selection":flow.range, "expected":flow.expected, "plain":true,
            "inline_origin":{"page":1,"x":bounds.x,"y":bounds.y+bounds.height/2.0},
        });
        if let Some(word) = word {
            let start = flow.text.find(word).unwrap();
            request["inline_format"] = json!({"style":"underline","start":start,"end":start+word.len()});
        } else {
            request["content"] = json!(draft.unwrap());
        }
        let request: ObjectEditRequest = serde_json::from_value(request).unwrap();
        let plan = visual::plan_direct_text(&request).unwrap();
        let expected = source.replace(original, expected);
        assert_eq!(plan.sources, sources(&expected));
        let prepared = backend.document_prepare_visual(
            id, base, plan.sources, &previous.build_id,
            Some(text_or_format_operation(request)),
        ).unwrap();
        let result = backend.compile_document(id, base, Some(&prepared.token), None, base + 2)
            .unwrap_or_else(|error| panic!("inline underline continuation at revision {base}: {error}"));
        let committed = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        assert_eq!(committed.sources, sources(&expected));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        history.push(expected);
        previous = result;
    }
    let mut revision = backend.document_snapshot(id).unwrap().revision;
    backend.save_document(id, revision).unwrap();
    assert_eq!(&fs::read_to_string(&path).unwrap(), history.last().unwrap());
    for expected in history[..history.len()-1].iter().rev() {
        let snapshot = backend.document_history(id, revision, false).unwrap();
        assert_eq!(&snapshot.sources["main.tex"], expected);
        revision = snapshot.revision;
    }
    backend.save_document(id, revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), source);
}

#[test]
#[ignore = "requires three installed TeX engines and the pinned Windows verifier"]
fn inline_list_underline_real_engine_workflow() {
    for (engine, list) in [("pdflatex", "enumerate"), ("xelatex", "itemize"), ("lualatex", "enumerate")] {
        let label = if list == "enumerate" { "\\label{it:target}" } else { "" };
        let reference = if list == "enumerate" { " See item~\\ref{it:target}." } else { "" };
        let original = format!(
            "\\documentclass{{article}}\n\\usepackage{{lmodern,microtype,hyperref}}\n\\pagestyle{{empty}}\n\
             \\begin{{document}}\n\\begin{{{list}}}\n\\item{label} Quiet draft text.\n\
             \\item Neighbour content.\n\\end{{{list}}}\nBody after the list.{reference}\n\\end{{document}}\n"
        );
        let selected = if list == "enumerate" { "draft" } else { "Quiet" };
        let with_underline = original.replace(selected, &format!(r"\underline{{{selected}}}"));
        let with_replacement = with_underline.replace("Quiet", "Calm");
        let plain = original.replace("Quiet", "Calm");
        let mut fixture = Fixture::new(&original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let mut baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        for (base, expected, formatting) in [(0, &with_underline, true), (1, &with_replacement, false), (2, &plain, true)] {
            let snapshot = backend.document_snapshot(id).unwrap();
            let source = &snapshot.sources["main.tex"];
            let item = visual::inline_flows(source).unwrap().into_iter()
                .find(|flow| flow.list_item == Some(true) && flow.text.contains("draft")).unwrap();
            let artifact = backend.layout_build(&baseline.build_id).unwrap();
            let checked = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
            let anchor = checked.view.glyphs.iter().find(|glyph| {
                glyph.text == &item.text[..1]
            }).unwrap();
            let mut request = json!({
                "sources": snapshot.sources, "main":"main.tex", "file":"main.tex",
                "action":"edit_plain_flow", "id":"list-item", "selection":item.range,
                "expected":item.expected, "plain":true,
                "inline_origin":{"page":anchor.page+1,"x":anchor.bounds.x,
                    "y":anchor.bounds.y+anchor.bounds.height/2.0},
            });
            if formatting {
                let word = if base == 2 && selected == "Quiet" { "Calm" } else { selected };
                let start = item.text.find(word).unwrap();
                request["inline_format"] = json!({"start":start,"end":start+word.len(),"style":"underline"});
            } else {
                request["content"] = json!("Calm draft text.");
            }
            let request: ObjectEditRequest = serde_json::from_value(request).unwrap();
            let plan = visual::plan_object_edit(request.clone()).unwrap();
            assert_eq!(plan.sources, sources(expected), "{engine}: unexpected source at {base}");
            let prepared = backend.document_prepare_visual(
                id, base, plan.sources, &baseline.build_id, Some(text_or_format_operation(request)),
            ).unwrap();
            baseline = backend.compile_document(id, base, Some(&prepared.token), None, base+2)
                .unwrap_or_else(|error| panic!("{engine} {list} at {base}: {error}"));
            assert!(baseline.ok && baseline.verification_eligible, "{engine}: {}", baseline.log);
            let accepted = backend.document_commit(id, &prepared.token, &baseline.build_id).unwrap();
            assert_eq!(accepted.sources, sources(expected));
        }
        backend.save_document(id, 3).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), plain);
        let mut revision = 3;
        for expected in [&with_replacement, &with_underline, &original] {
            let undone = backend.document_history(id, revision, false).unwrap();
            revision = undone.revision;
            assert_eq!(undone.sources, sources(expected));
        }
        backend.save_document(id, revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn inline_heading_format_real_engine_workflow() {
    let common = r"\documentclass{article}
\usepackage{lmodern,microtype,hyperref}
\makeatletter
\renewcommand{\subsection}{\@startsection{subsection}{2}{\z@}{-2.5ex}{1.2ex}{\normalfont\large}}
\makeatother
";
    for (engine, style, command, star, altered_bookmark) in [
        ("pdflatex", "italic", r"\textit", "", false),
        ("xelatex", "bold", r"\textbf", "*", false),
        ("lualatex", "italic", r"\textit", "", false),
        ("pdflatex", "italic", r"\textit", "", true),
    ] {
        let override_bookmark = if altered_bookmark {
            r"\pdfstringdefDisableCommands{\expandafter\def\csname textit\endcsname#1{Altered #1}}"
        } else { "" };
        let original = format!(
            "{common}{override_bookmark}\n\\begin{{document}}\n\\section{{Opening}}\n             Preceding prose stays here.\n\\subsection{star}{{A quiet heading}}\\label{{sec:heading}}\n             Following prose stays here.\n\\section{{Later}}\nFinal paragraph.\n\\end{{document}}\n",
        );
        let expected = original.replace("quiet", &format!("{command}{{quiet}}"));
        let mut fixture = Fixture::new(&original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let mut baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        for (base, expected) in [(0, &expected), (1, &original)] {
            let snapshot = backend.document_snapshot(id).unwrap();
            let flow = visual::inline_flows(&snapshot.sources["main.tex"]).unwrap()
                .into_iter().find(|flow| flow.text == "A quiet heading").unwrap();
            let inspected = backend.inspect_layout(&backend.layout_build(&baseline.build_id).unwrap(), None, &Cancellation::default()).unwrap();
            let first = inspected.view.glyphs.iter().find(|g| g.text == "A").unwrap();
            let request: ObjectEditRequest = serde_json::from_value(json!({
                "sources": snapshot.sources, "main": "main.tex", "file": "main.tex",
                "action": "edit_plain_flow", "id": "heading-style", "selection": flow.range,
                "expected": flow.expected, "plain": true,
                "inline_origin": {"page":first.page+1,"x":first.bounds.x,
                    "y":first.bounds.y+first.bounds.height/2.0},
                "inline_format": {"start":2,"end":7,"style":style},
            })).unwrap();
            let plan = visual::plan_object_edit(request.clone()).unwrap();
            assert_eq!(plan.sources, sources(expected));
            let prepared = backend.document_prepare_visual(
                id, base, plan.sources, &baseline.build_id, Some(text_or_format_operation(request)),
            ).unwrap();
            let result = backend.compile_document(id, base, Some(&prepared.token), None, base+2);
            if altered_bookmark {
                let message = result.err().expect("Changed bookmarks must prevent approval");
                assert!(message.contains("PDF bookmarks"), "{message}");
                assert_eq!(backend.document_snapshot(id).unwrap().sources, sources(&original));
                break;
            }
            baseline = result.unwrap_or_else(|message| panic!("{engine} {style} at {base}: {message}"));
            let committed = backend.document_commit(id, &prepared.token, &baseline.build_id).unwrap();
            assert_eq!(committed.sources, sources(expected));
            backend.save_document(id, committed.revision).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), *expected);
        }
        if !altered_bookmark {
            let undone = backend.document_history(id, 2, false).unwrap();
            backend.save_document(id, undone.revision).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), expected);
        }
    }
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn inline_list_break_real_engine_workflow() {
    let original = "\\documentclass{article}\r\n\\pagestyle{empty}\r\n\\begin{document}\r\n\\begin{enumerate}\r\n\\item\\label{it:proof} Quiet here begins the next sentence.\r\n\\item Other item.\r\n\\end{enumerate}\r\n\\end{document}\r\n";
    let changed = original.replace("Quiet here", "Quiet\\\\\r\nhere");
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let checked = backend.inspect_layout(&backend.layout_build(&baseline.build_id).unwrap(), None, &Cancellation::default()).unwrap();
        let first = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let item = visual::inline_flows(original).unwrap().into_iter()
            .find(|flow| flow.list_item == Some(true) && flow.text.starts_with("Quiet")).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources": project.sources, "main":"main.tex", "file":"main.tex",
            "action":"edit_plain_flow", "id":"list-break", "selection":item.range,
            "expected":item.expected, "content":"Quiet\nhere begins the next sentence.", "plain":true,
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,
                "y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} list line break: {error}"));
        let checked = backend.inspect_layout(&backend.layout_build(&result.build_id).unwrap(), None, &Cancellation::default()).unwrap();
        let quiet = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let here = checked.view.glyphs.iter().find(|glyph| glyph.text == "h").unwrap();
        assert!(here.bounds.y > quiet.bounds.y + 2.0);
        assert!((quiet.bounds.x - here.bounds.x).abs() < 2.0);
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn inline_bullet_split_real_engine_workflow() {
    let original = "\\documentclass{article}\r\n\\pagestyle{empty}\r\n\\begin{document}\r\n\\begin{itemize}\r\n  \\item\\label{it:proof} Quiet here starts the next item.\r\n  \\item Keep this item.\r\n\\end{itemize}\r\n\\end{document}\r\n";
    let changed = original.replace("Quiet here", "Quiet\r\n  \\item here");
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let checked = backend.inspect_layout(&backend.layout_build(&baseline.build_id).unwrap(), None, &Cancellation::default()).unwrap();
        let first = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let item = visual::inline_flows(original).unwrap().into_iter()
            .find(|flow| flow.list_item == Some(true) && flow.text.starts_with("Quiet")).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources": project.sources, "main":"main.tex", "file":"main.tex",
            "action":"split_bullet_item", "id":"list-split", "selection":item.range,
            "expected":item.expected, "content":"Quiet \nhere starts the next item.", "plain":true,
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,
                "y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} bullet split: {error}"));
        let checked = backend.inspect_layout(&backend.layout_build(&result.build_id).unwrap(), None, &Cancellation::default()).unwrap();
        let bullets = checked.view.glyphs.iter().filter(|glyph| is_rendered_bullet_label(&glyph.text)).collect::<Vec<_>>();
        assert_eq!(bullets.len(), 3);
        assert!(bullets[1].bounds.y > bullets[0].bounds.y);
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn inline_prose_soft_break_real_engine_workflow() {
    let original = "\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\nQuiet prose continues on the same paragraph.\n\nAnother paragraph follows.\n\\end{document}\n";
    let changed = original.replace("Quiet prose", "Quiet\\\\\nprose");
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let checked = backend.inspect_layout(&backend.layout_build(&baseline.build_id).unwrap(), None, &Cancellation::default()).unwrap();
        let first = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let flow = visual::inline_flows(original).unwrap().into_iter()
            .find(|flow| flow.text.starts_with("Quiet")).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources": project.sources, "main":"main.tex", "file":"main.tex",
            "action":"insert_inline_soft_break", "id":"prose-break", "selection":flow.range,
            "expected":flow.expected, "content":flow.text.replace("Quiet prose","Quiet\nprose"), "plain":true,
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,
                "y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} prose soft break: {error}"));
        let checked = backend.inspect_layout(&backend.layout_build(&result.build_id).unwrap(), None, &Cancellation::default()).unwrap();
        let quiet = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let prose = checked.view.glyphs.iter().find(|glyph| glyph.text == "p").unwrap();
        assert!(prose.bounds.y > quiet.bounds.y + 2.0);
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn inline_bullet_join_real_engine_workflow() {
    let original = "\\documentclass{article}\r\n\\pagestyle{empty}\r\n\\begin{document}\r\n\\begin{itemize}\r\n  \\item\\label{it:proof} Quiet\r\n  \\item here starts the next item.\r\n  \\item Keep this item.\r\n\\end{itemize}\r\n\\end{document}\r\n";
    let changed = original.replace("Quiet\r\n  \\item here", "Quiet here");
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let checked = backend.inspect_layout(&backend.layout_build(&baseline.build_id).unwrap(), None, &Cancellation::default()).unwrap();
        let first = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let items: Vec<_> = visual::inline_flows(original).unwrap().into_iter()
            .filter(|flow| flow.list_item == Some(true)).collect();
        let start = items[0].range[0];
        let end = items[1].range[1];
        let range = start..end;
        let expected = "Quiet\r\n  \\item here starts the next item.";
        assert_eq!(&original.replace("\r\n", "\n")[range], expected.replace("\r\n", "\n"));
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources": project.sources, "main":"main.tex", "file":"main.tex",
            "action":"join_bullet_items", "id":"list-join", "selection":[start,end],
            "expected":expected, "content":"Quiet here starts the next item.", "plain":true,
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,
                "y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        assert!(plan.sources["main.tex"].contains(r"\label{it:proof}"));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} bullet join: {error}"));
        let checked = backend.inspect_layout(&backend.layout_build(&result.build_id).unwrap(), None, &Cancellation::default()).unwrap();
        let bullets = checked.view.glyphs.iter().filter(|glyph| is_rendered_bullet_label(&glyph.text)).collect::<Vec<_>>();
        assert_eq!(bullets.len(), 2);
        assert!(bullets[1].bounds.y > bullets[0].bounds.y);
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
fn right_to_left_origin_uses_only_the_unique_target_row() {
    let glyph = |text: &str, x, y, target| verification::Glyph {
        text: text.into(), page: 0, bounds: Rect { x, y, width: 5.0, height: 8.0 }, target,
    };
    let mut glyphs = vec![
        glyph("ש", 80.0, 20.0, true), glyph("ל", 74.0, 20.0, true),
        glyph("מ", 55.0, 40.0, true), glyph("ת", 42.0, 20.0, false),
    ];
    let rtl = InlineOriginEvidence::from_window(&glyphs, 3).unwrap();
    assert_eq!(rtl.page, 4);
    assert_eq!(rtl.first.x, 74.0);
    glyphs.push(glyph("7", 68.0, 20.0, true));
    let mixed = InlineOriginEvidence::from_window(&glyphs, 3).unwrap();
    assert_eq!(mixed.first.x, 80.0);
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn exact_composition_real_engine_workflow() {
    let original = "\\documentclass{article}\r\n\\usepackage[T1]{fontenc}\r\n\\pagestyle{empty}\r\n\\begin{document}\r\nQuiet tail\r\n\r\nhead Quiet stays.\r\n\r\nNeighbor remains.\r\n\\end{document}\r\n";
    let replaced = "tail\r\n\r\nhead ";
    let changed = original.replace(replaced, "café \\&\\ ");
    let byte_start = original.find(replaced).unwrap();
    let projection = EditorProjection::new(original);
    let selection = [
        projection.editor_offset(byte_start).unwrap(),
        projection.editor_offset(byte_start + replaced.len()).unwrap(),
    ];
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let checked = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let first = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources, "main":"main.tex", "file":"main.tex",
            "action":"replace_plain_range", "id":"paragraph-composition", "selection":selection,
            "expected":replaced, "content":"Quiet café & Quiet stays.", "plain":true,
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,
                "y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.operation, "replace_plain_range");
        assert_eq!(plan.sources, sources(&changed));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} composition: {error}"));
        assert!(result.ok && result.verification_eligible, "{engine}: {}", result.log);
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
#[ignore = "requires installed XeLaTeX and the pinned Windows verifier"]
fn exact_composition_rtl_real_engine_workflow() {
    let main = "main.tex";
    for (language, script, environment, source_text, selected, composed) in [
        ("hebrew", "Hebrew", "hebrew", "שלום עולם", "עולם", "עוֹלם"),
        ("arabic", "Arabic", "Arabic", "مرحبا بكم", "بكم", "بِكم"),
        ("hebrew", "Hebrew", "hebrew", "שלום 123 עולם", "123", "456"),
    ] {
        let source = format!(
            "\\documentclass{{article}}\n\\usepackage{{fontspec,polyglossia}}\n\\setdefaultlanguage{{english}}\n\\setotherlanguage{{{language}}}\n\\setmainfont{{Arial}}\n\\newfontfamily\\{language}font[Script={script}]{{Arial}}\n\\pagestyle{{empty}}\n\\begin{{document}}\nBefore stays.\n\n\\begin{{{environment}}}\n{source_text}\n\\end{{{environment}}}\n\nAfter stays.\n\\end{{document}}\n"
        );
        let changed = source.replace(selected, composed);
        let projection = EditorProjection::new(&source);
        let start = source.find(selected).unwrap();
        let selection = [projection.editor_offset(start).unwrap(),
            projection.editor_offset(start + selected.len()).unwrap()];
        let mut fixture = Fixture::new(&source);
        prepare_test_verifier(&mut fixture);
        let backend = &fixture.backend;
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: main.into(), engine: "xelatex".into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{language}: {}", baseline.log);
        let glyphs = backend.inline_glyphs(InlineGlyphRequest { build_id: baseline.build_id.clone(), page: 1 }).unwrap();
        let first = glyphs.glyphs.iter().filter(|glyph| glyph.text.chars().any(|ch|
            ('\u{0590}'..='\u{08ff}').contains(&ch)))
            .min_by(|a,b| a.x.total_cmp(&b.x)).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources,"main":main,"file":main,"action":"replace_plain_range",
            "id":"rtl-composition","selection":selection,"expected":selected,
            "content":source_text.replace(selected,composed),"plain":true,
            "inline_origin":{"page":1,"x":first.x,"y":first.y+first.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone())
            .unwrap_or_else(|error| panic!("{language} composition plan: {error}"));
        assert_eq!(plan.sources, sources(&changed));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(
            id, 0, Some(&prepared.token), None, 2,
        ).unwrap_or_else(|error| panic!("{language} composition: {error}"));
        assert!(result.ok && result.verification_eligible, "{language}: {}", result.log);
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
    }
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn inline_paragraph_delete_real_engine_workflow() {
    let original = "\\documentclass{article}\r\n\\pagestyle{empty}\r\n\\begin{document}\r\nQuiet tail\r\n\r\nhead Quiet stays.\r\n\r\nNeighbor remains.\r\n\\end{document}\r\n";
    let deleted = "tail\r\n\r\nhead ";
    let changed = original.replace(deleted, "");
    let byte_start = original.find(deleted).unwrap();
    let projection = EditorProjection::new(original);
    let selection = [
        projection.editor_offset(byte_start).unwrap(),
        projection.editor_offset(byte_start + deleted.len()).unwrap(),
    ];
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let checked = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let first = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources": project.sources, "main":"main.tex", "file":"main.tex",
            "action":"delete_plain_range", "id":"paragraph-delete", "selection":selection,
            "expected":deleted, "content":"Quiet Quiet stays.", "plain":true,
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,
                "y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} paragraph selection delete: {error}"));
        assert!(result.ok && result.verification_eligible, "{engine}: {}", result.log);
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn deleting_all_selected_prose_real_engine_workflow_preserves_neighbors_and_undo_range() {
    let original = "\\documentclass{article}\r\n\\pagestyle{empty}\r\n\\begin{document}\r\nBefore.\r\n\r\nQuiet text.\r\n\r\nAfter.\r\n\\end{document}\r\n";
    let erased = "Quiet text.";
    let changed = original.replace(erased, "");
    let file_name = "main.tex";
    let projection = EditorProjection::new(original);
    let start = original.find(erased).unwrap();
    let anchor = projection.editor_offset(start).unwrap();
    let head = projection.editor_offset(start + erased.len()).unwrap();
    let mut fixture = Fixture::new(original);
    prepare_test_verifier(&mut fixture);
    let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
    let backend = &fixture.backend;
    let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
        schema: 1, main: file_name.into(), engine: "pdflatex".into(),
    })).unwrap();
    let id = &project.id;
    let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
    let build = backend.layout_build(&baseline.build_id).unwrap();
    let inspection = backend.inspect_layout(&build, None, &Cancellation::default()).unwrap();
    let glyph = inspection.view.glyphs.iter().find(|glyph| glyph.text=="Q").unwrap();
    let request: ObjectEditRequest = serde_json::from_value(json!({
        "sources":project.sources, "main":file_name, "file":file_name,
        "action":"delete_plain_range", "id":"delete-entire-paragraph", "expected":erased,
        "selection":[anchor,head], "content":"", "plain":true,
        "inline_origin":{"page":glyph.page+1,"x":glyph.bounds.x,"y":glyph.bounds.y+glyph.bounds.height/2.0},
    })).unwrap();
    let plan = visual::plan_object_edit(request.clone()).unwrap();
    assert_eq!(plan.sources, sources(&changed));
    let prepared = backend.document_prepare_visual(
        id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
    ).unwrap();
    let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2).unwrap();
    assert!(result.verification_eligible);
    backend.document_selection(id, 0, file_name.into(), head, anchor, Vec::new()).unwrap();
    let edited = backend.document_commit(id,&prepared.token,&result.build_id).unwrap();
    backend.save_document(id, edited.revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), changed);
    let reopened = backend.open_project(Some(path.clone())).unwrap();
    assert_eq!(reopened.sources, sources(&changed));
    let undone = backend.document_history(id, edited.revision, false).unwrap();
    let selection = undone.selection.unwrap();
    assert_eq!((selection.file.as_str(),selection.anchor,selection.head),(file_name,head,anchor));
    backend.save_document(id, undone.revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn verified_paragraph_delete_real_engine_workflow_across_two_physical_pages() {
    let original = concat!(
        "\\documentclass{article}\r\n\\pagestyle{empty}\r\n",
        "\\setlength{\\textheight}{44pt}\r\n\\setlength{\\parskip}{3pt}\r\n",
        "\\begin{document}\r\nAlpha opens.\r\n\r\nBravo next.\r\n\r\n",
        "Quiet tail\r\n\r\nhead Quiet stays.\r\n\r\nRemain unchanged.\r\n\\end{document}\r\n",
    );
    let erased = "tail\r\n\r\nhead ";
    let changed = original.replace(erased, "");
    let start = original.find(erased).unwrap();
    let p = EditorProjection::new(original);
    let selection = [p.editor_offset(start).unwrap(),p.editor_offset(start+erased.len()).unwrap()];
    let mut fixture = Fixture::new(original);
    prepare_test_verifier(&mut fixture);
    let path = fixture.root.join("project/main.tex");
    let backend = &fixture.backend;
    let project = backend.open_project_with_profile(Some(path.to_string_lossy().into_owned()), Some(ProjectProfile {
        schema: 1, main: "main.tex".into(), engine: "pdflatex".into(),
    })).unwrap();
    let id = &project.id;
    let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
    let build = backend.layout_build(&baseline.build_id).unwrap();
    let inspection = backend.inspect_layout(&build, None, &Cancellation::default()).unwrap();
    assert_eq!(inspection.view.pages.len(),2);
    let first = inspection.view.glyphs.iter().find(|glyph| glyph.text=="Q" && glyph.page==0).unwrap();
    assert!(inspection.view.glyphs.iter().any(|glyph| glyph.text=="Q" && glyph.page==1));
    let request: ObjectEditRequest = serde_json::from_value(json!({
        "sources":project.sources, "main":"main.tex", "file":"main.tex",
        "action":"delete_plain_range", "id":"join-page-paragraphs", "expected":erased, "selection":selection,
        "content":"Quiet Quiet stays.", "plain":true,
        "inline_origin":{"page":1,"delete_end_page":2,
            "x":first.bounds.x,"y":first.bounds.y+first.bounds.height/2.0},
    })).unwrap();
    let plan = visual::plan_object_edit(request.clone()).unwrap();
    assert_eq!(plan.sources, sources(&changed));
    let mut wrong = request.clone();
    wrong.inline_origin.as_mut().unwrap().delete_end_page=Some(3);
    assert!(visual::plan_object_edit(wrong).is_err());
    let operation = typed_plain_range(request, PlainRangeAction::Delete);
    let prepared = backend.document_prepare_visual(
        id, 0, plan.sources, &baseline.build_id, Some(operation),
    ).unwrap();
    let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2).unwrap();
    assert!(result.verification_eligible);
    let edited = backend.document_commit(id,&prepared.token,&result.build_id).unwrap();
    backend.save_document(id,edited.revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), changed);
    let undone = backend.document_history(id,edited.revision,false).unwrap();
    backend.save_document(id,undone.revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
}

#[test]
fn paragraph_order_proof_distinguishes_equal_counts_in_a_different_order() {
    let profile = |runs: &[&str]| {
        let mut counts = BTreeMap::new();
        let mut order = Some(Sha256::new());
        for run in runs {
            record_outside_text(&mut counts, &mut order, (*run).to_owned());
        }
        (counts, order.unwrap().finalize())
    };
    let (before_counts, before_order) = profile(&["Alpha", "Beta", "Alpha"]);
    let (after_counts, after_order) = profile(&["Alpha", "Alpha", "Beta"]);
    assert_eq!(before_counts, after_counts);
    assert_ne!(before_order, after_order);
    assert_eq!(before_order, profile(&["Alpha\n", "Beta ", "Alpha"]).1);
    assert_eq!(before_order, profile(&["Al", "pha B", "etaAl", "pha"]).1);
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn staged_image_and_table_real_engine_workflow_verifies_export_and_save() {
    let original = concat!(
        "\\documentclass{article}\n\\usepackage{graphicx}\n\\pagestyle{empty}\n",
        "\\begin{document}\nBefore the grid.\n\n",
        "\\begin{tabular}{ll}\nLeft & Same \\\\\nRight & Same \\\\\n\\end{tabular}\n\n",
        "After the grid.\n\n\\end{document}\n"
    );
    let mut fixture = Fixture::new(original);
    prepare_test_verifier(&mut fixture);
    let root = fixture.root.join("project");
    let file = root.join("main.tex");
    let asset = fixture.root.join("outside.png");
    let bytes = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/fixtures/adapters/image.png"));
    fs::write(&asset, bytes).unwrap();
    let backend = &fixture.backend;
    let project = backend.open_project_with_profile(
        Some(file.to_string_lossy().into_owned()),
        Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: "pdflatex".into() }),
    ).unwrap();
    let id = &project.id;
    let imported = backend.import_image(id, 0, &asset.to_string_lossy()).unwrap();
    let published = root.join(&imported.asset);
    let cursor = original.find("\\end{document}").unwrap();
    let inserted = original.replace(
        "\\end{document}",
        &format!("\n\\includegraphics[width=0.5\\linewidth,keepaspectratio]{{{}}}\n\\end{{document}}", imported.asset),
    );
    let changed = inserted.replace("Right & Same", "Right & Changed");
    let grid = crate::service::adapters::describe(&inserted).unwrap().into_iter()
        .find(|control| control.kind == "table-grid").unwrap();
    for (base, input, expected, control, selection, key, value) in [
        (0, original, inserted.as_str(), None, Some([cursor, cursor]), "insert_image", imported.asset.as_str()),
        (1, inserted.as_str(), changed.as_str(), Some(grid.id), None, "cell_1_1", "Changed"),
    ] {
        let baseline = backend.compile_document(id, base, None, None, base * 2 + 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{}", baseline.log);
        let request = crate::service::AdapterRequest {
            sources: sources(input), main: "main.tex".into(), file: "main.tex".into(),
            expected_source: input.into(), control, selection, key: key.into(), value: value.into(),
        };
        let plan = crate::service::plan_adapter(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(expected));
        let prepared = backend.document_prepare_visual(
            id, base, plan.sources, &baseline.build_id, Some(VisualOperation::Adapter { request }),
        ).unwrap();
        let result = backend.compile_document(id, base, Some(&prepared.token), None, base * 2 + 2).unwrap();
        assert!(result.ok && result.verification_eligible, "{}", result.log);
        let committed = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        assert_eq!(committed.sources, sources(expected));
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        assert!(!published.exists());
    }
    let archive = fixture.root.join("edited.zip");
    backend.export_project_archive(id, 2, &archive.to_string_lossy()).unwrap();
    let members = texloom_build::project_io::read_archive_bytes(&fs::read(archive).unwrap()).unwrap();
    assert_eq!(members[&imported.asset].as_slice(), bytes);
    assert_eq!(members["main.tex"], changed.as_bytes());
    assert!(!published.exists());
    let undo = backend.document_history(id, 2, false).unwrap();
    assert_eq!(undo.sources, sources(&inserted));
    let redo = backend.document_history(id, undo.revision, true).unwrap();
    assert_eq!(redo.sources, sources(&changed));
    backend.save_document(id, redo.revision).unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), changed);
    assert_eq!(fs::read(published).unwrap().as_slice(), bytes);
    assert_eq!(fs::read(asset).unwrap().as_slice(), bytes);
    let reopened = backend.open_project(Some(file.to_string_lossy().into_owned())).unwrap();
    assert_eq!(reopened.sources, sources(&changed));
    let output = external_engine("pdflatex")
        .args(["-no-shell-escape", "-halt-on-error", "-interaction=nonstopmode", "main.tex"])
        .current_dir(&root).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stdout));
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn remove_one_rendered_image_reference_real_engine_workflow_preserves_caption_and_shared_asset() {
    let original = "\\documentclass{article}\r\n\\usepackage{graphicx}\r\n\\pagestyle{empty}\r\n\\begin{document}\r\n\\begin{figure}[htbp]\r\n  \\includegraphics[width=2cm]{image.png}\r\n  \\caption{Keep this caption.}\r\n\\end{figure}\r\nKeep the second use.\r\n\r\n\\includegraphics[width=1cm]{image.png}\r\n\\end{document}\r\n";
    let changed = original.replace(r"\includegraphics[width=2cm]{image.png}", "");
    let image = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x02, 0x08, 0x02, 0x00, 0x00, 0x00, 0x16, 0xe3, 0x21, 0x70, 0x00, 0x00, 0x00, 0x10, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xb0, 0xab, 0x08, 0x62, 0x88, 0x98, 0x91, 0x0a, 0x00, 0x08, 0xc1, 0x02, 0x5e, 0xfa, 0xbe, 0x1e, 0xe4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(original);
        prepare_test_verifier(&mut fixture);
        let file = fixture.root.join("project/main.tex");
        let asset = fixture.root.join("project/image.png");
        fs::write(&asset, image).unwrap();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(file.to_string_lossy().into_owned()),
            Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: engine.into() })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let control = crate::service::adapters::describe(original).unwrap().into_iter()
            .find(|control| control.removable_image == Some(true)).unwrap();
        let request = crate::service::AdapterRequest {
            sources: project.sources, main: "main.tex".into(), file: "main.tex".into(),
            expected_source: original.into(), control: Some(control.id), selection: None,
            key: "remove_image_reference".into(), value: String::new(),
        };
        let plan = crate::service::plan_adapter(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Adapter { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine} image reference: {error}"));
        let committed = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, committed.revision).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), changed);
        assert_eq!(fs::read(&asset).unwrap(), image);
        let undone = backend.document_history(id, committed.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        assert_eq!(fs::read(&asset).unwrap(), image);
    }
}

#[test]
fn image_removal_refuses_a_size_change_to_the_remaining_image() {
    let before = BTreeMap::from([((100, 200), 1), ((300, 400), 1)]);
    assert!(removes_one_image(&before, &BTreeMap::from([((100, 200), 1)])));
    assert!(!removes_one_image(&before, &BTreeMap::from([((105, 200), 1)])));
    assert!(!removes_one_image(&before, &BTreeMap::new()));
}

#[test]
fn raster_resize_requires_exactly_one_changed_image_size() {
    let before = BTreeMap::from([((100, 200), 2), ((300, 400), 1)]);
    assert!(resizes_one_image(&before, &BTreeMap::from([((100, 200), 1), ((300, 400), 2)])));
    assert!(!resizes_one_image(&before, &before));
    assert!(!resizes_one_image(&before, &BTreeMap::from([((300, 400), 3)])));
    assert!(!resizes_one_image(&before, &BTreeMap::from([((100, 200), 1), ((300, 400), 1)])));
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn layout_adapter_requires_consumed_image_and_visible_style_real_engine_workflow() {
    let source = concat!(
        "\\documentclass{article}\n\\usepackage{graphicx}\n\\pagestyle{empty}\n",
        "\\begin{document}\nVisible Roman words.\n\n",
        "\\iffalse\n% Hidden candidate position.\n\\fi\n\\end{document}\n",
    );
    let asset = "images/example.png";
    let image = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/fixtures/adapters/image.png"));
    let start = source.find("Visible").unwrap();
    let selection = [start, start + "Visible Roman words.".len()];
    let hidden = source.find("% Hidden").unwrap();
    let visible = source.find("\\end{document}").unwrap();
    for (intent, key, value, range, refusal) in [
        (AdapterIntent::Style { selection, value: "bold".into() }, "style", "bold", selection, None),
        (AdapterIntent::Style { selection, value: "serif".into() }, "style", "serif", selection,
            Some("style has no visible effect")),
        (AdapterIntent::InsertImage { cursor: visible, asset: asset.into() }, "insert_image", asset,
            [visible, visible], None),
        (AdapterIntent::InsertImage { cursor: hidden, asset: asset.into() }, "insert_image", asset,
            [hidden, hidden], Some("did not consume the requested image input")),
    ] {
        let mut fixture = Fixture::new(source);
        prepare_test_verifier(&mut fixture);
        let root = fixture.root.join("project");
        let file = root.join("main.tex");
        fs::create_dir(root.join("images")).unwrap();
        fs::write(root.join(asset), image).unwrap();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(file.to_string_lossy().into_owned()),
            Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: "pdflatex".into() })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok, "{}", baseline.log);
        let planned = crate::service::plan_adapter(crate::service::AdapterRequest {
            sources: project.sources, main: "main.tex".into(), file: "main.tex".into(),
            expected_source: source.into(), control: None, selection: Some(range),
            key: key.into(), value: value.into(),
        }).unwrap();
        let expected = planned.sources["main.tex"].clone();
        let operation = VisualOperation::EditAdapter { file: "main.tex".into(), expected_source: source.into(), intent };
        let token = backend.document_prepare_visual(id, 0, planned.sources, &baseline.build_id, Some(operation)).unwrap().token;
        let result = backend.compile_document(id, 0, Some(&token), None, 2);
        assert_eq!(fs::read_to_string(&file).unwrap(), source);
        if let Some(message) = refusal {
            match result {
                Ok(_) => panic!("{key} {value} approved without {message}"),
                Err(error) => assert!(error.contains(message), "{key} {value}: {error}"),
            }
            assert_eq!(backend.document_snapshot(id).unwrap().sources, sources(source));
        } else {
            let result = result.unwrap_or_else(|error| panic!("{key} {value}: {error}"));
            assert!(result.ok, "{}", result.log);
            let written = backend.document_commit(id, &token, &result.build_id).unwrap();
            backend.save_document(id, written.revision).unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), expected);
        }
        assert_eq!(fs::read(root.join(asset)).unwrap(), image);
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn inline_paragraph_enter_real_engine_workflow() {
    for reflow in [false, true] {
        let preset = if reflow { "\\setlength{\\textheight}{26pt}\r\n\\setlength{\\parskip}{8pt}\r\n" } else { "" };
        let original = format!("\\documentclass{{article}}\r\n\\pagestyle{{empty}}\r\n{preset}\\begin{{document}}\r\nBefore.\r\n\r\nQuiet first. Next sentence.\r\n\r\nAfter.\r\n\\end{{document}}\r\n");
        let changed = original.replace(". Next", ".\r\n\r\nNext");
        let byte_start = original.find(" Next").unwrap();
        let projection = EditorProjection::new(&original);
        let point = projection.editor_offset(byte_start).unwrap();
        let mut fixture = Fixture::new(&original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: "pdflatex".into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let checked = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let first = checked.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources": project.sources, "main":"main.tex", "file":"main.tex",
            "action":"split_plain_paragraph", "id":"paragraph-enter", "selection":[point,point+1],
            "expected":" ", "content":"Quiet first.\nNext sentence.", "plain":true,
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,
                "y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        let operation = typed_plain_range(request, PlainRangeAction::Split);
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(operation),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("ordinary prose split (reflow {reflow}): {error}"));
        assert!(result.ok && result.verification_eligible, "{}", result.log);
        let artifact = backend.layout_build(&result.build_id).unwrap();
        let checked = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let page_of = |s| checked.view.glyphs.iter().find(|glyph| glyph.text == s).unwrap().page;
        assert_eq!(page_of("N"), page_of("Q")+usize::from(reflow));
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn heading_paragraph_real_engine_workflow_preserves_reference_labels() {
    let original = "\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\n\\section[Short title]{Verified title}\\label{sec:checked}\nFollowing prose.\n\\section*{Separate section}\\label{sec:other}\nFollowing section body.\n\\end{document}\n";
    let changed = original.replace("{sec:checked}", "{sec:checked}\n\nNew cost is 15\\%.\n\n");
    let mut fixture = Fixture::new(original);
    prepare_test_verifier(&mut fixture);
    let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
    let backend = &fixture.backend;
    let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
        schema: 1, main: "main.tex".into(), engine: "pdflatex".into(),
    })).unwrap();
    let id = &project.id;
    let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
    let artifact = backend.layout_build(&baseline.build_id).unwrap();
    let checked = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
    let first = checked.view.glyphs.iter().find(|glyph| glyph.text == "1").unwrap();
    let flow = visual::inline_flows(original).unwrap().into_iter().find(|flow| flow.text == "Verified title").unwrap();
    assert!(flow.heading_after.unwrap()>flow.range[1]+1);
    let request: ObjectEditRequest = serde_json::from_value(json!({
        "sources":project.sources, "main":"main.tex", "file":"main.tex",
        "action":"insert_inline_continuation", "id":"heading-paragraph", "selection":flow.range,
        "expected":flow.expected, "content":"New cost is 15%.", "plain":true,
        "inline_origin":{"page":first.page+1,"x":first.bounds.x,"y":first.bounds.y+first.bounds.height/2.0},
    })).unwrap();
    let plan = visual::plan_object_edit(request.clone()).unwrap();
    assert_eq!(plan.sources, sources(&changed));
    let prepared = backend.document_prepare_visual(
        id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
    ).unwrap();
    let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2).unwrap();
    assert!(result.ok && result.verification_eligible, "{}", result.log);
    let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
    backend.save_document(id, edited.revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), changed);
    let undone = backend.document_history(id, edited.revision, false).unwrap();
    backend.save_document(id, undone.revision).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn inline_continuation_real_engine_workflow_adds_prose_and_standard_list_items() {
    let fixtures = [
        (
            "\\begin{document}\nQuiet prose.\n\nLast prose.\n\\end{document}",
            "Quiet prose.", "Fresh paragraph.", "\n\nFresh paragraph.\n\n", "Q",
        ),
        (
            "\\begin{document}\n\\begin{itemize}\n\\item Outer parent.\n\\begin{itemize}\n  \\item\\label{keep} Quiet nested.\n  \\item Later nested.\n\\end{itemize}\n\\item Outer sibling.\n\\end{itemize}\n\\end{document}",
            "Quiet nested.", "Fresh nested item.", "\n  \\item Fresh nested item.\n", "Q",
        ),
        (
            "\\begin{document}\n\\begin{enumerate}\n\\item Earlier numbered.\n\\item\\label{item:kept} Quiet numbered.\n\\end{enumerate}\n\\end{document}",
            "Quiet numbered.", "Next numbered item.", "\n\\item Next numbered item.\n", "Q",
        ),
    ];
    for (contents, selected, body, insertion, letter) in fixtures {
        let original = format!("\\documentclass{{article}}\n\\pagestyle{{empty}}\n{contents}");
        let at = original.find(selected).unwrap() + selected.len();
        let mut changed = original.clone();
        changed.insert_str(at, insertion);
        let mut fixture = Fixture::new(&original);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: "pdflatex".into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let checked = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let first = checked.view.glyphs.iter().find(|glyph| glyph.text == letter).unwrap();
        let projection = EditorProjection::new(&original);
        let start = projection.editor_offset(at-selected.len()).unwrap();
        let end = projection.editor_offset(at).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources,"main":"main.tex","file":"main.tex",
            "action":"insert_inline_continuation", "id":"add-following-text",
            "selection":[start,end],"expected":selected,"content":body,"plain":true,
            "inline_origin":{"page":first.page+1,"x":first.bounds.x,"y":first.bounds.y+first.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{selected}: {error}"));
        assert!(result.ok && result.verification_eligible, "{}", result.log);
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        backend.save_document(id, undone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn inline_paragraph_paste_real_engine_workflow() {
    let prior = "\\documentclass{article}\r\n\\pagestyle{empty}\r\n\\begin{document}\r\nQuiet tail\r\n\r\nhead remains.\r\n\r\nUnchanged.\r\n\\end{document}\r\n";
    let removed = "tail\r\n\r\nhead ";
    let start = prior.find(removed).unwrap();
    let projection = EditorProjection::new(prior);
    let from = projection.editor_offset(start).unwrap();
    let to = projection.editor_offset(start + removed.len()).unwrap();
    for (engine, rendered, escaped) in [
        ("pdflatex", "Quiet 15% & remains.", "15\\% \\&\\ "),
        ("xelatex", "Quiet 15% & remains.", "15\\% \\&\\ "),
        ("lualatex", "Quiet 15% & remains.", "15\\% \\&\\ "),
        ("pdflatex", "Quiet 15%\nNew & remains.", "15\\%\r\n\r\nNew \\&\\ "),
    ] {
        let changed = prior.replace(removed, escaped);
        let mut fixture = Fixture::new(prior);
        prepare_test_verifier(&mut fixture);
        let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
        let backend = &fixture.backend;
        let project = backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: engine.into(),
        })).unwrap();
        let id = &project.id;
        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let inspection = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap();
        let glyph = inspection.view.glyphs.iter().find(|glyph| glyph.text == "Q").unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources,"main":"main.tex","file":"main.tex",
            "action":"replace_plain_range","id":"exact-clipboard-paste","selection":[from,to],
            "expected":removed,"content":rendered,"plain":true,
            "inline_origin":{"page":glyph.page+1,"x":glyph.bounds.x,"y":glyph.bounds.y+glyph.bounds.height/2.0},
        })).unwrap();
        let plan = visual::plan_object_edit(request.clone()).unwrap();
        assert_eq!(plan.sources, sources(&changed));
        let operation = typed_plain_range(request, PlainRangeAction::Replace);
        let prepared = backend.document_prepare_visual(
            id, 0, plan.sources, &baseline.build_id, Some(operation),
        ).unwrap();
        let result = backend.compile_document(id, 0, Some(&prepared.token), None, 2)
            .unwrap_or_else(|error| panic!("{engine}, {rendered:?}: {error}"));
        assert!(result.ok && result.verification_eligible, "{}", result.log);
        backend.document_selection(id, 0, "main.tex".into(), to, from, Vec::new()).unwrap();
        let edited = backend.document_commit(id, &prepared.token, &result.build_id).unwrap();
        backend.save_document(id, edited.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        let undone = backend.document_history(id, edited.revision, false).unwrap();
        assert_eq!(undone.sources, sources(prior));
        let selection = undone.selection.unwrap();
        assert_eq!((selection.anchor, selection.head), (to, from));
        let redone = backend.document_history(id, undone.revision, true).unwrap();
        backend.save_document(id, redone.revision).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), changed);
        assert_eq!(backend.open_project(Some(path.clone())).unwrap().sources, sources(&changed));
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn included_tex_atoms_real_engine_workflow_rejects_an_identical_occurrence_on_the_wrong_page() {
    let main = concat!(
        "\\documentclass{article}\n\\pagestyle{empty}\n\\begin{document}\nIntro.\n",
        "\\clearpage \\input{./chapter}\n\\newpage \\input{twin}\n\\end{document}"
    );
    const INCLUDED: &str = "Quiet 256~MiB limit---then 64\\nobreakspace{}KiB.\r\n";
    let mut fixture = Fixture::new(main);
    prepare_test_verifier(&mut fixture);
    let path = fixture.root.join("project");
    let chapter = path.join("chapter.tex");
    let twin = path.join("twin.tex");
    fs::write(&chapter, INCLUDED).unwrap();
    fs::write(&twin, INCLUDED).unwrap();
    let backend = &fixture.backend;
    let project = backend
        .open_project_with_profile(
            Some(path.join("main.tex").to_string_lossy().into_owned()),
            Some(ProjectProfile {
                schema: 1,
                main: "main.tex".into(),
                engine: "pdflatex".into(),
            }),
        )
        .unwrap();
    let id = &project.id;
    let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
    assert!(
        baseline.ok && baseline.verification_eligible,
        "{}",
        baseline.log
    );
    let before = backend.layout_build(&baseline.build_id).unwrap();
    let inspection = backend
        .inspect_layout(&before, None, &Cancellation::default())
        .unwrap();
    let baseline_glyphs: Vec<_> = inspection
        .view
        .glyphs
        .iter()
        .filter(|glyph| glyph.text == "Q")
        .collect();
    assert_eq!(baseline_glyphs.len(), 2);
    assert_ne!(baseline_glyphs[0].page, baseline_glyphs[1].page);
    let at = INCLUDED.find("limit").unwrap();
    let request_at = |glyph: &verification::Glyph| -> ObjectEditRequest {
        serde_json::from_value(json!({
            "sources":project.sources,"main":"main.tex","file":"chapter.tex",
            "action":"replace_plain_range","id":"included-tex-atoms","selection":[at,at+5],
            "expected":"limit","content":"Quiet 256\u{a0}MiB quota—then 64\u{a0}KiB.","plain":true,
            "inline_origin":{"page":glyph.page+1,"x":glyph.bounds.x,"y":glyph.bounds.y+glyph.bounds.height/2.0},
        })).unwrap()
    };
    let mut expected = project.sources.clone();
    expected.insert("chapter.tex".into(), INCLUDED.replace("limit", "quota"));
    let wrong = backend
        .document_prepare_visual(
            id,
            0,
            expected.clone(),
            &baseline.build_id,
            Some(VisualOperation::Text {
                request: request_at(baseline_glyphs[1]),
            }),
        )
        .unwrap();
    assert!(backend
        .compile_document(id, 0, Some(&wrong.token), None, 2)
        .is_err());
    backend.document_discard(id, &wrong.token).unwrap();
    assert_eq!(
        backend.document_snapshot(id).unwrap().sources,
        project.sources
    );
    let correct = backend
        .document_prepare_visual(
            id,
            0,
            expected.clone(),
            &baseline.build_id,
            Some(VisualOperation::Text {
                request: request_at(baseline_glyphs[0]),
            }),
        )
        .unwrap();
    let result = backend
        .compile_document(id, 0, Some(&correct.token), None, 3)
        .unwrap();
    assert!(result.ok && result.verification_eligible, "{}", result.log);
    let commit = backend
        .document_commit(id, &correct.token, &result.build_id)
        .unwrap();
    backend.save_document(id, commit.revision).unwrap();
    assert_eq!(
        fs::read_to_string(&chapter).unwrap(),
        expected["chapter.tex"]
    );
    assert_eq!(fs::read_to_string(&twin).unwrap(), INCLUDED);
}

#[test]
#[ignore = "requires installed TeX engines and the pinned Windows verifier"]
fn generated_source_lookup_real_engine_workflow_uses_the_displayed_page_and_rejects_a_stale_build() {
    let main = concat!(
        "\\documentclass{article}\n\\pagestyle{empty}\n\\newcommand{\\Name}{Quince}\n",
        "\\begin{document}\n\\section{Introduction}\\label{sec:intro}\n",
        "\\clearpage \\input{./chapter}\n\\newpage \\input{twin}\n\\end{document}\n",
    );
    const INCLUDED: &str = concat!(
        "Original declaration stays elsewhere.\r\n\r\n",
        "First \\Name{} on this page.\r\n\r\n",
        "The reference is \\ref{sec:intro} here.\r\n",
    );
    for engine in ["pdflatex", "xelatex", "lualatex"] {
        let mut fixture = Fixture::new(main);
        prepare_test_verifier(&mut fixture);
        let root = fixture.root.join("project");
        for file in ["chapter.tex", "twin.tex"] {
            fs::write(root.join(file), INCLUDED).unwrap();
        }
        let backend = &fixture.backend;
        let project = backend
            .open_project_with_profile(
                Some(root.join("main.tex").to_string_lossy().into_owned()),
                Some(ProjectProfile {
                    schema: 1,
                    main: "main.tex".into(),
                    engine: engine.into(),
                }),
            )
            .unwrap();
        let id = &project.id;
        let flows = visual::project_inline_flows(&visual::InlineProjectRequest {
            main: "main.tex".into(),
            sources: project.sources.clone(),
        })
        .unwrap();
        for file in ["chapter.tex", "twin.tex"] {
            let text = flows
                .iter()
                .find(|flow| flow.file == file && flow.primary.text.contains("Quince"))
                .unwrap();
            let command = EditorProjection::new(INCLUDED)
                .editor_offset(INCLUDED.find("\\Name").unwrap())
                .unwrap();
            let generated = "Quince";
            let normal_start = text.primary.text.split_once(generated).unwrap().0;
            let literal = text.primary.literal_text.as_deref().unwrap_or(&text.primary.text);
            let literal_start = literal.split_once(generated).unwrap().0;
            let start = normal_start.encode_utf16().count();
            let end = start + generated.encode_utf16().count();
            let literal_start = literal_start.encode_utf16().count();
            assert_eq!(
                text.primary.generated_anchors.as_deref(),
                Some(&[[start, end, literal_start, command]][..])
            );
        }

        let baseline = backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(
            baseline.ok && baseline.verification_eligible,
            "{engine}: {}",
            baseline.log
        );
        let artifact = backend.layout_build(&baseline.build_id).unwrap();
        let inspection = backend
            .inspect_layout(&artifact, None, &Cancellation::default())
            .unwrap();
        let lookup = |glyph: &verification::Glyph| {
            backend.inverse(
                &baseline.build_id,
                glyph.page + 1,
                glyph.bounds.x + glyph.bounds.width / 2.0,
                glyph.bounds.y + glyph.bounds.height / 2.0,
            )
        };
        for (page, file) in [(1, "chapter.tex"), (2, "twin.tex")] {
            for (character, line) in [("Q", 3), ("1", 5)] {
                let mut glyphs = inspection
                    .view
                    .glyphs
                    .iter()
                    .filter(|glyph| glyph.page == page && glyph.text == character);
                let glyph = glyphs
                    .next()
                    .unwrap_or_else(|| panic!("{engine} page {} lacks {character}", page + 1));
                assert!(glyphs.next().is_none());
                let mapped = lookup(glyph).unwrap();
                assert_eq!(
                    (mapped.file.as_str(), mapped.line),
                    (file, line),
                    "{engine}"
                );
            }
        }
        assert_eq!(
            backend.document_snapshot(id).unwrap().sources,
            project.sources
        );
        for file in ["chapter.tex", "twin.tex"] {
            assert_eq!(fs::read(root.join(file)).unwrap(), INCLUDED.as_bytes());
        }
        backend
            .document_edit(
                id,
                0,
                "main.tex",
                vec![EditorChange {
                    offset: 0,
                    length: 0,
                    text: "% a newer revision\n".into(),
                }],
                None,
            )
            .unwrap();
        let first = inspection
            .view
            .glyphs
            .iter()
            .find(|glyph| glyph.text == "Q")
            .unwrap();
        assert!(matches!(lookup(first), Err(error) if error.contains("source changed")));
    }
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn paragraph_spacing_real_engine_workflow_keeps_rendered_content_and_exact_source_through_save_and_undo() {
    let main = concat!(
        "\\documentclass[12pt]{article}\n\\pagestyle{empty}\n",
        "\\setlength{\\parindent}{40pt}\n\\setlength{\\parindent}{12pt}\n",
        "\\begin{document}\nQuiet heading.\n\n",
        "\\input{signature}\n\nStable footer.\n\\end{document}\n",
    );
    const SIGNATURE: &str = concat!(
        "\\noindent\\begin{minipage}{\\linewidth}\r\n",
        "First line\\\\*[ +02.0 pt ]\r\n",
        "Second line.\r\n\\end{minipage}\r\n",
    );
    let mut fixture = Fixture::new(main);
    prepare_test_verifier(&mut fixture);
    let root = fixture.root.join("project");
    let main_path = root.join("main.tex");
    let included_path = root.join("signature.tex");
    fs::write(&included_path, SIGNATURE).unwrap();
    let backend = &fixture.backend;
    let profile = || ProjectProfile {
        schema: 1,
        main: "main.tex".into(),
        engine: "pdflatex".into(),
    };
    let path = || Some(main_path.to_string_lossy().into_owned());
    let project = backend
        .open_project_with_profile(path(), Some(profile()))
        .unwrap();
    let id = &project.id;
    let original = backend.compile_document(id, 0, None, None, 1).unwrap();
    assert!(
        original.ok && original.verification_eligible,
        "{}",
        original.log
    );

    // The first of two assignments has no effect when the second overrides it.
    let ignored = AdapterRequest {
        sources: project.sources.clone(),
        main: "main.tex".into(),
        file: "main.tex".into(),
        expected_source: main.into(),
        control: Some(0),
        selection: None,
        key: "length".into(),
        value: "18pt".into(),
    };
    let wait = |request: AdapterRequest| {
        let plan = super::super::plan_adapter(request.clone()).unwrap();
        backend
            .document_prepare_visual(
                id,
                0,
                plan.sources,
                &original.build_id,
                Some(VisualOperation::Adapter { request }),
            )
            .unwrap()
    };
    let unused = wait(ignored);
    assert!(
        matches!(backend.compile_document(id, 0, Some(&unused.token), None, 2), Err(message)
        if message.contains("no visible effect"))
    );
    backend.document_discard(id, &unused.token).unwrap();
    assert_eq!(
        backend.document_snapshot(id).unwrap().sources,
        project.sources
    );

    let controls = super::super::describe_project_adapters(
        &visual::InlineProjectRequest {
            sources: project.sources.clone(),
            main: "main.tex".into(),
        },
        "signature.tex",
    )
    .unwrap();
    let gap = controls
        .iter()
        .find(|control| control.kind == "paragraph-spacing")
        .unwrap();
    let request = AdapterRequest {
        sources: project.sources.clone(),
        main: "main.tex".into(),
        file: "signature.tex".into(),
        expected_source: SIGNATURE.into(),
        control: Some(gap.id),
        selection: None,
        key: "break_length".into(),
        value: "14".into(),
    };
    let pending = wait(request);
    let changed = backend
        .compile_document(id, 0, Some(&pending.token), None, 3)
        .unwrap();
    assert!(
        changed.ok && changed.verification_eligible,
        "{}",
        changed.log
    );

    let y_positions = |build_id| {
        let build = backend.layout_build(build_id).unwrap();
        let inspected = backend
            .inspect_layout(&build, None, &Cancellation::default())
            .unwrap();
        ["Q", "F", "S"].map(|letter| {
            inspected
                .view
                .glyphs
                .iter()
                .find(|g| g.text == letter)
                .unwrap()
                .bounds
                .y
        })
    };
    let before = y_positions(&original.build_id);
    let after = y_positions(&changed.build_id);
    assert!((after[0] - before[0]).abs() < 0.1 && (after[1] - before[1]).abs() < 0.1);
    assert!((after[2] - before[2] - 12.0 * 72.0 / 72.27).abs() < 0.5);

    let edited = backend
        .document_commit(id, &pending.token, &changed.build_id)
        .unwrap();
    backend.save_document(id, edited.revision).unwrap();
    assert_eq!(fs::read(&main_path).unwrap(), main.as_bytes());
    assert_eq!(
        fs::read(&included_path).unwrap(),
        SIGNATURE.replace("+02.0", "14").as_bytes()
    );
    let reopened = Backend::new(fixture.root.join("reopened"))
        .open_project_with_profile(path(), Some(profile()))
        .unwrap();
    assert_eq!(
        reopened.sources["signature.tex"],
        SIGNATURE.replace("+02.0", "14")
    );
    let undone = backend
        .document_history(id, edited.revision, false)
        .unwrap();
    backend.save_document(id, undone.revision).unwrap();
    assert_eq!(fs::read(&included_path).unwrap(), SIGNATURE.as_bytes());
}

#[test]
#[ignore = "requires installed pdfLaTeX and the pinned Windows verifier"]
fn later_text_reflow_real_engine_workflow_keeps_the_raster_on_an_earlier_physical_page() {
    let selected = "Short target paragraph.";
    let replacement = "Longer replacement text wraps in this column and pushes the final labelled paragraph to a later page.";
    for conditional_paint in [false, true] {
        let paint = if conditional_paint {
            "\\ifnum\\getpagerefnumber{late}>2 \\color{blue}\\else\\color{red}\\fi"
        } else {
            "\\color{red}"
        };
        let source = format!(
            "\\documentclass{{article}}\n\\usepackage{{xcolor,refcount}}\n\\usepackage[textheight=60pt,textwidth=190pt]{{geometry}}\n\
            \\pagestyle{{empty}}\n\\begin{{document}}\n{{{paint}\\rule{{20pt}}{{8pt}}}}\n\\newpage\n\
            {selected}\n\n\\vspace{{26pt}}\nFinal anchor.\\label{{late}}\n\\end{{document}}\n"
        );
        let mut f = Fixture::new(&source);
        prepare_test_verifier(&mut f);
        let path = f.root.join("project/main.tex").to_string_lossy().into_owned();
        let project = f.backend.open_project_with_profile(Some(path.clone()), Some(ProjectProfile {
            schema: 1, main: "main.tex".into(), engine: "pdflatex".into(),
        })).unwrap();
        let id = &project.id;
        let baseline = f.backend.compile_document(id, 0, None, None, 1).unwrap();
        assert!(baseline.ok && baseline.verification_eligible, "{}", baseline.log);
        let start = source.find(selected).unwrap();
        let request: ObjectEditRequest = serde_json::from_value(json!({
            "sources":project.sources,"main":"main.tex","file":"main.tex","id":"later-reflow",
            "action":"replace_source","selection":[start,start+selected.len()],"expected":selected,
            "literal_edits":[{"id":0,"text":replacement}],
        })).unwrap();
        let planned = visual::plan_object_edit(request.clone()).unwrap();
        let expected = source.replace(selected, replacement);
        assert_eq!(planned.sources, sources(&expected));
        let prepared = f.backend.document_prepare_visual(
            id, 0, planned.sources, &baseline.build_id, Some(VisualOperation::Text { request }),
        ).unwrap();
        let compiled = f.backend.compile_document(id, 0, Some(&prepared.token), None, 2);
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        if conditional_paint {
            let error = match compiled {
                Err(error) => error.to_string(),
                Ok(result) => panic!("expected an earlier-page raster refusal, got {}", result.log),
            };
            assert!(error.contains("changed raster appearance on an earlier page"), "{error}");
            let unchanged = f.backend.document_snapshot(id).unwrap();
            assert_eq!(unchanged.revision, 0);
            assert_eq!(unchanged.sources, sources(&source));
        } else {
            let compiled = compiled.unwrap();
            assert!(compiled.ok && compiled.verification_eligible, "{}", compiled.log);
            let committed = f.backend.document_commit(id, &prepared.token, &compiled.build_id).unwrap();
            assert_eq!(committed.sources, sources(&expected));
            assert_eq!(f.backend.document_history(id, committed.revision, false).unwrap().sources, sources(&source));
        }
    }
}

fn verified_test_move() -> (Fixture, String, String, Sources) {
    let mut f = Fixture::new(document());
    prepare_test_verifier(&mut f);
    let original = f.backend.document_snapshot("project").unwrap();
    let (baseline, _) = f.build(&original.sources, 0, &simple_pdf(0, 0, 180), None);
    let request = f.request("move");
    let proposed = visual::plan_object_edit(request.clone()).unwrap().sources;
    let prepared = f
        .backend
        .document_prepare_visual(
            "project",
            0,
            proposed.clone(),
            &baseline,
            Some(positioned_move(&request)),
        )
        .unwrap();
    let lease = f
        .backend
        .scheduler
        .request_sequence("project", 1)
        .unwrap()
        .acquire()
        .unwrap();
    let (build_id, _) = f.build(&proposed, 1, &simple_pdf(3, 8, 180), Some(&lease));
    let plan = f.backend.documents.lock().unwrap()["project"].pending[&prepared.token]
        .plan
        .clone()
        .unwrap();
    let approval = f
        .backend
        .approve_layout(
            &plan,
            &compile_request(proposed.clone()),
            &result(&build_id),
            &lease,
        )
        .unwrap();
    f.backend
        .documents
        .lock()
        .unwrap()
        .get_mut("project")
        .unwrap()
        .pending
        .get_mut(&prepared.token)
        .unwrap()
        .approval = Some(approval);
    drop(lease);
    (f, prepared.token, build_id, proposed)
}

#[test]
#[ignore = "requires the prepared worker and pinned Windows PDFium, no TeX engine"]
fn native_followup_invalid_compile_purpose_preserves_approval_and_sequence() {
    let (f, prepared_token, build_id, proposed) = verified_test_move();
    let retained_builds = f.backend.builds.lock().unwrap().len();
    let candidate = Some(prepared_token.as_str());
    for (token, purpose, expected) in [
        (None, "visual", "requires a prepared candidate"),
        (candidate, "export", "cannot use a visual candidate"),
        (None, "unknown", "Unknown build purpose"),
        (candidate, "unknown", "Unknown build purpose"),
    ] {
        let error = match f
            .backend
            .compile_document("project", 0, token, Some(purpose), 2)
        {
            Ok(_) => panic!("accepted invalid compile purpose {purpose}"),
            Err(error) => error,
        };
        assert!(error.contains(expected), "{purpose}: {error}");
        assert_eq!(f.backend.builds.lock().unwrap().len(), retained_builds);
    }
    let before = f.backend.document_snapshot("project").unwrap();
    assert_eq!(before.revision, 0);
    assert!(!before.can_undo);
    let committed = f
        .backend
        .document_commit("project", &prepared_token, &build_id)
        .unwrap();
    assert_eq!(committed.sources, proposed);
    assert!(f.backend.scheduler.request_sequence("project", 2).is_ok());
}

#[test]
#[ignore = "requires the prepared worker and pinned Windows PDFium, no TeX engine"]
fn native_followup_preview_and_export_invalidate_an_approval_before_running() {
    use std::time::{Duration, Instant};

    for purpose in ["preview", "export"] {
        let (f, prepared_token, build_id, _) = verified_test_move();
        let backend = &f.backend;
        let retained_builds = backend.builds.lock().unwrap().len();
        let blocker = backend
            .scheduler
            .request("other")
            .unwrap()
            .acquire()
            .unwrap();
        std::thread::scope(|scope| {
            let pending =
                scope.spawn(|| backend.compile_document("project", 0, None, Some(purpose), 2));
            let deadline = Instant::now() + Duration::from_secs(3);
            let cleared = loop {
                if backend.documents.lock().unwrap()["project"].pending[&prepared_token]
                    .approval
                    .is_none()
                {
                    break true;
                }
                if Instant::now() >= deadline {
                    break false;
                }
                std::thread::sleep(Duration::from_millis(5));
            };
            let commit = if cleared {
                Some(backend.document_commit("project", &prepared_token, &build_id))
            } else {
                None
            };
            backend.scheduler.cancel_sequence("project", 2);
            assert!(pending.join().unwrap().is_err());
            assert!(
                cleared,
                "queued {purpose} must immediately clear the old approval"
            );
            assert!(
                commit.unwrap().is_err(),
                "old approval must refuse during queued {purpose}"
            );
        });
        drop(blocker);
        assert_eq!(backend.builds.lock().unwrap().len(), retained_builds);
        assert_eq!(backend.document_snapshot("project").unwrap().revision, 0);
    }
}

#[test]
fn native_followup_reorder_keeps_explicit_selection_or_records_invalidation() {
    use crate::document_protocol::VisualSelectionRequest;
    use crate::service::document::EditorSelection;
    let repeated = "A repeat.";
    let after_last = "Untouched tail.";
    let source = "\\documentclass{article}\n\\begin{document}\nA repeat.\n\nThe middle is longer.\n\nA repeat.\n\nUntouched tail.\n\\end{document}\n";
    let repeated_last = source.rfind(repeated).unwrap();
    let tail = source.find(after_last).unwrap();
    for explicit in [false, true] {
        let f = Fixture::new(source);
        let (baseline_id, baseline) = f.build(&sources(source), 0, b"baseline PDF fixture", None);
        let mut request = reorder_request(source, repeated, repeated, false);
        request.neighbor = Some([repeated_last, repeated_last + repeated.len()]);
        let proposed = visual::plan_object_edit(request.clone()).unwrap().sources;
        assert_eq!(proposed["main.tex"].rfind(repeated), Some(repeated_last));
        let prepared = f
            .backend
            .document_prepare_visual(
                "project",
                0,
                proposed.clone(),
                &baseline_id,
                Some(VisualOperation::Text { request }),
            )
            .unwrap();
        let (build_id, build) = f.build(&proposed, 1, b"candidate PDF fixture", None);
        // This test isolates the native commit boundary after approval.
        f.backend
            .documents
            .lock()
            .unwrap()
            .get_mut("project")
            .unwrap()
            .pending
            .get_mut(&prepared.token)
            .unwrap()
            .approval = Some(Approval {
            build_id: build_id.clone(),
            build,
            baseline,
            private_builds: Vec::new(),
            inline_probe: None,
            cancel: Cancellation::default(),
        });
        let caret = |anchor, head| EditorSelection {
            file: "main.tex".into(),
            anchor,
            head,
            secondary: Vec::new(),
        };
        let before = caret(tail + 1, repeated_last + 1);
        let after = explicit.then(|| caret(repeated_last + 2, repeated_last + 2));
        let expected_after = after
            .as_ref()
            .map(|selection| (selection.anchor, selection.head));
        let committed = f
            .backend
            .document_commit_with_selection(
                "project",
                &prepared.token,
                &build_id,
                Some(VisualSelectionRequest {
                    before: Some(before.clone()),
                    after,
                }),
            )
            .unwrap();
        let coordinates = |selection: Option<EditorSelection>| {
            selection.map(|selection| (selection.anchor, selection.head))
        };
        assert_eq!(committed.sources, proposed);
        assert_eq!(coordinates(committed.selection), expected_after);
        let undone = f
            .backend
            .document_history("project", committed.revision, false)
            .unwrap();
        assert_eq!(undone.sources, sources(source));
        assert_eq!(
            coordinates(undone.selection),
            Some((before.anchor, before.head))
        );
        let redone = f
            .backend
            .document_history("project", undone.revision, true)
            .unwrap();
        assert_eq!(redone.sources, proposed);
        assert_eq!(coordinates(redone.selection), expected_after);
    }
}

fn two_page_reflow_pdf(text: &str, destination: Option<&str>) -> Vec<u8> {
    let Some(destination) = destination else { return two_page_reflow_pdf_with_links(text, [&[], &[]]); };
    let link = format!("<< /Type /Annot /Subtype /Link /Rect [18 140 120 166] /Border [0 0 0] /A << /S /URI /URI ({destination}) >> >>");
    two_page_reflow_pdf_with_links(text, [&[&link], &[]])
}

fn two_page_reflow_pdf_with_links(text: &str, links: [&[&str]; 2]) -> Vec<u8> {
    let mut object_number = 8;
    let [first, second] = links.map(|page_links| {
        if page_links.is_empty() {
            return String::new();
        }
        let references = page_links.iter().map(|_| {
            let reference = format!("{object_number} 0 R");
            object_number += 1;
            reference
        }).collect::<Vec<_>>().join(" ");
        format!(" /Annots [{references}]")
    });
    let stream = |data: &str| format!("<< /Length {} >>\nstream\n{data}\nendstream", data.len());
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R{first} >>"),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R{second} >>"),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        stream("BT /F1 12 Tf 20 150 Td (First page stays.) Tj ET"),
        stream(&format!("/Texloom_sig BMC BT /F1 12 Tf 20 150 Td ({text}) Tj ET EMC")),
    ];
    objects.extend(links.into_iter().flatten().map(|link| (*link).to_owned()));
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{object}\nendobj\n", index + 1).as_bytes());
    }
    let xref = pdf.len();
    let size = offsets.len() + 1;
    pdf.extend_from_slice(format!("xref\n0 {size}\n0000000000 65535 f \n").as_bytes());
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    pdf
}

#[test]
#[ignore = "requires the prepared worker and pinned Windows PDFium, no TeX engine"]
fn native_followup_positioned_text_with_an_unchanged_earlier_page_can_be_approved() {
    let source = "\\documentclass{article}\n\\usepackage{texloom-objects}\n\\begin{document}\nFirst page stays.\n\\newpage\n\\TexloomObject{sig}{0}{0}{Older words.}\n\\end{document}\n";
    let mut f = Fixture::new(source);
    prepare_test_verifier(&mut f);
    let original = sources(source);
    let (baseline_id, baseline) = f.build(
        &original,
        0,
        &two_page_reflow_pdf("Older words.", None),
        None,
    );
    let request: ObjectEditRequest = serde_json::from_value(json!({
        "sources": original,
        "main": "main.tex",
        "file": "main.tex",
        "id": "sig",
        "action": "edit",
        "expected": "Older words.",
        "content": "Newer words.",
        "plain": true,
    }))
    .unwrap();
    let proposed = visual::plan_object_edit(request.clone()).unwrap().sources;
    assert_eq!(
        proposed["main.tex"],
        source.replace("Older words.", "Newer words.\n")
    );
    let prepared = f
        .backend
        .document_prepare_visual(
            "project",
            0,
            proposed.clone(),
            &baseline_id,
            Some(VisualOperation::Text { request }),
        )
        .unwrap();
    let lease = f
        .backend
        .scheduler
        .request("project")
        .unwrap()
        .acquire()
        .unwrap();
    let (build_id, candidate) = f.build(
        &proposed,
        1,
        &two_page_reflow_pdf("Newer words.", None),
        Some(&lease),
    );
    let old = f
        .backend
        .inspect_layout(&baseline, Some("Texloom_sig"), &lease.cancel)
        .unwrap();
    let new = f
        .backend
        .inspect_layout(&candidate, Some("Texloom_sig"), &lease.cancel)
        .unwrap();
    assert_eq!(
        verification::compare_before_text_reflow(&old.view, &new.view).unwrap(),
        1
    );
    assert_eq!(old.view.pages[0].annotations, 0);
    assert_eq!(new.view.pages[0].annotations, 0);
    let plan = f.backend.documents.lock().unwrap()["project"].pending[&prepared.token]
        .plan
        .clone()
        .unwrap();
    match f.backend.approve_layout(
        &plan,
        &compile_request(proposed),
        &result(&build_id),
        &lease,
    ) {
        Ok(_) => {}
        Err(error) => panic!("unchanged first page and valid marked second page: {error}"),
    }
}

#[test]
#[ignore = "requires the prepared worker and pinned Windows PDFium, no TeX engine"]
fn native_followup_windowed_inspection_distinguishes_links_with_identical_rasters() {
    let mut f = Fixture::new(document());
    prepare_test_verifier(&mut f);
    let src = sources(document());
    let (_, original) = f.build(
        &src,
        0,
        &two_page_reflow_pdf("Older words.", Some("https://example.test/original")),
        None,
    );
    let (_, candidate) = f.build(
        &src,
        1,
        &two_page_reflow_pdf("Newer words.", Some("https://example.test/changed")),
        None,
    );
    let worker = f.backend.verifier.as_ref().unwrap().as_ref().unwrap();
    let first_page = |build: &Build| {
        worker
            .inspect_digest_window(
                &build.directory.join(".out/preview.pdf"),
                &build.receipt.outputs[".out/preview.pdf"].sha256,
                None,
                0,
                1,
                &Cancellation::default(),
            )
            .unwrap()
    };
    let a = first_page(&original);
    let b = first_page(&candidate);
    assert_eq!(a.view.rasters[0].pixels, b.view.rasters[0].pixels);
    assert_eq!(a.links[0].len(), 1);
    assert_eq!(b.links[0].len(), 1);
    assert!(verify_earlier_page_links(&a.links, &a.links, 1).is_ok());
    assert!(verify_earlier_page_links(&a.links, &b.links, 1)
        .unwrap_err()
        .contains("changed links"));

    let prefix = |page: &CheckedInspection<verification::RasterDigest>| {
        let mut evidence = InlineEvidence::default();
        evidence.target_pages.insert(2);
        evidence
            .record_prefix_pages(0, &page.view.rasters, &page.links)
            .unwrap();
        evidence
    };
    let baseline = prefix(&a);
    baseline.verify_prefix(&prefix(&a)).unwrap();
    assert!(baseline
        .verify_prefix(&prefix(&b))
        .unwrap_err()
        .contains("changed links"));
}

#[test]
#[ignore = "requires the prepared worker and pinned Windows PDFium, no TeX engine"]
fn reflow_preserves_ordered_uri_and_local_link_destinations() {
    let mut fixture = Fixture::new(document());
    prepare_test_verifier(&mut fixture);
    let source = sources(document());
    let cancel = Cancellation::default();
    let backend = &fixture.backend;
    let uri = "<< /Type /Annot /Subtype /Link /Rect [20 150 80 160] /Border [0 0 0] /A << /S /URI /URI (https://example.test/reference) >> >>";
    let local = |rect: &str, destination: &str| {
        format!("<< /Type /Annot /Subtype /Link /Rect [{rect}] /Border [0 0 0] /Dest [{destination}] >>")
    };
    let original = local("90 150 120 160", "4 0 R /XYZ 20 150 null");
    let moved = local("38 100 130 160", "4 0 R /XYZ 20 150 null");
    let different_page = local("90 150 120 160", "3 0 R /XYZ 20 150 null");
    let different_coordinates = local("90 150 120 160", "4 0 R /XYZ 20 125 null");
    let different_view = local("90 150 120 160", "4 0 R /Fit");
    let inspect = |links: [&[&str]; 2]| {
        let pdf = two_page_reflow_pdf_with_links("The same marked text.", links);
        let (_, build) = fixture.build(&source, 0, &pdf, None);
        let receipt = backend.inspect_layout(&build, None, &cancel).unwrap();
        (build, receipt)
    };
    let (before, original_view) = inspect([&[uri, &original], &[&original]]);
    let compare = |links: [&[&str]; 2]| {
        let (candidate, candidate_view) = inspect(links);
        assert!(verification::same_raster_appearance(&original_view.view, &candidate_view.view).unwrap());
        backend.verify_reflow_link_targets(
            (&before, &original_view.view),
            (&candidate, &candidate_view.view),
            0,
            &cancel,
        )
    };
    compare([&[uri], &[&moved, &moved]]).unwrap();
    for invalid in [
        [&[uri, different_page.as_str()][..], &[original.as_str()][..]],
        [&[uri, different_coordinates.as_str()][..], &[original.as_str()][..]],
        [&[uri, different_view.as_str()][..], &[original.as_str()][..]],
        [&[uri, original.as_str()][..], &[][..]],
        [&[original.as_str(), uri][..], &[original.as_str()][..]],
    ] {
        assert!(compare(invalid).unwrap_err().contains("link destinations or annotation order"));
    }
}
