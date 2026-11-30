use super::{
    match_graphics, match_pages, require, validate, Inspection, Raster, Rect, Result, EPSILON,
};

/// Compare the selected page with a trusted rule-free TeX box. TeX can adjust
/// horizontal font expansion and rounding on the same row when it boxes a word.
/// The caller separately proves that disabling the styled PDF's attributed
/// rule produces the exact reference raster and that link destinations agree.
pub fn compare_inline_underline_reference(
    plain: &Inspection,
    reference: &Inspection,
) -> Result<()> {
    validate(plain)?;
    validate(reference)?;
    require(
        plain.pages.len() == 1,
        "Expected one page for underline rounding verification",
    )?;
    match_pages(plain, reference, true)?;
    match_graphics(plain, reference)?;
    require(
        plain.glyphs.len() == reference.glyphs.len(),
        "Underline changed the glyph count",
    )?;
    let (old, new) = (&plain.rasters[0], &reference.rasters[0]);
    require(
        old.same_format(new),
        "Underline changed the raster configuration",
    )?;

    // Record both ends of each rectangle on its first and last scanlines. This
    // bounds the work even when many glyph rectangles overlap a large graphic.
    let mut events = Vec::new();
    let mut saw_target = false;
    let horizontal_limit = 0.25_f64.min(0.5 / old.scale);
    for (before, after) in plain.glyphs.iter().zip(&reference.glyphs) {
        require(
            before.text == after.text && before.target == after.target,
            "Underline changed glyph identity, order, or source ownership",
        )?;
        let (a, b) = (before.bounds, after.bounds);
        saw_target |= before.target;
        if !before.target {
            require(
                a.near(b, EPSILON),
                "Underline moved text outside the selected passage",
            )?;
            add_edges(&mut events, a, old, Region::Protected);
        } else if !a.near(b, EPSILON) {
            require(
                (a.y - b.y).abs() <= EPSILON
                    && (a.height - b.height).abs() <= EPSILON
                    && (a.x - b.x).abs() <= horizontal_limit
                    && ((a.x + a.width) - (b.x + b.width)).abs() <= horizontal_limit,
                "Underline moved a glyph beyond horizontal rounding",
            )?;
            add_edges(&mut events, a, old, Region::Moving);
            add_edges(&mut events, b, old, Region::Moving);
        }
    }
    require(saw_target, "Expected a source-backed underline passage")?;
    for graphic in &plain.graphics {
        add_edges(&mut events, graphic.bounds, old, Region::Protected);
    }
    compare_pixels(old, new, &mut events)
}

#[derive(Clone, Copy)]
enum Region {
    Moving,
    Protected,
}

struct Edge {
    row: usize,
    left: usize,
    right: usize,
    region: Region,
    delta: i32,
}

fn add_edges(events: &mut Vec<Edge>, rect: Rect, raster: &Raster, region: Region) {
    // One device pixel admits antialiasing at the glyph edge. Give other text
    // and graphics the same protection when their bounds touch that margin.
    let left = ((rect.x * raster.scale).floor() as usize).saturating_sub(1);
    let top = ((rect.y * raster.scale).floor() as usize).saturating_sub(1);
    let right = (((rect.x + rect.width) * raster.scale).ceil() as usize + 1).min(raster.width);
    let bottom = (((rect.y + rect.height) * raster.scale).ceil() as usize + 1).min(raster.height);
    events.push(Edge {
        row: top,
        left,
        right,
        region,
        delta: 1,
    });
    events.push(Edge {
        row: bottom,
        left,
        right,
        region,
        delta: -1,
    });
}

