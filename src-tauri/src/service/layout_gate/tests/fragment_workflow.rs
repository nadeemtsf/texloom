use super::*;

/// Locate the visible glyphs of a passage without its spaces. The caller
/// chooses among repeated occurrences in reading order.
fn glyph_run(view: &Inspection, text: &str, occurrence: usize) -> (usize, f64, f64) {
    let wanted: Vec<_> = text.chars().filter(|ch| !ch.is_whitespace()).map(String::from).collect();
    let glyphs = &view.glyphs;
    let found = (0..glyphs.len().saturating_sub(wanted.len() - 1))
        .filter(|&at| glyphs[at..].iter().zip(&wanted).all(|(glyph, text)| glyph.text == *text))
        .nth(occurrence)
        .unwrap_or_else(|| panic!("{text:?} is missing from the page"));
    let first = &glyphs[found];
    (first.page + 1, first.bounds.x, first.bounds.y + first.bounds.height / 2.0)
}

fn fragment(sources: &Sources, text: &str) -> visual::InlineRangeView {
    let request = InlineProjectRequest { main: "main.tex".into(), sources: sources.clone() };
    visual::project_inline_fragments(&request).unwrap().into_iter()
        .map(|flow| flow.primary)
        .find(|flow| flow.text == text)
        .unwrap_or_else(|| panic!("{text:?} is not an editable fragment"))
}

fn edit(backend: &Backend, id: &str, baseline: &str, flow: &visual::InlineRangeView, draft: &str,
        (page, x, y): (usize, f64, f64), number: u64) -> Result<DocumentSnapshot> {
    let before = backend.document_snapshot(id).unwrap();
    let request: ObjectEditRequest = serde_json::from_value(json!({
        "sources":before.sources, "main":"main.tex", "file":"main.tex", "action":"edit_plain_flow",
        "id":format!("fragment-{number}"), "selection":flow.range, "expected":flow.expected,
        "content":draft, "plain":true, "inline_origin":{"page":page,"x":x,"y":y},
    })).unwrap();
    let plan = visual::plan_object_edit(request.clone())?;
    let prepared = backend.document_prepare_visual(
        id, before.revision, plan.sources, baseline, Some(typed_inline_flow(request)))?;
    let compiled = backend.compile_document(id, before.revision, Some(&prepared.token), None, number);
    match compiled {
        Ok(result) if result.ok => backend.document_commit(id, &prepared.token, &result.build_id),
        other => {
            let _ = backend.document_discard(id, &prepared.token);
            Err(other.map_or_else(|error| error, |result| result.log))
        }
    }
}

#[test]
#[ignore = "requires pdfLaTeX and the pinned Windows verifier"]
fn command_and_table_text_pdflatex_real_engine_workflow() {
    command_and_table_text("pdflatex");
}

#[test]
#[ignore = "requires XeLaTeX and the pinned Windows verifier"]
fn command_and_table_text_xelatex_real_engine_workflow() {
    command_and_table_text("xelatex");
}

#[test]
#[ignore = "requires LuaLaTeX and the pinned Windows verifier"]
fn command_and_table_text_lualatex_real_engine_workflow() {
    command_and_table_text("lualatex");
}

