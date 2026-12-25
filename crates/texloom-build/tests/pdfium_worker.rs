#![cfg(windows)]
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use texloom_build::{
    process::{self, CommandSpec},
    scheduler::Cancellation,
};
static NEXT: AtomicU64 = AtomicU64::new(0);
struct Directory(PathBuf);
impl Directory {
    fn new() -> Self {
        let name = format!(
            "texloom-worker-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let p = std::env::temp_dir().join(name);
        fs::create_dir(&p).unwrap();
        Self(p.canonicalize().unwrap())
    }
    fn request(&self, value: Value) -> PathBuf {
        let path = self
            .0
            .join("request-\u{645}\u{631}\u{62d}\u{628}\u{627}-\u{1f600}.json");
        fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        path
    }
}
impl Drop for Directory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf()
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn request(library: &Path) -> Value {
    let pdf = root().join("tests/fixtures/objects/baseline.pdf");
    json!({"schema":texloom_build::inspection_worker::PROTOCOL,"request_id":digest(b"synthetic native worker request"),"library":library,"pdf":pdf,"pdf_sha256":digest(&fs::read(&pdf).unwrap())})
}
fn run(path: &Path) -> process::Output {
    process::run(
        &CommandSpec {
            program: Path::new(env!("CARGO_BIN_EXE_pdfium_worker")),
            args: &[path.to_string_lossy().into_owned()],
            directory: path.parent().unwrap(),
            env: &BTreeMap::new(),
            timeout: Some(Duration::from_secs(10)),
            stall: None,
            memory_bytes: 512 * 1024 * 1024,
        },
        &Cancellation::default(),
    )
    .unwrap()
}
#[test]
fn bad_schema_unknown_fields_receipts_and_large_requests_fail_before_loading() {
    for case in 0..4 {
        let dir = Directory::new();
        let mut value = request(Path::new("not-a-library.dll"));
        match case {
            0 => value["schema"] = json!(texloom_build::inspection_worker::PROTOCOL+1),
            1 => value["unrecognized"] = json!(true),
            2 => value["pdf_sha256"] = json!("changed"),
            _ => value["padding"] = json!("x".repeat(64_001)),
        }
        let path = dir.request(value);
        let output = run(&path);
        assert!(
            !output.success && !output.timed_out && !output.cancelled,
            "{}",
            output.text
        );
        assert!(!path.with_extension("inspection.json").exists());
        assert!(
            !output
                .text
                .contains("The specified module could not be found"),
            "Validation must precede DLL loading"
        );
    }
}
#[test]
fn an_unpinned_library_is_rejected_before_windows_loads_it() {
    let dir = Directory::new();
    let library = dir.0.join("pdfium.dll");
    fs::write(&library, b"not the pinned DLL").unwrap();
    let output = run(&dir.request(request(&library)));
    assert!(!output.success);
    assert!(
        output.text.contains("DLL checksum mismatch"),
        "{}",
        output.text
    );
}
#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium and reference evidence"]
fn native_inspector_matches_reference_and_refuses_overwrite_and_malformed_pdf() {
    let library = PathBuf::from(
        std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set the pinned DLL path"),
    );
    let reference: Value = serde_json::from_slice(
        &fs::read(std::env::var_os("TEXLOOM_PDFIUM_REFERENCE").expect("Set reference evidence"))
            .unwrap(),
    )
    .unwrap();
    let dir = Directory::new();
    let path = dir.request(request(&library));
    let output = run(&path);
    assert!(output.success && !output.truncated, "{}", output.text);
    let reply: Value = serde_json::from_str(output.text.trim()).unwrap();
    assert_eq!(reply["status"], "inspected");
    let result = fs::read(path.with_extension("inspection.json")).unwrap();
    assert_eq!(reply["sha256"], digest(&result));
    let view: Value = serde_json::from_slice(&result).unwrap();
    for field in ["pages", "records", "graphics", "pdfSha256"] {
        assert_eq!(reference[field], view[field], "Different {field}");
    }
    for (a, b) in reference["rasters"]
        .as_array()
        .unwrap()
        .iter()
        .zip(view["rasters"].as_array().unwrap())
    {
        for key in ["width", "height", "stride", "channels", "scale", "sha256"] {
            assert_eq!(a[key], b[key], "Different raster {key}");
        }
        assert_eq!(
            fs::read(a["path"].as_str().unwrap()).unwrap(),
            fs::read(b["path"].as_str().unwrap()).unwrap()
        );
    }
    let second = run(&path);
    assert!(!second.success);
    assert!(second.text.contains("output already exists"));
    assert_eq!(
        result,
        fs::read(path.with_extension("inspection.json")).unwrap()
    );
    let occupied = Directory::new();
    let request_path = occupied.request(request(&library));
    let raster = request_path.with_extension("inspection.p1.raster");
    fs::write(&raster, b"existing raster").unwrap();
    let collision = run(&request_path);
    assert!(!collision.success && !collision.timed_out);
    assert_eq!(fs::read(raster).unwrap(), b"existing raster");
    assert!(!request_path.with_extension("inspection.json").exists());
    let bad = Directory::new();
    let pdf = bad.0.join("malformed.pdf");
    let bytes = b"%PDF-1.7\ntruncated";
    fs::write(&pdf, bytes).unwrap();
    let mut value = request(&library);
    value["pdf"] = json!(pdf);
    value["pdf_sha256"] = json!(digest(bytes));
    let path = bad.request(value);
    let output = run(&path);
    assert!(!output.success && !output.timed_out, "{}", output.text);
    assert!(!path.with_extension("inspection.json").exists());
}

fn simple_pdf(stream: &str) -> Vec<u8> {
    simple_pdf_boxes(stream, "/MediaBox [0 0 300 200]", "")
}
fn simple_pdf_boxes(stream: &str, page_box: &str, parent_box: &str) -> Vec<u8> {
    simple_text_pdf(stream, page_box, parent_box, None)
}
fn simple_text_pdf(stream: &str, page_box: &str, parent_box: &str, cmap: Option<&str>) -> Vec<u8> {
    simple_pdf_with_resources(stream, page_box, parent_box, cmap, "")
}
fn simple_pdf_with_resources(
    stream: &str, page_box: &str, parent_box: &str, cmap: Option<&str>, resources: &str,
) -> Vec<u8> {
    let unicode = if cmap.is_some() { " /ToUnicode 6 0 R" } else { "" };
    let mut objects=vec!["<< /Type /Catalog /Pages 2 0 R >>".into(),
        format!("<< /Type /Pages /Kids [3 0 R] /Count 1 {parent_box} >>"),
        format!("<< /Type /Page /Parent 2 0 R {page_box} /Resources << /Font << /F1 4 0 R >> {resources} >> /Contents 5 0 R >>"),
        format!("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica{unicode} >>"),
        format!("<< /Length {} >>\nstream\n{stream}\nendstream",stream.len())];
    if let Some(cmap) = cmap {
        objects.push(format!("<< /Length {} >>\nstream\n{cmap}\nendstream", cmap.len()));
    }
    write_pdf(&objects)
}
/// Paint `form` from the page as `/Fm`, as an included letterhead does.
fn form_pdf(stream: &str, form: &str) -> Vec<u8> {
    write_pdf(&["<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> /XObject << /Fm 6 0 R >> >> /Contents 5 0 R >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len()),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Length {} >>\nstream\n{form}\nendstream", form.len())])
}
fn write_pdf(objects: &[String]) -> Vec<u8> {
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![0];
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{body}\nendobj\n", i + 1).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for offset in offsets.iter().skip(1) {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    pdf
}
#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn text_beside_an_included_form_has_an_identity_but_the_form_never_does() {
    use texloom_build::inspection_worker::Worker;
    let library = PathBuf::from(std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set pinned DLL"));
    let program = PathBuf::from(env!("CARGO_BIN_EXE_pdfium_worker"));
    let dir = Directory::new();
    let worker = Worker::new(program.clone(), digest(&fs::read(&program).unwrap()), library, dir.0.join("receipts")).unwrap();
    let text = |y: u32, text: &str| format!("BT /F1 12 Tf 20 {y} Td ({text}) Tj ET");
    let inspect = |name: &str, stream: &str| {
        let bytes = form_pdf(stream, &format!("{} 20 90 60 2 re f", text(100, "Header")));
        let path = dir.0.join(name);
        fs::write(&path, &bytes).unwrap();
        worker.inspect_digest_window(&path, &digest(&bytes), Some("Texloom_sig"), 0, 1, &Cancellation::default())
    };
    let marked = format!("/Texloom_sig BMC {} EMC", text(150, "Body"));
    let found = inspect("beside.pdf", &format!("/Fm Do {marked}")).unwrap();
    let selected = |target| found.view.glyphs.iter().filter(|glyph| glyph.target == target)
        .map(|glyph| glyph.text.as_str()).collect::<String>();
    assert_eq!((selected(true).as_str(), selected(false).as_str()), ("Body", "Header"));
    assert_eq!(found.view.graphics.len(), 1, "the included page is one protected graphic");
    // The same visible words inside the form stay neighbors of the target.
    let twin = inspect("twin.pdf", &format!("/Fm Do /Texloom_sig BMC {} EMC", text(150, "Header"))).unwrap();
    assert_eq!(twin.view.glyphs.iter().filter(|glyph| glyph.target).count(), 6);
    assert_eq!(twin.view.glyphs.len(), 12);
    let nested = inspect("nested.pdf", &format!("/Texloom_sig BMC {} /Fm Do EMC", text(150, "Body")));
    assert!(nested.err().unwrap().contains("non-text paint"));
}

