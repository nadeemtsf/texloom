use super::*;
use crate::service::{Backend, CompileRequest, CompileResult};
use texloom_build::engine::{Diagnostic, Severity};

fn read_attempt(directory: &Path, number: u64) -> Value {
    let path = directory.join(format!("attempt-{number:016}.json"));
    let raw = fs::read_to_string(path).unwrap();
    assert!(!raw.contains("private"));
    let record: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(record["schema"], 1);
    assert_eq!(record["freeze"], "not_frozen");
    assert_eq!(record["kind"], "native_attempt");
    assert_eq!(record["attempt"], number);
    record
}

fn request() -> CompileRequest {
    CompileRequest {
        project_id: "private project".into(),
        main: "part.tex".into(),
        sources: BTreeMap::from([
            ("part.tex".into(), "private source".into()),
            ("a.tex".into(), "α".into()),
        ]),
        engine: "xelatex".into(),
        revision: 12,
        purpose: "visual".into(),
    }
}

fn result() -> CompileResult {
    CompileResult {
        ok: true,
        build_id: ID.into(),
        revision: 12,
        pdf: b"private output".to_vec(),
        objects: Vec::new(),
        log: "private log".into(),
        engine: "xelatex".into(),
        seconds: 1.0,
        verification_eligible: true,
        passes: 2,
        diagnostics: Vec::new(),
        job_id: 42,
    }
}

#[test]
fn failed_output_has_no_delivered_pdf_even_when_a_partial_file_survives() {
    for partial in [true, false] {
        let root = Sandbox::new();
        let mut output = root.outcome(false);
        output.ok = false;
        output.eligible = false;
        output.converged = false;
        output.pdf.clear();
        let receipt = &mut output.receipt;
        if !partial {
            fs::remove_file(receipt.directory.join(".out/preview.pdf")).unwrap();
            receipt.outputs.remove(".out/preview.pdf");
            receipt.persist().unwrap();
        }
        let cancel = Cancellation::default();
        let capture = |out: &Outcome| {
            BuildRecord::capture(out, "xelatex", false, &cancel)
                .map(|build| serde_json::to_value(build).unwrap())
        };
        let record = capture(&output).unwrap();
        assert_eq!(record.get("pdf"), Some(&Value::Null));
        assert_eq!(record["eligible"], false);
        assert_eq!(record["converged"], false);
        assert_eq!(
            record["compiler"],
            json!(output.receipt.compiler.fingerprint)
        );
        assert_eq!(
            record["build_manifest"],
            json!(
                Fingerprint::file(&output.receipt.directory.join("texloom-build-manifest.json"))
                    .unwrap()
            )
        );
        output.eligible = true;
        assert_eq!(capture(&output).unwrap_err(), Problem::BuildChanged);
        output.eligible = false;
        output.pdf.push(1);
        assert_eq!(capture(&output).unwrap_err(), Problem::BuildChanged);
        output.pdf.clear();
        fs::write(output.receipt.directory.join("main.tex"), "changed").unwrap();
        assert_eq!(capture(&output).unwrap_err(), Problem::BuildChanged);
    }
}

#[test]
fn returned_failure_binds_the_utf8_source_map_and_aggregates_only_diagnostic_counts() {
    let root = Sandbox::new();
    let recorder = root.recorder(4096);
    let mut failed = result();
    failed.ok = false;
    failed.pdf.clear();
    failed.verification_eligible = false;
    failed.passes = 1;
    for (code, severity) in [
        ("missing_package", Severity::Error),
        ("missing_glyph", Severity::Error),
        ("unresolved_reference", Severity::Warning),
        ("unresolved_reference", Severity::Warning),
        ("nonconvergence", Severity::Error),
        ("log_truncated", Severity::Error),
        ("private custom code", Severity::Info),
    ] {
        failed.diagnostics.push(Diagnostic {
            code: code.into(),
            severity,
            file: Some("private-directory/part.tex".into()),
            message: "private log detail".into(),
            line: Some(45),
        });
    }
    let mut attempt = Attempt::start(&recorder, Some(7), Some(11));
    attempt.validated("visual");
    attempt.source(&request());
    attempt.compiled(&failed, false);
    attempt.returned(failed.revision, false);
    drop(attempt);
    let row = read_attempt(&recorder.directory, 1);
    assert!(!row.to_string().contains(".tex"));
    assert_eq!(row["stage"], "returned");
    assert_eq!(row["purpose"], "visual");
    assert_eq!(row["request_sequence"], 7);
    assert_eq!(row["base_revision"], 11);
    assert_eq!(row["returned_revision"], 12);
    assert_eq!(row["compiler_ok"], false);
    assert_eq!(row["passes"], 1);
    assert_eq!(row["build_id"], ID);
    assert_eq!(row["eligible"], false);
    assert_eq!(row["review_requested"], false);
    assert_eq!(row["approval_stored"], false);
    assert!(row["startup_desktop_sha256"].is_null());
    assert!(row["startup_receipt_sha256"].is_null());
    // Independently computed over main, then a.tex, alpha, part.tex and its contents.
    assert_eq!(
        row["source_set_sha256"],
        "59468b321eee7be5b6c9b6d41681f0aa6c36760f08188f43e98a189935578eb7"
    );
    assert_eq!(
        row["diagnostics"],
        json!({
            "errors":4, "warnings":2, "unresolved_references":2,
            "missing_glyphs":1, "missing_packages":1,
            "nonconvergence":true, "truncated_log":true
        })
    );
}

