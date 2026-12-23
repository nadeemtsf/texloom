//! Same-renderer displacement comparison, independent of the UI and source planner.
//!
//! Evidence must come from a trusted inspector. In particular `target` is a
//! provenance assertion, not a client-supplied selection rectangle. This module
//! is supplied by the native document gate from a checked isolated inspector;
//! a bare comparison result is not itself document-commit authorization.
use std::{borrow::Cow, collections::BTreeMap};

mod underline_reference;
pub use underline_reference::compare_inline_underline_reference;

/// Recognize glyphs that can serve as ordinary list bullets in TeX PDFs.
/// PDFium decodes the default pdfLaTeX Computer Modern bullet as U+0088.
/// Callers also verify the tagged position and preserve the glyph identity.
pub fn is_supported_bullet_label(value: char) -> bool {
    matches!(value, '•' | '·' | '∙' | '‧' | '▪' | '◦' | '–' | '−' | '∗' | '\u{0088}')
}

pub type Result<T> = std::result::Result<T, &'static str>;

pub fn rtl_codepoint(ch: char) -> bool {
    matches!(ch, '\u{0590}'..='\u{08ff}' | '\u{fb1d}'..='\u{fdff}' | '\u{fe70}'..='\u{feff}')
}

pub fn rtl_letter(ch: char) -> bool {
    ch.is_alphabetic() && rtl_codepoint(ch) && !rtl_mark(ch)
}

pub fn rtl_mark(ch: char) -> bool {
    matches!(ch,
        '\u{034f}' | '\u{0591}'..='\u{05bd}' | '\u{05bf}' | '\u{05c1}'..='\u{05c2}'
        | '\u{05c4}'..='\u{05c5}' | '\u{05c7}' | '\u{0610}'..='\u{061a}'
        | '\u{064b}'..='\u{065f}' | '\u{0670}')
}
const EPSILON: f64 = 0.000001;
const NEIGHBOR_TOLERANCE: f64 = 0.02;
const TARGET_TOLERANCE: f64 = 0.25;
const MAX_PIXELS: usize = 64_000_000;

