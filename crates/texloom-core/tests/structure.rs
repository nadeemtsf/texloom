use std::collections::BTreeMap;
use texloom_core::document::{structure::*, *};

fn document(body: &str) -> String {
    format!("\\documentclass{{article}}\n\\begin{{document}}\n{body}\n\\end{{document}}\n")
}
fn session(source: &str) -> Session {
    Session::new(
        BTreeMap::from([("main.tex".into(), source.into())]),
        Profile {
            main: "main.tex".into(),
            engine: "auto".into(),
        },
    )
    .unwrap()
}
fn candidates(p: &SourceProjection<'_>) -> Vec<usize> {
    p.regions()
        .iter()
        .enumerate()
        .filter_map(|(i, r)| (r.kind() == RegionKind::PlainParagraph).then_some(i))
        .collect()
}
fn exact_partition(p: &SourceProjection<'_>, expected: &str) {
    let mut cursor = 0;
    let mut copied = String::new();
    for (i, r) in p.regions().iter().enumerate() {
        let range = r.range();
        assert_eq!(range.start, cursor);
        assert!(range.end > range.start);
        assert!(expected.is_char_boundary(range.start) && expected.is_char_boundary(range.end));
        copied.push_str(p.text(i).unwrap());
        cursor = range.end;
    }
    assert_eq!(cursor, expected.len());
    assert_eq!(copied, expected);
    assert_eq!(p.source(), expected);
}

#[test]
fn exact_multilingual_bom_crlf_partition_does_not_change_history() {
    let source="\u{feff}% preamble stays\r\n\\documentclass{article}\r\n\\begin{document}\r\nHello 😀\r\n\r\nمَرْحَبًا שלום\r\n\\end{document}\r\n";
    let s = session(source);
    let p = s.source_projection("main.tex").unwrap();
    exact_partition(&p, source);
    assert_eq!(candidates(&p).len(), 2);
    assert_eq!(s.history_len(), 0);
    assert!(!s.can_undo());
    assert_eq!(s.sources()["main.tex"], source);
}

#[test]
fn bounded_multilingual_preambles_preserve_bytes_and_offer_only_candidate_regions() {
    for (language, switch, script, body) in [
        ("arabic", "arabicfont", "Arabic", "مرحبا بالعالم."),
        ("hebrew", "hebrewfont", "Hebrew", "שלום עולם."),
    ] {
        let source = format!("\u{feff}\\documentclass{{article}}\r\n\\usepackage{{fontspec}}\r\n\\usepackage{{polyglossia}}\r\n\\setdefaultlanguage{{{language}}}\r\n\\setmainfont{{Arial}}\r\n\\newfontfamily\\{switch}[Script={script}]{{Arial}}\r\n\\setlength{{\\parindent}}{{0pt}}\r\n\\begin{{document}}\r\n{body}\r\n\r\n{body}\r\n\\end{{document}}\r\n");
        let s = session(&source);let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, &source);assert_eq!(candidates(&p).len(), 2);
        for i in candidates(&p) {
            assert_eq!(p.text(i), Some(body));
            assert_eq!(p.regions()[i].readiness(OperationKind::ReplaceText), Readiness::CandidateRequiringPlanAndProof);
        }
        assert_eq!(s.history_len(), 0);assert_eq!(s.sources()["main.tex"], source);
    }
    for preamble in ["\\setdefaultlanguage{english}\n\\setmainfont{Times New Roman}", "\\setlength{\\parskip}{1.5bp}"] {
        let source = format!("{preamble}\n{}", document("Text."));
        assert_eq!(candidates(&session(&source).source_projection("main.tex").unwrap()).len(), 1);
    }
}

