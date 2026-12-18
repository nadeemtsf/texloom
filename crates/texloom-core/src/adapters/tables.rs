//! Bounded source-native grid edits. All locations are derived again from
//! the acknowledged source. A rendered cell value is never an identifier.
use super::{
    argument, command, dimension, figures::caption_text, optional, parameter, placement,
    skip_literal, skip_space, Control, Parsed, Result,
};
use std::ops::Range;

const MAX: usize = 8;
const UNSUPPORTED: &str = "Use source editing for this table structure.";

struct Cell {
    body: Range<usize>,
    literal: Range<usize>,
    text: String,
}
struct Row {
    cells: Vec<Cell>,
    body: Range<usize>,
    end: usize,
}
struct Grid {
    columns: Vec<Range<usize>>,
    rows: Vec<Row>,
    caption: Option<Range<usize>>,
    caption_at: Option<usize>,
    range: Range<usize>,
}

fn columns(source: &str, spec: Range<usize>) -> Option<Vec<Range<usize>>> {
    let mut result = Vec::new();
    let mut at = spec.start;
    while at < spec.end {
        if source.as_bytes()[at].is_ascii_whitespace() || source.as_bytes()[at] == b'|' {
            at += 1;
            continue;
        }
        if result.len() == MAX {
            return None;
        }
        let start = at;
        if source.as_bytes()[at] == b'>' {
            let (body, next) = argument(source, at + 1).ok()?;
            if !matches!(&source[body], "\\bfseries" | "\\itshape" | "\\sffamily") {
                return None;
            }
            at = next;
        }
        match *source.as_bytes().get(at)? {
            b'l' | b'c' | b'r' => at += 1,
            b'p' | b'm' | b'b' => {
                let (width, end) = argument(source, at + 1).ok()?;
                if !dimension(&source[width], false, false) {
                    return None;
                }
                at = end;
            }
            _ => return None,
        }
        if at > spec.end {
            return None;
        }
        result.push(start..at);
    }
    (!result.is_empty()).then_some(result)
}

fn cell(source: &str, range: Range<usize>) -> Option<Cell> {
    let raw = &source[range.clone()];
    let start = range.start + raw.len() - raw.trim_start().len();
    let end = start + raw.trim().len();
    let body = start..end;
    let mut literal = body.clone();
    if &source[body.clone()] == "{}" {
        return Some(Cell {
            body,
            literal,
            text: String::new(),
        });
    } else if source[start..end].starts_with('\\') {
        let (name, after) = command(source, start);
        if matches!(name, "\\textbf" | "\\textit" | "\\emph" | "\\texttt") {
            let (content, next) = argument(source, after).ok()?;
            if next != end {
                return None;
            }
            literal = content;
        }
    }
    let text = caption_text(&source[literal.clone()])?;
    if text.len() > 1024 {
        return None;
    }
    Some(Cell {
        body,
        literal,
        text,
    })
}

fn rows(source: &str, mut at: usize, width: usize) -> Option<(Vec<Row>, usize)> {
    let mut result = Vec::new();
    loop {
        at = skip_space(source, at);
        if source[at..].starts_with("\\end{tabular}") {
            return (!result.is_empty()).then_some((result, at + "\\end{tabular}".len()));
        }
        if at >= source.len() {
            return None;
        }
        if source.as_bytes()[at] == b'\\' {
            let (name, next) = command(source, at);
            if matches!(name, "\\hline" | "\\toprule" | "\\midrule" | "\\bottomrule") {
                at = next;
                continue;
            }
        }
        if result.len() == MAX {
            return None;
        }
        let start = at;
        let mut begin = at;
        let mut cells = Vec::new();
        loop {
            match *source.as_bytes().get(at)? {
                b'%' | b'$' | b'#' | b'^' => return None,
                b'&' => {
                    cells.push(cell(source, begin..at)?);
                    if cells.len() >= width {
                        return None;
                    }
                    at += 1;
                    begin = at;
                }
                b'\\' => {
                    let (name, next) = command(source, at);
                    if name == "\\\\" || source[at..].starts_with("\\end{tabular}") {
                        cells.push(cell(source, begin..at)?);
                        if cells.len() != width {
                            return None;
                        }
                        let end = cells.last()?.body.end;
                        let finish = if name == "\\\\" { next } else { at };
                        if name == "\\\\"
                            && source[skip_space(source, finish)..].starts_with(['[', '*'])
                        {
                            return None;
                        }
                        result.push(Row {
                            cells,
                            body: start..end,
                            end: finish,
                        });
                        at = finish;
                        break;
                    }
                    if !matches!(
                        name,
                        "\\textbf"
                            | "\\textit"
                            | "\\emph"
                            | "\\texttt"
                            | "\\%"
                            | "\\&"
                            | "\\#"
                            | "\\$"
                            | "\\_"
                            | "\\{"
                            | "\\}"
                    ) {
                        return None;
                    }
                    at = next;
                }
                _ => at += 1,
            }
        }
    }
}

