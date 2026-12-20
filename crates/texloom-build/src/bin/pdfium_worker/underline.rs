use super::{
    api::{Handle, Matrix, PageRect, Pdfium, Result},
    character_box, character_origin, check, rectangle,
};
use std::collections::BTreeSet;
use texloom_build::verification::{rtl_letter, rtl_mark};

// A nested marker at the start of an item can include TeX's generated
// label. Identify the prefix from the enclosing item's first glyphs.
// Keep label glyphs in the receipt so the host checks their paint.
pub fn list_label_chars(
    api: &Pdfium, text: Handle, chars: &[i32], marked: &[Handle],
) -> Result<Vec<i32>> {
    let marked: BTreeSet<_> = marked.iter().map(|pointer| *pointer as usize).collect();
    let mut glyphs = chars.iter().filter_map(|&index| {
        let object = unsafe { (api.FPDFText_GetTextObject)(text, index) } as usize;
        let value = char::from_u32(unsafe { (api.FPDFText_GetUnicode)(text, index) })?;
        marked.contains(&object).then_some((index, value))
    });
    let (first, value) = glyphs.next().ok_or("List proof has no first glyph")?;
    let mut label = vec![first];
    let mut right = character_box(api, text, first)?[2];
    if value.is_ascii_digit() {
        let mut period = false;
        for (index, value) in glyphs.by_ref().take(8) {
            check(value.is_ascii_digit() || value == '.', "Unsupported numbered list label")?;
            label.push(index);
            right = right.max(character_box(api, text, index)?[2]);
            if value == '.' {
                period = true;
                break;
            }
        }
        check(period, "Unsupported numbered list label")?;
    } else {
        check(
            texloom_build::verification::is_supported_bullet_label(value),
            "Unsupported bullet list label",
        )?;
    }
    let (first_body, _) = glyphs.next().ok_or("List proof has no body")?;
    check(character_box(api, text, first_body)?[0] > right, "List label overlaps its body")?;
    Ok(label)
}

// A direct pdfTeX literal splits a text-showing operator without resetting
// its text matrix. PDF font widths accumulated from the previous reset can
// put the visible run slightly off TeX's rule coordinates. The real report
// and included-file fixtures stay within half a pixel of the 2x verifier.
const ENDPOINT_TOLERANCE_BP: f64 = 0.25;
const GEOMETRY_ROUNDING_BP: f64 = 0.02;
// XeTeX's shaped ink can slightly overhang a matching glyph advance.
const RTL_INK_ROUNDING_BP: f64 = 0.04;

fn matrix(api: &Pdfium, object: Handle) -> Result<Matrix> {
    let mut matrix = Matrix::default();
    check(
        unsafe { (api.FPDFPageObj_GetMatrix)(object, &mut matrix) } != 0
            && [matrix.a, matrix.d, matrix.e, matrix.f]
                .into_iter()
                .all(f32::is_finite)
            && matrix.a > 0.0
            && matrix.d > 0.0
            && matrix.b == 0.0
            && matrix.c == 0.0,
        "Underline requires upright, axis-aligned paint",
    )?;
    Ok(matrix)
}

fn opaque_color(api: &Pdfium, object: Handle, stroke: bool) -> Result<[u32; 3]> {
    let query = if stroke {
        api.FPDFPageObj_GetStrokeColor
    } else {
        api.FPDFPageObj_GetFillColor
    };
    let (mut r, mut g, mut b, mut alpha) = (0, 0, 0, 0);
    check(
        unsafe { query(object, &mut r, &mut g, &mut b, &mut alpha) } != 0
            && alpha == 255
            && r <= 255
            && g <= 255
            && b <= 255
            && unsafe { (api.FPDFPageObj_HasTransparency)(object) } == 0,
        "Underline text and rule require opaque paint",
    )?;
    Ok([r, g, b])
}

pub struct Rule {
    pub object: Handle,
    bounds: [f64; 4],
    color: [u32; 3],
}

struct BaseGlyph {
    origin: [f64; 2],
    advance: [f64; 4],
}

impl Rule {
    pub fn overlaps(&self, other: &Self) -> bool {
        let [left, bottom, right, top] = self.bounds;
        let [other_left, other_bottom, other_right, other_top] = other.bounds;
        left < other_right && other_left < right && bottom < other_top && other_bottom < top
    }


