//! SyncTeX CLI queries are hints, never authority to mutate source. Incomplete,
//! failed or ambiguous results must not become guessed object coordinates.
use super::*;
use texloom_build::{
    process::{self, CommandSpec},
    scheduler::Cancellation,
    snapshot::Fingerprint,
};

impl Backend {
    pub(super) fn check_mapping_snapshot(&self, build: &Build) -> Result<()> {
        build.receipt.verify()?;
        if !build
            .receipt
            .outputs
            .contains_key(".out/preview.synctex.gz")
        {
            return Err(
                "The build has no verified SyncTeX file. Recompile before mapping source.".into(),
            );
        }
        let documents = self.documents.lock().map_err(fail)?;
        let slot = documents
            .get(&build.project_id)
            .ok_or("This project has closed")?;
        if slot.revision() != build.revision {
            return Err("The source changed. Compile the current version before mapping.".into());
        }
        Ok(())
    }

    // Forward mapping applies the same provenance check to its input location.
    pub(super) fn check_inverse_source(&self, build: &Build, file: &str, line: usize) -> Result<()> {
        let documents = self.documents.lock().map_err(fail)?;
        let slot = documents.get(&build.project_id).ok_or("This project has closed")?;
        if slot.revision() != build.revision {
            return Err("The source changed. Compile the current version before mapping.".into());
        }
        let source = slot.source(file).ok_or("The mapped file is not open project source")?;
        if build.receipt.inputs.get(file) != Some(&Fingerprint::bytes(source.as_bytes())) {
            return Err("The mapped source does not match the displayed build".into());
        }
        if line == 0 || line > EditorProjection::line_count(source) {
            return Err("The source line is outside the mapped file".into());
        }
        Ok(())
    }
}

pub(super) fn run(command: Command, cancel: &Cancellation) -> Result<String> {
    // Reading an accepted immutable artifact has its own lifetime. A later
    // private probe may have cancelled the old compiler job without changing
    // the published source/PDF. Callers recheck artifact/source identity.
    let program = PathBuf::from(command.get_program());
    let before = Fingerprint::file(&program)?;
    let args = command
        .get_args()
        .map(|v| v.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    let environment = command
        .get_envs()
        .filter_map(|(k, v)| {
            v.map(|v| {
                (
                    k.to_string_lossy().into_owned(),
                    v.to_string_lossy().into_owned(),
                )
            })
        })
        .collect();
    let directory = command
        .get_current_dir()
        .map(Path::to_path_buf)
        .unwrap_or(std::env::current_dir().map_err(fail)?);
    let output = process::run(
        &CommandSpec {
            program: &program,
            args: &args,
            directory: &directory,
            env: &environment,
            timeout: Some(Duration::from_secs(10)),
            stall: None,
            memory_bytes: 2 * 1024 * 1024 * 1024,
        },
        cancel,
    )
    .map_err(fail)?;
    cancel.check()?;
    if Fingerprint::file(&program)? != before {
        return Err("SyncTeX changed during the query; compile again".into());
    }
    accepted_output(output)
}
fn accepted_output(output: process::Output) -> Result<String> {
    if output.cancelled {
        return Err("SyncTeX mapping query was cancelled".into());
    }
    if output.timed_out {
        return Err("SyncTeX mapping query exceeded its time limit".into());
    }
    if output.truncated {
        return Err("SyncTeX output was incomplete or truncated; mapping was refused".into());
    }
    if !output.success {
        let detail = output
            .text
            .lines()
            .take(4)
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(1000)
            .collect::<String>();
        return Err(format!("SyncTeX mapping query failed. {detail}"));
    }
    Ok(output.text)
}
fn field<'a>(output: &'a str, name: &str) -> Result<&'a str> {
    let mut values = output
        .lines()
        .filter_map(|line| line.split_once(':'))
        .filter(|(key, _)| key.trim() == name)
        .map(|(_, value)| value.trim());
    let value = values
        .next()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| format!("SyncTeX mapping is missing {name}"))?;
    if values.next().is_some() {
        return Err("SyncTeX returned ambiguous mapping records. Select supported text in the PDF or edit its source.".into());
    }
    Ok(value)
}