#[derive(Clone, Copy, Debug)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
impl Rect {
    fn finite(self) -> bool {
        [self.x, self.y, self.width, self.height]
            .iter()
            .all(|v| v.is_finite())
            && self.width >= 0.0
            && self.height >= 0.0
    }
    fn translated(self, dx: f64, dy: f64) -> Self {
        Self {
            x: self.x + dx,
            y: self.y + dy,
            ..self
        }
    }
    fn near(self, other: Self, tolerance: f64) -> bool {
        [
            (self.x, other.x),
            (self.y, other.y),
            (self.width, other.width),
            (self.height, other.height),
        ]
        .iter()
        .all(|(a, b)| (a - b).abs() <= tolerance)
    }
    fn intersects(self, other: Self) -> bool {
        self.x < other.x + other.width
            && self.x + self.width > other.x
            && self.y < other.y + other.height
            && self.y + self.height > other.y
    }
}
#[derive(Clone, Debug)]
pub struct Page {
    pub width: f64,
    pub height: f64,
    pub crop: [f64; 4],
    pub rotation: i32,
    pub annotations: usize,
}
#[derive(Clone, Debug)]
pub struct Glyph {
    pub text: String,
    /// Zero-based physical page. Geometry is top-left PDF bp, never CSS pixels.
    pub page: usize,
    pub bounds: Rect,
    pub target: bool,
}
#[derive(Clone, Debug)]
pub struct Graphic {
    pub kind: i32,
    pub page: usize,
    pub bounds: Rect,
}
#[derive(Clone, Debug)]
pub struct Raster<P = Vec<u8>> {
    pub width: usize,
    pub height: usize,
    pub stride: usize,
    pub channels: usize,
    pub scale: f64,
    /// The inspector must render onto opaque white, with identical settings.
    pub pixels: P,
}
impl<P> Raster<P> {
    fn same_format(&self, other: &Self) -> bool {
        self.width == other.width
            && self.height == other.height
            && self.stride == other.stride
            && self.channels == other.channels
            && self.scale == other.scale
    }
}
/// SHA-256 over the visible bytes of each row, excluding stride padding.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RasterDigest(pub(crate) String);
impl RasterDigest {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug)]
pub struct Inspection<P = Vec<u8>> {
    pub pages: Vec<Page>,
    pub glyphs: Vec<Glyph>,
    pub graphics: Vec<Graphic>,
    pub rasters: Vec<Raster<P>>,
}
#[derive(Clone, Copy, Debug)]
pub enum Operation {
    Identity,
    Displace { dx: f64, dy: f64 },
}
#[derive(Debug)]
pub struct Verified {
    pub glyphs: usize,
    pub target_glyphs: usize,
    pub pixels: usize,
    pub max_geometry_error_bp: f64,
}
fn require(ok: bool, reason: &'static str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(reason)
    }
}
fn inside(r: Rect, p: &Page) -> bool {
    r.finite()
        && r.x >= -EPSILON
        && r.y >= -EPSILON
        && r.x + r.width <= p.width + EPSILON
        && r.y + r.height <= p.height + EPSILON
}
pub fn validate(view: &Inspection) -> Result<usize> {
    validate_with(view, |raster, length| raster.pixels.len() == length)
}
pub(crate) fn validate_digests(view: &Inspection<RasterDigest>) -> Result<usize> {
    validate_with(view, |_, _| true)
}
fn validate_with<P>(
    view: &Inspection<P>,
    raster_length_matches: impl Fn(&Raster<P>, usize) -> bool,
) -> Result<usize> {
    require(
        !view.pages.is_empty() && view.pages.len() <= 20 && view.rasters.len() == view.pages.len(),
        "Invalid page/raster count",
    )?;
    require(
        view.glyphs.len() <= 50_000 && view.graphics.len() <= 10_000,
        "Inspection exceeds object budget",
    )?;
    let mut pixels = 0usize;
    for (p, r) in view.pages.iter().zip(&view.rasters) {
        require(
            p.width.is_finite()
                && p.height.is_finite()
                && p.width > 0.0
                && p.height > 0.0
                && p.width <= 14_400.0
                && p.height <= 14_400.0,
            "Invalid page dimensions",
        )?;
        require(
            p.rotation == 0
                && p.crop.iter().all(|n| n.is_finite())
                && p.crop
                    .iter()
                    .zip([0.0, 0.0, p.width, p.height])
                    .all(|(a, b)| (a - b).abs() <= EPSILON),
            "Crop or rotation requires a coordinate adapter",
        )?;
        require(
            p.annotations <= 10_000,
            "Excessive annotation count",
        )?;
        require(
            r.scale.is_finite() && r.scale > 0.0 && r.scale <= 4.0 && [3, 4].contains(&r.channels),
            "Unsupported raster format",
        )?;
        require(
            (r.width as f64 - p.width * r.scale).abs() <= 1.0
                && (r.height as f64 - p.height * r.scale).abs() <= 1.0,
            "Raster dimensions do not match page",
        )?;
        let count = r
            .width
            .checked_mul(r.height)
            .ok_or("Raster budget overflow")?;
        require(
            count > 0 && count <= 16_000_000,
            "Page exceeds raster budget",
        )?;
        pixels = pixels.checked_add(count).ok_or("Raster budget overflow")?;
        require(pixels <= MAX_PIXELS, "Document exceeds raster budget")?;
        require(
            r.width
                .checked_mul(r.channels)
                .is_some_and(|n| r.stride >= n)
                && r.stride.checked_mul(r.height).is_some_and(|length| raster_length_matches(r, length)),
            "Truncated or invalid raster buffer",
        )?;
    }
    for g in &view.glyphs {
        require(
            !g.text.trim().is_empty()
                && g.text.len() <= 64
                && view.pages.get(g.page).is_some_and(|p| inside(g.bounds, p))
                && g.bounds.width > 0.0
                && g.bounds.height > 0.0,
            "Invalid glyph evidence",
        )?;
    }
    for g in &view.graphics {
        require(
            view.pages.get(g.page).is_some_and(|p| inside(g.bounds, p)),
            "Invalid graphic evidence",
        )?;
    }
    Ok(pixels)
}
type Key<'a> = (&'a str, usize, bool);
fn groups<P>(view: &Inspection<P>) -> BTreeMap<Key<'_>, Vec<usize>> {
    let mut groups = BTreeMap::new();
    for (i, g) in view.glyphs.iter().enumerate() {
        groups
            .entry((g.text.as_str(), g.page, g.target))
            .or_insert_with(Vec::new)
            .push(i);
    }
    groups
}
fn match_glyphs(a: &Inspection, b: &Inspection, dx: f64, dy: f64, identity: bool) -> Result<f64> {
    match_glyphs_with_budget(a,b,dx,dy,identity,false)
}
fn match_glyphs_with_budget<P>(a: &Inspection<P>, b: &Inspection<P>, dx: f64, dy: f64, identity: bool, per_page: bool) -> Result<f64> {
    require(a.glyphs.len() == b.glyphs.len(), "Glyph count changed")?;
    if per_page&&identity&&a.glyphs.iter().zip(&b.glyphs).all(|(old,new)|
        old.text==new.text&&old.page==new.page&&old.target==new.target&&old.bounds.near(new.bounds,0.0)) {
        return Ok(0.0);
    }
    let old = groups(a);
    let new = groups(b);
    let mut costs = vec![0usize;if per_page{a.pages.len()}else{1}];
    require(
        old.keys().eq(new.keys()),
        "Text, page or target identity changed",
    )?;
    let mut max_error = 0.0f64;
    for (key, before) in &old {
        let after = &new[key];
        require(before.len() == after.len(), "Glyph multiplicity changed")?;
        let page=if per_page{key.1}else{0};
        costs[page] = costs[page]
            .checked_add(
                before
                    .len()
                    .checked_mul(after.len())
                    .ok_or("Matching budget overflow")?,
            )
            .ok_or("Matching budget overflow")?;
        require(costs[page] <= 2_000_000, "Ambiguous text exceeds matching budget")?;
        let mut remaining = after.clone();
        for &i in before {
            let g = &a.glyphs[i];
            let expected = if g.target {
                g.bounds.translated(dx, dy)
            } else {
                g.bounds
            };
            let tolerance = if identity {
                NEIGHBOR_TOLERANCE
            } else if g.target {
                TARGET_TOLERANCE
            } else {
                NEIGHBOR_TOLERANCE
            };
            let matches: Vec<_> = remaining
                .iter()
                .copied()
                .filter(|j| expected.near(b.glyphs[*j].bounds, tolerance))
                .collect();
            let &j = matches
                .first()
                .ok_or("Target or neighbor has no match at its expected position")?;
            require(
                matches
                    .iter()
                    .all(|n| b.glyphs[*n].bounds.near(b.glyphs[j].bounds, EPSILON)),
                "Ambiguous glyph correspondence",
            )?;
            let next = b.glyphs[j].bounds;
            for delta in [
                next.x - expected.x,
                next.y - expected.y,
                next.width - expected.width,
                next.height - expected.height,
            ] {
                max_error = max_error.max(delta.abs());
            }
            remaining.retain(|n| *n != j);
        }
    }
    Ok(max_error)
}
fn match_graphics<P>(a: &Inspection<P>, b: &Inspection<P>) -> Result<()> {
    require(
        a.graphics.len() == b.graphics.len(),
        "Non-text object count changed",
    )?;
    require(
        a.graphics
            .len()
            .checked_mul(b.graphics.len())
            .is_some_and(|n| n <= 2_000_000),
        "Non-text matching budget exceeded",
    )?;
    let mut remaining: Vec<_> = (0..b.graphics.len()).collect();
    for old in &a.graphics {
        let position = remaining
            .iter()
            .position(|j| {
                let new = &b.graphics[*j];
                old.kind == new.kind && old.page == new.page && old.bounds.near(new.bounds, EPSILON)
            })
            .ok_or("Non-text object changed")?;
        remaining.swap_remove(position);
    }
    Ok(())
}
#[derive(Clone, Copy)]
struct Window {
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
}
fn window(bounds: Rect, r: &Raster) -> Result<Window> {
    let x0 = (bounds.x * r.scale).floor() - 1.0;
    let y0 = (bounds.y * r.scale).floor() - 1.0;
    let x1 = ((bounds.x + bounds.width) * r.scale).ceil() + 1.0;
    let y1 = ((bounds.y + bounds.height) * r.scale).ceil() + 1.0;
    require(
        x0 >= 0.0 && y0 >= 0.0 && x1 <= r.width as f64 && y1 <= r.height as f64,
        "Target raster leaves page",
    )?;
    Ok(Window {
        x0: x0 as usize,
        y0: y0 as usize,
        x1: x1 as usize,
        y1: y1 as usize,
    })
}
fn isolated(w: Window, page: usize, raster: &Raster, a: &Inspection, b: &Inspection) -> Result<()> {
    let mask = Rect {
        x: w.x0 as f64 / raster.scale,
        y: w.y0 as f64 / raster.scale,
        width: (w.x1 - w.x0) as f64 / raster.scale,
        height: (w.y1 - w.y0) as f64 / raster.scale,
    };
    for view in [a, b] {
        require(
            !view
                .glyphs
                .iter()
                .any(|g| g.page == page && !g.target && mask.intersects(g.bounds)),
            "Target raster overlaps unselected text",
        )?;
        require(
            !view
                .graphics
                .iter()
                .any(|g| g.page == page && mask.intersects(g.bounds)),
            "Target raster overlaps a non-text object",
        )?;
    }
    Ok(())
}
/// Fail closed for unsupported coordinates, annotations, overlap, fractional
/// raster shifts or bounded-resource exhaustion. No tolerances are supplied by
/// the frontend. Identity requires complete same-renderer pixel equality.
pub fn compare(a: &Inspection, b: &Inspection, operation: Operation) -> Result<Verified> {
    compare_impl(a,b,operation,None)
}