#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn supplementary_text_is_one_glyph_and_separate_surrogates_are_refused() {
    let library = PathBuf::from(
        std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set the pinned DLL path"),
    );
    for (mapping, text, error) in [
        ("1 beginbfchar\n<41> <D834DD1E>", "AB", None),
        ("1 beginbfchar\n<41> <D834>", "A", Some("Invalid Unicode character")),
        (
            "2 beginbfchar\n<41> <D834>\n<42> <DD1E>",
            "AB",
            Some("inconsistent glyph geometry"),
        ),
    ] {
        let cmap = format!(
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n\
             /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
             /CMapName /TestUnicode def\n/CMapType 2 def\n\
             1 begincodespacerange\n<00> <FF>\nendcodespacerange\n{mapping}\n\
             endbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend"
        );
        let bytes = simple_text_pdf(
            &format!("BT /F1 12 Tf 20 150 Td ({text}) Tj ET"),
            "/MediaBox [0 0 300 200]",
            "",
            Some(&cmap),
        );
        let dir = Directory::new();
        let pdf = dir.0.join("unicode.pdf");
        fs::write(&pdf, &bytes).unwrap();
        let mut value = request(&library);
        value["pdf"] = json!(pdf);
        value["pdf_sha256"] = json!(digest(&bytes));
        let request_path = dir.request(value);
        let output = run(&request_path);
        if let Some(error) = error {
            assert!(!output.success && output.text.contains(error), "{}", output.text);
            assert!(!request_path.with_extension("inspection.json").exists());
        } else {
            assert!(output.success, "{}", output.text);
            let evidence: Value = serde_json::from_slice(
                &fs::read(request_path.with_extension("inspection.json")).unwrap(),
            )
            .unwrap();
            let records = evidence["records"].as_array().unwrap();
            assert_eq!(records.len(), 2);
            assert_eq!(records[0]["text"], "\u{1d11e}");
            assert_eq!(records[1]["text"], "B");
        }
    }
}

