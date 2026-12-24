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
    settled::Settled,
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
    let directory = project(&format!("fresh-{mode}"));
    let (outcome, launches) = compile(&directory, mode, None);
    (outcome, launches, directory)
}

/// The same, starting from the files of an earlier build that worked.
fn rebuild(mode: &str) -> (Outcome, u64, Directory) {
    let directory = project(&format!("settled-{mode}"));
    let (first, _) = compile(&directory, "freeze-never", None);
    assert!(first.eligible, "{:?} {}", first.diagnostics, first.log);
    let settled = Settled::capture(&first.receipt).unwrap();
    let (outcome, launches) = compile(&directory, mode, Some(&settled));
    (outcome, launches, directory)
}

fn project(case: &str) -> Directory {
    let root = std::env::temp_dir().join(format!("texloom-stall-{}-{case}", std::process::id()));
    fs::create_dir_all(root.join("project")).unwrap();
    fs::write(root.join("project/main.tex"), SOURCE).unwrap();
    Directory(root)
}

fn compile(Directory(root): &Directory, mode: &str, settled: Option<&Settled>) -> (Outcome, u64) {
    let project = root.join("project");
    let sources = BTreeMap::from([
        ("main.tex".into(), SOURCE.into()),
        ("compiler-fixture.sty".into(), mode.into()),
    ]);
    let outcome = engine::build_with_stall_limit(
        Request {
            project_root: &project,
            directory: &root.join(mode),
            sources: &sources,
            main: "main.tex",
            support: &BTreeMap::new(),
            compiler: Path::new(env!("CARGO_BIN_EXE_process_fixture")),
            engine: "pdflatex",
        },
        &Cancellation::default(),
        settled,
        // Long enough that a slow start on a busy computer is not a freeze.
        Duration::from_secs(5),
    )
    .unwrap();
    let launches = fs::metadata(outcome.receipt.directory.join("launches")).unwrap().len();
    assert_eq!(fs::read(project.join("main.tex")).unwrap(), SOURCE.as_bytes());
    assert_eq!(fs::read_dir(&project).unwrap().count(), 1);
    (outcome, launches)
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
    assert!(outcome.ok && outcome.eligible, "{launches} {:?} {}", outcome.diagnostics, outcome.log);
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

#[test]
fn a_freeze_on_settled_files_starts_again_from_an_empty_folder() {
    for mode in ["freeze-first", "freeze-writing-first"] {
        let (outcome, launches, _directory) = rebuild(mode);
        assert!(outcome.ok && outcome.eligible, "{mode}: {:?} {}", outcome.diagnostics, outcome.log);
        assert_eq!((launches, outcome.receipt.passes), if mode == "freeze-first" { (2, 1) } else { (3, 2) }, "{mode}");
        assert!(!outcome.diagnostics.iter().any(|found| found.code == "compiler_stalled"));
    }
}

#[test]
fn a_second_freeze_ends_a_build_that_started_from_settled_files() {
    for mode in ["freeze-starting", "freeze-writing"] {
        let (outcome, launches, _directory) = rebuild(mode);
        check_stalled(&outcome);
        assert_eq!(launches, 2, "{mode}");
    }
}
