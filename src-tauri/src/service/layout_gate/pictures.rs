//! Rendered picture selection is only a hint. Approval must prove that hiding
//! the exact source occurrence removes the indicated paint, both before and
//! after reflow. A float's source order is never sufficient to commit an edit.
use super::*;
use crate::service::{AdapterPlan, AdapterRequest, InlineProjectRequest};
use texloom_core::adapters::pictures::{self, Edit};

const AMBIGUOUS: &str =
    "This picture cannot be matched to one source occurrence. Check the figure or edit the source.";
const CHANGED: &str = "The picture or its source changed. Compile and select it again.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct PictureRequest {
    pub build_id: String,
    pub project: InlineProjectRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct PictureRasterRequest {
    pub build_id: String,
    pub asset: String,
}

#[derive(Serialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct PictureRaster {
    pub build_id: String,
    pub asset: String,
    pub width: f64,
    pub height: f64,
    pub data: String,
}

#[derive(Serialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct PicturePage {
    build_id: String,
    pictures: Vec<PictureTarget>,
}

#[derive(Serialize)]
#[cfg_attr(feature = "typegen", derive(ts_rs::TS))]
pub struct PictureTarget {
    page: usize,
    control: usize,
    line: usize,
    asset: String,
    figure: bool,
    sizing: String,
    can_align: bool,
    alignment: String,
    rotation: u16,
    trim: [u32; 4],
    natural_width: Option<f64>,
    natural_height: Option<f64>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    page: usize,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Adjustment {
    target: Target,
    width: Option<u32>,
    height: Option<u32>,
    rotation: Option<u16>,
    trim: Option<[u32; 4]>,
    alignment: Option<String>,
    replacement: Option<String>,
}

pub(in crate::service) struct PictureProof {
    target: Target,
    ordinal: usize,
    count: usize,
    original_probe: String,
    edited_probe: String,
    original_asset: String,
    edited_asset: String,
    edit: Edit,
    rotation: u16,
    before_trim: [u32; 4],
    after_trim: [u32; 4],
    before_rotation: u16,
}

fn check_sources(sources: &Sources, main: &str) -> Result<()> {
    relative(main)?;
    if !sources.contains_key(main)
        || sources.len() > MAX_FILES
        || sources.values().any(|source| source.len() > 4_000_000)
    {
        return Err("Reopen the complete project to edit its pictures.".into());
    }
    Ok(())
}

pub(in crate::service) fn plan(request: AdapterRequest) -> Result<(AdapterPlan, PictureProof)> {
    check_sources(&request.sources, &request.main)?;
    if request.main != request.file
        || request.key != "picture"
        || request.selection.is_some()
        || request.value.len() > 2048
        || request.expected_source.len() > 4_000_000
    {
        return Err(AMBIGUOUS.into());
    }
    let adjustment: Adjustment =
        serde_json::from_str(&request.value).map_err(|_| "Invalid picture adjustment.")?;
    let hit = &adjustment.target;
    if !(1..=5000).contains(&hit.page)
        || ![hit.x, hit.y, hit.width, hit.height]
            .into_iter()
            .all(f64::is_finite)
        || hit.x < -0.02
        || hit.y < -0.02
        || hit.width <= 0.0
        || hit.height <= 0.0
    {
        return Err(CHANGED.into());
    }
    let edit = Edit {
        width: adjustment.width,
        height: adjustment.height,
        rotation: adjustment.rotation,
        trim: adjustment.trim,
        alignment: adjustment.alignment,
        replacement: adjustment.replacement,
    };
    let source = request.sources.get(&request.main).ok_or(CHANGED)?;
    let updated = pictures::apply(
        source,
        &request.expected_source,
        request.control.ok_or(CHANGED)?,
        &edit,
    )?;
    let mut sources = request.sources;
    sources.insert(request.file.clone(), updated.source);
    let proof = PictureProof {
        target: adjustment.target,
        ordinal: updated.ordinal,
        count: updated.count,
        original_probe: updated.original_probe,
        edited_probe: updated.edited_probe,
        original_asset: updated.original_asset,
        edited_asset: updated.edited_asset,
        edit,
        rotation: updated.rotation,
        before_trim: updated.before_trim,
        after_trim: updated.after_trim,
        before_rotation: updated.before_rotation,
    };
    Ok((
        AdapterPlan {
            sources,
            file: request.file,
        },
        proof,
    ))
}

fn consumed(build: &Build, asset: &str) -> Result<()> {
    relative(asset)?;
    if !build.receipt.assets.contains_key(asset)
        || !build.receipt.used_project_inputs.contains(asset)
    {
        return Err("The PDF did not consume the selected project image.".into());
    }
    Ok(())
}

fn near(a: f64, b: f64) -> bool {
    (a - b).abs() <= 0.02
}

fn natural(build: &Build, asset: &str) -> Result<Option<[f64; 2]>> {
    use std::io::Read;
    let dependency = build.receipt.assets.get(asset).ok_or(CHANGED)?;
    dependency.verify()?;
    let mut header = Vec::new();
    std::fs::File::open(&dependency.path)
        .map_err(fail)?
        .take(262144)
        .read_to_end(&mut header)
        .map_err(fail)?;
    dependency.verify()?;
    Ok(pictures::natural_size(&header))
}

// The pinned PDFium reports the full transformed paint bounds even when
// pdfTeX puts the image in a clipping form. Map graphicx's unrotated crop
// into that rectangle once, for both hit testing and edit verification.
fn visible(
    rect: Rect,
    form: bool,
    size: Option<[f64; 2]>,
    trim: [u32; 4],
    rotation: u16,
) -> Result<Rect> {
    if trim == [0; 4] {
        return if form {
            Err(AMBIGUOUS.into())
        } else {
            Ok(rect)
        };
    }
    let [w, h] = size.ok_or("Cannot determine the original picture size for cropping.")?;
    let [l, b, r, t] = trim.map(|v| v as f64 / 1000.);
    if l + r >= w || b + t >= h {
        return Err("Leave part of the original picture visible.".into());
    }
    let (x, y, width, height) = match rotation {
        0 => (l / w, t / h, (w - l - r) / w, (h - b - t) / h),
        90 => (t / h, r / w, (h - b - t) / h, (w - l - r) / w),
        180 => (r / w, b / h, (w - l - r) / w, (h - b - t) / h),
        270 => (b / h, l / w, (h - b - t) / h, (w - l - r) / w),
        _ => return Err(AMBIGUOUS.into()),
    };
    Ok(Rect {
        x: rect.x + x * rect.width,
        y: rect.y + y * rect.height,
        width: width * rect.width,
        height: height * rect.height,
    })
}
fn same_rect(a: Rect, b: Rect) -> bool {
    near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.height, b.height)
}
fn overlap(a: Rect, b: Rect) -> bool {
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}
fn validate_locations(locations: &[(usize, Rect, bool)], count: usize) -> Result<()> {
    if locations.len() != count || count > 64 {
        return Err(AMBIGUOUS.into());
    }
    for (i, (page, r, _)) in locations.iter().enumerate() {
        if ![r.x, r.y, r.width, r.height]
            .into_iter()
            .all(f64::is_finite)
            || r.width <= 0.
            || r.height <= 0.
            || r.x < -0.02
            || r.y < -0.02
            || locations[..i]
                .iter()
                .any(|(p, other, _)| p == page && overlap(*other, *r))
        {
            return Err(AMBIGUOUS.into());
        }
    }
    Ok(())
}
fn consistent(before: &LayoutContentEvidence, after: &LayoutContentEvidence) -> bool {
    before.text == after.text
        && before.links == after.links
        && before.outline == after.outline
        && before
            .other_graphics
            .iter()
            .filter(|(k, _)| **k != 5)
            .eq(after.other_graphics.iter().filter(|(k, _)| **k != 5))
}