fn grid(source: &str, start: usize, in_float: bool, caption: Option<Range<usize>>) -> Option<Grid> {
    let mut at = start + "\\begin{tabular}".len();
    if let Some((pos, next)) = optional(source, at).ok()? {
        if !matches!(&source[pos], "t" | "b" | "c") {
            return None;
        }
        at = next;
    }
    let (spec, after) = argument(source, at).ok()?;
    let columns = columns(source, spec)?;
    let (rows, end) = rows(source, after, columns.len())?;
    let mut caption = caption;
    let mut caption_at = None;
    if in_float {
        let mut next = skip_space(source, end);
        if source[next..].starts_with("\\caption{") && caption.is_none() {
            let (body, last) = argument(source, next + "\\caption".len()).ok()?;
            caption_text(&source[body.clone()])?;
            caption = Some(body);
            next = skip_space(source, last);
        }
        if source[next..].starts_with("\\label{") && caption.is_some() {
            let (label, last) = argument(source, next + "\\label".len()).ok()?;
            if source[label].contains(['\\', '%', '{', '}']) {
                return None;
            }
            next = skip_space(source, last);
        }
        if !source[next..].starts_with("\\end{table}") {
            return None;
        }
        caption_at = Some(next);
    }
    Some(Grid {
        columns,
        rows,
        caption,
        caption_at,
        range: start..end,
    })
}

fn float_prefix(source: &str, mut at: usize, end: usize) -> Option<Option<Range<usize>>> {
    if let Some((options, next)) = optional(source, at).ok()? {
        if !placement(&source[options]) {
            return None;
        }
        at = next;
    }
    let mut caption = None;
    let mut label = false;
    loop {
        at = skip_space(source, at);
        if at == end {
            return Some(caption);
        }
        if at > end || source.as_bytes()[at] != b'\\' {
            return None;
        }
        let (name, next) = command(source, at);
        match name {
            "\\centering" => at = next,
            "\\caption" if caption.is_none() => {
                let (body, last) = argument(source, next).ok()?;
                caption_text(&source[body.clone()])?;
                caption = Some(body);
                at = last;
            }
            "\\label" if caption.is_some() && !label => {
                let (body, last) = argument(source, next).ok()?;
                if source[body].contains(['\\', '%', '{', '}']) {
                    return None;
                }
                label = true;
                at = last;
            }
            _ => return None,
        }
    }
}

fn collect(source: &str) -> Option<Vec<Grid>> {
    let (_, mut at, end) = crate::document_bounds(source).ok()?;
    let mut result = Vec::new();
    let mut depth = 0usize;
    let mut stack = Vec::new();
    while at < end {
        match source.as_bytes()[at] {
            b'%' => at = super::comment_end(source, at),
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
                let (name, next) = command(source, at);
                at = next;
                if let Some(after) = skip_literal(source, name, next) {
                    at = after;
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
                if depth != 0 || !matches!(name, "\\begin" | "\\end") {
                    continue;
                }
                let (env, after) = argument(source, at).ok()?;
                let env = &source[env];
                if name == "\\begin" {
                    if stack.len() == 128 {
                        return None;
                    }
                    if source[start..].starts_with("\\begin{tabular}") && result.len() < 64 {
                        let prefix = match stack.as_slice() {
                            [] => Some(None),
                            [("table", body)] => float_prefix(source, *body, start),
                            _ => None,
                        };
                        if let Some(item) = prefix
                            .and_then(|caption| grid(source, start, !stack.is_empty(), caption))
                        {
                            if item.range.end > end {
                                return None;
                            }
                            at = item.range.end;
                            result.push(item);
                            continue;
                        }
                    }
                    stack.push((env, after));
                } else if stack.pop()?.0 != env {
                    return None;
                }
                at = after;
            }
            _ => at += 1,
        }
    }
    (depth == 0 && stack.is_empty()).then_some(result)
}