pub(super) fn result_block(output: &str) -> Result<&str> {
    let invalid = "SyncTeX did not return one complete result block";
    let mut start = None;
    let mut result = None;
    let mut offset = 0;
    for line in output.split_inclusive('\n') {
        let marker = line.trim_end_matches(['\r', '\n']);
        if marker.eq_ignore_ascii_case("SyncTeX result begin") {
            if start.is_some() || result.is_some() {
                return Err(invalid.into());
            }
            start = Some(offset + line.len());
        } else if marker.eq_ignore_ascii_case("SyncTeX result end") {
            let from = start.take().ok_or(invalid)?;
            result = Some(&output[from..offset]);
        }
        offset += line.len();
    }
    result.ok_or_else(|| invalid.into())
}

pub(super) fn inverse(output: &str) -> Result<(&str, usize)> {
    let result = result_block(output)?;
    // The CLI emits one Output field per match, even if the PDF is the same.
    // Require one match before associating the source file with its line.
    field(result, "Output")?;
    let input = field(result, "Input")?;
    let line = field(result, "Line")?
        .parse::<usize>()
        .ok()
        .filter(|line| *line > 0)
        .ok_or("SyncTeX returned an invalid source line")?;
    Ok((input, line))
}
pub(super) fn project_input(directory: &Path, input: &str) -> Result<String> {
    // LuaTeX can emit \\?\C:\...\./main.tex. Dot components and slash
    // separators are invalid inside a Win32 verbatim path. Convert to an
    // ordinary path before canonicalizing, then retain the project fence.
    #[cfg(windows)]
    let input = if let Some(unc) = input.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{}", unc.replace('/', "\\"))
    } else {
        input.strip_prefix("\\\\?\\").unwrap_or(input).replace('/', "\\")
    };
    let input = PathBuf::from(input);
    let input = if input.is_absolute() { input } else { directory.join(input) };
    let input = input.canonicalize().map_err(fail)?;
    let folder = directory.canonicalize().map_err(fail)?;
    let file = input.strip_prefix(folder).map_err(|_| "The mapped source is outside this project")?;
    Ok(file.to_string_lossy().replace('\\', "/"))
}
pub(super) fn forward(output: &str) -> Result<SourceRectangle> {
    let page = field(output, "Page")?
        .parse::<usize>()
        .ok()
        .filter(|page| *page > 0)
        .ok_or("SyncTeX returned an invalid page number")?;
    let number = |name: &str| -> Result<f64> {
        field(output, name)?
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .ok_or_else(|| format!("SyncTeX returned an invalid {name}"))
    };
    let x = number("h")?;
    let baseline = number("v")?;
    let width = number("W")?;
    let height = number("H")?;
    let y = baseline - height;
    if width <= 0.0 || height <= 0.0 || !y.is_finite() {
        return Err("SyncTeX returned an empty or invalid source rectangle".into());
    }
    Ok(SourceRectangle {
        page,
        x,
        y,
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mapped_paths_normalize_dot_components_but_cannot_escape_the_snapshot() {
        let root = std::env::temp_dir().join(format!("texloom-synctex-path-{}-{}",std::process::id(),uuid::Uuid::new_v4()));
        let project = root.join("snapshot with spaces");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("main.tex"), "Synthetic source").unwrap();
        fs::write(root.join("outside.tex"), "Outside source").unwrap();
        assert_eq!(project_input(&project,"./main.tex").unwrap(),"main.tex");
        assert!(project_input(&project,"../outside.tex").is_err());
        #[cfg(windows)] {
            let verbatim = format!("{}\\./main.tex",project.canonicalize().unwrap().display());
            assert!(verbatim.starts_with("\\\\?\\"));
            assert_eq!(project_input(&project,&verbatim).unwrap(),"main.tex");
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn forward_requires_real_complete_geometry_and_does_not_enlarge_or_clamp_it() {
        let mapped = forward("Page:2\nh:10\nv:5\nW:3.25\nH:8\nx:99\ny:99\n").unwrap();
        assert_eq!(
            (mapped.page, mapped.x, mapped.y, mapped.width, mapped.height),
            (2, 10.0, -3.0, 3.25, 8.0)
        );
        for text in [
            "Page:1",
            "Page:1\nx:2\ny:3\nW:4\nH:5",
            "Page:1\nh:2\nv:3\nW:4",
            "Page:1\nh:NaN\nv:3\nW:4\nH:5",
            "Page:1\nh:2\nv:3\nW:-1\nH:5",
            "Page:1\nh:2\nv:3\nW:4\nH:0",
            "Page:1.5\nh:2\nv:3\nW:4\nH:5",
            "Page:1\nh:2\nv:3\nW:4\nH:5\nPage:2",
            "Page:1\nh:2\nv:3\nW:4\nH:5\nh:2",
        ] {
            assert!(forward(text).is_err(), "{text}");
        }
    }
    #[test]
    fn forward_uses_one_complete_result_block_without_diagnostic_fields() {
        let fields = "Page:2\nh:10\nv:30\nW:12\nH:8";
        let framed = format!("SyncTeX result begin\nOutput:preview.pdf\n{fields}\nSyncTeX result end");
        let output = format!("Page:90\nh:78\n{framed}\nH:300");
        let mapped = forward(result_block(&output).unwrap()).unwrap();
        assert_eq!((mapped.page, mapped.x, mapped.y, mapped.width, mapped.height), (2, 10.0, 22.0, 12.0, 8.0));

        for incomplete in [
            fields.into(),
            format!("SyncTeX result begin\n{fields}"),
            format!("SyncTeX result begin\nPage:2\nSyncTeX result end\n{fields}"),
            format!("{framed}\n{framed}"),
        ] {
            assert!(result_block(&incomplete).and_then(forward).is_err());
        }
    }

    #[test]
    #[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and SyncTeX"]
    fn non_lf_source_real_engine_workflow_maps_a_later_line_without_modifying_source() {
        let main_source = "\\documentclass{article}\r\n\\begin{document}\rOpening page.\r\n\r\n\\clearpage\n\\input{chapters/notes}\r\\end{document}\r\n";
        let included_source = "% First source line\r% Second source line\r\\noindent Later included passage.\r";
        for engine in ["pdflatex", "xelatex", "lualatex"] {
            let root = std::env::temp_dir().join(format!("texloom-non-lf-mapping-{}", Uuid::new_v4()));
            let directory = root.join("project");
            fs::create_dir_all(directory.join("chapters")).unwrap();
            let main = directory.join("main.tex");
            let included = directory.join("chapters/notes.tex");
            fs::write(&main, main_source).unwrap();
            fs::write(&included, included_source).unwrap();
            let backend = Backend::new(root.join("app"));
            let project = backend.open_project_with_profile(
                Some(main.to_string_lossy().into_owned()),
                Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: engine.into() }),
            ).unwrap();
            let build = backend.compile_document(&project.id, 0, None, None, 1).unwrap();
            assert!(build.ok, "{engine} failed to compile the fixture: {}", build.log);
            let main_line = backend.forward(&build.build_id, "main.tex", 3)
                .unwrap_or_else(|error| panic!("{engine} did not map the mixed-ending main file: {error}"));
            assert_eq!(main_line.page, 1, "{engine}");
            let mapped = backend.forward(&build.build_id, "chapters/notes.tex", 3)
                .unwrap_or_else(|error| panic!("{engine} did not map the CR-only included file: {error}"));
            assert_eq!(mapped.page, 2, "{engine}");
            assert!(mapped.width > 0.0 && mapped.height > 0.0);
            let inverse = backend.inverse(&build.build_id, mapped.page,
                mapped.x + mapped.width * 0.1, mapped.y + mapped.height * 0.8).unwrap();
            assert_eq!((inverse.file.as_str(), inverse.line), ("chapters/notes.tex", 3), "{engine}");
            for (file, line) in [("chapters/notes.tex", 0), ("chapters/notes.tex", 5), ("missing.tex", 1)] {
                assert!(backend.forward(&build.build_id, file, line).is_err(), "{engine}: {file}:{line}");
            }
            let snapshot = backend.document_snapshot(&project.id).unwrap();
            assert_eq!(snapshot.sources, project.sources);
            assert_eq!(snapshot.revision, 0);
            assert!(!snapshot.can_undo);
            assert_eq!(fs::read(&main).unwrap(), main_source.as_bytes());
            assert_eq!(fs::read(&included).unwrap(), included_source.as_bytes());
            drop(backend);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    #[ignore = "requires installed pdfLaTeX, XeLaTeX, LuaLaTeX and SyncTeX"]
    fn forward_included_source_real_engine_workflow_binds_displayed_build_and_line_range() {
        for engine in ["pdflatex", "xelatex", "lualatex"] {
            let root = std::env::temp_dir().join(format!("texloom-forward-{}", Uuid::new_v4()));
            let directory = root.join("project");
            fs::create_dir_all(directory.join("chapters")).unwrap();
            let main = directory.join("main.tex");
            fs::write(&main, "\\documentclass{article}\n\\begin{document}\nOpening page.\\clearpage\n\\input{chapters/notes}\n\\end{document}\n").unwrap();
            fs::write(directory.join("chapters/notes.tex"), "Included passage.\n").unwrap();
            let backend = Backend::new(root.join("app"));
            let project = backend.open_project_with_profile(
                Some(main.to_string_lossy().into_owned()),
                Some(ProjectProfile { schema: 1, main: "main.tex".into(), engine: engine.into() }),
            ).unwrap();
            let build = backend.compile_document(&project.id, 0, None, None, 1).unwrap();
            assert!(build.ok, "{engine} failed to compile the fixture: {}", build.log);
            let mapped = backend.forward(&build.build_id, "chapters/notes.tex", 1)
                .unwrap_or_else(|error| panic!("{engine} did not map the included passage: {error}"));
            assert_eq!(mapped.page, 2, "{engine}");
            assert!(mapped.width > 0.0 && mapped.height > 0.0);
            for (file, line) in [("chapters/notes.tex", 0), ("chapters/notes.tex", 3), (".out/generated.tex", 1)] {
                assert!(backend.forward(&build.build_id, file, line).is_err(), "{engine}: {file}:{line}");
            }
            backend.document_edit(&project.id, 0, "chapters/notes.tex", vec![
                EditorChange { offset: 0, length: 0, text: "% changed since display\n".into() },
            ], None).unwrap();
            assert!(backend.forward(&build.build_id, "chapters/notes.tex", 1).is_err(), "{engine}");
            drop(backend);
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn inverse_refuses_missing_zero_or_ambiguous_records_instead_of_combining_them() {
        let framed = |fields: &str| format!("SyncTeX result begin\nOutput:preview.pdf\n{fields}\nSyncTeX result end\n");
        assert_eq!(
            inverse(&framed("Input:C:/project/main.tex\nLine:17")).unwrap(),
            ("C:/project/main.tex", 17)
        );
        for text in [
            "Input:main.tex",
            "Input:main.tex\nLine:0",
            "Input:main.tex\nInput:chapter.tex\nLine:8",
            "Input:main.tex\nLine:2\nLine:3",
            "Input:\nLine:2",
            "Input:main.tex\nOutput:preview.pdf\nLine:2",
        ] {
            assert!(inverse(&framed(text)).is_err());
        }

        let complete = "Synctex result begin\r\nOutput:preview.pdf\r\nInput:chapter.tex\r\nLine:6\r\nSynctex result end";
        let with_diagnostic = format!("Input:outside-result.tex\nLine:3\n{complete}");
        assert_eq!(inverse(&with_diagnostic).unwrap(), ("chapter.tex", 6));
        for invalid in [
            "Output:preview.pdf\nInput:main.tex\nLine:2\n".into(),
            "SyncTeX result begin\nOutput:preview.pdf\nInput:main.tex\nLine:2\n".into(),
            "SyncTeX result begin\nOutput:preview.pdf\nInput:main.tex\nSyncTeX result end\nLine:2".into(),
            "SyncTeX result begin\nInput:main.tex\nLine:2\nSyncTeX result end\n".into(),
            format!("{complete}\n{complete}"),
            format!("SyncTeX result begin\n{complete}"),
        ] {
            assert!(inverse(&invalid).is_err(), "{invalid}");
        }
    }
    #[test]
    fn nonzero_timeout_and_truncated_outputs_cannot_become_usable_mapping_hints() {
        let text = "Page:1\nh:2\nv:3\nW:4\nH:5";
        for (success, timed_out, truncated, cancelled) in [
            (false, false, false, false),
            (true, true, false, false),
            (true, false, true, false),
            (true, false, false, true),
        ] {
            let output = process::Output {
                success,
                timed_out,
                stalled: false,
                truncated,
                cancelled,
                text: text.into(),
            };
            assert!(accepted_output(output).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn actual_nonzero_and_truncated_processes_cannot_supply_partial_mapping_evidence() {
        let program = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        for script in [
            "Write-Output 'Page:1';Write-Output 'h:2';Write-Output 'v:3';Write-Output 'W:4';Write-Output 'H:5';exit 7",
            "Write-Output ('x' * 180000);Write-Output 'Page:1';Write-Output 'h:2';Write-Output 'v:3';Write-Output 'W:4';Write-Output 'H:5';exit 0",
        ] {
            let mut command=Command::new(&program);command.args(["-NoProfile","-NonInteractive","-Command",script]);
            assert!(run(command,&Cancellation::default()).is_err());
        }
    }

    #[test]
    fn mapping_requires_a_sealed_current_trace_and_remains_readable_after_a_probe_supersedes_the_old_job(
    ) {
        let root = std::env::temp_dir().join(format!(
            "texloom-mapping-receipt-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(root.join("project")).unwrap();
        fs::write(
            root.join("project/main.tex"),
            "\\documentclass{article}\nText",
        )
        .unwrap();
        let backend = Backend::new(root.join("app"));
        let project = backend
            .open_project(Some(
                root.join("project/main.tex").to_string_lossy().into_owned(),
            ))
            .unwrap();
        let mut receipt = texloom_build::snapshot::Receipt::capture(
            &root.join("project"),
            &root.join("build"),
            "main.tex",
            &project.sources,
            &BTreeMap::new(),
            &std::env::current_exe().unwrap(),
        )
        .unwrap();
        fs::write(
            receipt.directory.join(".out/preview.pdf"),
            b"%PDF-receipt-only fixture",
        )
        .unwrap();
        receipt.seal_outputs().unwrap();
        let cancel = Cancellation::default();
        cancel.cancel();
        let mut build = Build {
            directory: receipt.directory.clone(),
            compiler: receipt.compiler.path.clone(),
            project_id: project.id.clone(),
            main: project.main.clone(),
            revision: 0,
            receipt,
            eligible: true,
            purpose: "preview".into(),
            cancel,
            sequence: 1,
            bytes: 1,
            inline_probe: Default::default(),
        };
        assert!(
            backend.check_mapping_snapshot(&build).is_err(),
            "An unsealed trace must never be queried"
        );
        let trace = build.directory.join(".out/preview.synctex.gz");
        fs::write(&trace, b"Receipt-only trace fixture").unwrap();
        build.receipt.seal_outputs().unwrap();
        assert!(
            backend.check_mapping_snapshot(&build).is_ok(),
            "The prior compiler lease is not the lifetime of an accepted artifact"
        );
        assert!(backend.check_inverse_source(&build, "main.tex", 2).is_ok());
        assert!(backend.check_inverse_source(&build, "main.tex", 3).is_err());
        assert!(backend.check_inverse_source(&build, ".out/generated.tex", 1).is_err());
        let original = build.receipt.inputs.insert(
            "main.tex".into(), Fingerprint::bytes(b"\\documentclass{article}\nNext"),
        ).unwrap();
        assert!(backend.check_inverse_source(&build, "main.tex", 2).is_err());
        build.receipt.inputs.insert("main.tex".into(), original);
        fs::write(&trace, b"TAMPERED").unwrap();
        assert!(backend.check_mapping_snapshot(&build).is_err());
        fs::write(&trace, b"Receipt-only trace fixture").unwrap();
        backend
            .document_edit(
                &project.id,
                0,
                "main.tex",
                vec![EditorChange {
                    offset: 0,
                    length: 0,
                    text: "% edit\n".into(),
                }],
                None,
            )
            .unwrap();
        assert!(
            backend.check_mapping_snapshot(&build).is_err(),
            "A changed canonical revision must invalidate mapping"
        );
        assert!(backend.check_inverse_source(&build, "main.tex", 2).is_err());
        drop(backend);
        fs::remove_dir_all(root).unwrap();
    }
}