#[test]
fn computed_font_language_and_length_forms_or_body_changes_stay_opaque() {
    for setup in [
        "\\setmainfont[Color=red]{Arial}", "\\setmainfont{Arial}[Color=red]",
        "\\setmainfont{\\selectedfont}", "\\setmainfont{{Arial}}", "\\setmainfont{Arial%comment\n}",
        "\\setdefaultlanguage[variant=modern]{arabic}", "\\setdefaultlanguage{french}",
        "\\newfontfamily\\begin[Script=Arabic]{Arial}", "\\newfontfamily\\arabicfont[Script=Hebrew]{Arial}",
        "\\newfontfamily\\arabicfont[Script=Arabic,Color=red]{Arial}", "\\newfontfamily\\hebrewfont{Arial}",
        "\\newfontfamily\\hebrewfont[Script=Hebrew]{Arial}[Color=red]",
        "\\setlength{\\parindent}{\\textwidth}", "\\setlength{\\catcode}{0pt}",
        "\\setlength{\\parindent}{1pt plus 2pt}", "\\setlength{\\parindent}{1e3pt}",
        "\\setlength{\\parskip}{1..5pt}", "\\setlength{\\parskip}{pt}",
    ] {
        let source = format!("{setup}\n{}", document("Text."));let s = session(&source);let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, &source);assert!(candidates(&p).is_empty(), "{setup}");
    }
    for body in ["\\setmainfont{Arial}\n\nText.", "{\\setdefaultlanguage{hebrew}}\n\nText.", "\\newfontfamily\\arabicfont[Script=Arabic]{Arial}\n\nText."] {
        let source = document(body);let s = session(&source);let p = s.source_projection("main.tex").unwrap();
        assert!(candidates(&p).is_empty(), "{body}");
    }
    let source = format!("\\setmainfont{{Arial}}\n\\newcommand{{\\x}}{{bad}}\n{}", document("Text."));
    assert!(candidates(&session(&source).source_projection("main.tex").unwrap()).is_empty());
}

#[test]
fn opaque_markup_does_not_become_an_editable_paragraph() {
    let source = document("Before.\n\n\\textbf{Keep {nested} markup}.\n\nAfter.");
    let s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    exact_partition(&p, &source);
    assert_eq!(
        candidates(&p)
            .iter()
            .map(|&i| p.text(i).unwrap())
            .collect::<Vec<_>>(),
        vec!["Before.", "After."]
    );
}

#[test]
fn standalone_heading_lines_preserve_surrounding_paragraphs_and_exact_bytes() {
    let source = document("Before.\r\n  \\section*{عنوان שלום}\r\nAfter.\r\n\\subsection {Next}\r\nLast.");
    let s = session(&source);
    let projection = s.source_projection("main.tex").unwrap();
    exact_partition(&projection, &source);
    let texts: Vec<_> = candidates(&projection).iter().map(|&i| projection.text(i).unwrap()).collect();
    assert_eq!(texts, ["Before.", "After.", "Last."]);
    let index = projection.regions().iter().position(|region|
        source[region.range()].contains("\\section*")
    ).unwrap();
    assert!(projection.entity_reference(index).is_none());
}

#[test]
fn literal_label_stays_with_its_heading_in_the_opaque_region() {
    let heading = "\\subsection[Introduction]{مقدمة} \\label {sec:ch_1.intro}";
    let source = document(&format!("Before.\r\n  {heading}\r\nAfter."));
    let s = session(&source);
    let projection = s.source_projection("main.tex").unwrap();
    exact_partition(&projection, &source);

    let paragraphs: Vec<_> = candidates(&projection)
        .into_iter()
        .map(|index| projection.text(index).unwrap())
        .collect();
    assert_eq!(paragraphs, ["Before.", "After."]);
    let index = projection.regions().iter().position(|region| {
        source[region.range()].contains(heading)
    }).unwrap();
    assert!(projection.entity_reference(index).is_none());
}

#[test]
fn following_literal_label_and_heading_share_one_opaque_boundary() {
    let heading = "\\section[Methods]{Full methods}\r\n  \\label{sec:methods}";
    let source = document(&format!("Before.\r\n{heading}\r\nAfter."));
    let s = session(&source);
    let projection = s.source_projection("main.tex").unwrap();
    exact_partition(&projection, &source);
    let paragraphs: Vec<_> = candidates(&projection)
        .into_iter()
        .map(|index| projection.text(index).unwrap())
        .collect();
    assert_eq!(paragraphs, ["Before.", "After."]);
    let index = projection
        .regions()
        .iter()
        .position(|region| &source[region.range()] == heading)
        .unwrap();
    assert!(projection.entity_reference(index).is_none());
}