/// Compare physical pages before both independently marked edit positions and
/// return the number of verified pages for other checks on the same prefix.
pub fn compare_before_text_reflow(a: &Inspection, b: &Inspection) -> Result<usize> {
    let old_page = first_text_target_page(a).ok_or("Missing original text reflow target")?;
    let new_page = first_text_target_page(b).ok_or("Missing candidate text reflow target")?;
    let prefix = old_page.min(new_page);
    compare_earlier_rasters(a, b, prefix)?;
    Ok(prefix)
}

/// An appended paragraph has no original mark. Its proved candidate page
/// alone bounds the physical pages that must already exist unchanged. Return
/// the number of verified earlier pages for other checks on the same prefix.
pub fn compare_before_appended_text(a: &Inspection, b: &Inspection) -> Result<usize> {
    let prefix = first_text_target_page(b).ok_or("Missing appended text target")?;
    compare_earlier_rasters(a, b, prefix)?;
    Ok(prefix)
}

fn first_text_target_page(view: &Inspection) -> Option<usize> {
    view.glyphs.iter().filter(|glyph| glyph.target).map(|glyph| glyph.page).min()
}

/// Compare visible pages rendered by the same inspector, ignoring row padding.
pub fn same_raster_appearance(before: &Inspection, after: &Inspection) -> Result<bool> {
    validate(before)?;
    validate(after)?;
    Ok(before.rasters.len() == after.rasters.len()
        && before.rasters.iter().zip(&after.rasters).all(|(old, new)| {
            old.width == new.width
                && old.height == new.height
                && old.channels == new.channels
                && old.scale == new.scale
                && visible_rows_match(old, new)
        }))
}