pub(super) fn describe(source: &str, controls: &mut Vec<Parsed>) {
    if !source.contains("\\begin{tabular}") {
        return;
    }
    let Some(grids) = collect(source) else { return };
    for grid in grids {
        if controls.len() >= 2000 {
            return;
        }
        let mut parameters = Vec::new();
        for (row, item) in grid.rows.iter().enumerate() {
            for (column, cell) in item.cells.iter().enumerate() {
                parameters.push(parameter(
                    &format!("cell_{row}_{column}"),
                    &format!("Row {}, column {}", row + 1, column + 1),
                    &cell.text,
                    true,
                ));
            }
        }
        let caption = grid
            .caption
            .as_ref()
            .and_then(|range| caption_text(&source[range.clone()]));
        parameters.push(parameter(
            "table_caption",
            "Table caption",
            caption.as_deref().unwrap_or(""),
            true,
        ));
        let line = source[..grid.range.start]
            .bytes()
            .filter(|b| *b == b'\n')
            .count()
            + 1;
        controls.push(Parsed {
            control: Control {
                id: controls.len(),
                kind: "table-grid".into(),
                line,
                label: format!(
                    "Edit table · {} rows × {} columns",
                    grid.rows.len(),
                    grid.columns.len()
                ),
                parameters,
                reason: None,
                removable_image: false,
            },
            slots: Vec::new(),
            command: grid.range,
        });
    }
}

fn swap(text: &mut String, source: &str, a: Range<usize>, b: Range<usize>) {
    text.replace_range(b.clone(), &source[a.clone()]);
    text.replace_range(a, &source[b]);
}

fn adjacent(index: usize, count: usize, earlier: bool) -> Result<usize> {
    let first = if earlier {
        index.checked_sub(1)
    } else {
        Some(index)
    };
    first
        .filter(|i| i + 1 < count)
        .ok_or_else(|| "No adjacent destination in this table.".into())
}

fn change_column(
    grid: &Grid,
    source: &str,
    updated: &mut String,
    col: usize,
    action: &str,
) -> Result<()> {
    let width = grid.columns.len();
    let spec = &grid.columns[col];
    let first = match action {
        "left" | "right" => Some(adjacent(col, width, action == "left")?),
        "insert" if width < MAX => None,
        "delete" if width > 1 => None,
        _ => return Err(UNSUPPORTED.into()),
    };
    // Work backwards so all coordinates continue to address the original.
    for row in grid.rows.iter().rev() {
        let cells = &row.cells;
        if let Some(i) = first {
            swap(
                updated,
                source,
                cells[i].body.clone(),
                cells[i + 1].body.clone(),
            );
        } else if action == "insert" {
            updated.insert_str(cells[col].body.end, " & {}");
        } else {
            let range = if col + 1 < width {
                cells[col].body.start..cells[col + 1].body.start
            } else {
                cells[col - 1].body.end..cells[col].body.end
            };
            updated.replace_range(range, "");
        }
    }
    if let Some(i) = first {
        swap(
            updated,
            source,
            grid.columns[i].clone(),
            grid.columns[i + 1].clone(),
        );
    } else if action == "insert" {
        let ruled = grid
            .columns
            .get(col + 1)
            .is_some_and(|next| source[spec.end..next.start].contains('|'))
            || source[spec.end..].trim_start().starts_with('|');
        updated.insert_str(spec.end, if ruled { "|c" } else { "c" });
    } else {
        let range = if col + 1 < width {
            spec.start..grid.columns[col + 1].start
        } else {
            grid.columns[col - 1].end..spec.end
        };
        updated.replace_range(range, "");
    }
    Ok(())
}

fn contents(grid: &Grid) -> Vec<String> {
    grid.rows
        .iter()
        .flat_map(|row| row.cells.iter().map(|cell| cell.text.clone()))
        .collect()
}

