use super::*;
use crate::service::{AdapterRequest, InlineProjectRequest};

#[test]
#[ignore = "requires pdfLaTeX and the pinned Windows verifier"]
fn picture_edit_real_engine_workflow_preserves_the_other_use_through_save_and_export() {
    let original = concat!(
        "\\documentclass{article}\n\\usepackage{graphicx}\n\\pagestyle{empty}\n",
        "\\begin{document}\n\\begin{figure}[htbp]\n\\centering\n",
        "\\includegraphics[width=2cm,draft=false]{image.png}\n",
        "\\caption{Keep this caption.}\\label{fig:sample}\n\\end{figure}\n",
        "Between the images.\n\n\\includegraphics[width=1cm]{image.png}\n\n",
        "Following paragraph.\n\\end{document}\n"
    );
    let mut fixture = Fixture::new(original);
    prepare_test_verifier(&mut fixture);
    let root = fixture.root.join("project");
    let file = root.join("main.tex");
    let original_png = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/fixtures/adapters/image.png"
    ));
    let replacement_png = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/fixtures/adapters/picture-replacement.png"
    ));
    let outside = fixture.root.join("outside.png");
    fs::write(&outside, replacement_png).unwrap();
    fs::write(root.join("image.png"), original_png).unwrap();
    let backend = &fixture.backend;
    let project = backend
        .open_project_with_profile(
            Some(file.to_string_lossy().into_owned()),
            Some(ProjectProfile {
                schema: 1,
                main: "main.tex".into(),
                engine: "pdflatex".into(),
            }),
        )
        .unwrap();
    let id = &project.id;
    let imported = backend
        .import_image(id, 0, &outside.to_string_lossy())
        .unwrap();
    let resized = original.replace("width=2cm,draft=false", "draft=false,width=72bp");
    let final_source = resized.replace(
        r"\includegraphics[width=1cm]{image.png}",
        &format!(r"\noindent\makebox[\linewidth][r]{{\includegraphics[trim={{2bp 1bp 3bp 2bp}},clip,width=84bp,height=50bp,angle=90]{{{}}}}}",imported.asset),
    );
    for (base, input, expected, mut edit) in [
        (0, original, resized.as_str(), json!({"width":72000})),
        (
            1,
            resized.as_str(),
            final_source.as_str(),
            json!({"width":84000,"height":50000,
            "rotation":90,"alignment":"r","trim":[2000,1000,3000,2000],"replacement":imported.asset}),
        ),
    ] {
        let baseline = backend
            .compile_document(id, base, None, None, 3 * base + 1)
            .unwrap();
        assert!(
            baseline.ok && baseline.verification_eligible,
            "{}",
            baseline.log
        );
        let targets = backend
            .picture_targets(PictureRequest {
                build_id: baseline.build_id.clone(),
                project: InlineProjectRequest {
                    main: "main.tex".into(),
                    sources: sources(input),
                },
            })
            .unwrap();
        let reply = serde_json::to_value(targets).unwrap();
        let items = reply["pictures"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        let hit = &items[base as usize];
        assert_eq!(hit["asset"], "image.png");
        assert_eq!(hit["figure"], base == 0);
        let raster = |asset: &str| {
            backend.picture_raster(PictureRasterRequest {
                build_id: baseline.build_id.clone(),
                asset: asset.to_owned(),
            })
        };
        assert!(raster("../outside.png").is_err());
        assert!(raster("outside.png").is_err());
        assert!(raster("main.tex").is_err());
        assert_eq!(raster("image.png").unwrap().width, 8.);
        assert_eq!(raster(&imported.asset).unwrap().width, 160.);
        let control = hit["control"].as_u64().unwrap() as usize;
        edit["target"] = json!({"page":hit["page"],"x":hit["x"],"y":hit["y"],
            "width":hit["width"],"height":hit["height"]});
        let value = edit.to_string();
        let plan = crate::service::plan_adapter(AdapterRequest {
            sources: sources(input),
            main: "main.tex".into(),
            file: "main.tex".into(),
            expected_source: input.into(),
            control: Some(control),
            selection: None,
            key: "picture".into(),
            value: value.clone(),
        })
        .unwrap();
        assert_eq!(plan.sources, sources(expected));
        if base == 0 {
            // The same asset paints twice. Supplying the second rectangle
            // with the first control must never authorize a source change.
            let other = &items[1];
            let mut forged = edit.clone();
            forged["target"] = json!({"page":other["page"],"x":other["x"],"y":other["y"],
                "width":other["width"],"height":other["height"]});
            let token = backend
                .document_prepare_visual(
                    id,
                    base,
                    plan.sources.clone(),
                    &baseline.build_id,
                    Some(VisualOperation::EditAdapter {
                        file: "main.tex".into(),
                        expected_source: input.into(),
                        intent: AdapterIntent::Parameter {
                            control,
                            key: "picture".into(),
                            value: forged.to_string(),
                        },
                    }),
                )
                .unwrap()
                .token;
            let refused = backend.compile_document(id, base, Some(&token), None, 2);
            assert!(
                matches!(refused, Err(ref error) if error.contains("picture or its source changed"))
            );
            assert!(backend
                .document_commit(id, &token, &baseline.build_id)
                .is_err());
            backend.document_discard(id, &token).unwrap();
            let intact = backend.document_snapshot(id).unwrap();
            assert_eq!(intact.revision, 0);
            assert_eq!(intact.sources, sources(original));
            assert_eq!(fs::read_to_string(&file).unwrap(), original);
        }
        let prepared = backend
            .document_prepare_visual(
                id,
                base,
                plan.sources,
                &baseline.build_id,
                Some(VisualOperation::EditAdapter {
                    file: "main.tex".into(),
                    expected_source: input.into(),
                    intent: AdapterIntent::Parameter {
                        control,
                        key: "picture".into(),
                        value,
                    },
                }),
            )
            .unwrap();
        let result = backend
            .compile_document(id, base, Some(&prepared.token), None, 3 * base + 3)
            .unwrap_or_else(|error| panic!("picture operation {base}: {error}"));
        assert!(result.ok && result.verification_eligible, "{}", result.log);
        let committed = backend
            .document_commit(id, &prepared.token, &result.build_id)
            .unwrap();
        assert_eq!(committed.sources, sources(expected));
        if base == 1 {
            let targets = backend
                .picture_targets(PictureRequest {
                    build_id: result.build_id.clone(),
                    project: InlineProjectRequest {
                        main: "main.tex".into(),
                        sources: committed.sources.clone(),
                    },
                })
                .unwrap();
            let reply = serde_json::to_value(targets).unwrap();
            let hits = reply["pictures"].as_array().unwrap();
            assert_eq!(hits.len(), 2);
            assert_eq!(hits[0]["asset"], "image.png");
            assert_eq!(hits[1]["asset"], imported.asset);
            assert_eq!(hits[1]["rotation"], 90);
            assert_eq!(hits[1]["trim"], json!([2000, 1000, 3000, 2000]));
            // The selected rectangle follows the visible crop after reflow.
            assert!((hits[1]["width"].as_f64().unwrap() - 50.).abs() < 0.25);
            assert!((hits[1]["height"].as_f64().unwrap() - 84.).abs() < 0.25);
        }
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        assert!(!root.join(&imported.asset).exists());
        assert_eq!(
            fs::read(root.join("image.png")).unwrap(),
            original_png.as_slice()
        );
    }
    let undo = backend.document_history(id, 2, false).unwrap();
    assert_eq!(undo.sources, sources(&resized));
    let redo = backend.document_history(id, undo.revision, true).unwrap();
    assert_eq!(redo.sources, sources(&final_source));
    let export = backend
        .compile_document(id, redo.revision, None, Some("export"), 7)
        .unwrap();
    assert!(export.ok && export.verification_eligible, "{}", export.log);
    let pdf = fixture.root.join("edited.pdf");
    backend
        .export_document_build(id, redo.revision, &export.build_id, &pdf.to_string_lossy())
        .unwrap();
    let bytes = fs::read(&pdf).unwrap();
    assert!(bytes.starts_with(b"%PDF-"));
    assert_eq!(bytes, export.pdf);
    let archive = fixture.root.join("edited.zip");
    backend
        .export_project_archive(id, redo.revision, &archive.to_string_lossy())
        .unwrap();
    let members =
        texloom_build::project_io::read_archive_bytes(&fs::read(&archive).unwrap()).unwrap();
    assert_eq!(members[&imported.asset].as_slice(), replacement_png);
    assert_eq!(members["image.png"].as_slice(), original_png);
    assert_eq!(members["main.tex"], final_source.as_bytes());
    assert!(!root.join(&imported.asset).exists());
    backend.save_document(id, redo.revision).unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), final_source);
    assert_eq!(
        fs::read(root.join(&imported.asset)).unwrap(),
        replacement_png.as_slice()
    );
    assert_eq!(fs::read(&outside).unwrap(), replacement_png.as_slice());
    assert_eq!(
        fs::read(root.join("image.png")).unwrap(),
        original_png.as_slice()
    );
    let reopened = backend
        .open_project(Some(file.to_string_lossy().into_owned()))
        .unwrap();
    assert_eq!(reopened.sources, sources(&final_source));
    let output = external_engine("pdflatex")
        .args([
            "-no-shell-escape",
            "-halt-on-error",
            "-interaction=nonstopmode",
            "main.tex",
        ])
        .current_dir(&root)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    assert!(fs::read(root.join("main.pdf"))
        .unwrap()
        .starts_with(b"%PDF-"));
}
