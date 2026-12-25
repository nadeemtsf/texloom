use texloom_build::verification::*;

fn bounds(x: f64, y: f64) -> Rect {
    Rect {
        x,
        y,
        width: 2.0,
        height: 3.0,
    }
}
fn paint(view: &mut Inspection) {
    for r in &mut view.rasters {
        r.pixels.fill(255);
    }
    for g in &view.glyphs {
        let r = &mut view.rasters[g.page];
        for y in
            (g.bounds.y * r.scale) as usize..((g.bounds.y + g.bounds.height) * r.scale) as usize
        {
            for x in
                (g.bounds.x * r.scale) as usize..((g.bounds.x + g.bounds.width) * r.scale) as usize
            {
                let offset = y * r.stride + x * r.channels;
                r.pixels[offset..offset + 3].fill(0);
            }
        }
    }
}
fn baseline() -> Inspection {
    let mut result = Inspection {
        pages: vec![Page {
            width: 80.0,
            height: 60.0,
            crop: [0.0, 0.0, 80.0, 60.0],
            rotation: 0,
            annotations: 0,
        }],
        glyphs: vec![
            Glyph {
                text: "A".into(),
                page: 0,
                bounds: bounds(10.0, 10.0),
                target: true,
            },
            Glyph {
                text: "A".into(),
                page: 0,
                bounds: bounds(50.0, 10.0),
                target: false,
            },
        ],
        graphics: vec![],
        rasters: vec![Raster {
            width: 160,
            height: 120,
            stride: 640,
            channels: 4,
            scale: 2.0,
            pixels: vec![255; 640 * 120],
        }],
    };
    paint(&mut result);
    result
}
fn moved(a: &Inspection, dx: f64, dy: f64) -> Inspection {
    let mut b = a.clone();
    for g in &mut b.glyphs {
        if g.target {
            g.bounds.x += dx;
            g.bounds.y += dy;
        }
    }
    paint(&mut b);
    b
}
fn compare_move(a: &Inspection, b: &Inspection) -> Result<Verified> {
    compare(a, b, Operation::Displace { dx: 3.0, dy: 8.0 })
}

#[test]
fn a_reordered_paragraph_keeps_its_glyph_geometry_on_the_same_page() {
    let mut before = baseline();
    before.glyphs[1].target = true;
    let after = moved(&before, 0.0, 8.0);
    assert!(verify_reordered_glyph_geometry(&before, &after, false).is_ok());
    assert!(verify_reordered_glyph_geometry(&before, &moved(&before, 3.0, 8.0), false).is_err());

    let alterations: [fn(&mut Inspection); 5] = [
        |view: &mut Inspection| view.glyphs[1].bounds.width += 1.0,
        |view: &mut Inspection| view.glyphs[1].bounds.y += 1.0,
        |view: &mut Inspection| view.glyphs[1].page = 1,
        |view: &mut Inspection| view.glyphs[1].target = false,
        |view: &mut Inspection| view.glyphs.push(view.glyphs[1].clone()),
    ];
    for alter in alterations {
        let mut changed = after.clone();
        alter(&mut changed);
        assert!(verify_reordered_glyph_geometry(&before, &changed, false).is_err());
    }
}

#[test]
fn reorder_reflow_requires_matching_heading_indents_and_preserves_glyph_size() {
    let mut before = baseline();
    before.glyphs[1].target = true;
    let mut after = moved(&before, 8.0, 5.0);
    after.glyphs[1].bounds = bounds(10.0, 28.0);

    assert!(verify_reordered_glyph_geometry(&before, &after, false).is_err());
    let leaving = verify_reordered_glyph_geometry(&before, &after, true).unwrap();
    let entering = verify_reordered_glyph_geometry(&after, &before, true).unwrap();
    assert!(verify_reordered_heading_indents(leaving, entering).is_ok());
    assert!(verify_reordered_heading_indents(entering, leaving).is_err());
    assert!(verify_reordered_heading_indents(leaving, entering + 1.0).is_err());

    after.glyphs[1].bounds.height += 2.0;
    assert!(verify_reordered_glyph_geometry(&before, &after, true).is_err());
}