// The probe typesets a blank box with exactly the original image metrics. The
// other occurrences must stay put, including other uses of the same asset.
fn disappeared(
    full: &LayoutContentEvidence,
    blank: &LayoutContentEvidence,
    ordinal: usize,
) -> Result<()> {
    let (page, _, _) = *full.picture_locations.get(ordinal).ok_or(AMBIGUOUS)?;
    if !consistent(full, blank)
        || full.raster.len() != blank.raster.len()
        || full.picture_locations.len() != blank.picture_locations.len() + 1
        || full.raster.get(page) == blank.raster.get(page)
        || full
            .raster
            .iter()
            .zip(&blank.raster)
            .enumerate()
            .any(|(n, (a, b))| n != page && a != b)
    {
        return Err(AMBIGUOUS.into());
    }
    for ((_, (p, a, f)), (q, b, g)) in full
        .picture_locations
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != ordinal)
        .zip(&blank.picture_locations)
    {
        if p != q || f != g || !same_rect(*a, *b) {
            return Err(AMBIGUOUS.into());
        }
    }
    Ok(())
}

impl Backend {
    // Only a consumed image in the verified build, or a content-addressed
    // replacement in that project's image store, can supply preview pixels.
    pub fn picture_raster(&self, request: PictureRasterRequest) -> Result<PictureRaster> {
        use base64::prelude::*;
        use std::io::Read;
        use texloom_build::{assets, snapshot::Fingerprint};
        let PictureRasterRequest { build_id, asset } = request;
        let build = self.layout_build(&build_id)?;
        relative(&asset)?;
        if !build.eligible
            || !matches!(
                asset
                    .rsplit('.')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "png" | "jpg" | "jpeg"
            )
        {
            return Err(CHANGED.into());
        }
        build.receipt.verify()?;
        let (path, original) = if build.receipt.used_project_inputs.contains(&asset) {
            let input = build.receipt.assets.get(&asset).ok_or(CHANGED)?;
            (input.path.clone(), Some(&input.fingerprint))
        } else if assets::owned(&asset) {
            let sources = Sources::from([("main.tex".into(), asset.clone())]);
            let path = assets::resolve(&build.receipt.project_root, &sources)?
                .remove(&asset)
                .ok_or(CHANGED)?;
            (path, None)
        } else {
            return Err(CHANGED.into());
        };
        let mut bytes = Vec::new();
        const LIMIT: u64 = 20 * 1024 * 1024;
        fs::File::open(&path)
            .map_err(fail)?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(fail)?;
        let actual = Fingerprint::bytes(&bytes);
        if actual.bytes > LIMIT
            || match original {
                Some(expected) => &actual != expected,
                None => !asset.starts_with(&format!("images/texloom-{}.", actual.sha256)),
            }
        {
            return Err(CHANGED.into());
        }
        let [width, height] = pictures::natural_size(&bytes)
            .ok_or("Preview needs a valid PNG or JPEG of at most 32 megapixels.")?;
        build.receipt.verify()?;
        Ok(PictureRaster {
            build_id,
            asset,
            width,
            height,
            data: BASE64_STANDARD.encode(bytes),
        })
    }