pub(super) fn apply(
    source: &str,
    parsed: &Parsed,
    key: &str,
    value: &str,
) -> Result<(String, super::ParameterEffect)> {
    let grids = collect(source).ok_or(UNSUPPORTED)?;
    let index = grids
        .iter()
        .position(|grid| grid.range == parsed.command)
        .ok_or(UNSUPPORTED)?;
    let grid = &grids[index];
    let mut updated = source.to_owned();
    let newline = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut height = grid.rows.len();
    let mut width = grid.columns.len();
    if value.len() > 1024
        || value
            .chars()
            .any(|ch| ch.is_control() || matches!(ch, '\\' | '~' | '^'))
    {
        return Err("Use single-line plain text without commands, tildes or carets.".into());
    }
    let literal = crate::escape_text(value.trim());
    if key == "table_caption" {
        if literal.is_empty() {
            return Err("Enter a caption.".into());
        }
        if let Some(body) = &grid.caption {
            updated.replace_range(body.clone(), &literal);
        } else if let Some(at) = grid.caption_at {
            updated.insert_str(at, &format!("\\caption{{{literal}}}{newline}"));
        } else {
            let original = &source[grid.range.clone()];
            let wrapped = format!("\\begin{{table}}[htbp]{newline}\\centering{newline}{original}{newline}\\caption{{{literal}}}{newline}\\end{{table}}");
            updated.replace_range(grid.range.clone(), &wrapped);
        }
    } else {
        let mut parts = key.split('_');
        let action = parts.next().ok_or(UNSUPPORTED)?;
        let row = parts
            .next()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|r| *r < height)
            .ok_or(UNSUPPORTED)?;
        let col = parts
            .next()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|c| *c < width)
            .ok_or(UNSUPPORTED)?;
        if parts.next().is_some() || (action != "cell" && !value.is_empty()) {
            return Err(UNSUPPORTED.into());
        }
        let target = &grid.rows[row];
        match action {
            "cell" => {
                let cell = &target.cells[col];
                let replacement = if literal.is_empty() && cell.body == cell.literal {
                    "{}"
                } else {
                    &literal
                };
                updated.replace_range(cell.literal.clone(), replacement);
            }
            "up" | "down" => {
                let i = adjacent(row, height, action == "up")?;
                swap(
                    &mut updated,
                    source,
                    grid.rows[i].body.clone(),
                    grid.rows[i + 1].body.clone(),
                );
            }
            "addrow" if height < MAX => {
                let empty = vec!["{}"; width].join(" & ");
                updated.insert_str(target.body.end, &format!(" \\\\{newline}{empty}"));
                height += 1;
            }
            "delrow" if height > 1 => {
                // Keep adjacent rules adjacent. Leaving an empty physical
                // line before \hline can introduce a TeX paragraph token.
                let mut removed = target.body.start..target.end;
                let line = source[..removed.start].rfind('\n').map_or(0, |n| n + 1);
                if source[line..removed.start]
                    .trim_matches([' ', '\t'])
                    .is_empty()
                {
                    let tail = source[removed.end..].trim_start_matches([' ', '\t']);
                    if let Some(rest) = tail
                        .strip_prefix("\r\n")
                        .or_else(|| tail.strip_prefix('\n'))
                    {
                        removed = line..source.len() - rest.len();
                    }
                }
                updated.replace_range(removed, "");
                height -= 1;
            }
            "addcol" | "delcol" | "left" | "right" => {
                let change = match action {
                    "addcol" => "insert",
                    "delcol" => "delete",
                    _ => action,
                };
                change_column(grid, source, &mut updated, col, change)?;
                if action == "addcol" {
                    width += 1;
                }
                if action == "delcol" {
                    width -= 1;
                }
            }
            _ => return Err(UNSUPPORTED.into()),
        }
    }
    let candidate = collect(&updated).ok_or(UNSUPPORTED)?;
    let table = candidate.get(index).ok_or(UNSUPPORTED)?;
    if candidate.len() != grids.len() || table.rows.len() != height || table.columns.len() != width
    {
        return Err("The edit did not preserve the expected table boundaries.".into());
    }
    Ok((
        updated,
        super::ParameterEffect::TableContent {
            before: contents(grid),
            after: contents(table),
            caption: (key == "table_caption").then(|| value.trim().to_owned()),
        },
    ))
}
