//! Lossless, occurrence-scoped changes to literal raster commands. All lengths
//! crossing the UI boundary are thousandths of a PDF point (bp). No raw TeX
//! option or arbitrary file name is accepted from the picture editor.
use super::{argument, dimension, optional, options, scan, Result};
use std::ops::Range;
mod raster;
pub use raster::natural_size;

const BOX: &str = r"\noindent\makebox[\linewidth][";
const UNSUPPORTED: &str = "This picture uses a source expression or layout that cannot be edited safely. Use the source editor.";
const MAX: u32 = 14_400_000;

#[derive(Clone, Debug, Default)]
pub struct Edit {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub rotation: Option<u16>,
    pub trim: Option<[u32; 4]>,
    pub alignment: Option<String>,
    pub replacement: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Picture {
    pub control: usize,
    pub line: usize,
    pub asset: String,
    pub figure: bool,
    pub sizing: &'static str,
    pub alignment: String,
    pub rotation: u16,
    pub trim: [u32; 4],
    command: Range<usize>,
    outer: Range<usize>,
    path: Range<usize>,
    options: Option<Range<usize>>,
    can_align: bool,
}

pub struct Change {
    pub source: String,
    pub original_probe: String,
    pub edited_probe: String,
    pub ordinal: usize,
    pub count: usize,
    pub original_asset: String,
    pub edited_asset: String,
    pub rotation: u16,
    pub before_trim: [u32; 4],
    pub after_trim: [u32; 4],
    pub before_rotation: u16,
}

// Share the exact alignment grammar with caption, reordering and reference
// deletion. A surrounding macro or any extra material inside the box is not
// an alignment we can own.
pub(super) fn envelope(source: &str, command: &Range<usize>) -> (Range<usize>, &'static str) {
    let bare = || (command.clone(), "");
    let Some(start) = command.start.checked_sub(BOX.len() + 3) else {
        return bare();
    };
    let Some(prefix) = source
        .get(start..command.start)
        .and_then(|s| s.strip_prefix(BOX))
    else {
        return bare();
    };
    let side = match prefix {
        "l]{" => "l",
        "c]{" => "c",
        "r]{" => "r",
        _ => return bare(),
    };
    if source.as_bytes().get(command.end) == Some(&b'}') {
        (start..command.end + 1, side)
    } else {
        bare()
    }
}

fn bp(trim: &str) -> Option<u32> {
    let number = trim.strip_suffix("bp").unwrap_or(trim);
    if !number.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    let n = number.parse::<f64>().ok()?;
    (n.is_finite() && (0.0..=14400.0).contains(&n)).then(|| (n * 1000.0).round() as u32)
}

fn parse_trim(s: &str) -> Option<[u32; 4]> {
    let v = s
        .strip_prefix('{')
        .and_then(|s| s.strip_suffix('}'))
        .unwrap_or(s);
    v.split_ascii_whitespace()
        .map(bp)
        .collect::<Option<Vec<_>>>()?
        .try_into()
        .ok()
}

fn size_key(key: &str) -> bool {
    matches!(key, "width" | "height" | "scale" | "keepaspectratio")
}

fn isolated(source: &str, range: &Range<usize>) -> bool {
    let prior = source[..range.start]
        .rsplit('\n')
        .nth(1)
        .unwrap_or("")
        .trim();
    let next = source[range.end..].split('\n').nth(1).unwrap_or("").trim();
    (prior.is_empty() || prior == r"\begin{document}" || prior == r"\par")
        && (next.is_empty() || next == r"\end{document}" || next == r"\par")
}

pub fn describe(source: &str) -> Result<Vec<Picture>> {
    if source.len() > 4_000_000 {
        return Err(UNSUPPORTED.into());
    }
    let mut pictures = Vec::new();
    for item in scan(source, Vec::new()) {
        let control = item.control;
        if control.kind != "image" {
            continue;
        }
        let caption = control
            .parameters
            .iter()
            .find(|p| p.key == "figure_caption");
        if !control.removable_image || caption.is_none() || pictures.len() >= 64 {
            return Err(UNSUPPORTED.into());
        }
        let figure = caption.unwrap().label == "Figure caption";
        let command = item.command;
        let start = command.start + r"\includegraphics".len();
        if source.as_bytes().get(start) == Some(&b'*') {
            return Err(UNSUPPORTED.into());
        }
        let opts = optional(source, start)?;
        let (path, end) = argument(source, opts.as_ref().map_or(start, |p| p.1))?;
        if end != command.end {
            return Err(UNSUPPORTED.into());
        }
        let mut trim = None;
        let mut clip = false;
        let mut rotation = None;
        let (mut has_width, mut has_height, mut scaled, mut keep) = (false, false, false, false);
        if let Some((range, _)) = &opts {
            for (_, key, value) in options(source, range.clone())? {
                match key.as_str() {
                    "width" | "height" if rotation.is_none() && dimension(&value, false, false) => {
                        if key == "width" {
                            has_width = true;
                        } else {
                            has_height = true;
                        }
                    }
                    "keepaspectratio" if matches!(value.as_str(), "true" | "false") => {
                        keep = value == "true"
                    }
                    "scale"
                        if rotation.is_none()
                            && value
                                .parse::<f64>()
                                .is_ok_and(|x| x.is_finite() && x > 0. && x <= 100.) =>
                    {
                        scaled = true
                    }
                    "angle" => {
                        let angle = value.parse::<i16>().map_err(|_| UNSUPPORTED)?;
                        if angle % 90 != 0 {
                            return Err(UNSUPPORTED.into());
                        }
                        rotation = Some(angle.rem_euclid(360) as u16);
                    }
                    "trim" => trim = Some(parse_trim(&value).ok_or(UNSUPPORTED)?),
                    "clip" if value == "true" => clip = true,
                    "interpolate" if matches!(value.as_str(), "true" | "false") => (),
                    "draft" if value == "false" => (),
                    _ => return Err(UNSUPPORTED.into()),
                }
            }
        }
        if trim.is_some() && !clip || scaled && (has_width || has_height) {
            return Err(UNSUPPORTED.into());
        }
        let (outer, alignment) = envelope(source, &command);
        pictures.push(Picture {
            control: control.id,
            sizing: match (has_width, has_height, keep) {
                (true, true, true) => "contain",
                (true, true, false) => "fixed",
                (true, false, _) => "width",
                (false, true, _) => "height",
                _ => "scale",
            },
            line: control.line,
            asset: source[path.clone()].to_owned(),
            figure,
            alignment: alignment.to_owned(),
            rotation: rotation.unwrap_or(0),
            trim: trim.unwrap_or([0; 4]),
            can_align: figure || isolated(source, &outer),
            outer,
            command,
            path,
            options: opts.map(|o| o.0),
        });
    }
    Ok(pictures)
}

fn length(n: u32) -> String {
    let v = format!("{}.{:03}", n / 1000, n % 1000);
    format!("{}bp", v.trim_end_matches('0').trim_end_matches('.'))
}

fn staged_asset(path: &str) -> bool {
    let Some((sha, ext)) = path
        .strip_prefix("images/texloom-")
        .and_then(|s| s.split_once('.'))
    else {
        return false;
    };
    sha.len() == 64
        && sha
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        && matches!(ext, "png" | "jpg" | "jpeg")
}

impl Picture {
    pub fn can_align(&self) -> bool {
        self.can_align
    }