#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn marker_identity_spans_text_objects_and_refuses_duplicates_nested_paint_and_overlap() {
    let library = PathBuf::from(
        std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set the pinned DLL path"),
    );
    let first = "BT /F1 12 Tf 20 150 Td (First) Tj ET";
    let second = "BT /F1 12 Tf 20 130 Td (Second) Tj ET";
    let good =
        format!("/Texloom_sig BMC {first} {second} EMC BT /F1 12 Tf 180 30 Td (Neighbor) Tj ET");
    let cases = [
        (good, None),
        (
            format!("/Texloom_sig BMC {first} EMC /Texloom_sig BMC {second} EMC"),
            Some("multiple rendered instances"),
        ),
        (
            format!("/Texloom_sig BMC /Texloom_other BMC {first} EMC EMC"),
            Some("Nested Texloom identities"),
        ),
        (
            format!("/Texloom_sig BMC {first} 20 20 5 5 re f EMC"),
            Some("non-text paint"),
        ),
        (
            format!("/Texloom_sig BMC {first} EMC {first}"),
            Some("crosses target and neighbor"),
        ),
        (first.into(), Some("marker is missing")),
    ];
    for (content, reason) in cases {
        let dir = Directory::new();
        let pdf = dir.0.join("marked.pdf");
        let bytes = simple_pdf(&content);
        fs::write(&pdf, &bytes).unwrap();
        let mut value = request(&library);
        value["pdf"] = json!(pdf);
        value["pdf_sha256"] = json!(digest(&bytes));
        value["target_marker"] = json!("Texloom_sig");
        let path = dir.request(value);
        let output = run(&path);
        if let Some(reason) = reason {
            assert!(!output.success && !output.timed_out, "{}", output.text);
            assert!(output.text.contains(reason), "{}", output.text);
        } else {
            assert!(output.success && !output.truncated, "{}", output.text);
            let view: Value =
                serde_json::from_slice(&fs::read(path.with_extension("inspection.json")).unwrap())
                    .unwrap();
            assert_eq!(view["target"]["instances"], 1);
            assert_eq!(view["target"]["glyphs"], 11);
            let selected: String = view["records"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|r| r["target"] == true)
                .map(|r| r["text"].as_str().unwrap())
                .collect();
            assert_eq!(selected, "FirstSecond");
        }
    }
}

