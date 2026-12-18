use texloom_core::adapters::pictures::{apply, describe, natural_size, Edit};

fn main_doc(body: &str) -> String {
    format!("\\documentclass{{article}}\n\\usepackage{{graphicx}}\n\\begin{{document}}\n{body}\n\\end{{document}}\n")
}

#[test]
fn precise_size_edits_only_the_second_use_including_crlf_caption_and_label() {
    let image = r"\includegraphics[width=2cm, draft=false]{images/same.png}";
    let doc=main_doc(&format!("Text before.\n\n{image}\n\n\\begin{{figure}}[htbp]\n\\centering\n  {image} % keep\n\\caption{{Café \\& tea}}\\label{{fig:two}}\n\\end{{figure}}\nAfter.")).replace('\n',"\r\n");
    let list = describe(&doc).unwrap();
    assert_eq!(list.len(), 2);
    assert!(!list[0].figure && list[1].figure);
    let cmd = Edit {
        width: Some(72345),
        height: Some(45000),
        ..Edit::default()
    };
    let change = apply(&doc, &doc, list[1].control, &cmd).unwrap();
    let start = doc.rfind(image).unwrap();
    let mut expected = doc.clone();
    expected.replace_range(
        start..start + image.len(),
        r"\includegraphics[ draft=false,width=72.345bp,height=45bp]{images/same.png}",
    );
    assert_eq!(change.source, expected);
    assert_eq!(change.ordinal, 1);
    assert_eq!(change.original_probe.matches(r"\phantom{").count(), 1);
    assert_eq!(&change.original_probe[..start], &doc[..start]);
    assert_eq!(change.original_asset, change.edited_asset);
    assert_eq!(describe(&expected).unwrap()[1].line, list[1].line);
}

