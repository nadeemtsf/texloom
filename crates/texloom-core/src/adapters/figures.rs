//! Move complete source fragments including captions and labels, never files.
use super::{
    argument, command, comment_end, optional, parameter, placement, skip_literal, ParameterEffect,
    Parsed, Result,
};
use std::{collections::BTreeMap, ops::Range};

struct Figure {
    image: usize,
    range: Range<usize>,
    caption: Option<(Range<usize>, String)>,
    end: Option<usize>,
}

fn line_bounds(source: &str, range: Range<usize>) -> Option<Range<usize>> {
    let start = source[..range.start].rfind('\n').map_or(0, |at| at + 1);
    let end = source[range.end..]
        .find('\n')
        .map_or(source.len(), |n| range.end + n);
    let tail = source[range.end..end].trim();
    if !source[start..range.start].trim().is_empty() || (!tail.is_empty() && !tail.starts_with('%'))
    {
        return None;
    }
    Some(start..end - usize::from(source[..end].ends_with('\r')))
}

pub(super) fn caption_text(value: &str) -> Option<String> {
    let mut chars = value.chars();
    let mut text = String::new();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            let escaped = chars.next()?;
            if !"%&#_{}$".contains(escaped) {
                return None;
            }
            text.push(escaped);
        } else if ch.is_control() || "%&#_{}$~^".contains(ch) {
            return None;
        } else {
            text.push(ch);
        }
    }
    Some(text)
}

fn figure(
    source: &str,
    start: usize,
    mut at: usize,
    end: usize,
    next: usize,
    images: &BTreeMap<usize, (usize, usize)>,
) -> Option<Figure> {
    let range = line_bounds(source, start..next)?;
    if let Some((options, after)) = optional(source, at).ok()? {
        if !placement(&source[options]) {
            return None;
        }
        at = after;
    }
    let mut image = None;
    let mut caption = None;
    let mut label = false;
    while at < end {
        let byte = source.as_bytes()[at];
        if byte.is_ascii_whitespace() {
            at += 1;
            continue;
        }
        if byte == b'%' {
            at = comment_end(source, at);
            continue;
        }
        if byte != b'\\' {
            return None;
        }
        let (name, after) = command(source, at);
        match name {
            "\\centering" if image.is_none() => at = after,
            "\\includegraphics" | "\\noindent" if image.is_none() => {
                let &(id, finish) = images.get(&at)?;
                image = Some(id);
                at = finish;
            }
            "\\caption" if image.is_some() && caption.is_none() => {
                let (body, finish) = argument(source, after).ok()?;
                let text = caption_text(&source[body.clone()])?;
                caption = Some((body, text));
                at = finish;
            }
            "\\label" if caption.is_some() && !label => {
                let (body, finish) = argument(source, after).ok()?;
                if source[body].contains(['\\', '{', '}', '%']) {
                    return None;
                }
                at = finish;
                label = true;
            }
            _ => return None,
        }
    }
    if at != end {
        return None;
    }
    Some(Figure {
        image: image?,
        range,
        caption,
        end: Some(end),
    })
}

fn collect(source: &str, controls: &[Parsed]) -> Option<Vec<Figure>> {
    let images: BTreeMap<_, _> = controls
        .iter()
        .filter(|p| p.control.removable_image)
        .map(|p| {
            let (outer, _) = super::pictures::envelope(source, &p.command);
            (outer.start, (p.control.id, outer.end))
        })
        .collect();
    if images.is_empty() {
        return None;
    }
    let (_, mut at, end) = crate::document_bounds(source).ok()?;
    let mut figures = Vec::new();
    let mut stack = Vec::new();
    let mut depth = 0usize;
    while at < end {
        match source.as_bytes()[at] {
            b'%' => at = comment_end(source, at),
            b'{' => {
                depth += 1;
                at += 1;
            }
            b'}' => {
                depth = depth.checked_sub(1)?;
                at += 1;
            }
            b'\\' => {
                let start = at;
                let (name, after) = command(source, at);
                at = after;
                if let Some(next) = skip_literal(source, name, after) {
                    at = next;
                    continue;
                }
                if name.starts_with("\\if")
                    || matches!(
                        name,
                        "\\catcode" | "\\def" | "\\let" | "\\csname" | "\\newcommand"
                    )
                {
                    return None;
                }
                if depth != 0 {
                    continue;
                }
                match name {
                    "\\begin" | "\\end" => {
                        let (arg, next) = argument(source, after).ok()?;
                        let env = &source[arg];
                        if name == "\\begin" {
                            if stack.len() >= 128 {
                                return None;
                            }
                            stack.push((env, start, next));
                        } else {
                            let (opened, begin, body) = stack.pop()?;
                            if env != opened {
                                return None;
                            }
                            if env == "figure" && stack.is_empty() {
                                if let Some(parsed) =
                                    figure(source, begin, body, start, next, &images)
                                {
                                    figures.push(parsed);
                                }
                            }
                        }
                        at = next;
                    }
                    "\\includegraphics" | "\\noindent" if stack.is_empty() => {
                        if let Some(&(image, finish)) = images.get(&start) {
                            let range = line_bounds(source, start..finish)?;
                            figures.push(Figure {
                                image,
                                range,
                                caption: None,
                                end: None,
                            });
                            at = finish;
                        }
                    }
                    _ => {}
                }
            }
            _ => at += 1,
        }
    }
    (stack.is_empty() && depth == 0).then_some(figures)
}