fn evidence(view: &Value) -> texloom_build::verification::Inspection {
    use texloom_build::verification::*;
    let number = |v: &Value, k: &str| v[k].as_f64().unwrap();
    let rect = |v: &Value| Rect {
        x: number(v, "x"),
        y: number(v, "y"),
        width: number(v, "width"),
        height: number(v, "height"),
    };
    Inspection {
        pages: view["pages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| Page {
                width: number(p, "width"),
                height: number(p, "height"),
                crop: std::array::from_fn(|i| p["crop"][i].as_f64().unwrap()),
                rotation: p["rotation"].as_i64().unwrap() as i32,
                annotations: p["annotations"].as_u64().unwrap() as usize,
            })
            .collect(),
        glyphs: view["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|g| Glyph {
                text: g["text"].as_str().unwrap().into(),
                page: g["page"].as_u64().unwrap() as usize - 1,
                bounds: rect(g),
                target: g["target"].as_bool().unwrap(),
            })
            .collect(),
        graphics: view["graphics"]
            .as_array()
            .unwrap()
            .iter()
            .map(|g| Graphic {
                kind: g["type"].as_i64().unwrap() as i32,
                page: g["page"].as_u64().unwrap() as usize - 1,
                bounds: rect(g),
            })
            .collect(),
        rasters: view["rasters"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| Raster {
                width: r["width"].as_u64().unwrap() as usize,
                height: r["height"].as_u64().unwrap() as usize,
                stride: r["stride"].as_u64().unwrap() as usize,
                channels: r["channels"].as_u64().unwrap() as usize,
                scale: number(r, "scale"),
                pixels: fs::read(r["path"].as_str().unwrap()).unwrap(),
            })
            .collect(),
    }
}
#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn independent_marker_inspection_passes_exact_movement_and_rejects_neighbor_drift() {
    use texloom_build::verification::{compare, Operation};
    let library = PathBuf::from(
        std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set the pinned DLL path"),
    );
    let mut views = Vec::new();
    for (dx, dy, neighbor) in [(0, 0, 180), (3, 8, 180), (3, 8, 181)] {
        let dir = Directory::new();
        let pdf = dir.0.join("movement.pdf");
        let content=format!("q 1 0 0 1 {dx} {} cm /Texloom_sig BMC BT /F1 12 Tf 20 150 Td (First) Tj ET BT /F1 12 Tf 20 130 Td (Second) Tj ET EMC Q BT /F1 12 Tf {neighbor} 30 Td (Neighbor) Tj ET",-dy);
        let bytes = simple_pdf(&content);
        fs::write(&pdf, &bytes).unwrap();
        let mut value = request(&library);
        value["pdf"] = json!(pdf);
        value["pdf_sha256"] = json!(digest(&bytes));
        value["target_marker"] = json!("Texloom_sig");
        let path = dir.request(value);
        let output = run(&path);
        assert!(output.success, "{}", output.text);
        let view: Value =
            serde_json::from_slice(&fs::read(path.with_extension("inspection.json")).unwrap())
                .unwrap();
        views.push(evidence(&view));
    }
    assert!(compare(&views[0], &views[0], Operation::Identity).is_ok());
    assert!(compare(
        &views[0],
        &views[1],
        Operation::Displace { dx: 3.0, dy: 8.0 }
    )
    .is_ok());
    assert!(compare(
        &views[0],
        &views[2],
        Operation::Displace { dx: 3.0, dy: 8.0 }
    )
    .is_err());
}