fn visible_rows_match(old: &Raster, new: &Raster) -> bool {
    let row_bytes = old.width * old.channels;
    old.pixels
        .chunks_exact(old.stride)
        .zip(new.pixels.chunks_exact(new.stride))
        .all(|(old_row, new_row)| old_row[..row_bytes] == new_row[..row_bytes])
}

/// Reordering may translate a paragraph vertically on its original page.
/// A paragraph entering or leaving the heading's first slot can reflow if its
/// first glyph changes indentation. The caller must check that the two
/// paragraphs exchanging that slot have opposite indentation changes.
pub fn verify_reordered_glyph_geometry(
    before: &Inspection,
    after: &Inspection,
    changes_heading_slot: bool,
) -> Result<f64> {
    let mut old = before.glyphs.iter().filter(|glyph| glyph.target).peekable();
    let mut new = after.glyphs.iter().filter(|glyph| glyph.target).peekable();
    let baseline = old.peek().ok_or("Missing original reorder glyphs")?;
    let candidate = new.peek().ok_or("Missing candidate reorder glyphs")?;
    let vertical_shift = candidate.bounds.y - baseline.bounds.y;
    let indent_shift = candidate.bounds.x - baseline.bounds.x;
    let allows_reflow = changes_heading_slot && indent_shift.abs() > NEIGHBOR_TOLERANCE;

    for original in old {
        let candidate = new.next().ok_or("Reordering omitted a marked glyph")?;
        let geometry_matches = if allows_reflow {
            (original.bounds.width - candidate.bounds.width).abs() <= NEIGHBOR_TOLERANCE
                && (original.bounds.height - candidate.bounds.height).abs() <= NEIGHBOR_TOLERANCE
        } else {
            original.bounds.translated(0.0, vertical_shift).near(candidate.bounds, NEIGHBOR_TOLERANCE)
        };
        require(
            original.page == candidate.page && geometry_matches,
            "Reordering changed the marked paragraph layout",
        )?;
    }
    require(new.next().is_none(), "Reordering added a marked glyph")?;
    Ok(indent_shift)
}

