mod attempts;

use super::*;
use serde_json::{json, Value};
use std::{collections::BTreeMap, ffi::OsStr};
use texloom_build::snapshot::{Dependency, Receipt};

const ID: &str = "0123456789abcdef0123456789abcdef";
const SECOND: &str = "fedcba9876543210fedcba9876543210";
const STYLE: &str = super::super::OBJECT_STYLE_FILE;

pub(super) struct Sandbox(pub(super) PathBuf);

impl Sandbox {
    pub(super) fn new() -> Self {
        let path = env::temp_dir().join(format!("tl-rec-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }

    fn recorder(&self, budget: usize) -> Recorder {
        Recorder {
            directory: session_directory(Some(OsStr::new("1")), &self.0).unwrap(),
            next: AtomicU64::new(1),
            remaining: Mutex::new(budget),
            resources: self.0.clone(),
            startup: Err(Problem::VerifierUnavailable),
            webview: None,
        }
    }

    fn outcome(&self, project_support: bool) -> Outcome {
        let project = self.0.join("project");
        let compiler = self.0.join("private-compiler");
        fs::create_dir(&project).unwrap();
        fs::write(&compiler, b"private compiler bytes").unwrap();
        fs::write(project.join("private-used.otf"), b"malformed").unwrap();
        fs::write(project.join("private-unused.ttf"), b"unused").unwrap();
        let mut sources = BTreeMap::from([("main.tex".into(), "private source".into())]);
        let support = BTreeMap::from([(STYLE.into(), "fallback style".into())]);
        if project_support {
            sources.insert(STYLE.into(), "custom style".into());
        }
        let mut receipt = Receipt::capture(
            &project,
            &self.0.join("snapshot"),
            "main.tex",
            &sources,
            &support,
            &compiler,
        )
        .unwrap();
        receipt
            .environment
            .insert("TEXINPUTS".into(), "private-search-path".into());
        receipt.engine_version = "private engine 4.1 (TeX 25.3.2)\nprivate-driver 6.2".into();
        receipt.used_project_inputs.insert("main.tex".into());
        receipt
            .used_project_inputs
            .insert("private-used.otf".into());
        if project_support {
            receipt.used_project_inputs.insert(STYLE.into());
        }
        let font = self.0.join("private-metric.tfm");
        fs::write(&font, b"private font").unwrap();
        receipt
            .toolchain_inputs
            .insert(font.clone(), Dependency::capture(&font).unwrap());
        let pdf = b"private PDF output".to_vec();
        fs::write(receipt.directory.join(".out/preview.pdf"), &pdf).unwrap();
        receipt.seal_outputs().unwrap();
        receipt.persist().unwrap();
        Outcome {
            ok: true,
            eligible: true,
            receipt,
            diagnostics: Vec::new(),
            log: "private log".into(),
            pdf,
            seconds: 0.0,
            converged: true,
            timings: Default::default(),
        }
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn launch_requires_exact_opt_in_and_never_reuses_a_session() {
    let root = Sandbox::new();
    for flag in [None, Some(""), Some("true"), Some("0"), Some(" 1")] {
        assert!(session_directory(flag.map(OsStr::new), &root.0).is_none());
    }
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 0);
    let one = root.recorder(4096);
    let two = root.recorder(4096);
    assert_ne!(one.directory, two.directory);
    assert_eq!(one.directory.parent(), Some(root.0.as_path()));
    let file = root.0.join("blocked");
    fs::write(&file, "keep").unwrap();
    assert!(session_directory(Some(OsStr::new("1")), &file).is_none());
    assert_eq!(fs::read(file).unwrap(), b"keep");
}

#[test]
fn bounded_failure_records_preserve_existing_bytes_and_skip_cancelled_or_invalid_ids() {
    let root = Sandbox::new();
    let recorder = root.recorder(4096);
    let output = root.outcome(false);
    let record = |id, cancel| recorder.record(id, &output, "xelatex", false, cancel);
    let cancelled = Cancellation::default();
    cancelled.cancel();
    let live = Cancellation::default();
    record(ID, &cancelled);
    record("../bad", &live);
    record("0123456789abcdef0123456789abcdeg", &live);
    assert_eq!(fs::read_dir(&recorder.directory).unwrap().count(), 0);
    let existing = recorder.directory.join(format!("{ID}.json"));
    fs::write(&existing, "earlier").unwrap();
    record(ID, &live);
    assert_eq!(fs::read(&existing).unwrap(), b"earlier");
    assert_eq!(*recorder.remaining.lock().unwrap(), 4096);
    record(SECOND, &live);
    let bytes = fs::read(recorder.directory.join(format!("{SECOND}.json"))).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        json!({
            "kind":"runtime_record_unavailable","reason":"verifier_unavailable",
            "schema":1,"freeze":"not_frozen"
        })
    );
    assert_eq!(*recorder.remaining.lock().unwrap(), 0);
    record("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", &live);
    assert_eq!(fs::read_dir(&recorder.directory).unwrap().count(), 2);
    assert_eq!(fs::read(existing).unwrap(), b"earlier");
}

#[test]
fn record_directory_failure_and_oversize_do_not_consume_the_remaining_budget() {
    let root = Sandbox::new();
    let recorder = root.recorder(4096);
    recorder.write("large.json", &[1; 4097]);
    fs::remove_dir(&recorder.directory).unwrap();
    fs::write(&recorder.directory, "keep").unwrap();
    recorder.write("missing.json", b"unused");
    assert_eq!(fs::read(&recorder.directory).unwrap(), b"keep");
    assert_eq!(*recorder.remaining.lock().unwrap(), 4096);
}

#[test]
fn build_record_binds_exact_bytes_and_only_observed_fonts_without_paths_or_user_text() {
    for supplied in [false, true] {
        let root = Sandbox::new();
        let output = root.outcome(supplied);
        let receipt = &output.receipt;
        let cancel = Cancellation::default();
        for engine in ["pdflatex", "xelatex", "lualatex"] {
            let build = BuildRecord::capture(&output, engine, supplied, &cancel).unwrap();
            let data = serde_json::to_value(build).unwrap();
            let serialized = data.to_string();
            for forbidden in [
                "private",
                "main.tex",
                STYLE,
                "custom style",
                "fallback style",
                "TEXINPUTS",
                "tl-rec-",
            ] {
                assert!(!serialized.contains(forbidden), "unexpected {forbidden}");
            }
            assert_eq!(data["engine"], engine);
            assert_eq!(data["version_numbers"], json!(["4.1", "25.3.2"]));
            assert_eq!(
                data["engine_banner"],
                json!(Fingerprint::bytes(receipt.engine_version.as_bytes()))
            );
            assert_eq!(data["compiler"], json!(receipt.compiler.fingerprint));
            assert_eq!(
                data["compiler_environment"],
                json!(Fingerprint::bytes(
                    br#"{"TEXINPUTS":"private-search-path"}"#
                ))
            );
            assert_eq!(
                data["inputs"],
                json!(Fingerprint::bytes(
                    &serde_json::to_vec(&receipt.inputs).unwrap()
                ))
            );
            assert_eq!(data["pdf"], json!(Fingerprint::bytes(&output.pdf)));
            assert_eq!(
                data["build_manifest"],
                json!(
                    Fingerprint::file(&receipt.directory.join("texloom-build-manifest.json"))
                        .unwrap()
                )
            );
            assert_eq!(
                data["support"],
                json!({
                    "in_sources":supplied, "recorded_as_used":supplied,
                    "fingerprint":receipt.inputs[STYLE]
                })
            );
            assert_eq!(
                data["fonts"],
                json!([
                    {"origin":"project", "format":"otf", "fingerprint":receipt.inputs["private-used.otf"],"versions":[null]},
                    {"origin":"toolchain","format":"tfm","fingerprint":Fingerprint::bytes(b"private font"),"versions":null}
                ])
            );
        }
    }
}

#[test]
fn build_record_refuses_stale_manifests_dependencies_or_delivered_outputs() {
    let root = Sandbox::new();
    let mut output = root.outcome(false);
    let cancel = Cancellation::default();
    let error = |out: &Outcome| BuildRecord::capture(out, "pdflatex", false, &cancel).err();
    assert_eq!(
        BuildRecord::capture(&output, "other", false, &cancel).err(),
        Some(Problem::UnsupportedEngine)
    );
    output.pdf.push(0);
    assert_eq!(error(&output), Some(Problem::BuildChanged));
    output.pdf.pop();
    let dir = &output.receipt.directory;
    for (path, problem) in [
        (
            dir.join("texloom-build-manifest.json"),
            Problem::BuildChanged,
        ),
        (dir.join(".out/preview.pdf"), Problem::BuildChanged),
        (dir.join("private-used.otf"), Problem::FontInputChanged),
        (dir.join("main.tex"), Problem::BuildChanged),
        (output.receipt.compiler.path.clone(), Problem::BuildChanged),
        (root.0.join("private-metric.tfm"), Problem::BuildChanged),
    ] {
        let before = fs::read(&path).unwrap();
        fs::write(&path, b"changed").unwrap();
        assert_eq!(error(&output), Some(problem));
        fs::write(&path, before).unwrap();
    }
    assert_eq!(error(&output), None);
    cancel.cancel();
    assert_eq!(error(&output), Some(Problem::Cancelled));
}

#[test]
fn numeric_versions_are_bounded_and_never_copy_arbitrary_banner_prose() {
    assert!(dotted_number("1.2.3.400"));
    for bad in ["", "1", ".1", "1..2", "1.", "1.2 extra", "-1.2", "1.٢"] {
        assert!(!dotted_number(bad));
    }
    assert!(!dotted_number(&format!("1.{}", "2".repeat(47))));
}
