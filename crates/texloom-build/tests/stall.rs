//! A compiler that freezes must end the build, not the project or the app.
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use texloom_build::{
    engine::{self, Outcome, Request, Severity},
    scheduler::Cancellation,
};

const SOURCE: &str = "\\documentclass{article}\r\n\\begin{document}Unchanged\\end{document}\r\n";

struct Directory(PathBuf);
impl Drop for Directory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Returns the build, the number of compiler launches and the project folder.
fn build(mode: &str) -> (Outcome, u64, Directory) {
    let root = std::env::temp_dir().join(format!("texloom-stall-{}-{mode}", std::process::id()));
    let project = root.join("project");
    fs::create_dir_all(&project).unwrap();
    fs::write(project.join("main.tex"), SOURCE).unwrap();
    let sources = BTreeMap::from([
        ("main.tex".into(), SOURCE.into()),
        ("compiler-fixture.sty".into(), mode.into()),
    ]);
    let outcome = engine::build_with_stall_limit(
        Request {
            project_root: &project,
            directory: &root.join("snapshot"),
            sources: &sources,
            main: "main.tex",
            support: &BTreeMap::new(),
            compiler: Path::new(env!("CARGO_BIN_EXE_process_fixture")),
            engine: "pdflatex",
        },
        &Cancellation::default(),
        Duration::from_secs(2),
    )
    .unwrap();
    let launches = fs::metadata(outcome.receipt.directory.join("launches")).unwrap().len();
    assert_eq!(fs::read(project.join("main.tex")).unwrap(), SOURCE.as_bytes());
    assert_eq!(fs::read_dir(&project).unwrap().count(), 1);
    (outcome, launches, Directory(root))
}

fn check_stalled(outcome: &Outcome) {
    assert!(!outcome.ok && !outcome.eligible && !outcome.converged);
    assert!(outcome.pdf.is_empty());
    let first = &outcome.diagnostics[0];
    assert_eq!((first.code.as_str(), &first.severity), ("compiler_stalled", &Severity::Error));
    assert!(first.message.contains("pdflatex stopped responding"));
}

#[test]
fn a_freeze_while_starting_is_retried_once_and_the_build_completes() {
    let (outcome, launches, _directory) = build("freeze-first");
    assert!(outcome.ok && outcome.eligible, "{:?} {}", outcome.diagnostics, outcome.log);
    assert_eq!((launches, outcome.receipt.passes), (3, 2));
    assert!(outcome.log.contains("so it was started again"));
}

#[test]
fn a_second_freeze_while_starting_ends_the_build() {
    let (outcome, launches, _directory) = build("freeze-starting");
    check_stalled(&outcome);
    assert_eq!(launches, 2);
}

#[test]
fn a_freeze_after_writing_output_is_not_retried() {
    let (outcome, launches, _directory) = build("freeze-writing");
    check_stalled(&outcome);
    assert_eq!(launches, 1);
    assert!(outcome.log.contains("fixture-partial-output"));
}