pub fn verify_reordered_heading_indents(leaving: f64, entering: f64) -> Result<()> {
    require(
        leaving >= -NEIGHBOR_TOLERANCE
            && entering <= NEIGHBOR_TOLERANCE
            && (leaving + entering).abs() <= NEIGHBOR_TOLERANCE,
        "The exchanged heading paragraphs disagree on indentation",
    )
}

/// A same-page reorder permits paint changes only on the selected page.
pub fn compare_outside_reorder_page(before: &Inspection, after: &Inspection, target_page: usize) -> Result<()> {
    validate(before)?;
    validate(after)?;
    require(
        before.rasters.len() == after.rasters.len() && target_page < before.rasters.len(),
        "Reordering changed the PDF page count",
    )?;
    for (page, (old, new)) in before.rasters.iter().zip(&after.rasters).enumerate() {
        if page != target_page {
            require(
                old.same_format(new) && visible_rows_match(old, new),
                "Reordering changed the appearance of an unrelated PDF page",
            )?;
        }
    }
    Ok(())
}

fn compare_earlier_rasters(a: &Inspection, b: &Inspection, prefix: usize) -> Result<()> {
    if prefix == 0 {
        return Ok(());
    }
    validate(a)?;
    validate(b)?;
    let old_pages = a.rasters.get(..prefix).ok_or("Missing original earlier-page raster")?;
    let new_pages = b.rasters.get(..prefix).ok_or("Missing candidate earlier-page raster")?;
    for (old, new) in old_pages.iter().zip(new_pages) {
        require(
            old.same_format(new) && visible_rows_match(old, new),
            "Text reflow changed raster appearance on an earlier page",
        )?;
    }
    Ok(())
}
/// The inline caller compares sealed link evidence before the usual
/// geometry and visible-raster digest comparison of the same page window.
pub fn compare_inline_probe(a: &Inspection<RasterDigest>, b: &Inspection<RasterDigest>) -> Result<Verified> {
    let pixels = validate_digests(a)?;
    validate_digests(b)?;
    match_pages(a, b, true)?;
    let max_geometry_error_bp = match_glyphs_with_budget(a, b, 0.0, 0.0, true, true)?;
    match_graphics(a, b)?;
    for (old, new) in a.rasters.iter().zip(&b.rasters) {
        require(old.same_format(new), "Raster configuration changed")?;
        require(old.pixels == new.pixels, "Raster appearance changed beyond the exact operation")?;
    }
    Ok(Verified {
        glyphs: a.glyphs.len(),
        target_glyphs: a.glyphs.iter().filter(|g| g.target).count(),
        pixels,
        max_geometry_error_bp,
    })
}