fn pair(source: &str, first: &Figure, second: &Figure) -> bool {
    first.end.is_some() == second.end.is_some()
        && first.range.end <= second.range.start
        && source[first.range.end..second.range.start]
            .lines()
            .all(|line| line.trim().is_empty() || line.trim_start().starts_with('%'))
}

pub(super) fn describe(source: &str, controls: &mut [Parsed]) {
    let Some(items) = collect(source, controls) else {
        return;
    };
    for (index, item) in items.iter().enumerate() {
        let params = &mut controls[item.image].control.parameters;
        let label = if item.end.is_none() {
            "Caption (creates a figure)"
        } else {
            "Figure caption"
        };
        let value = item.caption.as_ref().map_or("", |(_, text)| text.as_str());
        params.push(parameter("figure_caption", label, value, true));
        if index > 0 && pair(source, &items[index - 1], item) {
            params.push(parameter(
                "figure_earlier",
                "Move earlier in source",
                "",
                true,
            ));
        }
        if items
            .get(index + 1)
            .is_some_and(|next| pair(source, item, next))
        {
            params.push(parameter("figure_later", "Move later in source", "", true));
        }
    }
}

pub(super) fn apply(
    source: &str,
    controls: &[Parsed],
    id: usize,
    key: &str,
    value: &str,
) -> Result<(String, ParameterEffect)> {
    let items = collect(source, controls).ok_or("Choose a standalone image or a simple figure.")?;
    let index = items
        .iter()
        .position(|item| item.image == id)
        .ok_or("Choose a supported image.")?;
    let item = &items[index];
    let mut updated = source.to_owned();
    if key == "figure_caption" {
        let value = value.trim();
        if value.is_empty()
            || value.len() > 2048
            || value
                .chars()
                .any(|c| c.is_control() || matches!(c, '\\' | '^' | '~'))
        {
            return Err("Enter a single plain caption without commands, carets or tildes.".into());
        }
        let text = crate::escape_text(value);
        let newline = if source[item.range.clone()].contains("\r\n")
            || source[item.range.end..].starts_with("\r\n")
        {
            "\r\n"
        } else {
            "\n"
        };
        if let Some((range, _)) = &item.caption {
            updated.replace_range(range.clone(), &text);
        } else if let Some(end) = item.end {
            updated.insert_str(end, &format!("\\caption{{{text}}}{newline}"));
        } else {
            let content = &source[item.range.clone()];
            let block = format!("\\begin{{figure}}[htbp]{newline}\\centering{newline}{content}{newline}\\caption{{{text}}}{newline}\\end{{figure}}");
            updated.replace_range(item.range.clone(), &block);
        }
        return Ok((updated, ParameterEffect::FigureCaption));
    }
    let first = match key {
        "figure_earlier" if index > 0 => index - 1,
        "figure_later" if index + 1 < items.len() => index,
        _ => return Err("There is no compatible destination.".into()),
    };
    let (a, b) = (&items[first], &items[first + 1]);
    if !value.is_empty() || !pair(source, a, b) {
        return Err("Move only consecutive images or consecutive simple figures.".into());
    }
    updated.replace_range(b.range.clone(), &source[a.range.clone()]);
    updated.replace_range(a.range.clone(), &source[b.range.clone()]);
    Ok((updated, ParameterEffect::FigureOrder))
}