#[test]
fn standalone_page_breaks_preserve_neighboring_paragraphs() {
    for page_break in [r"\newpage", r"\clearpage"] {
        let source = document(&format!("Before.\r\n  {page_break}\t\r\nAfter."));
        let s = session(&source);
        let projection = s.source_projection("main.tex").unwrap();
        exact_partition(&projection, &source);
        let paragraphs: Vec<_> = candidates(&projection)
            .into_iter()
            .map(|index| projection.text(index).unwrap())
            .collect();
        assert_eq!(paragraphs, ["Before.", "After."]);
        let index = projection
            .regions()
            .iter()
            .position(|region| source[region.range()].contains(page_break))
            .unwrap();
        assert!(projection.entity_reference(index).is_none());
    }
}

#[test]
fn explicit_paragraph_break_is_preserved_without_becoming_editable_content() {
    let source = document("Before.\r\n  \\par\t\r\n\r\nAfter.");
    let s = session(&source);
    let projection = s.source_projection("main.tex").unwrap();
    exact_partition(&projection, &source);
    let breaks: Vec<_> = projection.regions().iter().enumerate()
        .filter(|(_, region)| region.kind() == RegionKind::ParagraphBreak)
        .collect();
    assert_eq!(breaks.len(), 1);
    let (index, region) = breaks[0];
    assert_eq!(projection.text(index), Some("\r\n  \\par\t\r\n\r\n"));
    assert!(projection.entity_reference(index).is_none());
    assert_eq!(region.readiness(OperationKind::ReorderContent), Readiness::Unavailable(UnavailableReason::NotContent));
}

#[test]
fn inline_and_nested_paragraph_breaks_stay_opaque() {
    for source in [
        "Before.\\par\nAfter.",
        "Before.\n\\par{}",
        "Before.\n\\par % trailing comment",
        "\\begin{quote}\nBefore.\n\\par\nAfter.\n\\end{quote}",
    ] {
        let source = document(source);
        let s = session(&source);
        let projection = s.source_projection("main.tex").unwrap();
        exact_partition(&projection, &source);
        assert!(candidates(&projection).is_empty(), "{source}");
    }
}

#[test]
fn complex_page_breaks_do_not_expose_unproven_paragraphs() {
    for page_break in [
        r"\newpage{}",
        r"\newpage trailing text",
        r"Inline \clearpage",
        r"\clearpage% comment",
        "\\begin{quote}\n\\newpage\n\\end{quote}",
    ] {
        let source = document(&format!("Before.\n{page_break}\nAfter."));
        let s = session(&source);
        let projection = s.source_projection("main.tex").unwrap();
        exact_partition(&projection, &source);
        assert!(candidates(&projection).is_empty(), "{page_break}");
    }
}

#[test]
fn complex_headings_do_not_expose_unproven_paragraphs() {
    for heading in [
        "\\section*[Short]{Long}",
        "\\section[Short {formatted}]{Long}",
        "\\section[Short[bracket]]{Long}",
        "\\section[Short\ncontinued]{Long}",
        "\\section[Short% comment]{Long}",
        "\\section[Short{Long}",
        "\\section[]{Long}",
        "\\section{\\textbf{Title}}",
        "\\section{^^5cfoo}",
        "\\section{Title} inline",
        "\\section{Title}% comment",
        "\\section{Title}\\label{}",
        "\\section{Title}\\label{sec:^^61}",
        "\\section{Title}\\label{\\key}",
        "\\section{Title}\\label{sec:x}\\label{sec:y}",
        "\\section{Title}\\label{sec:x}% comment",
        "\\section{Title}\\label{sec:x} trailing text",
        "\\section{Title}\n\\label{\\key}",
        "\\section{Title}\n\n\\label{sec:detached}",
        "\\section{Title}\\label{sec:a}\n\\label{sec:b}",
        "\\section{Title}\n\\label{sec:a} trailing text",
        "Inline \\section{Title}",
        "\\section{\nMultiline}",
        "\\begin{quote}\n\\section{Title}\n\\end{quote}",
    ] {
        let source = document(&format!("Before.\n\n{heading}\n\nAfter."));
        let s = session(&source);
        let projection = s.source_projection("main.tex").unwrap();
        exact_partition(&projection, &source);
        assert!(candidates(&projection).is_empty(), "{heading}");
    }
}

#[test]
fn environment_and_literal_contents_are_never_mistaken_for_top_level_prose() {
    let source=document("Before.\n\n\\begin{quote}\nInner.\n\nStill inner.\n\\end{quote}\n\n\\begin{verbatim}\n\\begin{document}\nFake body.\n\\end{document}\n\\end{verbatim}\n\nAfter.");
    let s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    exact_partition(&p, &source);
    assert_eq!(
        candidates(&p)
            .iter()
            .map(|&i| p.text(i).unwrap())
            .collect::<Vec<_>>(),
        vec!["Before.", "After."]
    );
}