/// xdvipdfmx rounds a text position again after each special. A marker inside
/// a line can therefore move this and later glyphs by a fraction of a pixel.
/// Every glyph must still match by text and position. Only faint edge pixels
/// of those glyphs may differ; rules, images and blank paper must be equal.
pub fn compare_rounded_inline_probe(plain: &Inspection, marked: &Inspection) -> Result<()> {
    const MAX_EDGE_CHANGE: u8 = 96;
    validate(plain)?;
    validate(marked)?;
    match_pages(plain, marked, true)?;
    let mut unmarked = marked.clone();
    for glyph in &mut unmarked.glyphs { glyph.target = false; }
    match_glyphs_with_budget(plain, &unmarked, 0.0, 0.0, true, true)?;
    match_graphics(plain, marked)?;
    for (page, (old, new)) in plain.rasters.iter().zip(&marked.rasters).enumerate() {
        require(old.same_format(new), "Raster configuration changed")?;
        let mut ink = vec![false; old.width * old.height];
        for glyph in plain.glyphs.iter().filter(|glyph| glyph.page == page) {
            // Ink smoothing can reach a pixel beyond the measured box.
            let edge = |value: f64, limit: usize| (value.max(0.0) as usize).min(limit);
            let Rect { x, y, width, height } = glyph.bounds;
            let (left, right) = (edge((x * old.scale).floor() - 2.0, old.width),
                edge(((x + width) * old.scale).ceil() + 2.0, old.width));
            for row in edge((y * old.scale).floor() - 2.0, old.height)
                ..edge(((y + height) * old.scale).ceil() + 2.0, old.height)
            {
                ink[row * old.width + left..row * old.width + right].fill(true);
            }
        }
        for y in 0..old.height {
            let start = y * old.stride;
            let end = start + old.width * old.channels;
            let pixels = old.pixels[start..end].chunks_exact(old.channels)
                .zip(new.pixels[start..end].chunks_exact(old.channels));
            for (x, (before, after)) in pixels.enumerate() {
                require(
                    before == after || ink[y * old.width + x] && before.iter().zip(after)
                        .all(|(a, b)| a.abs_diff(*b) <= MAX_EDGE_CHANGE),
                    "Raster appearance changed beyond the exact operation",
                )?;
            }
        }
    }
    Ok(())
}

/// Verify the difference between the ordinary pages and an independently
/// rendered copy of the styled page with its one attributed rule disabled.
pub fn compare_inline_rule(
    plain: &Inspection<RasterDigest>,
    mut styled: Inspection<RasterDigest>,
    rule: &Graphic,
    without_rule_sha256: &str,
) -> Result<()> {
    validate_digests(&styled)?;
    require(rule.kind == 2, "The marked underline is not a path")?;
    let matches_rule = |item: &Graphic| {
        item.page == rule.page && item.kind == rule.kind && item.bounds.near(rule.bounds, EPSILON)
    };
    let position = styled.graphics.iter().position(matches_rule).ok_or("The marked underline is missing")?;
    styled.graphics.swap_remove(position);
    require(!styled.graphics.iter().any(matches_rule), "The marked underline overlaps duplicate paint")?;
    let raster = styled.rasters.get_mut(rule.page).ok_or("The underline page is missing")?;
    require(raster.pixels.as_str() != without_rule_sha256, "This underline did not change the appearance")?;
    raster.pixels = RasterDigest(without_rule_sha256.to_owned());
    compare_inline_probe(plain, &styled).map(|_| ())
}