fn compare_pixels(old: &Raster, new: &Raster, events: &mut [Edge]) -> Result<()> {
    events.sort_unstable_by_key(|edge| edge.row);
    let mut edges = events.iter().peekable();
    let mut moving = vec![0i32; old.width + 1];
    let mut protected = vec![0i32; old.width + 1];
    for y in 0..old.height {
        while let Some(edge) = edges.next_if(|edge| edge.row == y) {
            let counts = match edge.region {
                Region::Moving => &mut moving,
                Region::Protected => &mut protected,
            };
            counts[edge.left] += edge.delta;
            counts[edge.right] -= edge.delta;
        }
        let row = y * old.stride..y * old.stride + old.width * old.channels;
        let (a, b) = (&old.pixels[row.clone()], &new.pixels[row]);
        if a == b {
            continue;
        }
        let (mut inside_glyph, mut inside_other_paint) = (0, 0);
        for (x, (p, q)) in a
            .chunks_exact(old.channels)
            .zip(b.chunks_exact(old.channels))
            .enumerate()
        {
            inside_glyph += moving[x];
            inside_other_paint += protected[x];
            require(
                p == q || (inside_glyph > 0 && inside_other_paint == 0),
                "Underline changed pixels outside the shifted text",
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::verification::{Glyph, Graphic, Page};

    fn page() -> Inspection {
        let bounds = Rect {
            x: 4.0,
            y: 2.0,
            width: 2.0,
            height: 3.0,
        };
        Inspection {
            pages: vec![Page {
                width: 12.0,
                height: 8.0,
                crop: [0.0, 0.0, 12.0, 8.0],
                rotation: 0,
                annotations: 0,
            }],
            glyphs: vec![Glyph {
                text: "A".into(),
                page: 0,
                bounds,
                target: true,
            }],
            graphics: vec![],
            rasters: vec![Raster {
                width: 24,
                height: 16,
                scale: 2.0,
                channels: 3,
                stride: 76,
                pixels: vec![255; 76 * 16],
            }],
        }
    }

    fn paint(page: &mut Inspection, x: usize, y: usize) {
        let raster = &mut page.rasters[0];
        raster.pixels[y * raster.stride + x * raster.channels] = 10;
    }

    #[test]
    fn only_subpixel_horizontal_adjustments_of_proven_glyphs_may_repaint() {
        let plain = page();
        let mut adjusted = plain.clone();
        adjusted.glyphs[0].bounds.x += 0.085;
        adjusted.glyphs[0].bounds.width -= 0.021;
        paint(&mut adjusted, 10, 6);
        adjusted.rasters[0].pixels[72] = 0; // stride padding
        compare_inline_underline_reference(&plain, &adjusted).unwrap();
        for (x, y) in [(2, 6), (20, 6), (10, 1), (10, 12)] {
            let mut outside = adjusted.clone();
            paint(&mut outside, x, y);
            assert!(compare_inline_underline_reference(&plain, &outside).is_err());
        }
        let mut unshifted = adjusted.clone();
        unshifted.glyphs[0].bounds = plain.glyphs[0].bounds;
        assert!(compare_inline_underline_reference(&plain, &unshifted).is_err());
        for (dx, dy, width) in [(0.3, 0.0, 0.0), (0.0, 0.01, 0.0), (0.0, 0.0, 0.4)] {
            let mut excessive = plain.clone();
            excessive.glyphs[0].bounds.x += dx;
            excessive.glyphs[0].bounds.y += dy;
            excessive.glyphs[0].bounds.width += width;
            assert!(compare_inline_underline_reference(&plain, &excessive).is_err());
        }
    }

    #[test]
    fn a_shifted_glyph_cannot_hide_changes_to_overlapping_text_or_graphics() {
        for protect_graphic in [false, true] {
            let mut plain = page();
            let bounds = Rect {
                x: 5.5,
                y: 2.0,
                width: 1.0,
                height: 2.0,
            };
            if protect_graphic {
                plain.graphics.push(Graphic {
                    kind: 2,
                    page: 0,
                    bounds,
                });
            } else {
                plain.glyphs.push(Glyph {
                    text: "B".into(),
                    page: 0,
                    bounds,
                    target: false,
                });
            }
            let mut adjusted = plain.clone();
            adjusted.glyphs[0].bounds.x += 0.1;
            paint(&mut adjusted, 8, 6);
            compare_inline_underline_reference(&plain, &adjusted).unwrap();
            paint(&mut adjusted, 11, 6);
            assert!(compare_inline_underline_reference(&plain, &adjusted).is_err());
        }
    }
}