/// Each edit must change only the selected argument, in a page that also has
/// an included PDF, table rules, links and ruled headings.
fn command_and_table_text(engine: &str) {
    const MAIN: &str = concat!(
        "\\documentclass{article}\n\\usepackage[hidelinks]{hyperref}\n\\usepackage{graphicx,titlesec}\n",
        "\\titleformat{\\section}{\\large\\scshape}{}{0pt}{}[\\vspace{1pt}\\titlerule]\n\\pagestyle{empty}\n",
        "\\newcommand{\\entry}[4]{\\item\n  \\begin{tabular*}{0.95\\textwidth}[t]{l@{\\extracolsep{\\fill}}r}\n",
        "    \\textbf{#1} & #2 \\\\ \\textit{\\small#3} & \\textit{\\small #4} \\\\\n  \\end{tabular*}\\vspace{-4pt}}\n",
        "\\newcommand{\\point}[1]{\\item\\small{{#1 \\vspace{-2pt}}}}\n",
        "\\newcommand{\\link}[2]{\\href{#1}{\\underline{#2}}}\n",
        "\\begin{document}\n\\noindent\\includegraphics[width=4cm]{header.pdf}\n",
        "\\begin{center}\\textbf{\\Huge Ada Example} \\\\ \\vspace{1pt}\n",
        "\\small 555 0100 $|$ \\link{https://example.org/a}{Portfolio} $|$ \\link{https://example.org/b}{Notes}\\end{center}\n",
        "\\section{Education}\n\\begin{itemize}\\item[]\n\\begin{itemize}\n",
        "\\entry{North University}{Oslo, Norway}{B.Sc. in Computing}{Autumn 2023}\n",
        "\\point{Built a \\textbf{fast} parser with a deliberately long description that continues well past ",
        "the end of the first typeset line of this item.}\n\\end{itemize}\\end{itemize}\n",
        "\\begin{tabular}{|l|r|}\\hline Left cell & Right cell\\\\\\hline Lower & Total\\\\\\hline\\end{tabular}\n",
        "\\end{document}\n",
    );
    let mut fixture = Fixture::new(MAIN);
    prepare_test_verifier(&mut fixture);
    fs::write(fixture.root.join("project/header.pdf"),
        include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/fixtures/objects/baseline.pdf"))).unwrap();
    let backend = &fixture.backend;
    let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
    let project = backend.open_project_with_profile(Some(path), Some(ProjectProfile {
        schema: 1, main: "main.tex".into(), engine: engine.into(),
    })).unwrap();
    let id = &project.id;
    let mut build = backend.compile_document(id, 0, None, None, 1).unwrap();
    assert!(build.ok && build.verification_eligible, "{engine}: {}", build.log);
    let mut expected = MAIN.to_owned();
    for (number, (text, draft, authored)) in [
        ("Ada Example", "Ada B. Example", "Ada B. Example"),
        ("Portfolio", "Selected work", "Selected work"),
        ("North University", "North & South University", "North \\& South University"),
        ("Autumn 2023", "Spring 2024", "Spring 2024"),
        ("Education", "Study", "Study"),
        ("Right cell", "Wider right cell", "Wider right cell"),
    ].into_iter().enumerate() {
        let snapshot = backend.document_snapshot(id).unwrap();
        let artifact = backend.layout_build(&build.build_id).unwrap();
        let view = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap().view;
        let flow = fragment(&snapshot.sources, text);
        let origin = glyph_run(&view, text, 0);
        let number = 2 + number as u64 * 3;
        if number == 2 {
            let wrong = edit(backend, id, &build.build_id, &flow, draft, (origin.0, origin.1 + 40.0, origin.2), number);
            assert!(wrong.is_err(), "{engine}: a different position must not authorize this argument");
            assert_eq!(backend.document_snapshot(id).unwrap().sources["main.tex"], expected);
        }
        let accepted = edit(backend, id, &build.build_id, &flow, draft, origin, number + 1)
            .unwrap_or_else(|error| panic!("{engine} {text}: {error}"));
        expected = expected.replacen(&flow.expected, authored, 1);
        for (found, wanted) in accepted.sources["main.tex"].lines().zip(expected.lines()) {
            assert_eq!(found, wanted, "{engine} {text}");
        }
        assert_eq!(accepted.sources["main.tex"].len(), expected.len());
        build = backend.compile_document(id, accepted.revision, None, None, number + 2).unwrap();
        assert!(build.ok, "{engine}: {}", build.log);
    }
    let revision = backend.document_snapshot(id).unwrap().revision;
    let undone = backend.document_history(id, revision, false).unwrap();
    assert_eq!(undone.sources["main.tex"], expected.replacen("Wider right cell", "Right cell", 1));
}

#[test]
#[ignore = "requires pdfLaTeX and the pinned Windows verifier"]
fn protruding_list_items_pdflatex_real_engine_workflow() {
    protruding_list_items("pdflatex");
}

#[test]
#[ignore = "requires XeLaTeX and the pinned Windows verifier"]
fn protruding_list_items_xelatex_real_engine_workflow() {
    protruding_list_items("xelatex");
}

#[test]
#[ignore = "requires LuaLaTeX and the pinned Windows verifier"]
fn protruding_list_items_lualatex_real_engine_workflow() {
    protruding_list_items("lualatex");
}

/// Microtype hangs letters such as T and A into the margin after `\item`.
/// The proof's own marker must not hide that letter and move the line.
fn protruding_list_items(engine: &str) {
    const MAIN: &str = concat!(
        "\\documentclass{article}\n\\usepackage{lmodern,microtype,enumitem}\n\\usepackage[hidelinks]{hyperref}\n",
        "\\pagestyle{empty}\n\\raggedright\n\\newcommand{\\link}[2]{\\href{#1}{\\underline{#2}}}\n",
        "\\begin{document}\n\\begin{itemize}\n  \\item Tested the parser with two documents.\n",
        "  \\item Added wildcard matching (\\link{https://example.org/a}{notes}).\n",
        "  \\item Typed \\underline{three} short words.\n\\end{itemize}\n\\end{document}\n",
    );
    let mut fixture = Fixture::new(MAIN);
    prepare_test_verifier(&mut fixture);
    let backend = &fixture.backend;
    let path = fixture.root.join("project/main.tex").to_string_lossy().into_owned();
    let project = backend.open_project_with_profile(Some(path), Some(ProjectProfile {
        schema: 1, main: "main.tex".into(), engine: engine.into(),
    })).unwrap();
    let id = &project.id;
    let mut build = backend.compile_document(id, 0, None, None, 1).unwrap();
    assert!(build.ok && build.verification_eligible, "{engine}: {}", build.log);
    let mut expected = MAIN.to_owned();
    for (number, (start, from, to)) in [
        ("Tested the", "two documents", "ten documents"),
        ("Added wildcard", "wildcard", "exact"),
        ("Typed three", "short words", "short lines"),
    ].into_iter().enumerate() {
        let snapshot = backend.document_snapshot(id).unwrap();
        let artifact = backend.layout_build(&build.build_id).unwrap();
        let view = backend.inspect_layout(&artifact, None, &Cancellation::default()).unwrap().view;
        let request = InlineProjectRequest { main: "main.tex".into(), sources: snapshot.sources };
        let flow = visual::project_editable_text(&request).unwrap().into_iter().map(|flow| flow.primary)
            .find(|flow| flow.text.starts_with(start)).unwrap_or_else(|| panic!("{start:?} is not editable"));
        let number = 2 + number as u64 * 2;
        let accepted = edit(backend, id, &build.build_id, &flow, &flow.text.replacen(from, to, 1),
            glyph_run(&view, start, 0), number).unwrap_or_else(|error| panic!("{engine} {start}: {error}"));
        expected = expected.replacen(from, to, 1);
        assert_eq!(accepted.sources["main.tex"], expected);
        build = backend.compile_document(id, accepted.revision, None, None, number + 1).unwrap();
        assert!(build.ok, "{engine}: {}", build.log);
    }
}