#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn parent_supervisor_checks_receipts_and_cleans_only_derived_evidence() {
    use texloom_build::inspection_worker::Worker;
    let library = PathBuf::from(
        std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set the pinned DLL path"),
    );
    let program = PathBuf::from(env!("CARGO_BIN_EXE_pdfium_worker"));
    let program_sha = digest(&fs::read(&program).unwrap());
    let dir = Directory::new();
    let cache = dir.0.join("receipts-\u{1f600}");
    let worker = Worker::new(program, program_sha, library, cache.clone()).unwrap();
    let pdf = root().join("tests/fixtures/objects/baseline.pdf");
    let original = fs::read(&pdf).unwrap();
    let sha = digest(&original);
    let result = worker
        .inspect(&pdf, &sha, None, &Cancellation::default())
        .unwrap();
    assert_eq!(result.pdf_sha256, sha);
    assert_eq!(result.view.glyphs.len(), 204);
    assert_eq!(result.view.pages.len(), 1);
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 1);
    drop(result);
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 0);
    let refused = worker
        .inspect(
            &pdf,
            &sha,
            Some("Texloom_missing"),
            &Cancellation::default(),
        )
        .err()
        .unwrap();
    assert!(
        refused.starts_with("Independent inspection refused the PDF:"),
        "{refused}"
    );
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 0);
    assert!(worker
        .inspect(&pdf, &"0".repeat(64), None, &Cancellation::default())
        .is_err());
    let cancelled = Cancellation::default();
    cancelled.cancel();
    assert!(worker.inspect(&pdf, &sha, None, &cancelled).is_err());
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 0);
    assert_eq!(fs::read(&pdf).unwrap(), original);
}

#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn inline_digests_match_visible_raster_bytes_and_refuse_changed_paint() {
    use texloom_build::{
        inspection_worker::{visible_raster_sha256, Worker},
        verification::compare_inline_probe,
    };
    let library = PathBuf::from(std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set pinned DLL"));
    let program = PathBuf::from(env!("CARGO_BIN_EXE_pdfium_worker"));
    let dir = Directory::new();
    let cache = dir.0.join("receipts");
    let worker = Worker::new(program.clone(), digest(&fs::read(program).unwrap()), library, cache.clone()).unwrap();
    let cancel = Cancellation::default();
    let text = "BT /F1 12 Tf 20 150 Td (Same glyph geometry) Tj ET";
    let mut views = Vec::new();
    for (index, (content, marker)) in [
        (text.to_owned(), None),
        (format!("/Texloom_sig BMC {text} EMC"), Some("Texloom_sig")),
        (format!("/Texloom_sig BMC 1 0 0 rg {text} EMC"), Some("Texloom_sig")),
    ].into_iter().enumerate() {
        // A 601-pixel row at 2x scale exercises the BGR stride padding.
        let pdf = dir.0.join(format!("case-{index}.pdf"));
        let bytes = simple_pdf_boxes(&content, "/MediaBox [0 0 300.5 200]", "");
        fs::write(&pdf, &bytes).unwrap();
        let sha = digest(&bytes);
        let raw = worker.inspect_window(&pdf, &sha, marker, 0, 4, &cancel).unwrap();
        let mut compact = worker.inspect_digest_window(&pdf, &sha, marker, 0, 4, &cancel).unwrap();
        assert_eq!(raw.links, compact.links);
        assert_eq!(raw.target_instances, usize::from(marker.is_some()));
        assert_eq!(raw.target_instances, compact.target_instances);
        assert_eq!(raw.page_total, compact.page_total);
        let raster = &raw.view.rasters[0];
        assert!(raster.stride > raster.width * raster.channels);
        let expected = visible_raster_sha256(&raster.pixels, raster.stride, raster.width * raster.channels).unwrap();
        assert_eq!(compact.view.rasters[0].pixels.as_str(), expected);
        drop(raw);
        let paths: Vec<_> = fs::read_dir(&cache).unwrap().collect::<Result<_, _>>().unwrap();
        assert_eq!(paths.len(), 1);
        assert_eq!(fs::read_dir(paths[0].path()).unwrap().count(), 2);
        for glyph in &mut compact.view.glyphs {
            glyph.target = false;
        }
        views.push(compact.view.clone());
    }
    assert!(compare_inline_probe(&views[0], &views[1]).is_ok());
    assert_eq!(
        compare_inline_probe(&views[0], &views[2]).unwrap_err(),
        "Raster appearance changed beyond the exact operation",
    );
}