#[test]
fn incomplete_and_mismatched_source_stays_available_as_opaque_bytes() {
    for source in [
        "",
        "Partial text",
        "\\begin{document}Partial",
        "\\begin{document}{Bad\\end{document}",
        "\\begin{document}\\begin{quote}Text\\end{center}\\end{document}",
        "\\verb|\\begin{document}",
    ] {
        let s = session(source);
        let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, source);
        assert!(candidates(&p).is_empty());
    }
}

#[test]
fn definitions_and_conditionals_decline_projection_instead_of_interpreting_tex() {
    for control in [
        "\\newcommand{\\Name}{Name}",
        "\\def\\Name{Name}",
        "\\catcode`x=0",
        "\\iftrue",
        "\\ExplSyntaxOn",
    ] {
        let source = document(&format!("{control}\n\nOrdinary looking text."));
        let s = session(&source);
        let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, &source);
        assert!(candidates(&p).is_empty());
        assert_eq!(
            p.regions()[0].kind(),
            RegionKind::Opaque(OpaqueReason::DynamicSyntax)
        );
    }
}

#[test]
fn duplicate_document_envelopes_do_not_choose_the_last_occurrence() {
    let source = document("First.") + &document("Second.");
    let s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    exact_partition(&p, &source);
    assert!(candidates(&p).is_empty());
}

#[test]
fn comments_cannot_create_an_envelope_and_escaped_symbols_stay_literal() {
    let source = "% \\begin{document}Fake\\end{document}\n".to_owned()
        + &document("A \\% \\{brace\\} \\& B.");
    let s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    exact_partition(&p, &source);
    let ids = candidates(&p);
    assert_eq!(ids.len(), 1);
    assert_eq!(p.text(ids[0]), Some("A \\% \\{brace\\} \\& B."));
}

#[test]
fn repeated_text_references_retain_the_exact_selected_source_range() {
    let source = document("Same.\n\nSame.");
    let s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    let ids = candidates(&p);
    assert_eq!(ids.len(), 2);
    let first = p.entity_reference(ids[0]).unwrap();
    let second = p.entity_reference(ids[1]).unwrap();
    let a = s.resolve_entity_reference(&first).unwrap();
    let b = s.resolve_entity_reference(&second).unwrap();
    assert_eq!(a.text(), b.text());
    assert!(a.range().end < b.range().start);
    assert_eq!(b.file(), "main.tex");
}

#[test]
fn changing_source_and_undoing_does_not_revive_an_old_reference() {
    let source = document("Target.");
    let mut s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    let reference = p.entity_reference(candidates(&p)[0]).unwrap();
    drop(p);
    let edit = s
        .prepare_source_edit(
            s.revision(),
            "main.tex",
            vec![Replacement {
                range: 0..0,
                expected: String::new(),
                text: "% new\n".into(),
            }],
        )
        .unwrap();
    s.commit_source_edit(edit, None).unwrap();
    assert!(matches!(
        s.resolve_entity_reference(&reference),
        Err(EditError::StaleRevision)
    ));
    s.undo().unwrap();
    assert_eq!(s.sources()["main.tex"], source);
    assert!(matches!(
        s.resolve_entity_reference(&reference),
        Err(EditError::StaleRevision)
    ));
}

#[test]
fn identical_other_session_cannot_use_the_reference() {
    let source = document("Target.");
    let a = session(&source);
    let b = session(&source);
    let p = a.source_projection("main.tex").unwrap();
    let reference = p.entity_reference(candidates(&p)[0]).unwrap();
    assert!(matches!(
        b.resolve_entity_reference(&reference),
        Err(EditError::ForeignSession)
    ));
}

#[test]
fn opaque_regions_and_invalid_indices_cannot_mint_entity_references() {
    let source = document("\\Unknown{target}");
    let s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    assert!(p.entity_reference(usize::MAX).is_none());
    assert!(p.text(usize::MAX).is_none());
    for i in 0..p.regions().len() {
        assert!(p.entity_reference(i).is_none());
    }
    assert!(matches!(
        s.source_projection("missing.tex"),
        Err(EditError::MissingFile(_))
    ));
}