    pub fn read(api: &Pdfium, object: Handle, page: [f64; 2]) -> Result<Self> {
        let (mut fill, mut stroke) = (0, 0);
        // The supported LaTeX engines emit a single horizontal butt-capped stroke.
        // PDFium's path object bounds include a stroke allowance on every edge.
        check(
            unsafe { (api.FPDFPath_GetDrawMode)(object, &mut fill, &mut stroke) } != 0
                && fill == 0
                && stroke != 0
                && unsafe { (api.FPDFPageObj_GetLineCap)(object) } == 0
                && unsafe { (api.FPDFPageObj_GetDashCount)(object) } == 0
                && unsafe { (api.FPDFPath_CountSegments)(object) } == 2,
            "Underline paint is not a single solid butt-capped stroke",
        )?;
        let matrix = matrix(api, object)?;
        let mut points = [[0.0; 2]; 2];
        for (index, point) in points.iter_mut().enumerate() {
            let segment = unsafe { (api.FPDFPath_GetPathSegment)(object, index as i32) };
            let (mut x, mut y) = (0.0, 0.0);
            check(
                !segment.is_null()
                    && unsafe { (api.FPDFPathSegment_GetType)(segment) }
                        == if index == 0 { 2 } else { 0 }
                    && unsafe { (api.FPDFPathSegment_GetClose)(segment) } == 0
                    && unsafe { (api.FPDFPathSegment_GetPoint)(segment, &mut x, &mut y) } != 0
                    && x.is_finite()
                    && y.is_finite(),
                "Underline path is not an open straight segment",
            )?;
            *point = [
                f64::from(matrix.a) * f64::from(x) + f64::from(matrix.e),
                f64::from(matrix.d) * f64::from(y) + f64::from(matrix.f),
            ];
        }
        let mut thickness = 0.0;
        check(
            unsafe { (api.FPDFPageObj_GetStrokeWidth)(object, &mut thickness) } != 0,
            "Missing underline stroke width",
        )?;
        let thickness = f64::from(thickness) * f64::from(matrix.d);
        let [[x0, y0], [x1, y1]] = points;
        let (left, right) = (x0.min(x1), x0.max(x1));
        let (bottom, top) = (y0 - thickness / 2.0, y0 + thickness / 2.0);
        check(
            y0 == y1
                && thickness > 0.0
                && thickness <= 0.5
                && right - left >= 3.0 * thickness
                && left >= 0.0
                && right <= page[0]
                && bottom >= 0.0
                && top <= page[1],
            "Underline stroke is not a thin horizontal rule inside the page",
        )?;
        Ok(Self {
            object,
            bounds: [left, bottom, right, top],
            color: opaque_color(api, object, true)?,
        })
    }

    pub fn verify_text(
        &self,
        api: &Pdfium,
        text: Handle,
        chars: &[i32],
        objects: &BTreeSet<usize>,
        list_label: &[i32],
    ) -> Result<()> {
        if list_label.is_empty() {
            let selected: Vec<_> = chars.iter().filter_map(|&index| {
                let object = unsafe { (api.FPDFText_GetTextObject)(text, index) } as usize;
                objects.contains(&object).then(|| {
                    let code = unsafe { (api.FPDFText_GetUnicode)(text, index) };
                    (index, object, char::from_u32(code).unwrap_or('\0'))
                })
            }).collect();
            if selected.iter().any(|&(_, _, ch)| rtl_letter(ch))
                && selected.iter().all(|&(_, _, ch)| rtl_letter(ch) || rtl_mark(ch))
            {
                return self.verify_rtl_text(api, text, chars, objects, &selected);
            }
        }
        let [left, _, right, top] = self.bounds;
        let mut baseline = None;
        let mut last = None;
        let mut bottom = f64::INFINITY;
        let mut seen = BTreeSet::new();
        let mut label_objects = BTreeSet::new();
        let mut ended = false;
        for &index in chars {
            let object = unsafe { (api.FPDFText_GetTextObject)(text, index) };
            if !objects.contains(&(object as usize)) {
                ended |= baseline.is_some();
                continue;
            }
            if list_label.contains(&index) {
                label_objects.insert(object as usize);
                continue;
            }
            let [x, y] = character_origin(api, text, index)?;
            check(
                !ended
                    && last.is_none_or(|(previous, _)| x > previous)
                    && baseline.is_none_or(|base: f64| (y - base).abs() <= GEOMETRY_ROUNDING_BP),
                "Underline glyphs are not one contiguous, upright text run",
            )?;
            if seen.insert(object as usize) {
                matrix(api, object)?;
                check(
                    unsafe { (api.FPDFTextObj_GetTextRenderMode)(object) } == 0
                        && opaque_color(api, object, false)? == self.color,
                    "Underline rule and its text have different paint",
                )?;
            }
            if baseline.is_none() {
                check(
                    (x - left).abs() <= ENDPOINT_TOLERANCE_BP,
                    "Underline does not start at the marked glyphs",
                )?;
                baseline = Some(y);
            }
            let mut loose = PageRect::default();
            check(
                unsafe { (api.FPDFText_GetLooseCharBox)(text, index, &mut loose) } != 0,
                "Missing underline glyph advance",
            )?;
            rectangle([loose.left, loose.bottom, loose.right, loose.top].map(f64::from))?;
            last = Some((x, f64::from(loose.right)));
            let [ink_left, ink_bottom, ink_right, _] = character_box(api, text, index)?;
            check(
                ink_left >= left - GEOMETRY_ROUNDING_BP
                    && ink_right <= right + GEOMETRY_ROUNDING_BP,
                "Underline does not cover its marked glyphs",
            )?;
            bottom = bottom.min(ink_bottom).min(y);
        }
        let (_, end) = last.ok_or("Underline marker contains no visible glyphs")?;
        // PDF font widths can be rounded when an engine writes a font subset.
        // Compare the outline-to-rule gap separately from the baseline because
        // the LaTeX primitive places its rule beneath descenders.
        let gap = bottom - top;
        check(
            seen.union(&label_objects).eq(objects.iter())
                && (right - end).abs() <= ENDPOINT_TOLERANCE_BP
                && (0.05..=2.5).contains(&gap),
            "Underline rule does not follow its marked glyphs",
        )
    }

