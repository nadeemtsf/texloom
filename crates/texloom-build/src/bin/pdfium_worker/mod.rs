mod api;
mod links;
mod target;
mod underline;
use api::{Handle, Pdfium, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_TEMPORARY;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    schema: u32,
    request_id: String,
    library: PathBuf,
    pdf: PathBuf,
    pdf_sha256: String,
    #[serde(default)]
    target_marker: Option<String>,
    #[serde(default)]
    underline_marker: Option<String>,
    #[serde(default)]
    existing_underlines: Vec<String>,
    #[serde(default)]
    target_translation: Option<[f64;2]>,
    #[serde(default)]
    page_window: Option<[i32; 2]>,
    #[serde(default)]
    raster_digests_only: bool,
    #[serde(default)]
    list_item: bool,
}
fn read(path: &Path, max: u64) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|e| e.to_string())?
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > max {
        return Err("Input exceeds worker byte budget".into());
    }
    Ok(bytes)
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn create(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    f.write_all(bytes)
        .and_then(|_| f.sync_all())
        .map_err(|e| e.to_string())
}
fn write_temporary_raster(path: &Path, pixels: &[u8]) -> Result<()> {
    // The parent reads these bytes after worker exit, checks their digest and
    // deletes the workspace. A raster is never used to recover a past edit.
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .attributes(FILE_ATTRIBUTE_TEMPORARY)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(pixels).map_err(|e| e.to_string())
}
fn check(ok: bool, message: &str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(message.into())
    }
}
fn bounded(count: i32, max: i32) -> Result<i32> {
    check(
        (0..=max).contains(&count),
        "Invalid or excessive PDF object count",
    )?;
    Ok(count)
}
fn rectangle(values: [f64; 4]) -> Result<()> {
    check(
        values.iter().all(|n| n.is_finite()) && values[2] >= values[0] && values[3] >= values[1],
        "Invalid PDF object bounds",
    )
}
fn character_box(api: &Pdfium, text: Handle, index: i32) -> Result<[f64; 4]> {
    let [mut left, mut bottom, mut right, mut top] = [0.0; 4];
    check(
        unsafe { (api.FPDFText_GetCharBox)(text, index, &mut left, &mut right, &mut bottom, &mut top) }
            != 0,
        "Missing PDF character geometry",
    )?;
    let bounds = [left, bottom, right, top];
    rectangle(bounds)?;
    Ok(bounds)
}

fn character_origin(api: &Pdfium, text: Handle, index: i32) -> Result<[f64; 2]> {
    let [mut x, mut y] = [0.0; 2];
    check(
        unsafe { (api.FPDFText_GetCharOrigin)(text, index, &mut x, &mut y) } != 0
            && x.is_finite()
            && y.is_finite(),
        "Missing PDF character origin",
    )?;
    Ok([x, y])
}

fn supplementary_character(
    api: &Pdfium,
    text: Handle,
    index: i32,
    count: i32,
    high: u32,
) -> Result<char> {
    let next = index + 1;
    check(
        (0xd800..=0xdbff).contains(&high) && next < count,
        "Invalid Unicode character in PDF",
    )?;
    let low = unsafe { (api.FPDFText_GetUnicode)(text, next) };
    check((0xdc00..=0xdfff).contains(&low), "Invalid Unicode character in PDF")?;

    // The pinned PDFium exposes a supplementary glyph as two UTF-16 units.
    // Require both units to identify the same painted glyph before joining them.
    let object = unsafe { (api.FPDFText_GetTextObject)(text, index) };
    check(
        !object.is_null()
            && object == unsafe { (api.FPDFText_GetTextObject)(text, next) }
            && character_origin(api, text, index)? == character_origin(api, text, next)?
            && character_box(api, text, index)? == character_box(api, text, next)?,
        "PDF surrogate pair has inconsistent glyph geometry",
    )?;
    let scalar = 0x10000 + ((high - 0xd800) << 10) + (low - 0xdc00);
    char::from_u32(scalar).ok_or_else(|| "Invalid Unicode character in PDF".into())
}