#[test]
fn readiness_is_not_edit_permission_or_a_guessed_spacing_or_asset_operation() {
    let source = document("Plain.");
    let s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    let region = &p.regions()[candidates(&p)[0]];
    assert_eq!(
        region.readiness(OperationKind::DeleteContent),
        Readiness::CandidateRequiringPlanAndProof
    );
    assert_eq!(
        region.readiness(OperationKind::AdjustSpacing),
        Readiness::Unavailable(UnavailableReason::NoLocalParameter)
    );
    assert_eq!(
        region.readiness(OperationKind::RemovePositioning),
        Readiness::Unavailable(UnavailableReason::NotPositioned)
    );
    assert_eq!(
        region.readiness(OperationKind::DeleteAsset),
        Readiness::Unavailable(UnavailableReason::AssetLifecycleRequired)
    );
    assert_eq!(s.history_len(), 0);
}

#[test]
fn no_op_draft_edit_retains_a_current_reference() {
    let source = document("Target.");
    let mut s = session(&source);
    let p = s.source_projection("main.tex").unwrap();
    let reference = p.entity_reference(candidates(&p)[0]).unwrap();
    drop(p);
    let edit = s
        .prepare_source_edit(s.revision(), "main.tex", vec![])
        .unwrap();
    s.commit_source_edit(edit, None).unwrap();
    assert_eq!(
        s.resolve_entity_reference(&reference).unwrap().text(),
        "Target."
    );
    assert_eq!(s.revision(), Revision(0));
}

#[test]
fn work_and_region_limits_preserve_source_without_partial_candidates() {
    for body in [
        "x".repeat(200_001),
        "p\n\n".repeat(6_000),
        "p\n\n".repeat(4_999),
    ] {
        let source = document(&body);
        let s = session(&source);
        let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, &source);
        assert!(candidates(&p).is_empty());
        assert_eq!(
            p.regions()[0].kind(),
            RegionKind::Opaque(OpaqueReason::BudgetExceeded)
        );
    }
}

#[test]
fn source_fragments_wait_for_included_file_context() {
    let s = Session::new(
        BTreeMap::from([
            ("main.tex".into(), document("Main.")),
            ("part.tex".into(), "Included prose.".into()),
        ]),
        Profile {
            main: "main.tex".into(),
            engine: "auto".into(),
        },
    )
    .unwrap();
    let p = s.source_projection("part.tex").unwrap();
    exact_partition(&p, "Included prose.");
    assert!(candidates(&p).is_empty());
}

#[test]
fn a_blank_line_bounded_literal_input_preserves_main_paragraph_candidates() {
    let input = "\\input{chapters/notes.tex}";
    let source = document(&format!("Before.\n\n{input}\n\nAfter.\n\nNext."));
    let part = "First note.\r\n\\par\r\nSecond note.\r\n";
    let s = Session::new(
        BTreeMap::from([("main.tex".into(), source.clone()), ("chapters/notes.tex".into(), part.into())]),
        Profile { main: "main.tex".into(), engine: "auto".into() },
    ).unwrap();
    let main = s.source_projection("main.tex").unwrap();
    exact_partition(&main, &source);
    assert_eq!(candidates(&main).into_iter().filter_map(|index| main.text(index)).collect::<Vec<_>>(),
        ["Before.", "After.", "Next."]);
    let (index, _) = main.regions().iter().enumerate().find(|(index, _)| main.text(*index) == Some(input)).unwrap();
    assert!(main.entity_reference(index).is_none());
    let included = s.source_projection("chapters/notes.tex").unwrap();
    exact_partition(&included, part);
    let directive = source.find(input).unwrap();
    let expected_scope = SourceScope::Included {
        parent: "main.tex".into(),
        directive: directive..directive + input.len(),
    };
    assert_eq!(included.scope(), &expected_scope);
    let positions = candidates(&included);
    assert_eq!(positions.iter().filter_map(|&index| included.text(index)).collect::<Vec<_>>(),
        ["First note.", "Second note."]);
    let target = included.entity_reference(positions[1]).unwrap();
    assert_eq!(s.resolve_entity_reference(&target).unwrap().scope(), &expected_scope);
    let paragraph = &included.regions()[positions[1]];
    assert_eq!(paragraph.readiness(OperationKind::ReplaceText), Readiness::CandidateRequiringPlanAndProof);
    assert_eq!(paragraph.readiness(OperationKind::ReorderContent),
        Readiness::Unavailable(UnavailableReason::IncludedOrderRequiresContext));
}