#[test]
fn fractional_prediction_checks_every_pixel_and_keeps_neighbor_geometry_strict(){
    let a=baseline();let b=moved(&a,0.13,4.27);let mut prediction=a.clone();prediction.rasters=b.rasters.clone();
    assert!(compare_prediction(&a,&b,0.13,4.27,&prediction).is_ok());
    let mut changed=b.clone();changed.rasters[0].pixels[0]=0;assert!(compare_prediction(&a,&changed,0.13,4.27,&prediction).is_err());
    let mut changed=b.clone();changed.glyphs[1].bounds.x+=0.1;assert!(compare_prediction(&a,&changed,0.13,4.27,&prediction).is_err());
    let mut changed=prediction.clone();changed.glyphs[0].text="Forged".into();assert!(compare_prediction(&a,&b,0.13,4.27,&changed).is_err());
}

#[test]
fn exact_translation_preserves_repeated_unselected_text_and_all_pixels() {
    let a = baseline();
    let mut b = moved(&a, 3.0, 8.0);
    b.glyphs.reverse(); // Do not depend on extraction order.
    let proof = compare_move(&a, &b).unwrap();
    assert_eq!(proof.target_glyphs, 1);
    assert_eq!(proof.glyphs, 2);
    assert_eq!(proof.pixels, 160 * 120);
}
#[test]
fn identity_checks_every_pixel_even_inside_selected_glyphs() {
    let a = baseline();
    assert!(compare(&a, &a, Operation::Identity).is_ok());
    let mut b = a.clone();
    b.rasters[0].pixels[20 * 640 + 20 * 4] = 255;
    assert!(compare(&a, &b, Operation::Identity).is_err());
}
#[test]
fn identity_allows_bounded_float_noise_but_requires_exact_pixels() {
    let a = baseline();
    let mut b = a.clone();
    b.glyphs[0].bounds.x += 0.00005;
    let proof = compare(&a, &b, Operation::Identity).unwrap();
    assert!((proof.max_geometry_error_bp - 0.00005).abs() < 1e-8);
    b.rasters[0].pixels[20 * 640 + 20 * 4] = 255;
    assert!(compare(&a, &b, Operation::Identity).is_err());
    b = a.clone();
    b.glyphs[0].bounds.x += 0.021;
    assert!(compare(&a, &b, Operation::Identity).is_err());
}
#[test]
fn a_mask_cannot_hide_duplicate_ink_in_the_vacated_position() {
    let a = baseline();
    let mut b = moved(&a, 3.0, 8.0);
    for y in 20..26 {
        for x in 20..24 {
            let n = y * 640 + x * 4;
            b.rasters[0].pixels[n..n + 3].fill(0);
        }
    }
    assert_eq!(
        compare_move(&a, &b).unwrap_err(),
        "Raster appearance changed beyond the exact operation"
    );
}
#[test]
fn target_appearance_and_unrelated_pixels_are_both_checked() {
    let a = baseline();
    for n in [36 * 640 + 26 * 4, 80 * 640 + 100 * 4] {
        let mut b = moved(&a, 3.0, 8.0);
        b.rasters[0].pixels[n] = 127;
        assert!(compare_move(&a, &b).is_err());
    }
}
#[test]
fn moved_neighbors_changed_text_or_target_identity_fail() {
    let a = baseline();
    for change in 0..4 {
        let mut b = moved(&a, 3.0, 8.0);
        match change {
            0 => b.glyphs[1].bounds.y += 0.021,
            1 => b.glyphs[0].text = "B".into(),
            2 => b.glyphs[0].target = false,
            _ => {
                b.glyphs.pop();
            }
        }
        assert!(compare_move(&a, &b).is_err());
    }
}
#[test]
fn coincident_ligature_records_preserve_multiplicity() {
    let mut a = baseline();
    a.glyphs.push(a.glyphs[0].clone());
    let mut b = moved(&a, 3.0, 8.0);
    assert!(compare_move(&a, &b).is_ok());
    b.glyphs.pop();
    assert!(compare_move(&a, &b).is_err());
}
#[test]
fn source_and_destination_windows_cannot_cover_other_text_or_graphics() {
    for at_destination in [false, true] {
        for graphic in [false, true] {
            let mut a = baseline();
            let rect = bounds(
                if at_destination { 13.0 } else { 10.0 },
                if at_destination { 18.0 } else { 10.0 },
            );
            if graphic {
                a.graphics.push(Graphic {
                    kind: 2,
                    page: 0,
                    bounds: rect,
                });
            } else {
                a.glyphs[1].bounds = rect;
            }
            paint(&mut a);
            let b = moved(&a, 3.0, 8.0);
            assert!(compare_move(&a, &b).is_err());
        }
    }
}
#[test]
fn annotations_and_nonstandard_page_coordinates_fail_closed() {
    let a = baseline();
    for change in 0..5 {
        let mut b = a.clone();
        match change {
            0 => b.pages[0].annotations = 1,
            1 => b.pages[0].rotation = 90,
            2 => b.pages[0].crop[0] = 1.0,
            3 => b.pages[0].width = f64::NAN,
            _ => b.pages[0].crop[2] -= 1.0,
        }
        assert!(compare(&a, &b, Operation::Identity).is_err());
    }
}
#[test]
fn all_pages_are_compared_and_cross_page_targets_are_refused() {
    let mut a = baseline();
    a.pages.push(a.pages[0].clone());
    a.rasters.push(a.rasters[0].clone());
    let mut b = a.clone();
    b.rasters[1].pixels[0] = 0;
    assert!(compare(&a, &b, Operation::Identity).is_err());
    let mut other = a.glyphs[0].clone();
    other.page = 1;
    a.glyphs.push(other);
    paint(&mut a);
    assert!(compare_move(&a, &moved(&a, 3.0, 8.0)).is_err());
}
#[test]
fn unsupported_fractional_shifts_and_off_page_destinations_are_refused() {
    let a = baseline();
    for (dx, dy) in [(0.1, 8.0), (-20.0, 0.0), (0.0, 100.0), (f64::NAN, 0.0)] {
        let b = moved(
            &a,
            if dx.is_finite() { dx } else { 0.0 },
            if dy > 50.0 { 0.0 } else { dy },
        );
        assert!(compare(&a, &b, Operation::Displace { dx, dy }).is_err());
    }
}
#[test]
fn malformed_rasters_and_resource_exhaustion_are_refused() {
    let a = baseline();
    for change in 0..5 {
        let mut b = a.clone();
        match change {
            0 => {
                b.rasters[0].pixels.pop();
            }
            1 => b.rasters[0].stride = usize::MAX,
            2 => b.rasters[0].width = usize::MAX,
            3 => b.rasters[0].scale = f64::INFINITY,
            _ => b.rasters[0].channels = 1,
        }
        assert!(compare(&a, &b, Operation::Identity).is_err());
    }
    let mut large = a.clone();
    large.glyphs = vec![large.glyphs[0].clone(); 2_000];
    assert_eq!(
        compare(&large, &large, Operation::Identity).unwrap_err(),
        "Ambiguous text exceeds matching budget"
    );
}
#[test]
fn missing_targets_and_changed_graphics_are_refused() {
    let mut a = baseline();
    a.glyphs[0].target = false;
    assert!(compare_move(&a, &a).is_err());
    a.graphics.push(Graphic {
        kind: 2,
        page: 0,
        bounds: bounds(60.0, 40.0),
    });
    let mut b = a.clone();
    b.graphics[0].bounds.width += 1.0;
    assert!(compare(&a, &b, Operation::Identity).is_err());
}

