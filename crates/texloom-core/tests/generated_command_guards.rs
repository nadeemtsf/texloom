use texloom_core::{
    inline_flow::{
        edit_inline_flow_in_document, inline_flows, insert_inline_continuation_in_document,
    },
    replace_plain_text_in_source,
};

#[test]
fn dialog_replacement_checks_definitions_in_the_owning_include() {
    let document = "\\documentclass{article}\n\\input{chapter.tex}\n";
    let fragment = "This stays plain.";
    let plain = replace_plain_text_in_source(fragment, "C:\\work", document, fragment, 0).unwrap();
    assert!(plain.contains(r"\textbackslash{}"));

    let local = format!("\\NewCommandCopy{{\\textbackslash}}{{\\Other}}\r\n{fragment}\r\n");
    let start = local.find(fragment).unwrap();
    let error =
        replace_plain_text_in_source(fragment, "C:\\work", document, &local, start).unwrap_err();
    assert!(error.to_string().contains("textbackslash"));
    assert_eq!(
        replace_plain_text_in_source(fragment, "Plain words.", document, &local, start).unwrap(),
        "Plain words."
    );
}

#[test]
fn inline_generated_literals_and_continuations_check_the_main_document() {
    let source = "\\begin{document}\r\nThis stays plain.\r\n\\end{document}\r\n";
    let flow = inline_flows(source)
        .into_iter()
        .find(|flow| flow.text == "This stays plain.")
        .unwrap();
    let normal = "\\documentclass{article}\n";
    let blocked = "\\renewcommand{\\textbackslash}{Replacement}\n";
    for error in [
        edit_inline_flow_in_document(source, blocked, &flow, "A\\B").unwrap_err(),
        insert_inline_continuation_in_document(source, blocked, &flow, "A\\B").unwrap_err(),
    ] {
        assert!(error.to_string().contains("textbackslash"));
    }
    let (changed, _) = edit_inline_flow_in_document(source, normal, &flow, "A\\B").unwrap();
    assert!(changed.contains(r"A\textbackslash{}B"));
    assert!(changed.contains("\r\n\\end{document}\r\n"));
}

#[test]
fn inline_format_refuses_redefined_styles_in_the_main_file_or_owning_include() {
    use texloom_core::document::Sources;
    use texloom_core::inline_flow::{plan_inline_format_in_document, project_inline_flows};

    let paragraph = "Format these words.";
    let plain_main =
        "\\documentclass{article}\n\\begin{document}\n\\input{chapter}\n\\end{document}\n";
    for (style, command) in [
        ("bold", r"\textbf"),
        ("italic", r"\textit"),
        ("underline", r"\underline"),
    ] {
        let definition = format!("\\renewcommand{{{command}}}[1]{{#1}}\n");
        let main = plain_main.replace(
            "\\begin{document}",
            &format!("{definition}\\begin{{document}}"),
        );
        let include = format!("{definition}{paragraph}");
        for (source, document, should_refuse) in [
            (paragraph, main.as_str(), true),
            (include.as_str(), plain_main, true),
            (paragraph, plain_main, false),
        ] {
            let sources = Sources::from([
                ("main.tex".into(), document.into()),
                ("chapter.tex".into(), source.into()),
            ]);
            let (_, flow) = project_inline_flows(&sources, "main.tex")
                .into_iter()
                .find(|(file, flow)| *file == "chapter.tex" && flow.text == paragraph)
                .unwrap();
            let result = plan_inline_format_in_document(source, document, &flow, 7..12, style);
            if should_refuse {
                let error = result.err().expect("The redefined style must be refused");
                assert!(
                    error.contains(&format!("locally redefined command {command}")),
                    "{error}"
                );
            } else {
                assert_eq!(
                    result.unwrap().0,
                    format!("Format {command}{{these}} words.")
                );
            }
        }
    }
}