/// `prediction` is a separately inspected baseline whose selected PDF text
/// objects were translated by the pinned worker. No candidate pixel is used to
/// construct it. Its original geometry and the complete resulting raster are
/// checked, including all pixels outside and within the target.
pub fn compare_prediction(a:&Inspection,b:&Inspection,dx:f64,dy:f64,prediction:&Inspection)->Result<Verified>{
    validate(prediction)?;
    require(a.pages.len()==prediction.pages.len(),"Prediction page count changed")?;
    match_glyphs(a,prediction,0.0,0.0,true)?;match_graphics(a,prediction)?;
    for (p,q) in a.pages.iter().zip(&prediction.pages){require(p.width==q.width&&p.height==q.height&&p.crop==q.crop&&p.rotation==q.rotation&&p.annotations==q.annotations,"Prediction page geometry changed")?;}
    compare_impl(a,b,Operation::Displace{dx,dy},Some(prediction))
}
fn compare_impl(a: &Inspection, b: &Inspection, operation: Operation,prediction:Option<&Inspection>) -> Result<Verified> {
    let pixels = validate(a)?;
    validate(b)?;
    match_pages(a, b, false)?;
    let (dx, dy, identity) = match operation {
        Operation::Identity => (0.0, 0.0, true),
        Operation::Displace { dx, dy } => (dx, dy, false),
    };
    require(
        dx.is_finite() && dy.is_finite() && dx.abs() <= 2_000.0 && dy.abs() <= 2_000.0,
        "Invalid displacement",
    )?;
    let targets: Vec<_> = a
        .glyphs
        .iter()
        .enumerate()
        .filter(|(_, g)| g.target)
        .map(|(i, _)| i)
        .collect();
    require(
        identity || !targets.is_empty(),
        "Target identity is missing",
    )?;
    if !identity {
        require(
            targets
                .iter()
                .all(|i| a.glyphs[*i].page == a.glyphs[targets[0]].page),
            "Target crosses physical pages",
        )?;
    }
    let max_geometry_error_bp = match_glyphs(a,b,dx,dy,identity)?;
    match_graphics(a, b)?;
    let object_count = a.glyphs.len() + b.glyphs.len() + a.graphics.len() + b.graphics.len();
    require(
        identity
            || targets
                .len()
                .checked_mul(object_count)
                .and_then(|n| n.checked_mul(2))
                .is_some_and(|n| n <= 20_000_000),
        "Target isolation budget exceeded",
    )?;
    for (page, (old, new)) in a.rasters.iter().zip(&b.rasters).enumerate() {
        require(old.same_format(new), "Raster configuration changed")?;
        let pixels = if let Some(prediction) = prediction {
            let raster = &prediction.rasters[page];
            require(
                raster.same_format(old),
                "Prediction raster configuration changed",
            )?;
            &raster.pixels
        } else {
            &old.pixels
        };
        let mut expected = Cow::Borrowed(pixels.as_slice());
        if !identity && targets.iter().any(|i| a.glyphs[*i].page == page) {
            if prediction.is_some(){
                for i in &targets {let glyph=&a.glyphs[*i];if glyph.page!=page{continue}let w=window(glyph.bounds,old)?;let d=window(glyph.bounds.translated(dx,dy),old)?;isolated(w,page,old,a,b)?;isolated(d,page,old,a,b)?;}
            }else{
            let shift_x = dx * old.scale;
            let shift_y = dy * old.scale;
            require(
                (shift_x - shift_x.round()).abs() <= EPSILON
                    && (shift_y - shift_y.round()).abs() <= EPSILON,
                "Fractional-pixel appearance needs a separate adapter",
            )?;
            let (sx, sy) = (shift_x.round() as isize, shift_y.round() as isize);
            let mut windows = Vec::new();
            let mut work = 0usize;
            for i in &targets {
                let glyph = &a.glyphs[*i];
                if glyph.page != page {
                    continue;
                }
                let w = window(glyph.bounds, old)?;
                require(
                    (w.x0 as isize) + sx >= 0
                        && (w.y0 as isize) + sy >= 0
                        && (w.x1 as isize) + sx <= old.width as isize
                        && (w.y1 as isize) + sy <= old.height as isize,
                    "Target raster leaves page",
                )?;
                let dest = Window {
                    x0: ((w.x0 as isize) + sx) as usize,
                    y0: ((w.y0 as isize) + sy) as usize,
                    x1: ((w.x1 as isize) + sx) as usize,
                    y1: ((w.y1 as isize) + sy) as usize,
                };
                isolated(w, page, old, a, b)?;
                isolated(dest, page, old, a, b)?;
                work = work
                    .checked_add((w.x1 - w.x0) * (w.y1 - w.y0))
                    .ok_or("Target raster budget overflow")?;
                require(work <= MAX_PIXELS, "Target raster budget exceeded")?;
                windows.push((w, dest));
            }
            // Reconstruct the entire expected image. Merely masking old/new
            // rectangles could accept duplicate ink left in the vacated area.
            // No other paint may intersect these windows; the worker must have
            // complete object coverage and render onto opaque white.
            let expected = expected.to_mut();
            for (w, _) in &windows {
                for y in w.y0..w.y1 {
                    expected[y * old.stride + w.x0 * old.channels
                        ..y * old.stride + w.x1 * old.channels]
                        .fill(255);
                }
            }
            for (w, d) in &windows {
                for offset in 0..w.y1 - w.y0 {
                    let from = (w.y0 + offset) * old.stride + w.x0 * old.channels;
                    let to = (d.y0 + offset) * old.stride + d.x0 * old.channels;
                    let length = (w.x1 - w.x0) * old.channels;
                    expected[to..to + length].copy_from_slice(&old.pixels[from..from + length]);
                }
            }
            }
        }
        for y in 0..old.height {
            let start = y * old.stride;
            let end = start + old.width * old.channels;
            require(
                expected[start..end] == new.pixels[start..end],
                "Raster appearance changed beyond the exact operation",
            )?;
        }
    }
    Ok(Verified {
        glyphs: a.glyphs.len(),
        target_glyphs: targets.len(),
        pixels,
        max_geometry_error_bp,
    })
}