fn three_reflow_pages(target_page: usize) -> Inspection {
    let mut view = baseline();
    view.pages.resize(3, view.pages[0].clone());
    let mut raster = view.rasters[0].clone();
    raster.stride += 8;
    raster.pixels.resize(raster.stride * raster.height, 255);
    view.rasters = vec![raster; 3];
    view.glyphs[0].page = target_page;
    paint(&mut view);
    view
}

#[test]
fn marked_text_reflow_preserves_visible_earlier_page_pixels() {
    let before = three_reflow_pages(2);
    let mut after = three_reflow_pages(1);
    let padding = after.rasters[0].width * after.rasters[0].channels;
    after.rasters[0].pixels[padding] = 0;
    after.rasters[1].pixels[0] = 0;
    assert_eq!(compare_before_text_reflow(&before, &after).unwrap(), 1);
    assert_eq!(compare_before_text_reflow(&after, &before).unwrap(), 1);

    after.rasters[0].pixels[0] = 0;
    let forward = compare_before_text_reflow(&before, &after).unwrap_err();
    let backward = compare_before_text_reflow(&after, &before).unwrap_err();
    assert!(forward.to_string().contains("earlier page"));
    assert!(backward.to_string().contains("earlier page"));
}

#[test]
fn first_page_reflow_returns_zero_and_missing_targets_refuse() {
    let mut before = three_reflow_pages(2);
    let mut after = three_reflow_pages(0);
    after.rasters[0].pixels[0] = 0;
    assert_eq!(compare_before_text_reflow(&before, &after).unwrap(), 0);

    after.glyphs[0].target = false;
    assert!(compare_before_text_reflow(&before, &after)
        .unwrap_err()
        .contains("Missing candidate text reflow target"));
    before.glyphs[0].target = false;
    assert!(compare_before_text_reflow(&before, &after)
        .unwrap_err()
        .contains("Missing original text reflow target"));
}