#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn inherited_page_boxes_match_direct_boxes_and_keep_crop_rotation_refusals() {
    let library=PathBuf::from(std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set pinned DLL"));
    let stream="BT /F1 12 Tf 20 150 Td (Inherited page box) Tj ET";
    let mut direct=None;
    for (page_box,parent_box,refused) in [
        ("/MediaBox [0 0 300 200]","",false),
        ("","/MediaBox [0 0 300 200]",false),
        ("","/MediaBox [0 0 300 200] /CropBox [10 0 300 200]",true),
        ("","/MediaBox [0 0 300 200] /Rotate 90",true),
    ] {
        let dir=Directory::new();let pdf=dir.0.join("page-boxes.pdf");
        let bytes=simple_pdf_boxes(stream,page_box,parent_box);fs::write(&pdf,&bytes).unwrap();
        let mut value=request(&library);value["pdf"]=json!(pdf);value["pdf_sha256"]=json!(digest(&bytes));
        let path=dir.request(value);let output=run(&path);
        if refused {
            assert!(!output.success&&output.text.contains("Crop/rotation needs a coordinate adapter"),"{}",output.text);
        } else {
            assert!(output.success,"{}",output.text);
            let view:Value=serde_json::from_slice(&fs::read(path.with_extension("inspection.json")).unwrap()).unwrap();
            let comparable=json!({"pages":view["pages"],"records":view["records"],"raster_sha256":view["rasters"][0]["sha256"]});
            if let Some(reference)=&direct {assert_eq!(reference,&comparable);}else{direct=Some(comparable);}
        }
    }
}

