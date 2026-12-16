//! Version data for recorder-observed fonts. This inventory cannot establish
//! which glyphs used a font or detect lookups omitted by the TeX recorder.
#[cfg(test)]
mod tests;

use super::{dotted_number, Problem, Result};
use serde::Serialize;
use std::{fs, io::Read, path::Path};
use texloom_build::{
    scheduler::Cancellation,
    snapshot::{self, Fingerprint, Receipt},
};

#[derive(Serialize)]
pub(super) struct Font {
    origin: Origin,
    format: String,
    fingerprint: Fingerprint,
    // Collection order is significant. A missing version is never inferred
    // from a filename, the last-write time or the head table revision.
    versions: Option<Vec<Option<String>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Origin {
    Project,
    Toolchain,
}

pub(super) fn collect(receipt: &Receipt, cancel: &Cancellation) -> Result<Vec<Font>> {
    let mut fonts = Vec::new();
    let mut budget = 128 * 1024 * 1024u64;
    // A collection can reuse a naming table many times. Bound work across
    // the entire build, even if every table points at the same few bytes.
    let mut records_left = 131_072;
    let mut add = |origin, path: &Path, fingerprint: &Fingerprint| -> Result<()> {
        if cancel.cancelled() {
            return Err(Problem::Cancelled);
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            return Ok(());
        };
        let format = ext.to_ascii_lowercase();
        let versions = match format.as_str() {
            "ttf" | "otf" | "ttc" | "otc"
                if fingerprint.bytes <= budget && fingerprint.bytes <= 32 * 1024 * 1024 =>
            {
                budget -= fingerprint.bytes;
                let changed = |_| Problem::FontInputChanged;
                snapshot::check_plain(path).map_err(|_| Problem::FontInputChanged)?;
                let mut bytes = Vec::new();
                fs::File::open(path)
                    .map_err(changed)?
                    .take(fingerprint.bytes + 1)
                    .read_to_end(&mut bytes)
                    .map_err(changed)?;
                if Fingerprint::bytes(&bytes) != *fingerprint {
                    return Err(Problem::FontInputChanged);
                }
                open_type(&bytes, &mut records_left)
            }
            "ttf" | "otf" | "ttc" | "otc" | "tfm" | "ofm" | "vf" | "pfb" | "pfa" | "afm" | "pk"
            | "woff" | "woff2" => None,
            _ => return Ok(()),
        };
        fonts.push(Font {
            origin,
            format,
            fingerprint: fingerprint.clone(),
            versions,
        });
        Ok(())
    };
    for name in &receipt.used_project_inputs {
        let fingerprint = receipt.inputs.get(name).ok_or(Problem::FontInputChanged)?;
        add(Origin::Project, &receipt.directory.join(name), fingerprint)?;
    }
    for (path, input) in &receipt.toolchain_inputs {
        add(Origin::Toolchain, path, &input.fingerprint)?;
    }
    Ok(fonts)
}

fn short(bytes: &[u8], offset: usize) -> Option<usize> {
    Some(u16::from_be_bytes(bytes.get(offset..)?.get(..2)?.try_into().ok()?) as usize)
}

fn long(bytes: &[u8], offset: usize) -> Option<usize> {
    Some(u32::from_be_bytes(bytes.get(offset..)?.get(..4)?.try_into().ok()?) as usize)
}

// OpenType File Format and Naming Table specifications. Table offsets
// are file-relative even for collections. Name offsets are relative to the
// name table's string storage, independent of the surrounding font.
fn open_type(bytes: &[u8], records_left: &mut usize) -> Option<Vec<Option<String>>> {
    if !bytes.starts_with(b"ttcf") {
        return Some(vec![face_version(bytes, 0, records_left)]);
    }
    if !matches!(long(bytes, 4)?, 0x0001_0000 | 0x0002_0000) {
        return None;
    }
    let count = long(bytes, 8)?;
    if !(1..=128).contains(&count) {
        return None;
    }
    let mut versions = Vec::with_capacity(count);
    for index in 0..count {
        let offset = long(bytes, 12 + index * 4)?;
        versions.push(face_version(bytes, offset, records_left));
    }
    Some(versions)
}

fn face_version(file: &[u8], offset: usize, records_left: &mut usize) -> Option<String> {
    let face = file.get(offset..)?;
    if !face.starts_with(b"OTTO") && !face.starts_with(b"\x00\x01\x00\x00") {
        return None;
    }
    let count = short(face, 4)?;
    if count > 256 {
        return None;
    }
    let mut name = None;
    for table in face.get(12..12 + count * 16)?.chunks_exact(16) {
        if table.starts_with(b"name") {
            if name.is_some() {
                return None;
            }
            let start = long(table, 8)?;
            name = Some(file.get(start..)?.get(..long(table, 12)?)?);
        }
    }
    let table = name?;
    let count = short(table, 2)?;
    let storage = short(table, 4)?;
    if short(table, 0)? > 1 || count > 4096 || storage < 6 + count * 12 {
        return None;
    }
    if short(table, 0)? == 1 {
        let tags = 6 + count * 12;
        if storage < tags + 2 + 4 * short(table, tags)? {
            return None;
        }
    }
    *records_left = records_left.checked_sub(count)?;
    let strings = table.get(storage..)?;
    let mut version: Option<String> = None;
    for record in table.get(6..6 + count * 12)?.chunks_exact(12) {
        if short(record, 6)? != 5
            || !matches!(
                (short(record, 0)?, short(record, 2)?),
                (0, 0..=6) | (3, 1 | 10)
            )
        {
            continue;
        }
        let size = short(record, 8)?;
        if size > 512 || size % 2 != 0 {
            continue;
        }
        let text = strings.get(short(record, 10)?..)?.get(..size)?;
        let units = text
            .chunks_exact(2)
            .map(|pair| u16::from_be_bytes([pair[0], pair[1]]));
        let Ok(text) = char::decode_utf16(units).collect::<std::result::Result<String, _>>() else {
            continue;
        };
        // ID 5 may append licensing or vendor prose. Never export it.
        let Some(prefix) = text.get(..7) else {
            continue;
        };
        if !prefix.eq_ignore_ascii_case("Version") || !text[7..].starts_with(char::is_whitespace) {
            continue;
        }
        let number = text[7..]
            .trim_start()
            .split([';', ' ', '\t', '\0'])
            .next()?;
        if !dotted_number(number) {
            continue;
        }
        if version.as_deref().is_some_and(|prior| prior != number) {
            return None;
        }
        version = Some(number.to_owned());
    }
    version
}