    pub fn picture_targets(&self, request: PictureRequest) -> Result<PicturePage> {
        let build = self.layout_build(&request.build_id)?;
        if !build.eligible {
            return Err(CHANGED.into());
        }
        let project = request.project;
        check_sources(&project.sources, &project.main)?;
        source_receipt(&build, &project.sources, &project.main)?;
        let main = project.sources.get(&project.main).ok_or(CHANGED)?;
        let items = pictures::describe(main)?;
        if items.is_empty() {
            return Err(AMBIGUOUS.into());
        }
        let view = self.layout_content_evidence(&build, &Cancellation::default())?;
        validate_locations(&view.picture_locations, items.len())?;
        let mut pictures = Vec::with_capacity(items.len());
        let mut sizes = BTreeMap::new();
        for (item, (page, rect, form)) in items.into_iter().zip(view.picture_locations) {
            consumed(&build, &item.asset)?;
            let size = match sizes.entry(item.asset.clone()) {
                std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
                std::collections::btree_map::Entry::Vacant(entry) => {
                    *entry.insert(natural(&build, &item.asset)?)
                }
            };
            let rect = visible(rect, form, size, item.trim, item.rotation)?;
            pictures.push(PictureTarget {
                natural_width: size.map(|v| v[0]),
                natural_height: size.map(|v| v[1]),
                control: item.control,
                line: item.line,
                can_align: item.can_align(),
                figure: item.figure,
                sizing: item.sizing.to_owned(),
                asset: item.asset,
                alignment: item.alignment,
                rotation: item.rotation,
                trim: item.trim,
                page: page + 1,
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
            });
        }
        build.receipt.verify()?;
        Ok(PicturePage {
            build_id: request.build_id,
            pictures,
        })
    }