#[test]
fn input_with_unknown_content_or_context_keeps_the_main_projection_opaque() {
    for (include_line, fragment) in [
        ("\\input{part.tex}", None),
        ("\\input{part.tex}", Some("\\input{nested.tex}")),
        ("\\input{part.tex}", Some("\\newpage\nA paragraph.")),
        ("\\input{part.tex}", Some("\\global\\let\\par\\relax")),
        ("\\input{part.tex}", Some("A paragraph. % comment")),
        ("\\input{../part.tex}", Some("A paragraph.")),
        ("\\input{part}", Some("A paragraph.")),
        ("More text \\input{part.tex}", Some("A paragraph.")),
        ("\\input{part.tex}\nContinued on the next source line.", Some("A paragraph.")),
    ] {
        let source = document(&format!("Before.\n\n{include_line}\n\nAfter."));
        let mut sources = BTreeMap::from([("main.tex".into(), source.clone())]);
        if let Some(fragment) = fragment {
            sources.insert("part.tex".into(), fragment.into());
        }
        let s = Session::new(sources, Profile { main: "main.tex".into(), engine: "auto".into() }).unwrap();
        let main = s.source_projection("main.tex").unwrap();
        exact_partition(&main, &source);
        assert!(candidates(&main).is_empty(), "{include_line} {fragment:?}");
    }
}

#[test]
fn multiline_math_cannot_expose_prose_candidates_between_delimiters() {
    for body in [
        "$\n\nlooks like prose\n\n$",
        "\\[\n\nlooks like prose\n\n\\]",
    ] {
        let source = document(body);
        let s = session(&source);
        let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, &source);
        assert!(candidates(&p).is_empty());
    }
}

#[test]
fn unknown_control_flow_cannot_expose_apparently_plain_following_text() {
    for control in [
        "\\begingroup",
        "\\input{unknown}",
        "\\unless\\iftrue",
        "\\Unknown",
        "^^5cdef^^5cName{Name}",
        "\\begin{\\Choose}Unknown context\\end{\\Choose}",
    ] {
        let source = document(&format!("{control}\n\nLooks plain."));
        let s = session(&source);
        let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, &source);
        assert!(candidates(&p).is_empty());
    }
}

#[test]
fn mixed_unicode_and_structural_fragments_preserve_every_source_boundary() {
    // Deterministic development corpus, not a held-out accuracy sample or a
    // rendering oracle. Exercise interactions beyond the named syntax cases.
    let fragments = [
        "Plain",
        "مَرْحَبًا",
        "שָׁלוֹם",
        "😀",
        "\u{200d}",
        "\u{feff}",
        " ",
        "\t",
        "\r\n",
        "\n\n",
        "{",
        "}",
        "% comment\r\n",
        "\\%",
        "\\{",
        "\\}",
        "\\textbf{",
        "\\Unknown",
        "\\",
        "\\begin{quote}",
        "\\end{quote}",
        "\\begin{document}",
        "\\end{document}",
        "\\verb|",
        "|",
        "\\verb*😀",
        "$",
        "^^5c",
    ];
    let mut state = 0x7465786c6f6f6d_u64;
    for case in 0..512 {
        let mut body = String::new();
        for _ in 0..1 + case % 97 {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            body.push_str(fragments[(state >> 32) as usize % fragments.len()]);
        }
        let source = if case % 2 == 0 { document(&body) } else { body };
        let s = session(&source);
        let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, &source);
        for index in candidates(&p) {
            let reference = p.entity_reference(index).unwrap();
            let resolved = s.resolve_entity_reference(&reference).unwrap();
            assert_eq!(resolved.range(), p.regions()[index].range());
            assert_eq!(resolved.text(), p.text(index).unwrap());
        }
        assert_eq!(s.sources()["main.tex"], source);
        assert_eq!(s.history_len(), 0);
        assert_eq!(s.revision(), Revision(0));
    }
}