#[test]
fn rejected_native_requests_do_not_copy_tokens_paths_or_forged_build_ids() {
    let root = Sandbox::new();
    let recorder = root.recorder(3 * 4096);
    let directory = recorder.directory.clone();
    let mut backend = Backend::new(root.0.clone());
    backend.runtime_record = Some(recorder);
    assert!(backend
        .compile_document("private", 1, None, Some("private purpose"), 10)
        .is_err());
    assert!(backend
        .compile_document("private", 2, None, Some("export"), 11)
        .is_err());
    assert!(backend
        .document_commit("private", "private token", ID)
        .is_err());
    let rejected = read_attempt(&directory, 1);
    assert_eq!(rejected["stage"], "request");
    assert!(rejected["purpose"].is_null());
    let export = read_attempt(&directory, 2);
    assert_eq!(export["purpose"], "export");
    assert!(export["compiler_ok"].is_null());
    let commit = read_attempt(&directory, 3);
    assert_eq!(commit["stage"], "commit_request");
    assert!(commit["build_id"].is_null());
    assert!(commit["returned_revision"].is_null());
    assert!(commit["request_sequence"].is_null());
    assert_eq!(fs::read_dir(directory).unwrap().count(), 3);
}

#[test]
fn review_refusal_approval_and_commit_have_distinct_observations() {
    let root = Sandbox::new();
    let recorder = root.recorder(4 * 4096);
    for approved in [false, true] {
        let mut attempt = Attempt::start(&recorder, Some(22), Some(11));
        attempt.validated("visual");
        attempt.source(&request());
        attempt.compiled(&result(), true);
        if approved {
            attempt.enter(Stage::RecheckSession);
            attempt.returned(12, true);
        }
    }
    let refused = read_attempt(&recorder.directory, 1);
    assert_eq!(refused["stage"], "layout_review");
    assert_eq!(refused["compiler_ok"], true);
    assert_eq!(refused["review_requested"], true);
    assert_eq!(refused["approval_stored"], false);
    assert!(refused["returned_revision"].is_null());
    let approval = read_attempt(&recorder.directory, 2);
    assert_eq!(approval["stage"], "returned");
    assert_eq!(approval["approval_stored"], true);
    assert_eq!(approval["returned_revision"], 12);
    for committed in [false, true] {
        let mut attempt = Attempt::start(&recorder, None, None);
        attempt.bound(11, ID);
        if committed {
            attempt.committed(12);
        }
    }
    let bound = read_attempt(&recorder.directory, 3);
    assert_eq!(bound["stage"], "commit_bound");
    assert!(bound["returned_revision"].is_null());
    let completed = read_attempt(&recorder.directory, 4);
    assert_eq!(completed["stage"], "committed");
    assert_eq!(completed["build_id"], approval["build_id"]);
    assert_eq!(completed["base_revision"], 11);
    assert_eq!(completed["returned_revision"], 12);
    assert!(completed["compiler_ok"].is_null());
}

#[test]
fn start_order_cancellation_and_storage_limits_survive_early_returns() {
    let root = Sandbox::new();
    let recorder = root.recorder(3 * 4096);
    let cancel = Cancellation::default();
    let mut first = Attempt::start(&recorder, Some(2), Some(10));
    first.acquired(&cancel);
    let mut second = Attempt::start(&recorder, Some(3), Some(10));
    second.enter(Stage::Queue);
    drop(second);
    cancel.cancel();
    drop(first);
    let cancelled = read_attempt(&recorder.directory, 1);
    assert_eq!(cancelled["stage"], "resolve_source");
    assert_eq!(cancelled["cancellation_observed"], true);
    assert!(cancelled["compiler_ok"].is_null());
    assert_eq!(read_attempt(&recorder.directory, 2)["stage"], "queue");
    let reserved = recorder.directory.join("attempt-0000000000000003.json");
    fs::write(&reserved, "earlier").unwrap();
    drop(Attempt::start(&recorder, None, None));
    assert_eq!(fs::read_to_string(reserved).unwrap(), "earlier");
    assert_eq!(*recorder.remaining.lock().unwrap(), 4096);
    recorder.write("other.json", b"{}");
    drop(Attempt::start(&recorder, Some(4), Some(10)));
    assert_eq!(fs::read_dir(&recorder.directory).unwrap().count(), 4);
    assert_eq!(*recorder.remaining.lock().unwrap(), 0);
}