    fn verify_rtl_text(
        &self,
        api: &Pdfium,
        text: Handle,
        chars: &[i32],
        objects: &BTreeSet<usize>,
        selected: &[(i32, usize, char)],
    ) -> Result<()> {
        let [left, _, right, top] = self.bounds;
        let mut bases = Vec::new();
        let mut marks = Vec::new();
        let mut seen = BTreeSet::new();
        let (mut bottom, mut top_ink) = (f64::INFINITY, f64::NEG_INFINITY);
        for &(index, object, ch) in selected {
            if seen.insert(object) {
                let object = object as Handle;
                matrix(api, object)?;
                check(
                    unsafe { (api.FPDFTextObj_GetTextRenderMode)(object) } == 0
                        && opaque_color(api, object, false)? == self.color,
                    "Underline rule and its text have different paint",
                )?;
            }
            let ink = character_box(api, text, index)?;
            check(
                ink[0] >= left - RTL_INK_ROUNDING_BP && ink[2] <= right + RTL_INK_ROUNDING_BP,
                "Underline does not cover its marked RTL glyphs",
            )?;
            bottom = bottom.min(ink[1]);
            top_ink = top_ink.max(ink[3]);
            if rtl_mark(ch) {
                marks.push(ink);
                continue;
            }
            let origin = character_origin(api, text, index)?;
            let mut loose = PageRect::default();
            check(unsafe { (api.FPDFText_GetLooseCharBox)(text, index, &mut loose) } != 0,
                "Missing underline glyph advance")?;
            let advance = [loose.left, loose.bottom, loose.right, loose.top].map(f64::from);
            rectangle(advance)?;
            bases.push(BaseGlyph { origin, advance });
            bottom = bottom.min(origin[1]);
        }
        // PDFium's logical character stream can interleave unrelated words
        // between parts of one marked RTL run. Verify physical adjacency.
        bases.sort_by(|a, b| a.origin[0].total_cmp(&b.origin[0]));
        let first = bases.first().ok_or("Underline has no RTL base glyph")?;
        let last = bases.last().unwrap();
        let baseline = first.origin[1];
        check(
            seen == *objects
                && (first.origin[0] - left).abs() <= ENDPOINT_TOLERANCE_BP
                && (last.advance[2] - right).abs() <= ENDPOINT_TOLERANCE_BP
                && bases.iter().all(|base| (base.origin[1] - baseline).abs() <= GEOMETRY_ROUNDING_BP)
                && bases.windows(2).all(|pair| pair[0].origin[0] < pair[1].origin[0]
                    && (pair[0].advance[2] - pair[1].origin[0]).abs() <= ENDPOINT_TOLERANCE_BP)
                && (0.05..=2.5).contains(&(bottom - top)),
            "Underline does not follow one contiguous RTL text run",
        )?;
        for mark in marks {
            let x = (mark[0] + mark[2]) / 2.0;
            let y = (mark[1] + mark[3]) / 2.0;
            let owners = bases.iter().filter(|base| {
                let [_, low, _, high] = base.advance;
                let height = high - low;
                base.origin[0] <= x && x <= base.advance[2]
                    && low - height / 2.0 <= y && y <= high + height / 2.0
            }).take(2).count();
            check(owners == 1, "Underline mark has no unique RTL base glyph")?;
        }
        for &index in chars {
            let object = unsafe { (api.FPDFText_GetTextObject)(text, index) } as usize;
            if objects.contains(&object) { continue; }
            let [x, y, r, t] = character_box(api, text, index)?;
            check(
                r <= left || x >= right || t <= bottom || y >= top_ink,
                "Underline spans an unmarked glyph on the RTL row",
            )?;
        }
        Ok(())
    }
}
