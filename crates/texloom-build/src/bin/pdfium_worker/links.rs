use super::{
    api::{Handle, PageRect, Pdfium, Result},
    check, digest, rectangle,
};
use serde_json::{json, Value};
use std::{collections::BTreeSet, ptr::null_mut};

pub(super) fn outline_signature(api: &Pdfium, document: Handle) -> Result<String> {
    let mut pending = vec![(unsafe { (api.FPDFBookmark_GetFirstChild)(document, null_mut()) }, 0)];
    let mut seen = BTreeSet::new();
    let mut signatures = Vec::new();
    while let Some((bookmark, depth)) = pending.pop() {
        if bookmark.is_null() {
            continue;
        }
        check(
            depth < 64 && seen.len() < 4096 && seen.insert(bookmark as usize),
            "PDF bookmarks exceed the outline budget or contain a cycle",
        )?;
        let len = unsafe { (api.FPDFBookmark_GetTitle)(bookmark, null_mut(), 0) };
        check((2..=4096).contains(&len) && len % 2 == 0, "Invalid PDF bookmark title length")?;
        let mut title = vec![0u16; (len / 2) as usize];
        let read = unsafe { (api.FPDFBookmark_GetTitle)(bookmark, title.as_mut_ptr().cast(), len) };
        check(read == len && title.pop() == Some(0), "Invalid PDF bookmark title")?;
        let action = unsafe { (api.FPDFBookmark_GetAction)(bookmark) };
        check(
            action.is_null() || unsafe { (api.FPDFAction_GetType)(action) } == 1,
            "This PDF bookmark action needs a separate editing adapter",
        )?;
        let dest = unsafe { (api.FPDFBookmark_GetDest)(document, bookmark) };
        let destination = if dest.is_null() && action.is_null() {
            Value::Null
        } else {
            check(!dest.is_null(), "Missing local bookmark destination")?;
            local_destination(api, document, dest)?
        };
        let child_count = unsafe { (api.FPDFBookmark_GetCount)(bookmark) };
        signatures.push(json!([depth, child_count, title, destination]));
        pending.push((unsafe { (api.FPDFBookmark_GetNextSibling)(document, bookmark) }, depth));
        pending.push((unsafe { (api.FPDFBookmark_GetFirstChild)(document, bookmark) }, depth + 1));
    }
    let payload = serde_json::to_vec(&signatures).map_err(|error| error.to_string())?;
    Ok(digest(&payload))
}


pub(super) fn signatures(
    api: &Pdfium,
    document: Handle,
    page: Handle,
    count: i32,
) -> Result<Vec<(String, String)>> {
    (0..count)
        .map(|index| {
            let annot = api.own(
                unsafe { (api.FPDFPage_GetAnnot)(page, index) },
                api.FPDFPage_CloseAnnot,
            )?;
            let link = unsafe { (api.FPDFAnnot_GetLink)(annot.raw) };
            check(
                !link.is_null() && unsafe { (api.FPDFAnnot_CountAttachmentPoints)(annot.raw) } == 0,
                "This PDF annotation needs a separate inline editing adapter",
            )?;
            let mut rect = PageRect::default();
            check(
                unsafe { (api.FPDFAnnot_GetRect)(annot.raw, &mut rect) } != 0,
                "Missing PDF link rectangle",
            )?;
            let bounds = [rect.left, rect.bottom, rect.right, rect.top].map(f64::from);
            rectangle(bounds)?;
            let action = unsafe { (api.FPDFLink_GetAction)(link) };
            let kind = if action.is_null() {
                0
            } else {
                unsafe { (api.FPDFAction_GetType)(action) }
            };
            let destination = match kind {
                0 | 1 => {
                    let dest = unsafe { (api.FPDFLink_GetDest)(document, link) };
                    check(!dest.is_null(), "Missing local PDF link destination")?;
                    local_destination(api, document, dest)?
                }
                3 => {
                    let length = unsafe {
                        (api.FPDFAction_GetURIPath)(document, action, std::ptr::null_mut(), 0)
                    };
                    check(
                        (2..=16_384).contains(&length),
                        "Invalid PDF link URI length",
                    )?;
                    let mut uri = vec![0u8; length as usize];
                    let copied = unsafe {
                        (api.FPDFAction_GetURIPath)(
                            document,
                            action,
                            uri.as_mut_ptr().cast(),
                            length,
                        )
                    };
                    check(
                        copied == length && uri.last() == Some(&0),
                        "Invalid PDF link URI",
                    )?;
                    json!(uri)
                }
                _ => {
                    return Err(
                        "This PDF link action needs a separate inline editing adapter".into(),
                    )
                }
            };
            let flags = unsafe { (api.FPDFAnnot_GetFlags)(annot.raw) };
            let positioned = serde_json::to_vec(&(bounds, flags, kind, &destination))
                .map_err(|error| error.to_string())?;
            // Reflow can move the annotation rectangle. Its action and
            // resolved destination must still agree with the original PDF.
            let target = serde_json::to_vec(&(flags, kind, &destination))
                .map_err(|error| error.to_string())?;
            Ok((digest(&positioned), digest(&target)))
        })
        .collect()
}

fn local_destination(api: &Pdfium, document: Handle, dest: Handle) -> Result<Value> {
    let index = unsafe { (api.FPDFDest_GetDestPageIndex)(document, dest) };
    let mut count = 0u32;
    let mut parameters = [0f32; 4];
    let mode = unsafe { (api.FPDFDest_GetView)(dest, &mut count, parameters.as_mut_ptr()) };
    check(
        index >= 0 && mode != 0 && count <= 4 && parameters.iter().all(|n| n.is_finite()),
        "Invalid local PDF link destination",
    )?;
    // For XYZ, retain the distinction between a fixed coordinate and null.
    let (mut hx, mut hy, mut hz, mut x, mut y, mut z) = (0, 0, 0, 0f32, 0f32, 0f32);
    let xyz = unsafe {
        (api.FPDFDest_GetLocationInPage)(dest, &mut hx, &mut hy, &mut hz, &mut x, &mut y, &mut z)
    };
    check(
        [x, y, z].iter().all(|n| n.is_finite()),
        "Invalid PDF link coordinates",
    )?;
    Ok(json!([
        index,
        mode,
        &parameters[..count as usize],
        xyz,
        hx,
        hy,
        hz,
        x,
        y,
        z
    ]))
}