    fn probe(&self, source: &str) -> String {
        let mut result = source.to_owned();
        result.replace_range(
            self.command.clone(),
            &format!(r"\leavevmode\phantom{{{}}}", &source[self.command.clone()]),
        );
        result
    }

    fn resize(&self, source: &str, edit: &Edit) -> Result<String> {
        let mut result = source[self.command.clone()].to_owned();
        let relative = |r: Range<usize>| r.start - self.command.start..r.end - self.command.start;
        if let Some(asset) = &edit.replacement {
            if !staged_asset(asset) {
                return Err("Choose a staged PNG or JPEG image.".into());
            }
            result.replace_range(relative(self.path.clone()), asset);
        }
        if edit.height.is_some() && edit.width.is_none()
            || [edit.width, edit.height]
                .into_iter()
                .flatten()
                .any(|n| !(1000..=MAX).contains(&n))
            || edit.trim.is_some_and(|t| t.iter().any(|x| *x > MAX))
            || edit
                .rotation
                .is_some_and(|n| !matches!(n, 0 | 90 | 180 | 270))
        {
            return Err("Check the picture dimensions, crop margins and rotation.".into());
        }
        if edit.width.is_some() || edit.rotation.is_some() || edit.trim.is_some() {
            let mut parts = Vec::new();
            let mut angle = None;
            if let Some(range) = &self.options {
                for (span, key, _) in options(source, range.clone())? {
                    let raw = source[span].to_owned();
                    if key == "angle" {
                        angle = Some(raw);
                        continue;
                    }
                    if edit.width.is_some() && size_key(&key)
                        || edit.trim.is_some() && matches!(key.as_str(), "clip" | "trim")
                    {
                        continue;
                    }
                    parts.push(raw);
                }
            }
            if let Some(t) = edit.trim.filter(|t| *t != [0; 4]) {
                let values = t.map(length).join(" ");
                parts.extend([format!("trim={{{values}}}"), "clip".into()]);
            }
            if let Some(w) = edit.width {
                parts.push(format!("width={}", length(w)));
                if let Some(h) = edit.height {
                    parts.push(format!("height={}", length(h)));
                }
            }
            if let Some(rotation) = edit.rotation {
                angle = (rotation != 0).then(|| format!("angle={rotation}"));
            }
            parts.extend(angle);
            let new = if parts.is_empty() {
                String::new()
            } else {
                format!("[{}]", parts.join(","))
            };
            let at = r"\includegraphics".len();
            let range = self
                .options
                .clone()
                .map_or(at..at, |r| relative(r.start - 1..r.end + 1));
            result.replace_range(range, &new);
        }
        let alignment = edit.alignment.as_deref().unwrap_or(&self.alignment);
        if alignment != self.alignment && !self.can_align {
            return Err("Alignment needs a separate paragraph or a supported figure.".into());
        }
        match alignment {
            "" => Ok(result),
            "l" | "c" | "r" => Ok(format!("{BOX}{alignment}]{{{result}}}")),
            _ => Err("Unknown picture alignment.".into()),
        }
    }
}

pub fn apply(source: &str, expected: &str, control: usize, edit: &Edit) -> Result<Change> {
    if source != expected {
        return Err("The source changed. Select the picture again.".into());
    }
    let pictures = describe(source)?;
    let ordinal = pictures
        .iter()
        .position(|p| p.control == control)
        .ok_or(UNSUPPORTED)?;
    let picture = &pictures[ordinal];
    let mut updated = source.to_owned();
    updated.replace_range(picture.outer.clone(), &picture.resize(source, edit)?);
    if updated == source {
        return Err("No change to the selected picture.".into());
    }
    let next = describe(&updated)?;
    if next.len() != pictures.len()
        || next[ordinal].control != control
        || next[ordinal].figure != picture.figure
        || next[ordinal].line != picture.line
    {
        return Err(UNSUPPORTED.into());
    }
    let edited = &next[ordinal];
    Ok(Change {
        original_probe: picture.probe(source),
        edited_probe: edited.probe(&updated),
        ordinal,
        count: pictures.len(),
        original_asset: picture.asset.clone(),
        edited_asset: edited.asset.clone(),
        rotation: edited.rotation,
        source: updated,
        before_trim: picture.trim,
        after_trim: edited.trim,
        before_rotation: picture.rotation,
    })
}