fn match_pages<P>(a: &Inspection<P>, b: &Inspection<P>, checked_links: bool) -> Result<()> {
    require(a.pages.len() == b.pages.len(), "Page count changed")?;
    for (p, q) in a.pages.iter().zip(&b.pages) {
        if checked_links {
            require(p.annotations == q.annotations, "Annotations changed in the inline probe")?;
        } else {
            require(p.annotations == 0 && q.annotations == 0, "Annotations require a separate movement adapter")?;
        }
        require(
            (p.width - q.width).abs() <= EPSILON && (p.height - q.height).abs() <= EPSILON,
            "Page dimensions changed",
        )?;
    }
    Ok(())
}


#[cfg(test)]
mod inline_rule_tests {
    use super::*;

    fn rule() -> Graphic {
        Graphic {
            kind: 2,
            page: 0,
            bounds: Rect { x: 4.0, y: 9.0, width: 6.0, height: 0.5 },
        }
    }

    fn pair() -> (Inspection<RasterDigest>, Inspection<RasterDigest>) {
        let page = Page { width: 16.0, height: 14.0, crop: [0.0, 0.0, 16.0, 14.0],
            rotation: 0, annotations: 0 };
        let raster = Raster { width: 32, height: 28, stride: 100, channels: 3, scale: 2.0,
            pixels: RasterDigest("a".repeat(64)) };
        let plain = Inspection {
            pages: vec![page.clone(), page],
            glyphs: vec![Glyph {
                text: "Text".into(), page: 0, target: true,
                bounds: Rect { x: 4.0, y: 4.0, width: 6.0, height: 4.0 },
            }],
            graphics: vec![],
            rasters: vec![raster.clone(), raster],
        };
        let mut styled = plain.clone();
        styled.graphics.push(rule());
        styled.rasters[0].pixels = RasterDigest("b".repeat(64));
        (plain, styled)
    }

    #[test]
    fn underline_requires_one_attributed_visible_rule() {
        let (plain, mut styled) = pair();
        let original = plain.rasters[0].pixels.as_str();
        assert!(compare_inline_rule(&plain, styled.clone(), &rule(), original).is_ok());
        assert_eq!(compare_inline_probe(&plain, &styled).err(), Some("Non-text object count changed"));

        let mut wrong = rule();
        wrong.page = 1;
        assert_eq!(compare_inline_rule(&plain, styled.clone(), &wrong, original),
            Err("The marked underline is missing"));
        let mut duplicate = styled.clone();
        duplicate.graphics.push(rule());
        assert_eq!(compare_inline_rule(&plain, duplicate, &rule(), original),
            Err("The marked underline overlaps duplicate paint"));

        styled.rasters[0].pixels = plain.rasters[0].pixels.clone();
        assert_eq!(compare_inline_rule(&plain, styled, &rule(), original),
            Err("This underline did not change the appearance"));
    }

    #[test]
    fn underline_preserves_neighbor_geometry_and_exact_appearance() {
        let (plain, styled) = pair();
        let original = plain.rasters[0].pixels.as_str();
        let mut other_page = styled.clone();
        other_page.rasters[1].pixels = RasterDigest("c".repeat(64));
        assert_eq!(compare_inline_rule(&plain, other_page, &rule(), original),
            Err("Raster appearance changed beyond the exact operation"));

        let mut other_graphic = styled.clone();
        other_graphic.graphics.push(Graphic {
            kind: 2, page: 1, bounds: Rect { x: 4.0, y: 4.0, width: 6.0, height: 0.5 },
        });
        assert_eq!(compare_inline_rule(&plain, other_graphic, &rule(), original),
            Err("Non-text object count changed"));

        assert_eq!(compare_inline_rule(&plain, styled.clone(), &rule(), &"c".repeat(64)),
            Err("Raster appearance changed beyond the exact operation"));

        let mut altered_glyph = styled;
        altered_glyph.glyphs[0].bounds.x += 0.1;
        assert!(compare_inline_rule(&plain, altered_glyph, &rule(), original).is_err());
    }
}