#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn underline_proof_suppresses_only_one_attributed_opaque_stroke() {
    use texloom_build::inspection_worker::Worker;

    let library = PathBuf::from(std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set pinned DLL"));
    let program = PathBuf::from(env!("CARGO_BIN_EXE_pdfium_worker"));
    let dir = Directory::new();
    let cache = dir.0.join("receipts");
    let worker = Worker::new(program.clone(), digest(&fs::read(&program).unwrap()), library, cache)
        .unwrap();
    let cancel = Cancellation::default();
    let inner = "/TexloomUnderline_rule BMC";
    let text = "BT /F1 12 Tf 20 150 Td (AA) Tj ET";
    let stroke = "0.4 w 20 148 m 36.008 148 l S";
    let outside = "0.4 w 17 147.8 m 38 147.8 l S";
    let run = |case: &str, stream: &str| {
        let pdf = dir.0.join(format!("{case}.pdf"));
        let bytes = simple_pdf_with_resources(
            stream,
            "/MediaBox [0 0 300 200]", "", None,
            "/ExtGState << /Faded << /Type /ExtGState /CA 0.5 >> >>",
        );
        fs::write(&pdf, &bytes).unwrap();
        worker.inspect_underline_window(
            &pdf, &digest(&bytes), "Texloom_flow", "TexloomUnderline_rule", 0, 1, &cancel,
        )
    };
    let flow = |content: &str| format!("/Texloom_flow BMC {content} EMC");
    let plain = run("plain", &flow(text)).unwrap();
    assert!(plain.underline_rule.is_none());
    assert!(plain.underline_without_rule_sha256.is_none());

    let marked = flow(&format!("{inner} {text} {stroke} EMC"));
    let styled = run("styled", &marked).unwrap();
    let rule = styled.underline_rule.as_ref().unwrap();
    assert_eq!((rule.kind, rule.page), (2, 0));
    assert_eq!(styled.view.graphics.len(), 1);
    assert_eq!(rule.bounds.x, styled.view.graphics[0].bounds.x);
    assert_eq!(styled.underline_without_rule_sha256.as_deref(), Some(plain.view.rasters[0].pixels.as_str()));
    assert_ne!(styled.view.rasters[0].pixels, plain.view.rasters[0].pixels);

    // A pdfTeX direct literal can open marked content inside the text object.
    // The path may start slightly beyond the accumulation of PDF glyph advances.
    let direct_plain = run("direct-plain", &flow("BT /F1 12 Tf 20 150 Td (HH) Tj ET")).unwrap();
    let direct = flow(&format!(
        "BT /F1 12 Tf 20 150 Td {inner} (HH) Tj ET 0.4 w 20.12 148 m 37.448 148 l S EMC"
    ));
    let rounded = run("direct-rounding", &direct).unwrap();
    assert_eq!(rounded.underline_without_rule_sha256.as_deref(), Some(direct_plain.view.rasters[0].pixels.as_str()));

    // The other stroke survives the prediction even close to the attributed path.
    let unrelated = run("unrelated", &format!("{marked} {outside}")).unwrap();
    assert_eq!(unrelated.view.graphics.len(), 2);
    assert_ne!(unrelated.underline_without_rule_sha256, styled.underline_without_rule_sha256);

    for (case, body, reason) in [
        ("offset", format!("{inner} {text} 0.4 w 20.3 148 m 36.308 148 l S EMC"), "does not start"),
        ("ink-clipped", format!("{inner} {text} 0.4 w 20.12 148 m 36.128 148 l S EMC"), "does not cover"),
        ("long", format!("{inner} {text} 0.4 w 20 148 m 40 148 l S EMC"), "does not follow"),
        ("deep", format!("{inner} {text} 0.4 w 20 145 m 36.008 145 l S EMC"), "does not follow"),
        ("dash", format!("{inner} {text} [1 1] 0 d {stroke} EMC"), "single solid"),
        ("cap", format!("{inner} {text} 1 J {stroke} EMC"), "single solid"),
        ("alpha", format!("{inner} {text} /Faded gs {stroke} EMC"), "opaque paint"),
        ("color", format!("{inner} {text} 1 0 0 RG {stroke} EMC"), "different paint"),
        ("diagonal", format!("{inner} {text} 0.4 w 20 148 m 36.008 148.1 l S EMC"), "thin horizontal"),
        ("shear", format!("{inner} {text} q 1 0 .1 1 -14.8 0 cm {stroke} Q EMC"), "axis-aligned"),
        ("fill", format!("{inner} {text} 20 147.8 16.008 0.4 re f EMC"), "single solid"),
        ("duplicate", format!("{inner} {text} {stroke} {stroke} EMC"), "multiple rules"),
        ("split", format!("{inner} {text} EMC {inner} {stroke} EMC"), "multiple rendered instances"),
        ("unmarked-text", format!("{text} {inner} {stroke} EMC"), "no visible glyphs"),
        ("unmarked-rule", format!("{inner} {text} EMC {stroke}"), "non-text paint"),
        ("invisible", format!("{inner} {text} q 100 100 1 1 re W n {stroke} Q EMC"), "no visible paint"),
    ] {
        let actual = run(case, &flow(&body)).err().unwrap_or_else(|| panic!("{case} was accepted"));
        assert!(actual.contains(reason), "{case}: {actual}");
    }
    let wrong_nesting = run("wrong-nesting", &format!("{inner} {} EMC", flow(&format!("{text} {stroke}"))))
        .err().expect("The underline mark outside the flow must fail");
    assert!(wrong_nesting.contains("not nested"), "{wrong_nesting}");
}

