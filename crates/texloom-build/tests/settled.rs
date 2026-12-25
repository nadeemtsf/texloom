//! Builds that start from an earlier build's settled files must end where a
//! build from an empty folder ends.
use std::{collections::BTreeMap, fs, path::PathBuf};
use texloom_build::{
    engine::{self, CompilerProfiles, Outcome, Request},
    scheduler::Cancellation,
    settled::Settled,
};

struct Project {
    root: PathBuf,
    engine: &'static str,
    compiler: PathBuf,
    profiles: CompilerProfiles,
}

impl Project {
    fn new(engine: &'static str, case: &str) -> Self {
        let root = std::env::temp_dir()
            .join(format!("texloom-settled-{}-{engine}-{case}", std::process::id()));
        fs::create_dir_all(root.join("project")).unwrap();
        let program = if cfg!(windows) { format!("{engine}.exe") } else { engine.into() };
        let compiler = std::env::split_paths(&std::env::var_os("PATH").unwrap())
            .map(|folder| folder.join(&program))
            .find(|path| path.is_file())
            .expect("Required TeX engine missing");
        Self { root, engine, compiler, profiles: CompilerProfiles::default() }
    }

    fn build(&self, name: &str, body: &str, settled: Option<&Settled>) -> Outcome {
        // Leave dates and identifiers out so equal documents have equal bytes.
        let fixed = match self.engine {
            "pdflatex" => "\\pdfinfoomitdate=1\\pdftrailerid{}\\pdfsuppressptexinfo=-1",
            "lualatex" => "\\pdfvariable suppressoptionalinfo 1023\\relax",
            _ => "",
        };
        let sources = BTreeMap::from([(
            "main.tex".into(), format!("\\documentclass{{article}}{fixed}\n{body}\n\\end{{document}}\n"),
        )]);
        engine::build_from_settled(Request {
            project_root: &self.root.join("project"), directory: &self.root.join(name),
            sources: &sources, main: "main.tex", support: &BTreeMap::new(),
            compiler: &self.compiler, engine: self.engine,
        }, &Cancellation::default(), &self.profiles, settled).unwrap()
    }

    fn settle(&self, body: &str) -> Settled {
        let first = self.build("first", body, None);
        assert!(first.ok && first.eligible && first.receipt.passes >= 2, "{}", first.log);
        Settled::capture(&first.receipt).expect("A settled build can start the next one")
    }

    fn auxiliary(&self, build: &str) -> BTreeMap<String, Vec<u8>> {
        fs::read_dir(self.root.join(build).join(".out")).unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| !["pdf", "log", "fls", "gz"].contains(&path.extension().unwrap().to_str().unwrap()))
            .map(|path| (path.file_name().unwrap().to_str().unwrap().into(), fs::read(path).unwrap()))
            .collect()
    }

    /// Compile the edit both ways and require the same settled result.
    fn compare(&self, body: &str, settled: &Settled) -> (Outcome, Outcome) {
        let fresh = self.build("fresh", body, None);
        let reused = self.build("reused", body, Some(settled));
        assert!(fresh.ok && fresh.eligible && fresh.converged, "{}", fresh.log);
        assert!(reused.ok && reused.eligible && reused.converged, "{}", reused.log);
        assert_eq!(self.auxiliary("reused"), self.auxiliary("fresh"), "{}", self.engine);
        if self.engine != "xelatex" {
            assert_eq!(reused.pdf, fresh.pdf, "{}: the PDFs differ", self.engine);
        }
        reused.receipt.verify().unwrap();
        (fresh, reused)
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
}

