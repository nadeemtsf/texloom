//! Native observations for opted-in runs. Attempt numbers give start order,
//! not publication order. No judgement of correctness is made here.
use super::Recorder;
use crate::service::{CompileRequest, CompileResult};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::atomic::Ordering;
use texloom_build::{engine::Severity, scheduler::Cancellation};

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::service) enum Stage {
    Request,
    Queue,
    ResolveSource,
    Compiler,
    LayoutReview,
    RecheckSession,
    Returned,
    CommitRequest,
    CommitBound,
    Committed,
}

#[derive(Default, Serialize)]
struct Diagnostics {
    errors: usize,
    warnings: usize,
    unresolved_references: usize,
    missing_glyphs: usize,
    missing_packages: usize,
    nonconvergence: bool,
    truncated_log: bool,
}

#[derive(Serialize)]
pub(in crate::service) struct Attempt<'a> {
    #[serde(skip)]
    recorder: &'a Recorder,
    #[serde(skip)]
    cancellation: Option<Cancellation>,
    schema: u8,
    freeze: &'static str,
    purpose: Option<&'static str>,
    kind: &'static str,
    attempt: u64,
    startup_receipt_sha256: Option<&'a str>,
    startup_desktop_sha256: Option<&'a str>,
    stage: Stage,
    request_sequence: Option<u64>,
    base_revision: Option<u64>,
    returned_revision: Option<u64>,
    source_set_sha256: Option<String>,
    build_id: Option<String>,
    review_requested: bool,
    approval_stored: bool,
    cancellation_observed: bool,
    compiler_ok: Option<bool>,
    passes: Option<usize>,
    eligible: Option<bool>,
    diagnostics: Option<Diagnostics>,
}

impl<'a> Attempt<'a> {
    pub(in crate::service) fn start(
        recorder: &'a Recorder,
        sequence: Option<u64>,
        revision: Option<u64>,
    ) -> Self {
        let startup = recorder.startup.as_ref().ok();
        Self {
            recorder,
            cancellation: None,
            schema: 1,
            freeze: "not_frozen",
            purpose: None,
            kind: "native_attempt",
            attempt: recorder.next.fetch_add(1, Ordering::Relaxed),
            startup_receipt_sha256: startup.map(|package| package.receipt.sha256.as_str()),
            startup_desktop_sha256: startup.map(|package| package.desktop.sha256.as_str()),
            stage: if sequence.is_some() {
                Stage::Request
            } else {
                Stage::CommitRequest
            },
            request_sequence: sequence,
            base_revision: revision,
            returned_revision: None,
            source_set_sha256: None,
            build_id: None,
            review_requested: false,
            approval_stored: false,
            cancellation_observed: false,
            compiler_ok: None,
            passes: None,
            eligible: None,
            diagnostics: None,
        }
    }

    pub(in crate::service) fn validated(&mut self, purpose: &'static str) {
        self.purpose = Some(purpose);
    }

    pub(in crate::service) fn enter(&mut self, stage: Stage) {
        self.stage = stage;
    }

    pub(in crate::service) fn source(&mut self, request: &CompileRequest) {
        // One aggregate over ordered, length-delimited UTF-8 inputs. This
        // permits pairing the submitted sources without exporting text,
        // filenames, paths, project IDs, edit tokens or request arguments.
        let mut digest = Sha256::new();
        digest.update(b"texloom/source-set/1\0");
        let mut field = |text: &str| {
            digest.update((text.len() as u64).to_le_bytes());
            digest.update(text.as_bytes());
        };
        field(&request.main);
        for (name, text) in &request.sources {
            field(name);
            field(text);
        }
        self.source_set_sha256 = Some(format!("{:x}", digest.finalize()));
        self.stage = Stage::Compiler;
    }

    pub(in crate::service) fn acquired(&mut self, cancel: &Cancellation) {
        self.cancellation = Some(cancel.clone());
        self.stage = Stage::ResolveSource;
    }

    pub(in crate::service) fn compiled(&mut self, result: &CompileResult, review: bool) {
        self.build_id = Some(result.build_id.clone());
        self.compiler_ok = Some(result.ok);
        self.passes = Some(result.passes);
        self.eligible = Some(result.verification_eligible);
        self.review_requested = review;
        let mut counts = Diagnostics::default();
        for diagnostic in &result.diagnostics {
            match diagnostic.severity {
                Severity::Error => counts.errors += 1,
                Severity::Warning => counts.warnings += 1,
                Severity::Info => {}
            }
            match diagnostic.code.as_str() {
                "unresolved_reference" => counts.unresolved_references += 1,
                "missing_glyph" => counts.missing_glyphs += 1,
                "missing_package" => counts.missing_packages += 1,
                "nonconvergence" => counts.nonconvergence = true,
                "log_truncated" => counts.truncated_log = true,
                _ => {}
            }
        }
        self.diagnostics = Some(counts);
        if review {
            self.stage = Stage::LayoutReview;
        }
    }

    pub(in crate::service) fn returned(&mut self, revision: u64, approval_stored: bool) {
        self.returned_revision = Some(revision);
        self.approval_stored = approval_stored;
        self.stage = Stage::Returned;
    }

    pub(in crate::service) fn bound(&mut self, revision: u64, id: &str) {
        self.base_revision = Some(revision);
        // A commit ID starts as IPC data. Accept only a native-bound ID.
        if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
            self.build_id = Some(id.to_owned());
        }
        self.stage = Stage::CommitBound;
    }

    pub(in crate::service) fn committed(&mut self, revision: u64) {
        self.returned_revision = Some(revision);
        self.stage = Stage::Committed;
    }
}

impl Drop for Attempt<'_> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            return;
        }
        self.cancellation_observed = self
            .cancellation
            .as_ref()
            .is_some_and(Cancellation::cancelled);
        if let Ok(bytes) = serde_json::to_vec_pretty(self) {
            self.recorder
                .write(&format!("attempt-{:016}.json", self.attempt), &bytes);
        }
    }
}