#[test]
#[ignore = "requires explicitly prepared pinned Windows PDFium"]
fn decorated_window_proves_existing_rules_and_suppresses_only_the_toggled_rule() {
    use texloom_build::inspection_worker::Worker;

    let library = PathBuf::from(std::env::var_os("TEXLOOM_PDFIUM_TEST_DLL").expect("Set pinned DLL"));
    let program = PathBuf::from(env!("CARGO_BIN_EXE_pdfium_worker"));
    let dir = Directory::new();
    let worker = Worker::new(program.clone(), digest(&fs::read(&program).unwrap()), library, dir.0.join("receipts"))
        .unwrap();
    let cancel = Cancellation::default();
    let flow = "Texloom_flow";
    let first = "TexloomUnderline_flow-existing-0";
    let second = "TexloomUnderline_flow-existing-1";
    let toggled = "TexloomUnderline_flow";
    let glyphs = |x: f64| format!("BT /F1 12 Tf {x} 150 Td (AA) Tj ET");
    let stroke = |x: f64| format!("0.4 w {x} 148 m {} 148 l S", x + 16.008);
    let tag = |name: &str, text: &str| format!("/{name} BMC {text} EMC");
    let marked = |id, x| tag(id, &format!("{} {}", glyphs(x), stroke(x)));
    let pdf = |name: &str, stream: &str| {
        let path = dir.0.join(format!("{name}.pdf"));
        let bytes = simple_pdf(&tag(flow, stream));
        fs::write(&path, &bytes).unwrap();
        (path, digest(&bytes))
    };
    let inspect = |name: &str, stream: &str, retained: &[&str], optional: Option<&str>| {
        let (path, sha) = pdf(name, stream);
        worker.inspect_decorated_window(&path, &sha, flow, retained, optional, 0, 1, false, &cancel)
    };
    let one = marked(first, 20.0);
    let two = marked(second, 80.0);
    let three = marked(toggled, 130.0);
    let plain_third = glyphs(130.0);
    let reference_stream = format!("{one} {two} {plain_third}");
    let (plain, sha) = pdf("reference", &reference_stream);
    assert!(worker.inspect_digest_window(&plain, &sha, Some(flow), 0, 1, &cancel)
        .err().unwrap().contains("non-text paint"));

    let reference = worker.inspect_decorated_window(&plain, &sha, flow, &[second, first], None, 0, 1, false, &cancel).unwrap();
    assert_eq!(reference.view.graphics.len(), 2);
    assert!(reference.underline_rule.is_none());
    assert!(reference.underline_without_rule_sha256.is_none());
    assert_eq!(reference.existing_underline_rules.len(), 2);
    assert!(reference.existing_underline_rules[0].as_ref().unwrap().bounds.x > 70.0);
    assert!(reference.existing_underline_rules[1].as_ref().unwrap().bounds.x < 30.0);
    let raw = worker.inspect_decorated_raster_window(&plain, &sha, flow, &[second, first], 0, 1, false, &cancel).unwrap();
    assert_eq!(raw.view.graphics.len(), 2);
    assert_eq!(raw.existing_underline_rules.iter().flatten().count(), 2);

    let styled = inspect("styled", &format!("{one} {two} {three}"), &[first, second], Some(toggled)).unwrap();
    assert_eq!(styled.view.graphics.len(), 3);
    assert_eq!(styled.underline_without_rule_sha256.as_deref(), Some(reference.view.rasters[0].pixels.as_str()));
    assert!(styled.underline_rule.as_ref().unwrap().bounds.x > 120.0);
    assert!(inspect("same-id", &one, &[first], Some(first)).is_err());
    assert!(inspect("duplicate-request", &one, &[first, first], None).is_err());

    for (name, stream, expected) in [
        ("extra-paint", format!("{one} 17 90 10 5 re f"), "non-text paint"),
        ("unknown-marker", format!("{one} {two}"), "Unexpected underline marker"),
        ("duplicate-objects", format!("{one} {}", marked(first, 80.0)), "multiple rendered instances"),
        ("nested-distinct", tag(first, &format!("{} {three}", glyphs(20.0))), "not nested"),
        ("overlapping", format!("{one} {}", marked(toggled, 22.0)), "overlapping paint"),
        ("invisible", tag(first, &format!("{} q 100 100 1 1 re W n {} Q", glyphs(20.0), stroke(20.0))), "no visible paint"),
    ] {
        let failure = inspect(name, &stream, &[first], Some(toggled)).err().unwrap();
        assert!(failure.contains(expected), "{name}: {failure}");
    }
}