#[test]
fn known_literal_command_spellings_require_exact_empty_terminators() {
    for name in ["\\textbackslash", "\\textasciitilde", "\\textasciicircum"] {
        let source = document(&format!("Before.\n\n{name}{{}} literal.\n\nAfter."));
        let s = session(&source);
        let p = s.source_projection("main.tex").unwrap();
        exact_partition(&p, &source);
        assert_eq!(candidates(&p).len(), 3);
        for suffix in ["{not empty}", "{", "", " {}"] {
            let source = document(&format!("{name}{suffix}\n\nLooks plain."));
            let s = session(&source);
            let p = s.source_projection("main.tex").unwrap();
            exact_partition(&p, &source);
            assert!(candidates(&p).is_empty());
        }
    }
}

#[test]
fn an_included_file_roundtrips_bom_crlf_and_stays_opaque_when_the_input_is_repeated() {
    let directive = "\\input{sections/part.tex}";
    let fragment = "\u{feff}  A unique item.\r\n\r\nSecond é.";
    let once = document(&format!("First.\r\n\r\n{directive}\r\n\r\nLast."));
    let twice = document(&format!("First.\r\n\r\n{directive}\r\n\r\n{directive}\r\n\r\nLast."));
    for (main, repeated) in [(once,false),(twice,true)] {
        let s = Session::new(
            BTreeMap::from([("main.tex".into(), main), ("sections/part.tex".into(), fragment.into())]),
            Profile { main: "main.tex".into(), engine: "auto".into() },
        ).unwrap();
        let part = s.source_projection("sections/part.tex").unwrap();
        exact_partition(&part, fragment);
        if repeated {
            assert_eq!(part.scope(), &SourceScope::Unresolved);
            assert!(candidates(&part).is_empty());
        } else {
            assert_eq!(candidates(&part).iter().filter_map(|&index| part.text(index)).collect::<Vec<_>>(),
                ["A unique item.", "Second é."]);
        }
    }
}

#[test]
fn a_comment_header_keeps_exact_included_offsets_and_main_reorder_authority() {
    use intent::{ParagraphPosition, SourceIntent};

    let directive = "\\input{sections/part.tex}";
    let main = document(&format!("Before.\r\n\r\n{directive}\r\n\r\n\\clearpage\r\nAlpha.\r\n\r\nBravo."));
    let header = "\u{feff} \t% Preserve α.\r\n\r\n% Preserve the second line.\r\n";
    let paragraph = "A unique café.";
    let fragment = format!("{header}  {paragraph}\r\n\r\nSibling.\r\n");
    let s = Session::new(
        BTreeMap::from([("main.tex".into(), main.clone()), ("sections/part.tex".into(), fragment.clone())]),
        Profile { main: "main.tex".into(), engine: "auto".into() },
    ).unwrap();
    let included = s.source_projection("sections/part.tex").unwrap();
    exact_partition(&included, &fragment);
    assert!(matches!(included.scope(), SourceScope::Included { .. }));
    assert_eq!(included.regions()[0].range(), 0.."\u{feff}".len());
    assert_eq!(included.regions()[1].range(), "\u{feff}".len()..header.len());
    assert_eq!(included.regions()[1].kind(), RegionKind::Opaque(OpaqueReason::UnsupportedSyntax));
    assert!(included.entity_reference(1).is_none());
    let target = included.entity_reference(candidates(&included)[0]).unwrap();
    let resolved = s.resolve_entity_reference(&target).unwrap();
    let start = header.len() + 2;
    assert_eq!(resolved.range(), start..start+paragraph.len());
    assert_eq!(resolved.text(), paragraph);
    let replacement = s.plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
        target, text: "Replacement & café.".into(),
    }).unwrap().candidate_sources(&s).unwrap();
    assert_eq!(replacement["main.tex"], main);
    assert_eq!(replacement["sections/part.tex"], fragment.replace(paragraph, "Replacement \\& café."));

    let projection = s.source_projection("main.tex").unwrap();
    exact_partition(&projection, &main);
    let targets = candidates(&projection);
    assert_eq!(targets.iter().filter_map(|&index| projection.text(index)).collect::<Vec<_>>(),
        ["Before.", "Alpha.", "Bravo."]);
    let reorder = s.plan_visual_paragraph_order(
        &projection.entity_reference(targets[1]).unwrap(),
        &projection.entity_reference(targets[2]).unwrap(),
        ParagraphPosition::After,
    ).unwrap().intent.candidate_sources(&s).unwrap();
    assert_eq!(reorder["main.tex"], main.replace("Alpha.\r\n\r\nBravo.", "Bravo.\r\n\r\nAlpha."));
    assert_eq!(reorder["sections/part.tex"], fragment);
}