fn each_engine(check: impl Fn(&'static str) + Sync) {
    std::thread::scope(|scope| {
        for engine in ["pdflatex", "xelatex", "lualatex"] {
            let check = &check;
            scope.spawn(move || check(engine));
        }
    });
}

const HEADINGS: &str = "\\begin{document}\n\\tableofcontents\n\\section{Opening}\\label{a}\nSee section \\ref{b} on page \\pageref{b}.\n\\section{Closing}\\label{b}\nLast words.";

#[test]
#[ignore = "requires installed pdfLaTeX, LuaLaTeX and XeLaTeX; run --ignored explicitly"]
fn an_edit_that_keeps_the_auxiliary_files_needs_one_run() {
    each_engine(|engine| {
        let project = Project::new(engine, "same");
        let settled = project.settle(HEADINGS);
        let (fresh, reused) = project.compare(&HEADINGS.replace("Last words", "Final words"), &settled);
        assert_eq!((fresh.receipt.passes >= 2, reused.receipt.passes), (true, 1), "{engine}");
        assert_eq!(reused.receipt.arguments, fresh.receipt.arguments);
        assert_eq!(reused.receipt.engine_version, fresh.receipt.engine_version);
        assert!(reused.receipt.generated_inputs.contains(".out/preview.aux"));
    });
}

#[test]
#[ignore = "requires installed pdfLaTeX, LuaLaTeX and XeLaTeX; run --ignored explicitly"]
fn an_edit_that_changes_the_auxiliary_files_keeps_running_until_they_settle() {
    each_engine(|engine| {
        let project = Project::new(engine, "changed");
        let settled = project.settle(HEADINGS);
        let edited = HEADINGS.replace("Closing", "Renamed").replace("Last words.", "Last words.\\newpage\\section{Added}\\label{c}");
        let (_, reused) = project.compare(&edited, &settled);
        assert!(reused.receipt.passes >= 2, "{engine}");
        let contents = String::from_utf8(project.auxiliary("reused").remove("preview.toc").unwrap()).unwrap();
        assert!(contents.contains("Renamed") && contents.contains("Added") && !contents.contains("Closing"));
    });
}

#[test]
#[ignore = "requires installed pdfLaTeX, LuaLaTeX and XeLaTeX; run --ignored explicitly"]
fn old_auxiliary_files_cannot_break_or_outlive_an_edit() {
    each_engine(|engine| {
        // The old .aux calls a command that the edited source no longer defines.
        let project = Project::new(engine, "undefined");
        let body = "\\makeatletter\\newcommand\\remembered{}\\begin{document}\\immediate\\write\\@auxout{\\string\\remembered}\nText.";
        let settled = project.settle(body);
        project.compare("\\begin{document}\nEdited text.", &settled);

        // The edited source still looks for a file that only the old one wrote.
        let project = Project::new(engine, "leftover");
        let write = "\\newwrite\\note\\immediate\\openout\\note=\\jobname.note \\immediate\\write\\note{Old note.}\\immediate\\closeout\\note";
        let read = "\\IfFileExists{\\jobname.note}{\\input{\\jobname.note}}{No note.}";
        let settled = project.settle(&format!("\\begin{{document}}\n{read}{write}"));
        project.compare(&format!("\\begin{{document}}\n{read}"), &settled);
        assert!(!project.auxiliary("reused").contains_key("preview.note"));
    });
}

#[test]
#[ignore = "requires installed pdfLaTeX, LuaLaTeX and XeLaTeX; run --ignored explicitly"]
fn source_errors_and_changed_dependencies_are_not_hidden() {
    each_engine(|engine| {
        let project = Project::new(engine, "error");
        let settled = project.settle(HEADINGS);
        let failed = project.build("failed", &HEADINGS.replace("Last words", "\\UndefinedCommand"), Some(&settled));
        assert!(!failed.ok && !failed.eligible && failed.pdf.is_empty());
        assert_eq!(failed.receipt.passes, 1, "{engine}");
        assert!(failed.diagnostics.iter().any(|found| found.file.is_some()));
        // Settled files from one project never enter another.
        let other = Project::new(engine, "other");
        let build = other.build("first", HEADINGS, Some(&settled));
        assert!(build.ok && build.receipt.passes >= 2, "{engine}");
    });
}