    pub(super) fn verify_picture_edit(
        &self,
        proof: &PictureProof,
        baseline: &Build,
        candidate: &Build,
        request: &CompileRequest,
        lease: &Lease,
    ) -> Result<[Arc<Build>; 2]> {
        consumed(baseline, &proof.original_asset)?;
        consumed(candidate, &proof.edited_asset)?;
        if proof.original_asset == proof.edited_asset
            && baseline.receipt.assets[&proof.original_asset].fingerprint
                != candidate.receipt.assets[&proof.edited_asset].fingerprint
        {
            return Err(CHANGED.into());
        }
        for (path, asset) in &baseline.receipt.assets {
            if candidate
                .receipt
                .assets
                .get(path)
                .is_some_and(|a| a.fingerprint != asset.fingerprint)
            {
                return Err(CHANGED.into());
            }
        }
        let before = self.layout_content_evidence(baseline, &lease.cancel)?;
        validate_locations(&before.picture_locations, proof.count)?;
        let (page, old, old_form) = before.picture_locations[proof.ordinal];
        let old = visible(
            old,
            old_form,
            natural(baseline, &proof.original_asset)?,
            proof.before_trim,
            proof.before_rotation,
        )?;
        let hit = &proof.target;
        if hit.page != page + 1
            || !same_rect(
                old,
                Rect {
                    x: hit.x,
                    y: hit.y,
                    width: hit.width,
                    height: hit.height,
                },
            )
        {
            return Err(CHANGED.into());
        }
        let after = self.layout_content_evidence(candidate, &lease.cancel)?;
        validate_locations(&after.picture_locations, proof.count)?;
        if !consistent(&before, &after) || before.raster == after.raster {
            return Err(
                "The picture change was not visible or affected other document content.".into(),
            );
        }
        for (i, ((_, a, f), (_, b, g))) in before
            .picture_locations
            .iter()
            .zip(&after.picture_locations)
            .enumerate()
        {
            if i != proof.ordinal
                && (f != g || !near(a.width, b.width) || !near(a.height, b.height))
            {
                return Err("A different picture changed size.".into());
            }
        }
        let new = visible(
            after.picture_locations[proof.ordinal].1,
            after.picture_locations[proof.ordinal].2,
            natural(candidate, &proof.edited_asset)?,
            proof.after_trim,
            proof.rotation,
        )?;
        let (w, h) = if proof.rotation % 180 == 0 {
            (new.width, new.height)
        } else {
            (new.height, new.width)
        };
        if [(proof.edit.width, w), (proof.edit.height, h)]
            .into_iter()
            .any(|(n, v)| n.is_some_and(|x| (v - x as f64 / 1000.).abs() > 0.25))
        {
            return Err("The rendered picture did not have the requested dimensions.".into());
        }
        let probe =
            |source: &str, full: &LayoutContentEvidence, expected: &Build| -> Result<Arc<Build>> {
                let mut sources = request.sources.clone();
                sources.insert(request.main.clone(), source.to_owned());
                let hidden = self.private_layout_build(request, sources, None, lease)?;
                same_recipe(expected, &hidden)?;
                let blank = self.layout_content_evidence(&hidden, &lease.cancel)?;
                disappeared(full, &blank, proof.ordinal)?;
                Ok(hidden)
            };
        let original = probe(&proof.original_probe, &before, baseline)?;
        let edited = probe(&proof.edited_probe, &after, candidate)?;
        Ok([original, edited])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rect(x: f64, y: f64) -> Rect {
        Rect {
            x,
            y,
            width: 100.,
            height: 60.,
        }
    }

    #[test]
    fn pictures_reject_missing_extra_overlapping_and_nonfinite_paint() {
        let first = (0, rect(10., 10.), false);
        let next = (0, rect(110., 10.), false);
        assert!(validate_locations(&[first, next], 2).is_ok());
        assert!(validate_locations(&[first, (1, first.1, false)], 2).is_ok());
        assert!(validate_locations(&[first], 2).is_err());
        assert!(validate_locations(&[first, next], 1).is_err());
        assert!(validate_locations(&[first, (0, rect(109., 10.), true)], 2).is_err());
        assert!(validate_locations(&[(0, rect(f64::NAN, 0.), false)], 1).is_err());
        assert!(validate_locations(&[(0, rect(0., -20.), false)], 1).is_err());
    }

    #[test]
    fn unequal_crop_uses_image_axes_for_rasters_and_forms_at_each_quarter_turn() {
        let full = rect(10., 20.);
        let size = Some([100., 60.]);
        let trim = [10000, 6000, 30000, 12000];
        for (rotation, x, y, w, h) in [
            (0, 20., 32., 60., 42.),
            (90, 30., 38., 70., 36.),
            (180, 40., 26., 60., 42.),
            (270, 20., 26., 70., 36.),
        ] {
            let actual = visible(full, false, size, trim, rotation).unwrap();
            assert!(
                same_rect(
                    actual,
                    Rect {
                        x,
                        y,
                        width: w,
                        height: h
                    }
                ),
                "{rotation}: {actual:?}"
            );
            assert!(same_rect(
                visible(full, true, size, trim, rotation).unwrap(),
                actual
            ));
        }
        // pdfTeX wraps a 160 by 96 raster in a 155 by 93 form. The raw
        // bounds include the concealed pixels even after a quarter turn.
        let painted = Rect {
            x: 426.404,
            y: 227.919,
            width: 51.612,
            height: 86.709,
        };
        let clipped = visible(
            painted,
            true,
            Some([160., 96.]),
            [2000, 1000, 3000, 2000],
            90,
        )
        .unwrap();
        assert!(same_rect(
            clipped,
            Rect {
                x: 427.479,
                y: 229.545,
                width: 50.,
                height: 84.,
            }
        ));
        assert!(visible(full, true, size, [0; 4], 0).is_err());
        assert!(visible(full, false, None, trim, 0).is_err());
        assert!(visible(full, false, size, [0, 60000, 0, 0], 0).is_err());
    }

    #[test]
    fn malformed_or_foreign_picture_actions_never_become_source_plans() {
        let source = "\\begin{document}\n\\includegraphics{a.png}\n\\end{document}";
        let hit = json!({"page":1,"x":10,"y":10,"width":72,"height":54});
        let request = AdapterRequest {
            main: "main.tex".into(),
            file: "main.tex".into(),
            expected_source: source.into(),
            sources: Sources::from([("main.tex".into(), source.into())]),
            control: Some(0),
            selection: None,
            key: "picture".into(),
            value: json!({"target":hit,"width":96000}).to_string(),
        };
        assert!(plan(request.clone()).is_ok());
        for bad in [
            json!({"target":hit,"width":96000,"approved":true}),
            json!({"target":hit,"replacement":"images/personal.png"}),
            json!({"target":hit,"width":-1}),
            json!({"target":hit,"rotation":45}),
            json!({"width":72000}),
            json!({"target":{"page":0,"x":0,"y":0,"width":72,"height":54},"width":72000}),
        ] {
            assert!(plan(AdapterRequest {
                value: bad.to_string(),
                ..request.clone()
            })
            .is_err());
        }
        assert!(plan(AdapterRequest {
            file: "chapter.tex".into(),
            ..request.clone()
        })
        .is_err());
        assert!(plan(AdapterRequest {
            expected_source: "old".into(),
            ..request.clone()
        })
        .is_err());
        assert!(plan(AdapterRequest {
            selection: Some([0, 1]),
            ..request
        })
        .is_err());
    }
}