#[test]
fn an_include_header_does_not_admit_comment_ambiguity_or_repeated_occurrences() {
    let directive = "\\input{sections/part.tex}";
    let once = document(&format!("Before.\n\n{directive}\n\nAfter."));
    let twice = document(&format!("Before.\n\n{directive}\n\n{directive}\n\nAfter."));
    for (root, fragment) in [
        (&once, "% Header\n"),
        (&once, "% Header\rNext.\n"),
        (&once, "% Header\nText. % inline comment\n"),
        (&once, "% Header\nOne.\n\n% Interior comment\nTwo.\n"),
        (&once, "% Header\n\\input{nested.tex}\n"),
        (&twice, "% Header\nA unique paragraph.\n"),
    ] {
        let s = Session::new(
            BTreeMap::from([("main.tex".into(), root.clone()), ("sections/part.tex".into(), fragment.into())]),
            Profile { main: "main.tex".into(), engine: "auto".into() },
        ).unwrap();
        let projection = s.source_projection("sections/part.tex").unwrap();
        exact_partition(&projection, fragment);
        assert_eq!(projection.scope(), &SourceScope::Unresolved, "{fragment:?}");
        assert!(candidates(&projection).is_empty(), "{fragment:?}");
    }
}

#[test]
fn file_generation_cannot_grant_included_source_authority() {
    let part = "Authored part.\r\n\r\nStill authored.";
    let input = "\\input{sections/part.tex}";
    let document = document(&format!("Before.\n\n{input}\n\nAfter."));
    let start = document.find(input).unwrap();
    let included = SourceScope::Included {
        parent: "main.tex".into(),
        directive: start..start + input.len(),
    };
    let cases = [
        ("", included),
        ("\\begin{filecontents}{sections/part.tex}\nGenerated copy.\n\\end{filecontents}\n", SourceScope::Unresolved),
        ("\\begin{filecontents*}[overwrite]{sections/part.tex}\nGenerated copy.\n\\end{filecontents*}\n", SourceScope::Unresolved),
    ];
    for (preamble, scope) in cases {
        let source = format!("{preamble}{document}");
        let session = Session::new(
            BTreeMap::from([("main.tex".into(), source.clone()), ("sections/part.tex".into(), part.into())]),
            Profile { main: "main.tex".into(), engine: "auto".into() },
        ).unwrap();
        let main = session.source_projection("main.tex").unwrap();
        let included = session.source_projection("sections/part.tex").unwrap();
        exact_partition(&main, &source);
        exact_partition(&included, part);
        assert_eq!(included.scope(), &scope);
        if scope == SourceScope::Unresolved {
            assert!(candidates(&main).is_empty());
            assert!((0..included.regions().len()).all(|index| included.entity_reference(index).is_none()));
        } else {
            assert_eq!(candidates(&included).len(), 2);
        }
    }
}

#[test]
fn nested_formatting_groups_expose_literal_ranges_without_whole_paragraph_authority() {
    let source = document("A \\textbf{bold \\emph{é}} and \\texttt{code}.\r\n\r\n\\begin{quote}\r\n\r\nHidden \\textbf{text}.\r\n\r\n\\end{quote}\r\n\r\nPlain.");
    let s = session(&source);
    let projection = s.source_projection("main.tex").unwrap();
    exact_partition(&projection, &source);
    let formatted: Vec<_> = projection.regions().iter().enumerate()
        .filter(|(_, region)| region.kind() == RegionKind::FormattedParagraph).collect();
    let [(index, region)] = formatted.as_slice() else { panic!("{formatted:?}") };
    let runs = projection.literal_runs(*index).unwrap();
    let raw: Vec<_> = runs.iter().map(|run| &source[run.range.clone()]).collect();
    assert_eq!(raw, ["A", "bold", "é", "and", "code", "."]);
    assert_eq!(runs[2].styles, ["Bold", "Italic"]);
    assert!(projection.entity_reference(*index).is_none());
    for operation in [OperationKind::ReplaceText, OperationKind::DeleteContent, OperationKind::ReorderContent] {
        assert_eq!(region.readiness(operation), Readiness::Unavailable(UnavailableReason::FormattedSpanRequired));
    }
    assert_eq!(candidates(&projection).into_iter().filter_map(|index| projection.text(index)).collect::<Vec<_>>(), ["Plain."]);
}