fn inspect(request: &Request, prefix: &Path) -> Result<Value> {
    let bytes = read(&request.pdf, 40_000_000)?;
    check(
        digest(&bytes) == request.pdf_sha256,
        "PDF bytes changed before independent inspection",
    )?;
    let api = Pdfium::load(&request.library)?;
    // `bytes` remains alive and immovable until the document guard closes.
    let document = api.own(
        unsafe {
            (api.FPDF_LoadMemDocument64)(bytes.as_ptr().cast(), bytes.len(), std::ptr::null())
        },
        api.FPDF_CloseDocument,
    )?;
    let page_count = bounded(unsafe { (api.FPDF_GetPageCount)(document.raw) },
        if request.page_window.is_some() { 5000 } else { 20 })?;
    check(page_count > 0, "The PDF has no physical pages")?;
    let (start,end) = if let Some([start,count]) = request.page_window {
        check((0..page_count).contains(&start) && (1..=8).contains(&count)
            && request.target_translation.is_none(), "Invalid inspection page window")?;
        (start,(start+count).min(page_count))
    } else { (0,page_count) };
    let (mut pages, mut records, mut graphics, mut rasters) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut total_pixels = 0usize;
    let mut instances = std::collections::BTreeSet::new();
    let marker = request.underline_marker.as_deref();
    let requested_rules: BTreeSet<_> = request.existing_underlines.iter().map(String::as_str)
        .chain(marker).collect();
    let mut proved_rules = BTreeMap::new();
    let mut underline_without_rule_sha256 = None;
    let mut target_glyphs = 0usize;
    for index in start..end {
        let local_page=index-start+1;
        let page = api.own(
            unsafe { (api.FPDF_LoadPage)(document.raw, index) },
            api.FPDF_ClosePage,
        )?;
        let width = unsafe { (api.FPDF_GetPageWidthF)(page.raw) } as f64;
        let height = unsafe { (api.FPDF_GetPageHeightF)(page.raw) } as f64;
        check(
            width.is_finite()
                && height.is_finite()
                && width > 0.0
                && height > 0.0
                && width <= 14_400.0
                && height <= 14_400.0,
            "Invalid PDF page dimensions",
        )?;
        // Use the page's effective box, including inherited MediaBox/CropBox
        // and their intersection, exactly as the pinned renderer does.
        let mut bounds = api::PageRect::default();
        check(
            unsafe { (api.FPDF_GetPageBoundingBox)(page.raw, &mut bounds) } != 0,
            "The PDF has no usable page box",
        )?;
        let crop = [bounds.left, bounds.bottom, bounds.right, bounds.top].map(f64::from);
        rectangle(crop)?;
        let rotation = unsafe { (api.FPDFPage_GetRotation)(page.raw) };
        check(
            rotation == 0 && crop[0].abs() < 1e-6 && crop[1].abs() < 1e-6,
            "Crop/rotation needs a coordinate adapter",
        )?;
        let annotations = bounded(unsafe { (api.FPDFPage_GetAnnotCount)(page.raw) }, 10_000)?;
        let mut page_info=json!({"width":width,"height":height,"crop":crop,"rotation":rotation*90,"annotations":annotations});
        if request.page_window.is_some() {
            let (positions, targets): (Vec<_>, Vec<_>) =
                links::signatures(&api, document.raw, page.raw, annotations)?
                    .into_iter()
                    .unzip();
            page_info["links"] = json!(positions);
            page_info["link_targets"] = json!(targets);
        }
        pages.push(page_info);
        let text = api.own(
            unsafe { (api.FPDFText_LoadPage)(page.raw) },
            api.FPDFText_ClosePage,
        )?;
        let record_start = records.len();
        let mut character_objects = Vec::new();
        let mut text_objects = Vec::new();
        let mut selected_objects = Vec::new();
        let mut underline_marks = BTreeMap::new();
        let mut underline_text = BTreeMap::<&str, BTreeSet<usize>>::new();
        let mut underline_characters = Vec::new();
        let mut underline_rules = BTreeMap::new();
        let chars = bounded(unsafe { (api.FPDFText_CountChars)(text.raw) }, 50_000)?;
        let mut char_index = 0;
        while char_index < chars {
            let i = char_index;
            char_index += 1;
            let code = unsafe { (api.FPDFText_GetUnicode)(text.raw, i) };
            let value = match char::from_u32(code) {
                Some(value) => value,
                None => {
                    let value = supplementary_character(&api, text.raw, i, chars, code)?;
                    char_index += 1;
                    value
                }
            };
            if value.is_whitespace() {
                continue;
            }
            check(code != 0, "PDF text has no Unicode mapping")?;
            let [left, bottom, right, top] = character_box(&api, text.raw, i)?;
            check(records.len() < 50_000, "Document exceeds glyph budget")?;
            if !requested_rules.is_empty() { underline_characters.push(i); }
            if request.target_marker.is_some() {
                character_objects.push(unsafe { (api.FPDFText_GetTextObject)(text.raw, i) } as usize);
            }
            records.push(json!({"text":value.to_string(),"page":local_page,"x":left,"y":height-top,"width":right-left,"height":top-bottom}));
        }
        let objects = bounded(unsafe { (api.FPDFPage_CountObjects)(page.raw) }, 10_000)?;
        for i in 0..objects {
            let object = unsafe { (api.FPDFPage_GetObject)(page.raw, i) };
            check(!object.is_null(), "Missing page object")?;
            let kind = unsafe { (api.FPDFPageObj_GetType)(object) };
            check(
                (1..=5).contains(&kind),
                "Unknown paint requires an inspection adapter",
            )?;
            let marks = if let Some(name) = &request.target_marker {
                target::marked(&api, object, name, &requested_rules, index, &mut instances)?
            } else {
                target::MarkMatch { selected: false, underline: None }
            };
            let is_rule = kind == 2 && marks.underline.is_some();
            check(!marks.selected || kind == 1 || is_rule, "Target contains non-text paint")?;
            if marks.selected && kind == 1 { selected_objects.push(object); }
            if let Some((id, mark)) = marks.underline {
                check(
                    underline_marks.insert(id, mark).is_none_or(|first| first == mark),
                    "Underline marker has multiple rendered instances",
                )?;
            }
            if kind == 1 && request.target_marker.is_none() {
                continue;
            }
            let (mut left, mut bottom, mut right, mut top) = (0f32, 0f32, 0f32, 0f32);
            check(
                unsafe {
                    (api.FPDFPageObj_GetBounds)(
                        object,
                        &mut left,
                        &mut bottom,
                        &mut right,
                        &mut top,
                    )
                } != 0,
                "Missing non-text object geometry",
            )?;
            let bounds = [left, bottom, right, top].map(f64::from);
            rectangle(bounds)?;
            if kind == 1 {
                if let Some((id, _)) = marks.underline {
                    underline_text.entry(id).or_default().insert(object as usize);
                }
                text_objects.push(target::TextObject {
                    bounds,
                    selected: marks.selected,
                });
                continue;
            }
            if let Some((id, _)) = marks.underline.filter(|_| is_rule) {
                check(!underline_rules.contains_key(id), "Underline marker contains multiple rules")?;
                check(!proved_rules.contains_key(id), "Underline marker has multiple rendered instances")?;
                let rule = underline::Rule::read(&api, object, [width, height])?;
                check(
                    !underline_rules.values().any(|existing| rule.overlaps(existing)),
                    "Marked underline rules have overlapping paint",
                )?;
                underline_rules.insert(id, rule);
                proved_rules.insert(id, graphics.len());
            }
            check(
                graphics.len() < 10_000,
                "Document exceeds non-text object budget",
            )?;
            graphics.push(json!({"type":kind,"page":local_page,"x":left as f64,"y":height-top as f64,"width":right as f64-left as f64,"height":top as f64-bottom as f64}));
        }
        let list_label = if request.list_item && !underline_rules.is_empty() {
            underline::list_label_chars(&api, text.raw, &underline_characters, &selected_objects)?
        } else {
            Vec::new()
        };
        for (id, rule) in &underline_rules {
            let objects = underline_text.remove(id).ok_or("Underline marker contains no visible glyphs")?;
            rule.verify_text(&api, text.raw, &underline_characters, &objects, &list_label)?;
        }
        check(underline_text.is_empty(), "Underlined text has no attributable rule")?;
        if request.target_marker.is_some() {
            if request.page_window.is_some() && selected_objects.is_empty() {
                for record in &mut records[record_start..]{record["target"]=json!(false);}
            }else{
                // An included page, such as a letterhead, keeps its text in a
                // form. It can never be the target, only its neighbor.
                let nested = target::form_characters(&api, page.raw, objects, &character_objects)?;
                target_glyphs+=target::attribute(&mut records[record_start..],&text_objects,&nested,height)?;
            }
        }
        // Predict the requested drawing with the inspector's own object API,
        // independently of TeX literals or candidate pixels. Geometry records
        // remain the original baseline; only this prediction's raster changes.
        if let Some([dx,dy])=request.target_translation {for object in selected_objects {unsafe{(api.FPDFPageObj_Transform)(object,1.0,0.0,0.0,1.0,dx,-dy);}}}
        let (w, h) = (
            (width * 2.0).ceil() as usize,
            (height * 2.0).ceil() as usize,
        );
        let count = w.checked_mul(h).ok_or("Raster budget overflow")?;
        total_pixels = total_pixels
            .checked_add(count)
            .ok_or("Raster budget overflow")?;
        check(
            count <= 16_000_000 && total_pixels <= 64_000_000,
            "PDF exceeds raster budget",
        )?;
        let bitmap = api.own(
            unsafe { (api.FPDFBitmap_CreateEx)(w as i32, h as i32, 2, std::ptr::null_mut(), 0) },
            api.FPDFBitmap_Destroy,
        )?;
        let render = || -> Result<()> {
            check(
                unsafe { (api.FPDFBitmap_FillRect)(bitmap.raw, 0, 0, w as i32, h as i32, 0xffffffff) } != 0,
                "PDFium could not initialize the raster background",
            )?;
            unsafe {
                (api.FPDF_RenderPageBitmap)(bitmap.raw, page.raw, 0, 0, w as i32, h as i32, 0, 1);
            }
            Ok(())
        };
        render()?;
        let stride = usize::try_from(unsafe { (api.FPDFBitmap_GetStride)(bitmap.raw) })
            .map_err(|_| "Invalid bitmap stride")?;
        let length = stride.checked_mul(h).ok_or("Bitmap length overflow")?;
        check(
            stride >= w * 3 && length <= 64_000_000,
            "Invalid or excessive bitmap buffer",
        )?;
        let buffer = unsafe { (api.FPDFBitmap_GetBuffer)(bitmap.raw) };
        check(!buffer.is_null(), "PDFium returned no raster buffer")?;
        // PDFium owns this exact stride*height allocation until bitmap drops.
        let pixels = unsafe { std::slice::from_raw_parts(buffer.cast::<u8>(), length) };
        let (path, sha256) = if request.raster_digests_only {
            let sha256 = texloom_build::inspection_worker::visible_raster_sha256(pixels, stride, w * 3)?;
            (None, sha256)
        } else {
            let path = prefix.with_extension(format!("p{local_page}.raster"));
            write_temporary_raster(&path, pixels)?;
            (Some(path), digest(pixels))
        };
        if !underline_rules.is_empty() {
            // An attributed path must visibly contribute even if other paint
            // overlaps it. Existing paths are restored before trying the next.
            let visible = texloom_build::inspection_worker::visible_raster_sha256(pixels, stride, w * 3)?;
            for (id, rule) in underline_rules {
                total_pixels = total_pixels.checked_add(count).ok_or("Raster budget overflow")?;
                check(total_pixels <= 64_000_000, "PDF exceeds raster budget")?;
                check(
                    unsafe { (api.FPDFPageObj_SetIsActive)(rule.object, 0) } != 0,
                    "PDFium could not suppress the attributed underline",
                )?;
                render()?;
                let pixels = unsafe { std::slice::from_raw_parts(buffer.cast::<u8>(), length) };
                let suppressed = texloom_build::inspection_worker::visible_raster_sha256(pixels, stride, w * 3)?;
                check(visible != suppressed, "The marked underline has no visible paint")?;
                check(
                    unsafe { (api.FPDFPageObj_SetIsActive)(rule.object, 1) } != 0,
                    "PDFium could not restore the attributed underline",
                )?;
                if marker == Some(id) {
                    underline_without_rule_sha256 = Some(suppressed);
                }
            }
        }
        rasters.push(json!({"path":path,"width":w,"height":h,"stride":stride,"channels":3,"scale":2,"sha256":sha256}));
    }
    if request.target_marker.is_some() {
        check(
            instances.len() == 1 || (request.page_window.is_some() && instances.is_empty()),
            "Target marker is missing or has multiple rendered instances",
        )?;
        check(instances.is_empty() == (target_glyphs == 0), "Target marker has no visible glyphs")?;
    }
    let mut evidence=json!({"schema":texloom_build::inspection_worker::PROTOCOL,"renderer":"pdfium","pdfium":texloom_build::inspection_worker::PDFIUM_VERSION,"binding":"rust-worker-v1",
        "librarySha256":api::DLL_SHA256,"pdfSha256":request.pdf_sha256,
            "pages":pages,"records":records,"graphics":graphics,"rasters":rasters,
            "target":request.target_marker.as_ref().map(|name|json!({"marker":name,"instances":instances.len(),"glyphs":target_glyphs})),"translation":request.target_translation,
            "limitations":["Experimental Windows worker; broader marker attribution, UserUnit and native commit binding need acceptance.","A form is one protected graphic; nonzero page origins/rotation are refused."]});
    if request.page_window.is_some(){evidence["window"]=json!({"start":start,"total":page_count});}
    if request.page_window.is_some() && start == 0 {
        // Other edit policies can still work when a bookmark is unsupported.
        evidence["outline_sha256"] = json!(links::outline_signature(&api, document.raw).ok());
    }
    if let Some(marker) = &request.underline_marker {
        evidence["underline"] = json!({"marker":marker,"graphic_index":proved_rules.get(marker.as_str()),"without_rule_sha256":underline_without_rule_sha256});
    }
    if !request.existing_underlines.is_empty() {
        evidence["existing_underlines"] = json!(request.existing_underlines.iter().map(|id| {
            json!({"marker": id, "graphic_index": proved_rules.get(id.as_str())})
        }).collect::<Vec<_>>());
    }
    Ok(evidence)
}
pub fn run() -> Result<()> {
    check(
        cfg!(target_arch = "x86_64"),
        "This development PDFium pin requires Windows x64",
    )?;
    let args: Vec<_> = std::env::args_os().collect();
    check(args.len() == 2, "usage: pdfium_worker REQUEST.json")?;
    let path = fs::canonicalize(&args[1]).map_err(|e| e.to_string())?;
    let request_bytes = read(&path, 64_000)?;
    let request: Request = serde_json::from_slice(&request_bytes).map_err(|e| e.to_string())?;
    check(
        request.schema == texloom_build::inspection_worker::PROTOCOL,
        "Unsupported worker protocol",
    )?;
    check(
        request.request_id.len() == 64
            && request
                .request_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "Invalid inspection request identity",
    )?;
    if let Some(marker) = &request.target_marker {
        check(
            marker.starts_with("Texloom_")
                && marker.len() > 8
                && marker.len() <= 100
                && marker
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
            "Invalid target marker",
        )?;
    }
    if let Some([dx,dy])=request.target_translation {check(request.target_marker.is_some()&&dx.is_finite()&&dy.is_finite()&&dx.abs()<=2000.0&&dy.abs()<=2000.0,"Invalid target raster prediction")?;}
    check(
        !request.list_item || (request.target_marker.is_some() && request.page_window.is_some()),
        "List-label attribution requires a marked page window",
    )?;
    if let Some(marker) = &request.underline_marker {
        check(
            texloom_build::inspection_worker::is_underline_marker(marker)
                && request.target_marker.is_some()
                && request.page_window.is_some()
                && request.target_translation.is_none()
                && request.raster_digests_only,
            "Invalid underline inspection request",
        )?;
    }
    if !request.existing_underlines.is_empty() {
        check(
            request.target_marker.is_some()
                && request.page_window.is_some()
                && request.target_translation.is_none()
                && texloom_build::inspection_worker::valid_existing_underlines(
                    &request.existing_underlines.iter().map(String::as_str).collect::<Vec<_>>(),
                    request.underline_marker.as_deref(),
                ),
            "Invalid existing underline inspection request",
        )?;
    }
    check(
        !request.raster_digests_only || (request.page_window.is_some() && request.target_translation.is_none()),
        "Raster digests require an untranslated page window",
    )?;
    let prefix = path.with_extension("inspection.json");
    // All output names derive from the request file in its private directory.
    check(
        !prefix.exists(),
        "Independent inspection output already exists",
    )?;
    let mut result = inspect(&request, &prefix)?;
    result["requestId"] = json!(request.request_id);
    result["requestSha256"] = json!(digest(&request_bytes));
    let bytes = serde_json::to_vec(&result).map_err(|e| e.to_string())?;
    create(&prefix, &bytes)?;
    println!(
        "{}",
        json!({"schema":texloom_build::inspection_worker::PROTOCOL,"status":"inspected","request_id":request.request_id,"request_sha256":digest(&request_bytes),"inspection":prefix,"sha256":digest(&bytes)})
    );
    Ok(())
}