#[test]
fn standalone_width_only_restores_natural_proportions_and_keeps_surrounding_bytes() {
    let doc = main_doc(
        "Before.\n\n\\includegraphics[width=3in,height=1in,keepaspectratio]{a.jpg}\n\nAfter.",
    );
    let image = &describe(&doc).unwrap()[0];
    let change = apply(
        &doc,
        &doc,
        image.control,
        &Edit {
            width: Some(122000),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        change.source,
        doc.replace("width=3in,height=1in,keepaspectratio", "width=122bp")
    );
    assert!(apply(&change.source, &doc, image.control, &Edit::default()).is_err());
}

#[test]
fn crop_rotate_align_and_replace_survive_one_source_round_trip() {
    let before = main_doc(
        "Before.\n\n\\includegraphics[width=0.5\\linewidth]{x.png} % caption stays\n\nAfter.",
    );
    let first = &describe(&before).unwrap()[0];
    let replacement = format!("images/texloom-{}.jpeg", "f".repeat(64));
    let cmd = Edit {
        trim: Some([1250, 2000, 3000, 0]),
        rotation: Some(90),
        alignment: Some("r".into()),
        replacement: Some(replacement.clone()),
        ..Default::default()
    };
    let change = apply(&before, &before, first.control, &cmd).unwrap();
    assert!(change.source.contains(r"\noindent\makebox[\linewidth][r]{\includegraphics[width=0.5\linewidth,trim={1.25bp 2bp 3bp 0bp},clip,angle=90]"));
    assert!(change.source.contains(&replacement));
    let updated = &describe(&change.source).unwrap()[0];
    assert_eq!(updated.control, first.control);
    assert_eq!(updated.alignment, "r");
    assert_eq!(updated.rotation, 90);
    assert_eq!(updated.trim, [1250, 2000, 3000, 0]);
    let reset = apply(
        &change.source,
        &change.source,
        first.control,
        &Edit {
            trim: Some([0; 4]),
            rotation: Some(0),
            alignment: Some(String::new()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(reset.source, before.replace("x.png", &replacement));
}

#[test]
fn captioned_alignment_and_width_survive_repeated_edits() {
    let doc=main_doc("\\begin{figure}[htbp]\n\\centering\n\\includegraphics{same.png}\n\\caption{Leave me}\\label{fig:abc}\n\\end{figure}");
    let id = describe(&doc).unwrap()[0].control;
    let left = apply(
        &doc,
        &doc,
        id,
        &Edit {
            alignment: Some("l".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let width = apply(
        &left.source,
        &left.source,
        id,
        &Edit {
            width: Some(72000),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        width.source,
        left.source
            .replace(r"\includegraphics", r"\includegraphics[width=72bp]")
    );
    assert!(width.source.contains("\\caption{Leave me}\\label{fig:abc}"));
    assert_eq!(width.source.matches(r"\makebox").count(), 1);
}

#[test]
fn refuse_dynamic_targets_nested_content_and_untrusted_options() {
    for body in [
        r"\includegraphics[width=\custom]{a.png}",
        r"\includegraphics[width=\dimexpr2cm\relax]{a.png}",
        r"\includegraphics[width=1cm,width=2cm]{a.png}",
        r"\includegraphics[angle=15]{a.png}",
        r"\includegraphics[viewport=1 2 3 4]{a.png}",
        r"\includegraphics[width=4cm]{../a.png}",
        r"\includegraphics{logo.pdf}",
        r"Inline \includegraphics{a.png} text",
        r"\includegraphics*{a.png}",
        "\\begin{figure}\n\\includegraphics{a.png}\n\\includegraphics{a.png}\n\\end{figure}",
        "\\begin{table}\n\\includegraphics{a.png}\n\\end{table}",
        "\\newcommand{\\stamp}{\n\\includegraphics{a.png}\n}\n\\stamp",
    ] {
        let doc = main_doc(body);
        assert!(
            describe(&doc).is_err() || describe(&doc).unwrap().is_empty(),
            "{body}"
        );
        assert!(
            apply(
                &doc,
                &doc,
                0,
                &Edit {
                    width: Some(75000),
                    ..Default::default()
                }
            )
            .is_err(),
            "{body}"
        );
    }
}

#[test]
fn validate_native_inputs_and_never_accept_raw_tex_in_a_picture_action() {
    let doc = main_doc("\\includegraphics{a.png}");
    for cmd in [
        Edit::default(),
        Edit {
            width: Some(0),
            ..Default::default()
        },
        Edit {
            height: Some(41000),
            ..Default::default()
        },
        Edit {
            rotation: Some(91),
            ..Default::default()
        },
        Edit {
            trim: Some([u32::MAX; 4]),
            ..Default::default()
        },
        Edit {
            replacement: Some("images/texloom-abc.png".into()),
            ..Default::default()
        },
        Edit {
            replacement: Some(r"x.png}\input{bad".into()),
            ..Default::default()
        },
        Edit {
            alignment: Some("}\\input{bad}".into()),
            ..Default::default()
        },
    ] {
        assert!(apply(&doc, &doc, 0, &cmd).is_err());
    }
}

#[test]
fn preview_dimensions_use_raster_headers_and_reject_short_data() {
    let png = include_bytes!("../../../tests/fixtures/adapters/image.png");
    let [w, h] = natural_size(png).unwrap();
    assert!((w / h - 4. / 3.).abs() < 0.001);
    for n in 0..24 {
        assert!(natural_size(&png[..n]).is_none());
    }
    let jpg = [0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 60, 0, 80, 1, 0xff, 0xd9];
    assert_eq!(natural_size(&jpg), Some([80., 60.]));
    assert_eq!(natural_size(&jpg[..7]), None);
    assert_eq!(natural_size(&[0, 1, 2, 3]), None);
}

#[test]
fn aligned_images_still_participate_in_caption_order_and_reference_editing() {
    use texloom_core::adapters;
    let aligned = r"\noindent\makebox[\linewidth][r]{\includegraphics[width=2cm]{same.png}}";
    let second = r"\includegraphics[width=1cm]{same.png}";
    let src = main_doc(&format!("  {aligned} % keep\n\n{second}")).replace('\n', "\r\n");
    let id = describe(&src).unwrap()[0].control;
    let edit = |key: &str, value: &str| adapters::apply(&src, &src, id, key, value).unwrap();
    assert_eq!(edit("width", "3cm"), src.replace("2cm", "3cm"));
    assert_eq!(edit("remove_image_reference", ""), src.replace(aligned, ""));
    assert_eq!(
        edit("figure_later", ""),
        src.replace(
            &format!("  {aligned} % keep\r\n\r\n{second}"),
            &format!("{second}\r\n\r\n  {aligned} % keep")
        )
    );
    let captioned = edit("figure_caption", "First & only");
    assert!(captioned.contains(&format!("{aligned} % keep\r\n\\caption{{First \\& only}}")));
    let figure = &describe(&captioned).unwrap()[0];
    assert!(figure.figure);
    assert_eq!(figure.alignment, "r");
    let edited = adapters::apply(
        &captioned,
        &captioned,
        figure.control,
        "figure_caption",
        "New",
    )
    .unwrap();
    assert_eq!(edited, captioned.replace("First \\& only", "New"));
    assert_eq!(describe(&edited).unwrap()[1].asset, "same.png");
}

#[test]
fn only_the_exact_alignment_box_can_be_removed_with_its_image() {
    use texloom_core::adapters;
    for line in [
        r"Before \noindent\makebox[\linewidth][l]{\includegraphics{a.png}}",
        r"\noindent\makebox[\linewidth][r]{\includegraphics{a.png} next}",
        r"\noindent\makebox[2cm][l]{\includegraphics{a.png}}",
        r"\noindent\makebox[\linewidth][c]{\includegraphics{a.png}} after",
        r"\noindent\makebox[\linewidth][c]{\includegraphics{a.png}}}",
        r"\other{\noindent\makebox[\linewidth][r]{\includegraphics{a.png}}}",
    ] {
        let src = main_doc(line);
        assert!(describe(&src).is_err(), "{line}");
        let image = adapters::describe(&src)
            .into_iter()
            .find(|c| c.kind == "image")
            .unwrap();
        assert!(!image.removable_image, "{line}");
        assert!(adapters::apply(&src, &src, image.id, "remove_image_reference", "").is_err());
    }
}