#[test]
fn append_uses_only_the_candidate_mark_to_bound_the_existing_prefix() {
    let mut before = three_reflow_pages(2);
    before.glyphs.clear();
    paint(&mut before);

    let mut after = three_reflow_pages(2);
    after.glyphs.truncate(1);
    paint(&mut after);
    assert_eq!(compare_before_appended_text(&before, &after).unwrap(), 2);

    let mut one_page = before.clone();
    one_page.pages.truncate(1);
    one_page.rasters.truncate(1);
    assert!(compare_before_appended_text(&one_page, &after)
        .unwrap_err()
        .contains("Missing original earlier-page raster"));
    after.rasters[1].pixels[0] = 0;
    assert!(compare_before_appended_text(&before, &after)
        .unwrap_err()
        .contains("earlier page"));

    after.glyphs[0].page = 0;
    assert_eq!(compare_before_appended_text(&before, &after).unwrap(), 0);
    after.glyphs[0].target = false;
    assert!(compare_before_appended_text(&before, &after)
        .unwrap_err()
        .contains("Missing appended text target"));
}

#[test]
fn a_rounded_probe_allows_faint_glyph_edges_and_nothing_else() {
    let mut plain = baseline();
    for glyph in &mut plain.glyphs { glyph.target = false; }
    let marked = baseline();
    compare_rounded_inline_probe(&plain, &marked).unwrap();
    let change = |x: usize, y: usize, value: u8| {
        let mut changed = marked.clone();
        let raster = &mut changed.rasters[0];
        let offset = y * raster.stride + x * raster.channels;
        raster.pixels[offset] = value;
        compare_rounded_inline_probe(&plain, &changed)
    };
    // One pixel left of either glyph is a smoothed edge. Paper is not.
    change(19, 21, 200).unwrap();
    change(99, 21, 200).unwrap();
    assert!(change(19, 21, 120).is_err(), "a dark change is new ink");
    assert!(change(60, 80, 254).is_err(), "blank paper must stay equal");
    let mut shifted = marked.clone();
    shifted.glyphs[1].bounds.x += 0.05;
    assert!(compare_rounded_inline_probe(&plain, &shifted).is_err());
    let mut renamed = marked;
    renamed.glyphs[0].text = "B".into();
    assert!(compare_rounded_inline_probe(&plain, &renamed).is_err());
}
