use crate::document::projection::{
    line_ending_at, source_line_end, terminator_width, EditorProjection,
};
use crate::literal_text::validate_generated_inline_commands;
use crate::{
    argument, command, document_bounds, escape_text, explicit_text_symbol,
    objects::simple_definitions, skip_literal, skip_space, Result, NONBREAKING_SPACE,
};
use std::{collections::BTreeSet, ops::Range};

mod fragments;

const TAB: &str = r"\mbox{\ \ \ \ }";
const EMPTY_LINE: &str = r"\mbox{}";

#[derive(Clone, Debug)]
struct Piece {
    source: Range<usize>,
    text: String,
    style: Option<usize>,
    generated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InlineHeading {
    command_start: usize,
    pub after: usize,
    pub numbered: bool,
}

#[derive(Debug)]
pub struct InlineFlow {
    pub range: Range<usize>,
    pub text: String,
    pub heading: Option<InlineHeading>,
    pub list_item: bool,
    bullet_item: bool,
    numbered_tail: bool,
    pub partial_start: bool,
    /// Text within a command argument, table cell or other part of a line.
    pub fragment: bool,
    pieces: Vec<Piece>,
    hard_lines: bool,
}

fn line_break(source: &str, end: usize) -> Option<usize> {
    let mut cursor = end;
    if source.as_bytes().get(cursor) == Some(&b'*') {
        cursor += 1;
    }
    if let Some(options) = source.get(cursor..)?.strip_prefix('[') {
        let close = options.find(']')?;
        let length = &options[..close];
        if length.contains(['\n', '\r', '{', '}', '%', '\\']) {
            return None;
        }
        cursor += close + 2;
    }
    let remaining = source.get(cursor..)?.trim_start_matches([' ', '\t']);
    let newline = terminator_width(remaining);
    Some(if newline == 0 {
        cursor
    } else {
        source.len() - remaining[newline..].trim_start_matches([' ', '\t']).len()
    })
}

fn push(pieces: &mut Vec<Piece>, source: Range<usize>, text: impl Into<String>) {
    pieces.push(Piece {
        source,
        text: text.into(),
        style: None,
        generated: false,
    });
}

fn punctuation_ligature(source: &str) -> Option<(&'static str, &'static str)> {
    // Prefer the longest dash spelling within contiguous literal source.
    Some(match source.as_bytes() {
        [b'-', b'-', b'-', ..] => ("---", "—"),
        [b'-', b'-', ..] => ("--", "–"),
        [b'`', b'`', ..] => ("``", "“"),
        [b'\'', b'\'', ..] => ("''", "”"),
        _ => return None,
    })
}

fn is_punctuation_ligature(source: &str, text: &str) -> bool {
    punctuation_ligature(source).is_some_and(|(spelling, glyph)| spelling == source && glyph == text)
}

fn shorthand<'a>(source: &'a str, piece: &Piece) -> Option<&'a str> {
    let spelling = source.get(piece.source.clone())?;
    is_punctuation_ligature(spelling, &piece.text).then_some(spelling)
}

/// Only allocate a second display string for a passage with shorthand.
pub fn literal_inline_text(source: &str, flow: &InlineFlow) -> Option<String> {
    let mut text: Option<String> = None;
    let mut displayed = 0;
    for piece in &flow.pieces {
        if let Some(spelling) = shorthand(source, piece) {
            text.get_or_insert_with(|| flow.text[..displayed].to_owned()).push_str(spelling);
        } else if let Some(text) = &mut text {
            text.push_str(&piece.text);
        }
        displayed += piece.text.len();
    }
    text
}

/// Locate projected local macro expansions in both rendered spellings.
pub fn inline_generated_anchors(source: &str, flow: &InlineFlow) -> Vec<(Range<usize>, usize, usize)> {
    let Some(last) = flow.pieces.iter().rposition(|piece| piece.generated) else {
        return Vec::new();
    };
    let (mut normal, mut literal) = (0, 0);
    let mut anchors = Vec::new();
    for piece in &flow.pieces[..=last] {
        let width = piece.text.encode_utf16().count();
        if piece.generated {
            anchors.push((normal..normal + width, literal, piece.source.start));
        }
        normal += width;
        literal += shorthand(source, piece).map_or(width, str::len);
    }
    anchors
}

#[test]
fn local_generators_keep_their_use_sites_in_both_display_spellings() {
    let source = concat!(
        "\\documentclass{article}\n\\newcommand{\\Name}{Ada 🧪}\n\\begin{document}\n",
        "A---\\textbf{\\Name{}} meets \\Name{}.\n\\end{document}\n",
    );
    let flows = inline_flows(source);
    let flow = flows.iter().find(|flow| flow.text == "A—Ada 🧪 meets Ada 🧪.").unwrap();
    let first = source.find("\\Name{}}").unwrap();
    let second = source.rfind("\\Name{}").unwrap();
    assert_eq!(
        inline_generated_anchors(source, flow),
        vec![(2..8, 4, first), (15..21, 17, second)]
    );
}

/// Expand the source positions only when editing a verified literal reading.
pub fn literal_inline_flow(source: &str, flow: &InlineFlow) -> Option<InlineFlow> {
    let text = literal_inline_text(source, flow)?;
    let mut pieces = Vec::with_capacity(flow.pieces.len());
    for piece in &flow.pieces {
        if shorthand(source, piece).is_some() {
            for (index, ch) in source[piece.source.clone()].char_indices() {
                let start = piece.source.start + index;
                pieces.push(Piece {
                    source: start..start + ch.len_utf8(),
                    text: ch.to_string(),
                    style: piece.style,
                    generated: false,
                });
            }
        } else {
            pieces.push(piece.clone());
        }
    }
    Some(InlineFlow {
        range: flow.range.clone(),
        text,
        heading: flow.heading,
        list_item: flow.list_item,
        bullet_item: flow.bullet_item,
        numbered_tail: flow.numbered_tail,
        partial_start: flow.partial_start,
        fragment: flow.fragment,
        pieces,
        hard_lines: flow.hard_lines,
    })
}

fn parse(
    source: &str,
    range: Range<usize>,
    definitions: &[(String, String)],
    pieces: &mut Vec<Piece>,
    punctuation_ligatures: bool,
    polyglossia: bool,
    depth: usize,
) -> Option<()> {
    if depth > 16 {
        return None;
    }
    let mut cursor = range.start;
    while cursor < range.end {
        cursor = parse_token(source, cursor, range.end, definitions, pieces, punctuation_ligatures, polyglossia, depth)?;
    }
    Some(())
}

/// Read one displayed character, symbol, formatted span or local text macro.
#[allow(clippy::too_many_arguments)]
fn parse_token(
    source: &str,
    cursor: usize,
    limit: usize,
    definitions: &[(String, String)],
    pieces: &mut Vec<Piece>,
    punctuation_ligatures: bool,
    polyglossia: bool,
    depth: usize,
) -> Option<usize> {
    let rest = &source[cursor..limit];
    let ch = rest.chars().next()?;
    if rest.starts_with("{}") {
        return Some(cursor + 2);
    }
    let mut end = cursor + ch.len_utf8();
    if ch == '\\' {
        let (name, after) = command(source, cursor);
        if after > limit {
            return None;
        }
        end = after;
        let symbol = explicit_text_symbol(name);
        let mut generated = false;
        let text = match name {
            "\\\\" => {
                end = line_break(&source[..limit], after)?;
                "\n"
            }
            "\\textbf" | "\\textit" | "\\textsl" | "\\textsc" | "\\textsf" | "\\textrm"
            | "\\texttt" | "\\emph" | "\\underline" | "\\textarabic" | "\\texthebrew"
                if polyglossia || !matches!(name, "\\textarabic" | "\\texthebrew") => {
                let (inner, after_arg) = argument(source, after).ok()?;
                if after_arg > limit || source[after..inner.start].contains('%') {
                    return None;
                }
                let first_piece = pieces.len();
                let ligatures = match name {
                    "\\texttt" => false,
                    "\\textsf" | "\\textrm" => true,
                    _ => punctuation_ligatures,
                };
                parse(source, inner, definitions, pieces, ligatures, polyglossia, depth + 1)?;
                for piece in &mut pieces[first_piece..] {
                    piece.style.get_or_insert(cursor);
                }
                return Some(after_arg);
            }
            "\\mbox" if rest.starts_with(TAB) => {
                end = cursor + TAB.len();
                "\t"
            }
            "\\mbox" if rest.starts_with(EMPTY_LINE) => {
                end = cursor + EMPTY_LINE.len();
                ""
            }
            "\\%" => "%",
            "\\&" => "&",
            "\\$" => "$",
            "\\#" => "#",
            "\\_" => "_",
            "\\{" => "{",
            "\\}" => "}",
            "\\ " => " ",
            _ if symbol.is_some() && source[after..limit].starts_with("{}") => {
                end += 2;
                symbol?
            }
            _ if definitions.iter().all(|(key, _)| key != name)
                && accented_text(source, name, after, limit).is_some() =>
            {
                let (text, next) = accented_text(source, name, after, limit)?;
                end = next;
                text
            }
            _ => {
                let (_, body) = definitions.iter().rev().find(|(key, _)| key == name)?;
                if body.is_empty()
                    || body.trim() != body
                    || body
                        .chars()
                        .any(|c| c.is_control() || "\\{}%&#_$~^".contains(c))
                {
                    return None;
                }
                generated = true;
                end = limit
                    - source[after..limit]
                        .trim_start_matches([' ', '\t', '\r', '\n'])
                        .len();
                body
            }
        };
        if end > limit {
            return None;
        }
        push(pieces, cursor..end, text);
        if generated {
            pieces.last_mut()?.generated = true;
        }
    } else if ch == '~' {
        push(pieces, cursor..end, NONBREAKING_SPACE);
    } else if ch.is_ascii_whitespace() {
        end = limit
            - rest
                .trim_start_matches(|c: char| c.is_ascii_whitespace())
                .len();
        let text = if EditorProjection::line_count(&source[cursor..end]) > 2 {
            "\n"
        } else {
            " "
        };
        push(pieces, cursor..end, text);
    } else {
        if ch.is_control() || "{}%&#_$~^".contains(ch) {
            return None;
        }
        let ligature = punctuation_ligatures.then(|| punctuation_ligature(rest)).flatten();
        if let Some((spelling, glyph)) = ligature {
            end = cursor + spelling.len();
            push(pieces, cursor..end, glyph);
        } else {
            push(pieces, cursor..end, ch);
        }
    }
    Some(end)
}

/// Compose the common Latin accent commands and letters into one character.
fn accented_text(source: &str, name: &str, after: usize, limit: usize) -> Option<(&'static str, usize)> {
    let source = &source[..limit];
    let blanks = |from: usize| {
        let tail = &source[from..];
        let end = source.len() - tail.trim_start_matches([' ', '\t', '\r', '\n']).len();
        // A blank line ends the paragraph even after a control word.
        if EditorProjection::line_count(&source[from..end]) > 2 { from } else { end }
    };
    let letter = match name {
        "\\ss" => "ß", "\\ae" => "æ", "\\AE" => "Æ", "\\oe" => "œ", "\\OE" => "Œ",
        "\\o" => "ø", "\\O" => "Ø", "\\aa" => "å", "\\AA" => "Å", "\\l" => "ł", "\\L" => "Ł",
        _ => "",
    };
    if !letter.is_empty() {
        let end = if source[after..].starts_with("{}") { after + 2 } else { blanks(after) };
        return Some((letter, end));
    }
    let table = match name {
        "\\'" => "aáeéiíoóuúyýcćnńsśzźlĺrŕAÁEÉIÍOÓUÚYÝCĆNŃSŚZŹ",
        "\\`" => "aàeèiìoòuùAÀEÈIÌOÒUÙ",
        "\\^" => "aâeêiîoôuûcĉgĝhĥjĵsŝwŵyŷAÂEÊIÎOÔUÛ",
        "\\\"" => "aäeëiïoöuüyÿAÄEËIÏOÖUÜYŸ",
        "\\~" => "aãnñoõiĩuũAÃNÑOÕ",
        "\\c" => "cçsştţCÇSŞTŢ",
        "\\v" => "cčsšzžrřeěnňdďtťCČSŠZŽRŘEĚNŇ",
        "\\H" => "oőuűOŐUŰ",
        "\\u" => "aăgğAĂGĞ",
        "\\r" => "aåuůAÅUŮ",
        "\\k" => "aąeęAĄEĘ",
        "\\." => "zżeėZŻIİ",
        "\\=" => "aāeēiīoōuūAĀEĒIĪOŌUŪ",
        _ => return None,
    };
    let at = blanks(after);
    let (base, end) = if source[at..].starts_with('{') {
        let (inner, end) = argument(source, at).ok()?;
        (source[inner].trim(), end)
    } else if source[at..].starts_with("\\i") {
        let (dotless, end) = command(source, at);
        (dotless, blanks(end))
    } else {
        let ch = source[at..].chars().next()?;
        // The accent needs its own letter, not the next word of the text.
        (&source[at..at + ch.len_utf8()], at + ch.len_utf8())
    };
    let base = match base { "\\i" => "i", "\\j" => "j", base => base };
    let mut letters = table.char_indices();
    while let Some((start, plain)) = letters.next() {
        let (accented, ch) = letters.next()?;
        if table[start..start + plain.len_utf8()] == *base {
            return Some((&table[accented..accented + ch.len_utf8()], end));
        }
    }
    None
}

fn brace_delta(line: &str) -> isize {
    let mut depth = 0;
    let mut cursor = 0;
    while cursor < line.len() {
        match line.as_bytes()[cursor] {
            b'%' => break,
            b'\\' => {
                cursor = command(line, cursor).1;
                continue;
            }
            b'{' => depth += 1,
            b'}' => depth -= 1,
            _ => (),
        }
        cursor += 1;
    }
    depth
}

fn heading_flow(
    source: &str,
    span: Range<usize>,
    defs: &[(String, String)],
) -> Option<InlineFlow> {
    let source = &source[..span.end];
    if source.as_bytes().get(span.start) != Some(&b'\\') {
        return None;
    }
    let (name, mut cursor) = command(source, span.start);
    if !matches!(name, "\\section" | "\\subsection" | "\\subsubsection") {
        return None;
    }
    cursor = skip_space(source, cursor);
    let starred = source.as_bytes().get(cursor) == Some(&b'*');
    if starred {
        cursor += 1;
    }
    let short = crate::adapters::optional(source, cursor).ok()?;
    if starred && short.is_some() {
        return None;
    }
    let (range, after) = argument(source, short.map_or(cursor, |(_, after)| after)).ok()?;
    let mut insertion = after;
    let mut tail = skip_space(source, after);
    while tail < source.len() {
        if source.as_bytes()[tail] != b'\\' {
            return None;
        }
        let (suffix, at) = command(source, tail);
        if suffix != "\\label" {
            return None;
        }
        insertion = argument(source, at).ok()?.1;
        tail = skip_space(source, insertion);
    }
    let mut pieces = Vec::new();
    parse(source, range.clone(), defs, &mut pieces, true, false, 0)?;
    let text: String = pieces.iter().map(|part| part.text.as_str()).collect();
    if text.trim().is_empty() || text.contains(['\n', '\t']) {
        return None;
    }
    let heading = InlineHeading { command_start: span.start, after: insertion, numbered: !starred };
    Some(InlineFlow { range, text, heading: Some(heading), list_item: false, bullet_item: false, numbered_tail: false, partial_start: false, fragment: false, pieces, hard_lines: false })
}

/// Start a plain paragraph or bullet after a confirmed source passage.
pub fn insert_inline_continuation(
    source: &str, flow: &InlineFlow, body: &str,
) -> Result<(String, Range<usize>)> {
    insert_inline_continuation_in_document(source, source, flow, body)
}

pub fn insert_inline_continuation_in_document(
    source: &str,
    document: &str,
    flow: &InlineFlow,
    body: &str,
) -> Result<(String, Range<usize>)> {
    if body.len() > 4096 || body.is_empty() || body.trim() != body || body.chars().any(char::is_control) {
        return Err("Type one paragraph of text.".into());
    }
    let after = flow.heading.map_or(flow.range.end, |heading| heading.after);
    let line_ending = line_ending_at(source, after);
    let gap = line_ending.repeat(2);
    let literal = encode(body, false, line_ending);
    let (before, suffix) = if flow.heading.is_some() {
        (gap.clone(), gap)
    } else if flow.list_item {
        if !(is_editable_plain_bullet(source, flow) || is_editable_numbered_tail(source, flow)) || body.starts_with('[') {
            return Err("Add text after an ordinary bullet or the last plain numbered item.".into());
        }
        let line = source[..flow.range.start]
            .rsplit(['\r', '\n'])
            .next()
            .unwrap_or_default();
        let indent = &line[..line.len() - line.trim_start_matches([' ', '\t']).len()];
        (
            format!("{line_ending}{indent}\\item "),
            line_ending.to_owned(),
        )
    } else {
        if flow.partial_start || flow.hard_lines || !plain_paragraph(source, flow) {
            return Err("Start a paragraph after ordinary mapped prose.".into());
        }
        (gap.clone(), gap)
    };
    let insertion = format!("{before}{literal}{suffix}");
    validate_generated_inline_commands(document, source, after, [insertion.as_str()])?;
    let mut updated = source.to_owned();
    updated.insert_str(after, &insertion);
    let start = after + before.len();
    Ok((updated, start..start+literal.len()))
}

/// Mark the heading command in a private proof without changing the title tokens.
pub fn mark_heading_probe(
    source: &str,
    heading: InlineHeading,
    title_end: usize,
    id: &str,
) -> Result<String> {
    if !crate::objects::valid_id(id)
        || source.as_bytes().get(title_end) != Some(&b'}')
        || source.get(heading.command_start..title_end).is_none()
    {
        return Err("Invalid heading proof range or marker".into());
    }
    let mut marked = source.to_owned();
    marked.insert_str(title_end + 1, "\\TexloomLiteral{EMC}");
    marked.insert_str(heading.command_start, &format!("\\TexloomLiteral{{/Texloom_{id} BMC}}"));
    Ok(marked)
}

/// Mark list body text without grouping it or moving the generated label.
pub fn mark_list_item_probe(source: &str, range: Range<usize>, id: &str) -> Result<String> {
    if !crate::objects::valid_id(id) || source.get(range.clone()).is_none_or(|text| text.trim().is_empty()) {
        return Err("Invalid list item proof range or marker".into());
    }
    let mut marked = source.to_owned();
    let target = format!("/Texloom_{id} BMC");
    marked.insert_str(range.end, &underline_probe_literal("EMC", &target, false));
    marked.insert_str(range.start, &format!("\\TexloomItemMarker{{{}}}", underline_probe_literal(&target, "EMC", false)));
    Ok(marked)
}

/// Define the list-item marker in a private proof, just before the document.
///
/// Microtype reads the first letter after `\item` to hang it into the margin.
/// A marker in front would hide that letter and move the line, so the proof
/// emits the marker first and then lets microtype read the letter.
pub fn add_item_probe_support(document: &str) -> Result<String> {
    let (preamble, _, _) = document_bounds(document)?;
    let mut marked = document.to_owned();
    marked.insert_str(preamble, concat!(
        "\\protected\\def\\TexloomItemMarker#1{#1}%\n",
        "\\ifdefined\\leftprotrusion\n",
        "\\let\\TexloomLeftProtrusion\\leftprotrusion\n",
        "\\protected\\def\\leftprotrusion{\\futurelet\\TexloomNextToken\\TexloomProtrusion}%\n",
        "\\def\\TexloomProtrusion{\\ifx\\TexloomNextToken\\TexloomItemMarker \\expandafter\\TexloomMarkedProtrusion\n",
        "\\else\\ifx\\TexloomNextToken\\TexloomFragmentOpen \\expandafter\\expandafter\\expandafter\\TexloomMarkedProtrusion\n",
        "\\else\\expandafter\\expandafter\\expandafter\\TexloomLeftProtrusion\\fi\\fi}%\n",
        "\\def\\TexloomMarkedProtrusion#1#2{#1{#2}\\TexloomLeftProtrusion}%\n",
        "\\fi\n",
    ));
    Ok(marked)
}

/// Mark part of a line without starting a group or changing its spacing.
/// The main document also needs [`add_fragment_probe_support`].
pub fn mark_fragment_probe(source: &str, range: Range<usize>, id: &str) -> Result<String> {
    if !crate::objects::valid_id(id) || source.get(range.clone()).is_none_or(|text| text.trim().is_empty()) {
        return Err("Invalid text proof range or marker".into());
    }
    let mut marked = source.to_owned();
    marked.insert_str(range.end, &format!("\\TexloomFragmentClose{{{id}}}"));
    marked.insert_str(range.start, &format!("\\TexloomFragmentOpen{{{id}}}"));
    Ok(marked)
}

/// Define the fragment markers in a private proof, just before the document.
pub fn add_fragment_probe_support(document: &str) -> Result<String> {
    let (preamble, _, _) = document_bounds(document)?;
    let target = "/Texloom_#1 BMC";
    let open = underline_probe_literal(target, "EMC", true);
    let close = underline_probe_literal("EMC", target, true);
    // LaTeX adds an italic correction after a font command only when a letter
    // is the last item. Measure that correction before the closing marker and
    // return it when the font command asks for it, so the line keeps its width.
    let support = format!(
        "\\let\\TexloomItalicCorrection\\/%\n\\newdimen\\TexloomItalicSpace\n\\newcount\\TexloomLastNode\n\
         \\protected\\def\\TexloomFragmentOpen#1{{\\leavevmode {open}}}%\n\
         \\protected\\def\\TexloomFragmentClose#1{{\\TexloomLastNode=\\lastnodetype \\TexloomItalicCorrection\n\
         \\ifnum\\TexloomLastNode=12 \\else\\ifnum\\lastnodetype=12 \\global\\TexloomItalicSpace=\\lastkern \\unkern\\fi\\fi\n\
         {close}}}%\n\
         \\protected\\def\\/{{\\TexloomItalicCorrection\\ifnum\\lastnodetype=9 \\ifdim\\TexloomItalicSpace=0pt \\else\n\
         \\kern\\TexloomItalicSpace\\global\\TexloomItalicSpace=0pt \\fi\\fi}}%\n\
         \\expandafter\\let\\csname @@italiccorr\\endcsname\\/%\n"
    );
    let mut marked = document.to_owned();
    marked.insert_str(preamble, &support);
    Ok(marked)
}

/// Find the ordinary underline commands within an already resolved passage.
pub fn inline_underline_ranges(source: &str, range: Range<usize>) -> Result<Vec<Range<usize>>> {
    let source = source.get(..range.end)
        .filter(|text| text.get(range.clone()).is_some())
        .ok_or("The underline proof passage changed.")?;
    let mut result = Vec::new();
    let mut cursor = range.start;
    while let Some(offset) = source[cursor..].find('\\') {
        let start = cursor + offset;
        let (name, end) = command(source, start);
        cursor = end;
        if name != r"\underline" {
            continue;
        }
        let (inner, close) = argument(source, end)?;
        if source.get(end..inner.start) != Some("{") || result.last().is_some_and(|previous: &Range<usize>| previous.end > start) {
            return Err("Select separate ordinary underline commands.".into());
        }
        if result.len() == 8 {
            return Err("This passage has more underlines than can be verified.".into());
        }
        result.push(start..close);
    }
    Ok(result)
}

/// Mark the whole passage and each exact underline separately in a private build.

pub fn mark_inline_underline_probe(
    source: &str, range: Range<usize>, id: &str, rule: Option<Range<usize>>, list_item: bool,
) -> Result<String> {
    let mut nested = retained_underline_boxes(source, range.clone(), id, rule.as_ref())?;
    if let Some(rule) = rule {
        nested.push((rule, format!("TexloomUnderline_{id}")));
    }
    mark_inline_underline_boxes(source, range, id, nested, list_item)
}

fn retained_underline_boxes(
    source: &str,
    range: Range<usize>,
    id: &str,
    toggle: Option<&Range<usize>>,
) -> Result<Vec<(Range<usize>, String)>> {
    let ranges = inline_underline_ranges(source, range)?;
    if toggle.is_some_and(|toggle| !ranges.contains(toggle)) {
        return Err("The underline source range changed.".into());
    }
    Ok(ranges.into_iter()
        .filter(|range| Some(range) != toggle)
        .enumerate()
        .map(|(index, range)| (range, format!("TexloomUnderline_{id}-existing-{index}")))
        .collect())
}

fn underline_probe_literal(content: &str, rtl_content: &str, opens_selected_box: bool) -> String {
    // xdvipdfmx's relative literal injects a translation and its inverse.
    // Raw code avoids coordinate rounding in the surrounding drawing state.
    let ordinary = format!("\\TexloomLiteral{{{content}}}");
    let non_xetex = if opens_selected_box {
        // Keep pdfTeX's current text run and its accumulated rounding before
        // the selected box. The closing marker follows the rule's run break.
        format!(
            "\\ifdefined\\pdfextension{ordinary}\\else\
             \\ifdefined\\pdfliteral\\pdfliteral direct{{{content}}}\\else\
             {ordinary}\\fi\\fi"
        )
    } else {
        ordinary
    };
    // XeTeX emits specials in reverse order in an RTL list. Swap the two
    // marker tokens there so the painted rule remains inside its text target.
    // Compare the direction flag without expanding an undefined conditional.
    let xetex = format!(
        "\\expandafter\\ifx\\csname if@RTL\\expandafter\\endcsname\\csname iftrue\\endcsname\
         \\special{{pdf:code {rtl_content}}}\\else\\special{{pdf:code {content}}}\\fi"
    );
    // The empty group delimits \fi without consuming following source spaces.
    format!("\\ifdefined\\XeTeXversion{xetex}\\else{non_xetex}\\fi{{}}")
}

fn mark_inline_underline_boxes(
    source: &str,
    range: Range<usize>,
    id: &str,
    mut nested: Vec<(Range<usize>, String)>,
    list_item: bool,
) -> Result<String> {
    if !crate::objects::valid_id(id) || source.get(range.clone()).is_none_or(str::is_empty) {
        return Err("Invalid underline proof range or marker.".into());
    }
    let mut marked = source.to_owned();
    let target = format!("/Texloom_{id} BMC");
    marked.insert_str(range.end, &underline_probe_literal("EMC", &target, false));
    nested.sort_by_key(|(range, _)| std::cmp::Reverse(range.start));
    let mut next = range.end;
    for (rule, marker) in nested {
        if rule.start < range.start || rule.end > next
            || source.get(rule.clone()).is_none_or(str::is_empty) {
            return Err("The underline source range changed.".into());
        }
        let marker = format!("/{marker} BMC");
        marked.insert_str(rule.end, &underline_probe_literal("EMC", &marker, false));
        let opening = underline_probe_literal(&marker, "EMC", true);
        marked.insert_str(rule.start, &opening);
        next = rule.start;
    }
    let outer = underline_probe_literal(&target, "EMC", false);
    let opening = if list_item { format!("\\TexloomItemMarker{{{outer}}}") } else { format!("\\leavevmode {outer}") };
    marked.insert_str(range.start, &opening);
    Ok(marked)
}

/// Build a private probe with the same selected text in a rule-free box.
pub fn mark_inline_underline_reference(
    source: &str,
    passage: Range<usize>,
    id: &str,
    rule: Range<usize>,
    list_item: bool,
) -> Result<String> {
    if rule.start < passage.start || rule.end > passage.end || source.get(rule.clone()).is_none() {
        return Err("The underline source range changed.".into());
    }
    let (name, after) = command(source, rule.start);
    if name != r"\underline" || after >= rule.end {
        return Err("The underline command changed.".into());
    }
    let (text, end) = argument(source, after)?;
    if end != rule.end || source.get(after..text.start) != Some("{") {
        return Err("The underline argument changed.".into());
    }
    // Match LaTeX's text-mode underline box and zero math surround, without
    // invoking the underline command or an independently redefinable mbox.
    let replacement = format!(r"{{\relax$\hbox{{{}}}\mathsurround=0pt$\relax}}", &source[text]);
    let mut reference = source.to_owned();
    reference.replace_range(rule.clone(), &replacement);
    let passage = passage.start..passage.end - rule.len() + replacement.len();
    let boxed = rule.start..rule.start + replacement.len();
    let mut nested = retained_underline_boxes(&reference, passage.clone(), id, None)?;
    nested.push((boxed, "TexloomUnderlineReference".into()));
    mark_inline_underline_boxes(&reference, passage, id, nested, list_item)
}

fn prose_with_tex_logo(mut line: &str) -> bool {
    if !line.starts_with(char::is_alphabetic) || line.contains(['\r', '\n', '%', '&', '$', '#', '_', '^', '~']) {
        return false;
    }
    let mut logo = false;
    while let Some(at) = line.find('\\') {
        let (name, end) = command(line, at);
        if !matches!(name, "\\LaTeX" | "\\TeX") || line[..at].contains(['{', '}']) {
            return false;
        }
        line = line[end..].strip_prefix("{}").unwrap_or(&line[end..]);
        logo = true;
    }
    logo && !line.contains(['{', '}'])
}

fn explicit_paragraph_gap(gap: &str) -> bool {
    let token = gap.trim_matches([' ', '\t', '\r', '\n']);
    if !matches!(token, r"\par" | r"\par{}") {
        return false;
    }
    gap.split_once(token).is_some_and(|(before, after)| {
        before.contains(['\r', '\n']) && after.contains(['\r', '\n'])
    })
}

fn append_scope(
    source: &str,
    range: Range<usize>,
    defs: &[(String, String)],
    hard_lines: bool,
    polyglossia: bool,
    flows: &mut Vec<InlineFlow>,
) {
    let mut run: Option<InlineFlow> = None;
    let mut cursor = range.start;
    let mut block_start = cursor;
    let mut depth = 0;
    let mut follows_logo_line = false;
    let mut tail = &source[range];
    while !tail.is_empty() {
        let (line, rest) = tail.split_at(source_line_end(tail));
        tail = rest;
        let end = cursor + line.len();
        depth += brace_delta(line);
        cursor = end;
        if depth > 0 {
            continue;
        }
        depth = 0;
        let start = block_start;
        let block = &source[start..end];
        block_start = end;
        if block.trim().is_empty() {
            follows_logo_line = false;
            if run.as_ref().is_some_and(|flow| flow.partial_start) {
                flows.extend(run.take());
            }
            continue;
        }
        // Consecutive physical lines share a paragraph unless a blank source line separates them.
        let leading = block.len() - block.trim_start().len();
        let trimmed = block.trim_end();
        let escaped_space = block[trimmed.len()..].starts_with(' ')
            && trimmed
                .bytes()
                .rev()
                .take_while(|byte| *byte == b'\\')
                .count()
                % 2
                == 1;
        let end = start + trimmed.len() + usize::from(escaped_space);
        let start = start + leading;
        let partial_start = std::mem::take(&mut follows_logo_line);
        if !hard_lines {
            if let Some(heading) = heading_flow(source, start..end, defs) {
                flows.extend(run.take());
                flows.push(heading);
                continue;
            }
        }
        if !hard_lines && matches!(&source[start..end], r"\par" | r"\par{}")
            && run.as_ref().is_some_and(|flow| !flow.partial_start && !flow.text.ends_with('\n'))
        {
            continue;
        }
        let mut pieces = Vec::new();
        if parse(source, start..end, defs, &mut pieces, true, polyglossia, 0).is_none() || pieces.is_empty() {
            flows.extend(run.take());
            // TeX logos can split into raised PDF runs. Authorize an exact
            // match for the following prose while keeping the logo outside it.
            follows_logo_line = !hard_lines && prose_with_tex_logo(&source[start..end]);
            continue;
        }
        let text: String = pieces.iter().map(|piece| piece.text.as_str()).collect();
        if let Some(mut previous) = run.take() {
            let gap = &source[previous.range.end..start];
            let explicit = !hard_lines && explicit_paragraph_gap(gap);
            if gap.trim().is_empty() || explicit {
                let follows_break = previous.text.ends_with('\n')
                    && previous
                        .pieces
                        .last()
                        .is_some_and(|piece| piece.text == "\n");
                if follows_break {
                    if let Some(last) = previous.pieces.last_mut() {
                        last.source.end = start;
                    }
                } else {
                    let separator = if explicit || EditorProjection::line_count(gap) > 2 {
                        "\n"
                    } else {
                        " "
                    };
                    push(&mut previous.pieces, previous.range.end..start, separator);
                    previous.text.push_str(separator);
                }
                previous.range.end = end;
                previous.pieces.extend(pieces);
                previous.text.push_str(&text);
                run = Some(previous);
                continue;
            }
            flows.push(previous);
        }
        run = Some(InlineFlow {
            range: start..end,
            text,
            heading: None,
            list_item: false, bullet_item: false, numbered_tail: false,
            partial_start,
            fragment: false,
            pieces,
            hard_lines,
        });
    }
    flows.extend(run);
}

fn environment_end(source: &str, mut cursor: usize, name: &str) -> Option<(usize, usize)> {
    if ["verbatim", "verbatim*", "Verbatim", "lstlisting", "minted"].contains(&name) {
        let closing = format!("\\end{{{name}}}");
        return source[cursor..].find(&closing).map(|offset| {
            let close = cursor + offset;
            (close, close + closing.len())
        });
    }
    let mut nesting = 0;
    while cursor < source.len() {
        let offset = source[cursor..].find(['\\', '%'])?;
        cursor += offset;
        if source.as_bytes()[cursor] == b'%' {
            cursor = crate::comment_end(source, cursor);
            continue;
        }
        let (cmd, next) = command(source, cursor);
        if let Some(after) = skip_literal(source, cmd, next) {
            cursor = after;
            continue;
        }
        if matches!(cmd, "\\begin" | "\\end") {
            if let Ok((arg, after)) = argument(source, next) {
                if &source[arg] == name {
                    if cmd == "\\begin" {
                        nesting += 1;
                    } else if nesting == 0 {
                        return Some((cursor, after));
                    } else {
                        nesting -= 1;
                    }
                }
                cursor = after;
                continue;
            }
        }
        cursor = next;
    }
    None
}

fn list_item_flow(
    source: &str,
    span: Range<usize>,
    definitions: &[(String, String)],
    bullet_item: bool,
    numbered_tail: bool,
) -> Option<InlineFlow> {
    let source = &source[..span.end];
    let mut start = skip_space(source, span.start);
    // A leading reference label belongs to the item, outside its editable text.
    while source.as_bytes().get(start) == Some(&b'\\') {
        let (name, after) = command(source, start);
        if name != "\\label" {
            break;
        }
        start = skip_space(source, argument(source, after).ok()?.1);
    }
    let end = source.trim_end().len();
    if start >= end || source.as_bytes()[start] == b'[' {
        return None;
    }
    let range = start..end;
    let mut pieces = Vec::new();
    parse(source, range.clone(), definitions, &mut pieces, true, false, 0)?;
    let text: String = pieces.iter().map(|piece| piece.text.as_str()).collect();
    let only_line_breaks = pieces.iter().filter(|piece| piece.text == "\n")
        .all(|piece| source[piece.source.clone()].starts_with(r"\\"));
    if !only_line_breaks || text.split('\n').any(|line| line.trim().is_empty()) {
        return None;
    }
    Some(InlineFlow { range, text, heading: None, list_item: true, bullet_item, numbered_tail, partial_start: false, fragment: false, pieces, hard_lines: false })
}

fn append_list(
    source: &str,
    range: Range<usize>,
    definitions: &[(String, String)],
    flows: &mut Vec<InlineFlow>,
    bullet_item: bool,
    depth: usize,
) -> Option<()> {
    const MAX_LIST_DEPTH: usize = 4;
    let source = &source[..range.end];
    let mut cursor = skip_space(source, range.start);
    if source.as_bytes().get(cursor) != Some(&b'\\') || command(source, cursor).0 != "\\item" {
        return None;
    }
    let mut item = None;
    let mut group_depth = 0usize;
    let mut spans = Vec::new();
    let mut nested = Vec::new();
    while cursor < source.len() {
        match source.as_bytes()[cursor] {
            b'%' => cursor = crate::comment_end(source, cursor),
            b'\\' => {
                let (name, after) = command(source, cursor);
                if let Some(end) = skip_literal(source, name, after) {
                    cursor = end;
                    continue;
                }
                if group_depth == 0 {
                    match name {
                        "\\item" => {
                            if let Some(start) = item.replace(after) {
                                spans.push(start..cursor);
                            }
                            if let Some((_, label_end)) = crate::adapters::optional(source, after).ok()? {
                                cursor = label_end;
                                continue;
                            }
                        }
                        "\\begin" => {
                            let (env, body) = argument(source, after).ok()?;
                            let name = &source[env];
                            let (close, next) = environment_end(source, body, name)?;
                            if depth < MAX_LIST_DEPTH && item.is_some() && matches!(name, "itemize" | "enumerate") {
                                let _ = append_list(source, body..close, definitions, &mut nested, name == "itemize", depth + 1);
                            }
                            cursor = next;
                            continue;
                        }
                        "\\end" => return None,
                        _ => {}
                    }
                }
                cursor = after;
            }
            b'{' => {
                group_depth += 1;
                cursor += 1;
            }
            b'}' => {
                group_depth = group_depth.checked_sub(1)?;
                cursor += 1;
            }
            _ => cursor += source[cursor..].chars().next()?.len_utf8(),
        }
    }
    if group_depth != 0 {
        return None;
    }
    let final_item = item?;
    spans.push(final_item..source.len());
    let start = flows.len();
    flows.extend(spans.into_iter().filter_map(|span| {
        let numbered_tail = !bullet_item && depth == 1 && span.start == final_item;
        list_item_flow(source, span, definitions, bullet_item, numbered_tail)
    }));
    flows.extend(nested);
    flows[start..].sort_by_key(|entry| entry.range.start);
    Some(())
}

pub fn inline_flows(source: &str) -> Vec<InlineFlow> {
    let Ok((preamble_end, start, end)) = document_bounds(source) else {
        return Vec::new();
    };
    let polyglossia = crate::has_package(&source[..preamble_end], "polyglossia");
    flows_in(source, start..end, &simple_definitions(source), polyglossia)
}

fn standalone_environment_delimiter(source: &str, start: usize, end: usize) -> bool {
    let before = source[..start].rsplit(['\r', '\n']).next().unwrap_or("");
    let after = source[end..]
        .split(['\r', '\n'])
        .next()
        .unwrap_or("")
        .trim();
    before.trim().is_empty() && (after.is_empty() || after.starts_with('%'))
}

fn flows_in(
    source: &str,
    range: Range<usize>,
    definitions: &[(String, String)],
    polyglossia: bool,
) -> Vec<InlineFlow> {
    let Range { start, end }=range;
    let mut flows = Vec::new();
    let mut scope = start;
    let mut cursor = start;
    let mut group_depth = 0usize;
    let mut condition_depth = 0usize;
    // Skip unsupported environments as a unit, including text on internal lines.
    while cursor < end {
        let rest = &source[cursor..end];
        let ch = rest.chars().next().unwrap();
        if ch == '%' {
            cursor += source_line_end(rest);
            continue;
        }
        if ch != '\\' {
            if ch == '{' {
                group_depth += 1;
            } else if ch == '}' {
                group_depth = group_depth.saturating_sub(1);
            }
            cursor += ch.len_utf8();
            continue;
        }
        let (name, next) = command(source, cursor);
        if name != "\\begin" {
            if name.starts_with("\\if") {
                condition_depth += 1;
            } else if name == "\\fi" {
                condition_depth = condition_depth.saturating_sub(1);
            }
            cursor = skip_literal(&source[..end], name, next).unwrap_or(next);
            continue;
        }
        let Ok((env, body)) = argument(source, next) else {
            break;
        };
        let env = &source[env];
        if body > end {
            break;
        }
        let Some((close, after)) = environment_end(&source[..end], body, env) else {
            break;
        };
        let prelude = source[scope..cursor].trim_end();
        let before = prelude
            .strip_suffix(r"\noindent")
            .map_or(cursor, |prefix| scope + prefix.len());
        append_scope(source, scope..before, definitions, false, polyglossia, &mut flows);
        if group_depth == 0 && matches!(env, "itemize" | "enumerate") {
            let _ = append_list(source, body..close, definitions, &mut flows, env == "itemize", 1);
        } else if polyglossia && group_depth == 0 && condition_depth == 0
            && matches!(env, "Arabic" | "hebrew")
            && standalone_environment_delimiter(source, cursor, body)
            && standalone_environment_delimiter(source, close, after)
        {
            // Reuse the ordinary body scanner so text inside a nested opaque
            // environment stays unavailable and the delimiters stay intact.
            flows.extend(flows_in(source, body..close, definitions, false));
        } else if env == "minipage" {
            let args = source[body..close].trim_start();
            let mut width = close - args.len();
            let mut valid = true;
            for _ in 0..3 {
                if source[width..close].starts_with('[') {
                    let Some(after) = source[width..close].find(']') else {
                        valid = false;
                        break;
                    };
                    width += after + 1;
                    width = close - source[width..close].trim_start().len();
                }
            }
            if valid {
                if let Ok((_, inner)) = argument(source, width) {
                    if inner <= close {
                        append_scope(source, inner..close, definitions, true, polyglossia, &mut flows);
                    }
                }
            }
        }
        cursor = after;
        scope = cursor;
    }
    if cursor == end {
        append_scope(source, scope..end, definitions, false, polyglossia, &mut flows);
    }
    for flow in &mut flows {
        // A closing row break separates this text from whatever follows it.
        while flow.pieces.last().is_some_and(|piece| piece.text == "\n") {
            let last = flow.pieces.pop().unwrap();
            flow.range.end = last.source.start;
            flow.text.truncate(flow.text.len() - 1);
        }
    }
    flows.retain(|flow| !flow.pieces.is_empty());
    let fits=|flow: &InlineFlow| !flow.text.trim().is_empty()
        && flow.text.len()<=4096 && flow.text.split('\n').count()<=24;
    flows.into_iter().flat_map(|flow| {
        if fits(&flow) { vec![flow] }
        else { inline_paragraphs(source,&flow).into_iter().filter(fits).collect() }
    }).collect()
}

/// Expose numeric break arguments only from projected text, away from table rows and macro bodies.
pub(crate) fn explicit_line_breaks<'a>(
    source: &'a str,
    flow: &'a InlineFlow,
) -> impl Iterator<Item = (usize, Range<usize>)> + 'a {
    flow.pieces.iter().filter_map(move |piece| {
        let start = piece.source.start;
        if piece.text != "\n" || !source.get(piece.source.clone())?.starts_with(r"\\") {
            return None;
        }
        crate::spacing::break_argument(&source[..piece.source.end], start + 2)
            .ok().flatten().map(|(range, _)| (start, range))
    })
}

pub fn inline_paragraphs(source: &str, flow: &InlineFlow) -> Vec<InlineFlow> {
    if flow.hard_lines { return Vec::new(); }
    split_inline_flow(source, flow, |raw, _| raw.trim().is_empty() || explicit_paragraph_gap(raw))
}

fn split_inline_flow(
    source: &str,
    flow: &InlineFlow,
    separator: impl Fn(&str, &Piece) -> bool,
) -> Vec<InlineFlow> {
    let cuts: Vec<_> = flow.pieces.iter().enumerate().filter(|(_, piece)|
        piece.text == "\n" && separator(&source[piece.source.clone()], piece)).collect();
    if cuts.is_empty() {return Vec::new()}
    let (mut start,mut first)=(flow.range.start,0);
    cuts.into_iter().map(|(index,piece)|(index,piece.source.start,piece.source.end))
        .chain(std::iter::once((flow.pieces.len(),flow.range.end,flow.range.end)))
        .filter_map(|(last,end,next)|{
        let range=start..end;
        let pieces=&flow.pieces[first..last];
        start=next;
        first=last+1;
        let text: String=pieces.iter().map(|piece|piece.text.as_str()).collect();
        (!text.trim().is_empty() && text.len()<=4096 && !text.contains('\n'))
            .then(||InlineFlow{partial_start:flow.partial_start && range.start==flow.range.start,
                range,text,heading:None,list_item:false,bullet_item:false,numbered_tail:false,fragment:false,pieces:pieces.to_vec(),hard_lines:false})
    }).collect()
}

/// Recover a contiguous sequence of complete paragraphs from one parsed flow.
/// The requested edges must be paragraph edges, never the middle of a token.
pub fn inline_paragraph_range(source: &str, flow: &InlineFlow, range: Range<usize>) -> Option<InlineFlow> {
    let paragraphs = inline_paragraphs(source, flow);
    let first = paragraphs.iter().position(|part| part.range.start == range.start)?;
    let last = paragraphs.iter().position(|part| part.range.end == range.end)?;
    let parts = paragraphs.get(first..=last)?;
    let pieces: Vec<_> = flow.pieces.iter()
        .filter(|piece| piece.source.start >= range.start && piece.source.end <= range.end)
        .cloned().collect();
    let text: String = pieces.iter().map(|piece| piece.text.as_str()).collect();
    // A skipped or oversized paragraph must not disappear inside a selection.
    let joined = parts.iter().map(|part| part.text.as_str()).collect::<Vec<_>>().join("\n");
    (text == joined && text.len() <= 4096 && parts.len() <= 24)
        .then_some(InlineFlow { partial_start: flow.partial_start && range.start == flow.range.start,
            range, text, heading: None, list_item: false, bullet_item: false, numbered_tail: false, fragment: false, pieces, hard_lines: false })
}

fn plain_paragraph(source: &str, part: &InlineFlow) -> bool {
    let end = part
        .pieces
        .iter()
        .try_fold(part.range.start, |head, piece| {
            let raw = source.get(piece.source.clone())?;
            let folded_space = piece.text == " "
                && !raw.is_empty()
                && raw
                    .bytes()
                    .all(|byte| matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
                && EditorProjection::line_count(raw) <= 2;
            let mut characters = piece.text.chars();
            let escaped = characters.next().is_some_and(|_| {
                characters.next().is_none()
                    && (raw.strip_suffix("{}").and_then(explicit_text_symbol)
                        == Some(piece.text.as_str())
                        || (raw.starts_with('\\') && escape_text(&piece.text) == raw)
                        || (raw == r"\ " && piece.text == " "))
            });
            let nonbreaking_space = raw == "~" && piece.text == NONBREAKING_SPACE;
            (piece.style.is_none()
                && head == piece.source.start
                && (raw == piece.text
                    || folded_space
                    || escaped
                    || nonbreaking_space
                    || is_punctuation_ligature(raw, &piece.text)))
            .then_some(piece.source.end)
    });
    end == Some(part.range.end)
}

fn editable_plain_separator(gap: &str) -> bool {
    if explicit_paragraph_gap(gap) {
        return true;
    }
    if gap.starts_with(r"\\") {
        return line_break(gap, 2) == Some(gap.len());
    }
    gap.bytes().all(|byte| matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
        && EditorProjection::line_count(gap) > 2
}

fn plain_paragraph_boundary(part: &InlineFlow, offset: usize) -> Option<usize> {
    if offset == part.range.start {
        return Some(0);
    }
    let mut shown = 0;
    for piece in &part.pieces {
        shown += piece.text.len();
        if offset == piece.source.end {
            return Some(shown);
        }
    }
    None
}

pub struct PlainParagraphEdit {
    pub source: String,
    pub before: Range<usize>,
    pub before_paragraphs: Vec<Range<usize>>,
    pub after: Range<usize>,
    /// Newly encoded bytes within the candidate source.
    pub replacement: Range<usize>,
    pub visible: String,
    pub crosses_line_boundary: bool,
    pub split_offsets: Option<(usize, usize)>,
}

/// Delete selected source bytes within plain text or across editable line breaks.
/// Return both render proof ranges and the authored result.
pub fn delete_inline_paragraph_selection(
    source: &str,
    flow: &InlineFlow,
    selection: &Range<usize>,
) -> Option<PlainParagraphEdit> {
    edit_inline_paragraph_selection(source, flow, selection, None)
}

pub fn edit_inline_paragraph_selection(
    source: &str,
    flow: &InlineFlow,
    selection: &Range<usize>,
    joined: Option<&str>,
) -> Option<PlainParagraphEdit> {
    change_plain_paragraph(source, flow, selection, joined, false)
}

pub fn split_plain_paragraph(
    source: &str,
    flow: &InlineFlow,
    selection: &Range<usize>,
    draft: &str,
) -> Option<PlainParagraphEdit> {
    change_plain_paragraph(source, flow, selection, Some(draft), true)
}

fn change_plain_paragraph(
    source: &str,
    flow: &InlineFlow,
    selection: &Range<usize>,
    joined: Option<&str>,
    split: bool,
) -> Option<PlainParagraphEdit> {
    if flow.heading.is_some() || flow.list_item || flow.partial_start || (selection.is_empty() && joined.is_none()) {
        return None;
    }
    let segments = split_inline_flow(source, flow, |raw, piece| {
        piece.style.is_none() && editable_plain_separator(raw)
    });
    let paragraphs = if segments.is_empty() && !flow.text.contains('\n') {
        std::slice::from_ref(flow)
    } else {
        segments.as_slice()
    };
    let first = paragraphs.iter().position(|part| {
        part.range.start <= selection.start && selection.start <= part.range.end
    })?;
    let last = paragraphs.iter().position(|part| {
        part.range.start <= selection.end && selection.end <= part.range.end
    })?;
    let parts = paragraphs.get(first..=last)?;
    if !(1..=24).contains(&parts.len())
        || parts.iter().any(|part| !plain_paragraph(source, part))
    {
        return None;
    }
    for pair in parts.windows(2) {
        let gap = source.get(pair[0].range.end..pair[1].range.start)?;
        if !editable_plain_separator(gap) {
            return None;
        }
    }
    let left = &paragraphs[first];
    let right = &paragraphs[last];
    // A single byte-range patch takes precedence over matching repeated
    // display text. The unselected source on both sides remains intact.
    source.get(selection.clone())?;
    let prefix = &left.text[..plain_paragraph_boundary(left, selection.start)?];
    let suffix = &right.text[plain_paragraph_boundary(right, selection.end)?..];
    let visible = joined.map_or_else(|| format!("{prefix}{suffix}"), str::to_owned);
    if visible.len() > 4096 || visible.split('\n').count() > 24
        || !visible.is_empty() && visible.split('\n').any(|line| line.trim().is_empty()
            || line.starts_with(' ') || line.ends_with(' ') || line.contains("  "))
    {
        return None;
    }
    let line_ending = line_ending_at(source, selection.start);
    let mut split_offsets = None;
    let replacement = if let Some(joined) = joined {
        let inserted = joined.strip_prefix(prefix)?.strip_suffix(suffix)?;
        if let Some((before, after)) = inserted.split_once('\n') {
            let previous_end = first.checked_sub(1).and_then(|i| paragraphs.get(i))
                .map(|part| part.range.end);
            let next_start = paragraphs.get(last + 1).map(|part| part.range.start);
            let forced_gap = |gap: &str| gap.starts_with(r"\\");
            let joins_forced_line = previous_end.is_some_and(|end| forced_gap(&source[end..left.range.start]))
                || next_start.is_some_and(|start| forced_gap(&source[right.range.end..start]))
                || parts.windows(2).any(|part| forced_gap(&source[part[0].range.end..part[1].range.start]));
            if flow.hard_lines || joins_forced_line ||
                split && (inserted != "\n" || first != last) ||
                before.chars().chain(after.chars()).any(char::is_control)
            {
                return None;
            }
            let before = encode(before, false, line_ending);
            let after = encode(after, false, line_ending);
            let left_end = selection.start+before.len();
            let right_start = left_end+line_ending.len()*2;
            split_offsets = Some((left_end,right_start));
            format!("{before}{line_ending}{line_ending}{after}")
        } else {
            if split || inserted.is_empty() || inserted.chars().any(char::is_control) {
                return None;
            }
            encode(inserted, false, line_ending)
        }
    } else { String::new() };
    let mut updated = source.to_owned();
    updated.replace_range(selection.clone(), &replacement);
    let before = left.range.start..right.range.end;
    let after = before.start..before.end - selection.len() + replacement.len();
    Some(PlainParagraphEdit {
        source: updated,
        before,
        before_paragraphs: parts.iter().map(|flow| flow.range.clone()).collect(),
        after,
        replacement: selection.start..selection.start + replacement.len(),
        visible,
        crosses_line_boundary: first != last,
        split_offsets,
    })
}

#[test]
fn exact_composition_preserves_surrounding_bytes_for_replacement_and_insertion() {
    let source = "\\begin{document}\r\nFirst tail\r\n\r\nhead Next.\r\n\r\nUnchanged.\r\n\\end{document}";
    let from = source.find("tail").unwrap();
    let to = source.find("Next").unwrap();
    let flow = &inline_flows(source)[0];
    let edit = edit_inline_paragraph_selection(source, flow, &(from..to), Some("First מְר & Next.")).unwrap();
    assert_eq!(edit.visible, "First מְר & Next.");
    assert_eq!(edit.source, source.replace(&source[from..to], "מְר \\&\\ "));
    assert!(edit.crosses_line_boundary);
    let subsequent = edit.source.find("Next").unwrap();
    let parsed = &inline_flows(&edit.source)[0];
    let insert = edit_inline_paragraph_selection(
        &edit.source, parsed, &(subsequent..subsequent), Some("First מְר & éNext."),
    ).unwrap();
    assert_eq!(insert.source, edit.source.replace("Next.", "éNext."));
    let insertion = edit_inline_paragraph_selection(source, flow, &(from..from), Some("First étail")).unwrap();
    assert_eq!(&insertion.source[insertion.after], "First étail");
    assert!(edit_inline_paragraph_selection(source, flow, &(from..from), Some("Changed étail")).is_none());
    assert!(edit_inline_paragraph_selection(source, flow, &(from..from), Some("First \ttail")).is_none());
}

#[test]
fn exact_delete_joins_one_standalone_paragraph_command() {
    let source = "\\begin{document}\r\nFirst.\r\n  \\par{}\r\n  Next.\r\n\r\nUnchanged.\r\n\\end{document}";
    let flow = &inline_flows(source)[0];
    assert_eq!(flow.text, "First.\nNext.\nUnchanged.");
    assert_eq!(inline_paragraphs(source, flow).len(), 3);
    let range = source.find("\r\n  \\par").unwrap()..source.find("Next.").unwrap();
    let edit = delete_inline_paragraph_selection(source, flow, &range).unwrap();
    assert_eq!(edit.visible, "First.Next.");
    assert_eq!(edit.source, source.replace("\r\n  \\par{}\r\n  ", ""));
    assert!(edit.crosses_line_boundary);
    for unsupported in [" \\par ", "\n\\par{}% keep\n", "\n\\par\n\\par\n"] {
        assert!(!explicit_paragraph_gap(unsupported));
    }
}

#[test]
fn exact_delete_joins_wrapped_crlf_prose_and_leaves_other_source_bytes() {
    let source = "\\begin{document}\r\nEarlier.\r\n\r\nFirst \r\n  lead tail\r\n\r\nhead Next.\r\n\r\nLater.\r\n\\end{document}";
    let from = source.find("tail").unwrap();
    let to = source.find("Next").unwrap();
    let flow = &inline_flows(source)[0];
    let edit = delete_inline_paragraph_selection(source, flow, &(from..to)).unwrap();
    assert_eq!(edit.visible, "First lead Next.");
    assert!(edit.crosses_line_boundary);
    assert_eq!(&edit.source[edit.after], "First \r\n  lead Next.");
    assert_eq!(edit.source, source.replace(&source[from..to], ""));
    assert!(delete_inline_paragraph_selection(source, flow, &(from..to-1)).is_none());
}

// Permit otherwise independent literal includes on the same line as a page break.
fn only_page_breaks(mut text: &str) -> bool {
    loop {
        text = text.trim();
        if text.is_empty() {
            return true;
        }
        let Some(after) = text.strip_prefix(r"\clearpage").or_else(|| text.strip_prefix(r"\newpage")) else {
            return false;
        };
        text = after;
    }
}

fn literal_inputs<'a>(source: &str, range: Range<usize>, sources: &'a crate::document::Sources) -> Vec<(usize,&'a str,bool)> {
    let mut inputs=Vec::new();
    let mut cursor=range.start;
    let body=&source[..range.end];
    let (mut groups,mut conditions)=(0usize,0usize);
    while cursor<range.end {
        match body.as_bytes()[cursor] {
            b'%' => { cursor=crate::comment_end(body,cursor); continue; }
            b'{' => groups+=1,
            b'}' => groups=groups.saturating_sub(1),
            b'\\' => {
                let start=cursor;
                let (name,after)=command(body,cursor);
                cursor=after;
                if let Some(after)=skip_literal(body,name,after) {cursor=after;continue}
                if name.starts_with("\\if") { conditions+=1; continue; }
                if name=="\\fi" { conditions=conditions.saturating_sub(1); continue; }
                if name=="\\begin" && groups==0 && conditions==0 {
                    let Ok((env,inner))=argument(body,after) else { break };
                    let Some((_,end))=environment_end(body,inner,&body[env]) else { break };
                    cursor=end;
                } else if matches!(name,"\\input"|"\\include") {
                    let Ok((path,end))=argument(body,after) else { continue };
                    // TeX resolves a leading ./ from the project's working directory.
                    let path = body[path].trim_start_matches("./");
                    cursor = end;
                    let line_start = body[..start]
                        .rfind(['\r', '\n'])
                        .map_or(0, |offset| offset + 1);
                    let remainder = body[end..].split(['\r', '\n', '%']).next().unwrap_or("");
                    let standalone=groups==0&&conditions==0&&
                        only_page_breaks(&body[line_start..start])&&only_page_breaks(remainder);
                    if !path.split('/').all(|part| !matches!(part,""|"."|"..") &&
                        part.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b'_'|b'-'|b'.'))) {continue}
                    let file=if path.ends_with(".tex") {path.to_owned()} else {format!("{path}.tex")};
                    if let Some((file,_))=sources.get_key_value(&file) {inputs.push((start,file.as_str(),standalone))}
                }
                continue;
            }
            _=>(),
        }
        cursor+=1;
    }
    inputs
}

/// Literal project-local includes contribute their own byte ranges in document
/// order. A reused input and its descendants have no single editable occurrence.
pub fn project_inline_flows<'a>(sources: &'a crate::document::Sources, main: &str) -> Vec<(&'a str,InlineFlow)> {
    project_flows(sources, main, |source, range, definitions, polyglossia|
        flows_in(source, range, definitions, polyglossia))
}

/// Find text that paragraphs leave out: arguments of commands, table cells,
/// link labels and the parts of a line around math or spacing commands.
/// The rendered PDF decides which of these ranges can be edited.
pub fn project_inline_fragments<'a>(sources: &'a crate::document::Sources, main: &str) -> Vec<(&'a str,InlineFlow)> {
    let macros = fragments::Macros::new(sources, main);
    let mut found = project_flows(sources, main, |source, range, definitions, polyglossia|
        fragments::fragments_in(source, range, definitions, polyglossia, &macros));
    if let Some((main, document)) = sources.get_key_value(main) {
        if let Ok((preamble_end, _, _)) = document_bounds(document) {
            let polyglossia = crate::has_package(&document[..preamble_end], "polyglossia");
            let titles = fragments::title_fragments(
                document, preamble_end, &simple_definitions(document), polyglossia, &macros,
            );
            found.splice(0..0, titles.into_iter().map(|flow| (main.as_str(), flow)));
        }
    }
    found
}

fn project_flows<'a>(
    sources: &'a crate::document::Sources,
    main: &str,
    scan: impl Fn(&'a str, Range<usize>, &[(String, String)], bool) -> Vec<InlineFlow>,
) -> Vec<(&'a str,InlineFlow)> {
    #[allow(clippy::too_many_arguments)]
    fn walk<'a>(
        file: &'a str, range: Range<usize>, sources: &'a crate::document::Sources,
        scan: &impl Fn(&'a str, Range<usize>, &[(String, String)], bool) -> Vec<InlineFlow>,
        defs: &[(String, String)], polyglossia: bool, seen: &mut BTreeSet<&'a str>,
        reused: &mut BTreeSet<&'a str>, out: &mut Vec<(&'a str, InlineFlow)>,
    ) {
        if !seen.insert(file) {reused.insert(file);return}
        let source=&sources[file];
        let mut flows=scan(source, range.clone(), defs, polyglossia).into_iter().peekable();
        for (position,input,standalone) in literal_inputs(source,range,sources) {
            if !standalone {
                // Another use at an opaque source location prevents editing
                // the same file through an otherwise standalone occurrence.
                reused.insert(input);
                continue;
            }
            while flows.peek().is_some_and(|flow|flow.range.start<position) {
                out.push((file,flows.next().unwrap()));
            }
            walk(input, 0..sources[input].len(), sources, scan, defs, polyglossia, seen, reused, out);
        }
        out.extend(flows.map(|flow|(file,flow)));
    }
    let Some((main,document))=sources.get_key_value(main) else {return Vec::new()};
    let Ok((preamble_end, start, end)) = document_bounds(document) else { return Vec::new() };
    let polyglossia = crate::has_package(&document[..preamble_end], "polyglossia");
    let mut seen=BTreeSet::new();
    let mut reused=BTreeSet::new();
    let mut out=Vec::new();
    walk(main, start..end, sources, &scan, &simple_definitions(document), polyglossia, &mut seen, &mut reused, &mut out);
    let mut pending:Vec<_>=reused.iter().copied().collect();
    while let Some(file)=pending.pop() {
        for (_,child,_) in literal_inputs(&sources[file],0..sources[file].len(),sources) {
            if reused.insert(child) {pending.push(child)}
        }
    }
    out.retain(|(file,_)|!reused.contains(file));
    out
}

#[test]
fn polyglossia_project_flows_keep_language_delimiters_and_relative_file_ranges() {
    let main = concat!(
        "\\usepackage{fontspec, polyglossia}\r\n\\begin{document}\r\nBefore.\r\n",
        "\\input{lang}\r\nAfter.\r\n\\end{document}\r\n",
    );
    let language_file = concat!(
        "  \\begin{Arabic} % preserve this line\r\n",
        "  مرحبا \\textbf{بالعالم}.\r\n",
        "  \\end{Arabic}\r\n\r\n",
        "\\begin{hebrew}\r\nשלום עולם.\r\n\\end{hebrew}\r\n",
    );
    let sources = crate::document::Sources::from([
        ("main.tex".into(), main.into()),
        ("lang.tex".into(), language_file.into()),
    ]);
    let flows = project_inline_flows(&sources, "main.tex");
    let observed: Vec<_> = flows.iter().map(|(file, flow)| (*file, flow.text.as_str())).collect();
    assert_eq!(observed, [
        ("main.tex", "Before."), ("lang.tex", "مرحبا بالعالم."),
        ("lang.tex", "שלום עולם."), ("main.tex", "After."),
    ]);
    let (_, flow) = &flows[1];
    assert_eq!(&language_file[flow.range.clone()], "مرحبا \\textbf{بالعالم}.");
    let (edited, _) = edit_inline_flow(language_file, flow, "أهلا بالعالم.").unwrap();
    assert_eq!(edited, language_file.replace("مرحبا", "أهلا"));
}

#[test]
fn language_commands_project_logical_text_and_protect_wrapper_boundaries() {
    let source = concat!(
        "\\usepackage{polyglossia}\n\\begin{document}\n",
        "Left \\texthebrew{שלום \\textbf{עולם}} right.\n\\end{document}",
    );
    let flows = inline_flows(source);
    let flow = &flows[0];
    assert_eq!(flow.text, "Left שלום עולם right.");
    let (edited, _) = edit_inline_flow(source, flow, "Left שלום חברים right.").unwrap();
    assert_eq!(edited, source.replace("עולם", "חברים"));
    let removed = source.replacen("\\usepackage", "%\\usepackage", 1);
    assert!(inline_flows(&removed).is_empty());
    let spans = flow.text.find("שלום").unwrap()..flow.text.find("right").unwrap()+5;
    assert!(format_inline_flow(source, flow, spans, "bold").is_err());
}

#[test]
fn language_flows_require_explicit_standalone_supported_scopes() {
    let body = concat!(
        "\\begin{Arabic}\nمرحبا بالعالم.\n\n",
        "\\begin{quote}\nOpaque paragraph.\n\\end{quote}\n\n",
        "وداعا الآن.\n\\end{Arabic}\n",
        "\\begin{hebrew}[variant]\nשלום עולם.\n\\end{hebrew}\n",
        "{\\begin{hebrew}\nGrouped paragraph.\n\\end{hebrew}}\n",
        "\\iffalse\n\\begin{Arabic}\nConditional paragraph.\n\\end{Arabic}\n\\fi\n",
        "\\begin{RTL}\nUnknown environment.\n\\end{RTL}\n",
    );
    let with_package = format!("\\usepackage{{polyglossia}}\n\\begin{{document}}\n{body}\\end{{document}}");
    let without = with_package.replacen("\\usepackage", "%\\usepackage", 1);
    assert!(inline_flows(&without).is_empty());
    let flows = inline_flows(&with_package);
    let observed: Vec<_> = flows.iter().map(|flow| flow.text.as_str()).collect();
    assert_eq!(observed, ["مرحبا بالعالم.", "وداعا الآن."]);
}

#[test]
fn project_flows_identify_literal_dot_prefixed_inputs_and_reused_aliases() {
    let source = String::from("\\begin{document}\nBefore.\n\\input{./sections/chapter}\nAfter.\n\\end{document}\n");
    let mut sources = crate::document::Sources::from([
        ("main.tex".into(), source.clone()),
        ("sections/chapter.tex".into(), "Input text.\n".into()),
    ]);
    let order = |sources: &crate::document::Sources| project_inline_flows(sources, "main.tex")
        .into_iter().map(|(file, flow)| (file.to_owned(), flow.text)).collect::<Vec<_>>();
    assert_eq!(order(&sources), vec![
        ("main.tex".to_owned(), "Before.".to_owned()),
        ("sections/chapter.tex".to_owned(), "Input text.".to_owned()),
        ("main.tex".to_owned(), "After.".to_owned()),
    ]);

    sources.insert("main.tex".into(), source.replace("After.", "\\input{sections/chapter.tex}\nAfter."));
    assert!(!order(&sources).iter().any(|(file, _)| file == "sections/chapter.tex"));

    sources.insert("main.tex".into(), source.replace("./sections", "./../sections"));
    assert!(!order(&sources).iter().any(|(file, _)| file == "sections/chapter.tex"));
}

#[test]
fn project_flows_preserve_source_order_and_refuse_reused_subtrees() {
    let mut sources=crate::document::Sources::from([
        ("main.tex".into(), "\\begin{document}\nBefore.\n\\input{sections/chapter}\nAfter.\n\\end{document}\n".into()),
        ("sections/chapter.tex".into(), "\\section{Chapter}\r\nFirst paragraph.\r\n\r\nSecond paragraph.\r\n\\input{sections/detail.tex}\r\n".into()),
        ("sections/detail.tex".into(), "A separate source.\n".into()),
        ("unused.tex".into(), "This source is not included.\n".into()),
    ]);
    let flows=project_inline_flows(&sources,"main.tex");
    assert_eq!(flows.iter().map(|(file,flow)|(*file,flow.text.as_str())).collect::<Vec<_>>(),vec![
        ("main.tex","Before."),("sections/chapter.tex","Chapter"),
        ("sections/chapter.tex","First paragraph.\nSecond paragraph."),
        ("sections/detail.tex","A separate source."),("main.tex","After."),
    ]);
    let parts=inline_paragraphs(&sources["sections/chapter.tex"],&flows[2].1);
    assert_eq!(&sources["sections/chapter.tex"][parts[1].range.clone()],"Second paragraph.");
    let main=sources.get_mut("main.tex").unwrap();
    *main=main.replace("After.","\\input{sections/chapter}\nAfter.");
    let files:Vec<_>=project_inline_flows(&sources,"main.tex").into_iter().map(|(file,_)|file).collect();
    assert_eq!(files,vec!["main.tex","main.tex"]);
}

#[test]
fn adjacent_paragraphs_can_join_in_a_partial_flow() {
    let source = "\\begin{document}\r\nEarlier.\r\n\r\nFirst.\r\n\r\nSecond.\r\n\r\nLater.\r\n\\end{document}";
    let flow = &inline_flows(source)[0];
    let start = source.find("First.").unwrap();
    let end = source.find("Second.").unwrap() + "Second.".len();
    assert!(inline_paragraph_range(source, flow, start + 1..end).is_none());
    let joined = inline_paragraph_range(source, flow, start..end).unwrap();
    assert_eq!(joined.text, "First.\nSecond.");
    let (updated, _) = edit_inline_flow(source, &joined, "First.Second.").unwrap();
    assert_eq!(updated, source.replace("First.\r\n\r\nSecond.", "First.Second."));
}

fn encode(text: &str, hard_lines: bool, line_ending: &str) -> String {
    let mut result = String::new();
    let mut chars = text.chars().peekable();
    let mut previous = None;
    while let Some(ch) = chars.next() {
        match ch {
            '\n' => {
                if matches!(previous, Some('\n')) {
                    result.push_str(EMPTY_LINE);
                }
                if hard_lines {
                    result.push_str(r"\\");
                } else {
                    result.push_str(line_ending);
                }
                result.push_str(line_ending);
            }
            '\t' => result.push_str(TAB),
            ' ' if previous.is_none() || previous == Some(' ') || chars.peek().is_none() => {
                result.push_str(r"\ ")
            }
            '<' => result.push_str(r"\textless{}"),
            '>' => result.push_str(r"\textgreater{}"),
            '\'' => result.push_str(r"\textquotesingle{}"),
            '`' => result.push_str(r"\textasciigrave{}"),
            '–' => result.push_str(r"\textendash{}"),
            '—' => result.push_str(r"\textemdash{}"),
            '“' => result.push_str(r"\textquotedblleft{}"),
            '”' => result.push_str(r"\textquotedblright{}"),
            '-' => {
                // Keep adjacent typed hyphens as separate source tokens.
                result.push_str("{}");
                result.push(ch);
                result.push_str("{}");
            }
            _ => result.push_str(&escape_text(&ch.to_string())),
        }
        previous = Some(ch);
    }
    result
}

fn differences<'a>(previous: &str, draft: &'a str) -> Vec<(Range<usize>, &'a str)> {
    let front: usize = previous
        .chars()
        .zip(draft.chars())
        .take_while(|(a, b)| a == b)
        .map(|(ch, _)| ch.len_utf8())
        .sum();
    let back: usize = previous[front..]
        .chars()
        .rev()
        .zip(draft[front..].chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(ch, _)| ch.len_utf8())
        .sum();
    let before: Vec<_> = previous[front..previous.len() - back]
        .char_indices()
        .collect();
    let after: Vec<_> = draft[front..draft.len() - back].char_indices().collect();

    // A bounded longest common subsequence keeps untouched source tokens between
    // disjoint edits, including the original macro uses and exact break spelling.
    let stride = after.len() + 1;
    let mut lengths = vec![0u16; (before.len() + 1) * stride];
    for (i, &(_, left)) in before.iter().enumerate().rev() {
        for (j, &(_, right)) in after.iter().enumerate().rev() {
            let slot = i * stride + j;
            lengths[slot] = if left == right {
                lengths[slot + stride + 1] + 1
            } else {
                lengths[slot + stride].max(lengths[slot + 1])
            };
        }
    }
    let left_offset = |i: usize| {
        before
            .get(i)
            .map_or(previous.len() - back, |entry| front + entry.0)
    };
    let right_offset = |i: usize| {
        after
            .get(i)
            .map_or(draft.len() - back, |entry| front + entry.0)
    };
    let (mut i, mut j) = (0, 0);
    let (mut left, mut right) = (0, 0);
    let mut edits = Vec::new();
    while i < before.len() || j < after.len() {
        if i < before.len() && j < after.len() && before[i].1 == after[j].1 {
            if i != left || j != right {
                edits.push((
                    left_offset(left)..left_offset(i),
                    &draft[right_offset(right)..right_offset(j)],
                ));
            }
            i += 1;
            j += 1;
            (left, right) = (i, j);
        } else if i < before.len()
            && (j == after.len() || lengths[(i + 1) * stride + j] >= lengths[i * stride + j + 1])
        {
            i += 1;
        } else {
            j += 1;
        }
    }
    if i != left || j != right {
        edits.push((
            left_offset(left)..left_offset(i),
            &draft[right_offset(right)..right_offset(j)],
        ));
    }
    edits
}

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
enum ProtectedSpan {
    Style(usize),
    Token(usize),
}

fn protected_spans(
    source: &str,
    flow: &InlineFlow,
) -> Vec<(Option<ProtectedSpan>, Option<ProtectedSpan>, Range<usize>)> {
    let mut at = 0;
    flow.pieces
        .iter()
        .map(|piece| {
            let next = at + piece.text.len();
            let spelling = &source[piece.source.clone()];
            let span = (
                piece.style.map(ProtectedSpan::Style),
                (spelling.starts_with('\\') || piece.text == "\n"
                    || is_punctuation_ligature(spelling, &piece.text))
                    .then_some(ProtectedSpan::Token(piece.source.start)),
                at..next,
            );
            at = next;
            span
        })
        .collect()
}

fn protected_edits(
    spans: &[(Option<ProtectedSpan>, Option<ProtectedSpan>, Range<usize>)],
    edits: impl IntoIterator<Item = Range<usize>>,
) -> BTreeSet<ProtectedSpan> {
    let mut protected = BTreeSet::new();
    for edit in edits {
        for (style, token, span) in spans {
            let insertion = edit.is_empty()
                && (span.contains(&edit.start) || span.end == edit.start && !span.is_empty());
            if insertion || span.start < edit.end && edit.start < span.end {
                protected.extend(style);
                protected.extend(token);
                if edit.is_empty() {
                    break;
                }
            }
            if span.start > edit.end || span.start == edit.end && !edit.is_empty() {
                break;
            }
        }
    }
    protected
}

fn ambiguous_protected_edit(
    source: &str,
    flow: &InlineFlow,
    draft: &str,
    edits: &[(Range<usize>, &str)],
) -> bool {
    let spans = protected_spans(source, flow);
    if !spans
        .iter()
        .any(|(style, token, _)| style.is_some() || token.is_some())
    {
        return false;
    }
    let reverse_before: String = flow.text.chars().rev().collect();
    let reverse_after: String = draft.chars().rev().collect();
    let alternate = differences(&reverse_before, &reverse_after);
    let len = flow.text.len();
    let forward = protected_edits(&spans, edits.iter().map(|(range, _)| range.clone()));
    let reverse = protected_edits(
        &spans,
        alternate
            .into_iter()
            .rev()
            .map(|(range, _)| len - range.end..len - range.start),
    );
    forward != reverse
}

fn control_word_letter(byte: u8) -> bool {
    byte.is_ascii_alphabetic() || byte == b'@'
}

fn separates_control_word(source: &str, range: &Range<usize>) -> bool {
    source.as_bytes().get(range.end).copied().is_some_and(control_word_letter)
        && separates_control_word_at(source, range.start)
}

fn separates_control_word_at(source: &str, offset: usize) -> bool {
    let prefix = &source.as_bytes()[..offset];
    let name = prefix
        .iter()
        .rev()
        .take_while(|byte| control_word_letter(**byte))
        .count();
    name > 0
        && prefix[..prefix.len() - name]
            .iter()
            .rev()
            .take_while(|byte| **byte == b'\\')
            .count()
            % 2
            == 1
}

/// Toggle one standard inline style on a contiguous range of literal text.
pub fn format_inline_flow(
    source: &str,
    flow: &InlineFlow,
    selection: Range<usize>,
    style: &str,
) -> Result<(String, Range<usize>)> {
    let (updated, range, _) = plan_inline_format(source, flow, selection, style)?;
    Ok((updated, range))
}

/// Source span of the complete standard underline on the side containing it.
pub struct InlineUnderline {
    pub range: Range<usize>,
    pub added: bool,
}

pub fn plan_inline_format(
    source: &str,
    flow: &InlineFlow,
    selection: Range<usize>,
    style: &str,
) -> Result<(String, Range<usize>, Option<InlineUnderline>)> {
    plan_inline_format_in_document(source, source, flow, selection, style)
}

pub fn plan_inline_format_in_document(
    source: &str,
    document: &str,
    flow: &InlineFlow,
    selection: Range<usize>,
    style: &str,
) -> Result<(String, Range<usize>, Option<InlineUnderline>)> {
    let name = match style {
        "bold" => r"\textbf",
        "italic" => r"\textit",
        "underline" => r"\underline",
        _ => return Err("Choose bold, italic or underline.".into()),
    };
    flow.text.get(selection.clone())
        .filter(|text| !text.trim().is_empty() && !text.contains(['\n', '\t']))
        .ok_or("Select text within one paragraph to format.")?;
    if style == "underline" && flow.heading.is_some() {
        return Err("Underline heading titles in the source editor.".into());
    }
    if style == "underline" && flow.hard_lines {
        return Err("Select ordinary text to underline.".into());
    }
    let included_prefix = if source == document {
        ""
    } else {
        source
            .get(..flow.range.start)
            .ok_or("The displayed selection changed.")?
    };
    crate::literal_text::validate_inline_style_command(name, document, included_prefix)?;

    let mut offset = 0;
    let mut covered = Vec::new();
    for piece in &flow.pieces {
        let end = offset + piece.text.len();
        if offset < selection.end && end > selection.start {
            let spelling = &source[piece.source.clone()];
            if offset < selection.start || end > selection.end
                || !literal_format_piece(spelling, &piece.text)
            {
                return Err("Select literal text without splitting a LaTeX command.".into());
            }
            covered.push(piece);
        }
        offset = end;
    }
    let first = covered.first().ok_or("The displayed selection changed.")?;
    let last = covered.last().ok_or("The displayed selection changed.")?;
    if covered.windows(2).any(|pair| pair[0].source.end != pair[1].source.start
        || pair[0].style != pair[1].style)
    {
        return Err("Select text within a single formatting run.".into());
    }
    let mut range = first.source.start..last.source.end;
    let existing = first.style.and_then(|wrapper| {
        let (current, after) = command(source, wrapper);
        (current == name).then_some((wrapper, after))
    });
    let replacement = if let Some((wrapper, after)) = existing {
        let (argument, end) = argument(source, after)?;
        if argument != range || &source[after..argument.start] != "{" {
            return Err("Select the complete formatted run to remove its style.".into());
        }
        if source.as_bytes().get(range.start).copied().is_some_and(control_word_letter)
            && separates_control_word_at(source, wrapper)
        {
            return Err("This style separates a LaTeX command from the selected text.".into());
        }
        range = wrapper..end;
        source[argument].to_owned()
    } else {
        format!("{name}{{{}}}", &source[range.clone()])
    };
    let underline = (style == "underline").then(|| InlineUnderline {
        added: existing.is_none(),
        range: if existing.is_some() { range.clone() } else { range.start..range.start + replacement.len() },
    });
    let mut updated = source.to_owned();
    updated.replace_range(range, &replacement);
    let end = flow.range.end + updated.len() - source.len();
    Ok((updated, flow.range.start..end, underline))
}

fn literal_format_piece(source: &str, rendered: &str) -> bool {
    (source == rendered && rendered.chars().count() == 1)
        || is_punctuation_ligature(source, rendered)
        || (rendered == " " && source.bytes().all(|byte| byte.is_ascii_whitespace()))
        || (rendered == NONBREAKING_SPACE && source == "~")
        || source.strip_suffix("{}").and_then(explicit_text_symbol) == Some(rendered)
        || (rendered.chars().count() == 1 && source.starts_with('\\')
            && escape_text(rendered) == source)
}

pub fn is_editable_plain_bullet(source: &str, flow: &InlineFlow) -> bool {
    flow.bullet_item && source.get(flow.range.clone()) == Some(&flow.text)
        && !flow.text.contains(['\n', '\t'])
}

pub fn is_editable_numbered_tail(source: &str, flow: &InlineFlow) -> bool {
    flow.numbered_tail && source.get(flow.range.clone()) == Some(&flow.text)
        && !flow.text.contains(['\n', '\t'])
}

/// Split the editable body of an ordinary bullet into two source items.
pub fn split_inline_bullet(
    source: &str, flow: &InlineFlow, draft: &str,
) -> Result<(String, Range<usize>)> {
    split_inline_bullet_in_document(source, source, flow, draft)
}

pub fn split_inline_bullet_in_document(
    source: &str,
    document: &str,
    flow: &InlineFlow,
    draft: &str,
) -> Result<(String, Range<usize>)> {
    if !is_editable_plain_bullet(source, flow) {
        return Err("Use the source editor to split this list item.".into());
    }
    let (left, right) = draft.split_once('\n').ok_or("Choose where to split the bullet item.")?;
    if right.contains('\n') || left.len().checked_add(right.len()) != Some(flow.text.len())
        || !flow.text.starts_with(left) || !flow.text.ends_with(right)
    {
        return Err("The requested split does not match the item text.".into());
    }
    let left = left.trim_end_matches(' ');
    let right = right.trim_start_matches(' ');
    if left.is_empty() || right.is_empty() || right.starts_with('[') {
        return Err("Choose a split that leaves plain text in both bullet items.".into());
    }
    let line_ending = line_ending_at(source, flow.range.start + left.len());
    let line = source[..flow.range.start]
        .rsplit(['\r', '\n'])
        .next()
        .unwrap_or_default();
    let indent = &line[..line.len() - line.trim_start_matches([' ', '\t']).len()];
    let insertion = format!("{line_ending}{indent}\\item ");
    validate_generated_inline_commands(document, source, flow.range.start, [insertion.as_str()])?;
    let mut updated = source.to_owned();
    updated.replace_range(
        flow.range.start + left.len()..flow.range.end-right.len(),
        &insertion,
    );
    let end = flow.range.start + left.len() + insertion.len() + right.len();
    Ok((updated, flow.range.start..end))
}

/// Join two adjacent ordinary bullets, preserving the first item's metadata.
pub fn join_inline_bullets(
    source: &str, first: &InlineFlow, second: &InlineFlow,
) -> Result<(String, Range<usize>)> {
    let gap = source.get(first.range.end..second.range.start).unwrap_or_default();
    let (before, after) = gap.split_once(r"\item").unwrap_or_default();
    // Only the second item's plain separator can disappear. A command,
    // comment, optional label, or reference label belongs to the source.
    if !is_editable_plain_bullet(source, first) || !is_editable_plain_bullet(source, second)
        || before.is_empty() || after.is_empty()
        || ![before, after].iter().all(|part| part.bytes().all(|ch| matches!(ch, b' ' | b'\t' | b'\r' | b'\n')))
    {
        return Err("Join neighboring plain bullets without an intervening command or reference label.".into());
    }
    let mut updated = source.to_owned();
    updated.replace_range(first.range.end..second.range.start, " ");
    let end = first.range.end + 1 + second.text.len();
    Ok((updated, first.range.start..end))
}

/// Applies display edits while leaving source-only formatting and untouched separators in place.
pub fn edit_inline_flow(
    source: &str,
    flow: &InlineFlow,
    draft: &str,
) -> Result<(String, Range<usize>)> {
    edit_inline_flow_in_document(source, source, flow, draft)
}

pub fn edit_inline_flow_in_document(
    source: &str,
    document: &str,
    flow: &InlineFlow,
    draft: &str,
) -> Result<(String, Range<usize>)> {
    edit_inline_flow_with_breaks(source, document, flow, draft, false)
}

/// Insert one explicit line break within the same source paragraph.
pub fn insert_inline_soft_break(
    source: &str, flow: &InlineFlow, draft: &str,
) -> Result<(String, Range<usize>)> {
    insert_inline_soft_break_in_document(source, source, flow, draft)
}

pub fn insert_inline_soft_break_in_document(
    source: &str,
    document: &str,
    flow: &InlineFlow,
    draft: &str,
) -> Result<(String, Range<usize>)> {
    if flow.heading.is_some() || flow.list_item || flow.fragment {
        return Err("This passage needs its own line-break command.".into());
    }
    let changes = differences(&flow.text, draft);
    let added_breaks: usize = changes.iter().map(|(_, text)| text.matches('\n').count()).sum();
    if added_breaks != 1 || changes.iter().any(|(range, _)| flow.text[range.clone()].contains('\n'))
        || draft.split('\n').any(|line| line.trim().is_empty())
    {
        return Err("An explicit line break needs text on both sides.".into());
    }
    edit_inline_flow_with_breaks(source, document, flow, draft, true)
}

fn edit_inline_flow_with_breaks(
    source: &str,
    document: &str,
    flow: &InlineFlow,
    draft: &str,
    explicit_break: bool,
) -> Result<(String, Range<usize>)> {
    if draft.len() > 4096
        || draft.split('\n').count() > 24
        || draft
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\t'))
        || draft == flow.text
    {
        return Err("Enter supported inline text".into());
    }
    if flow.heading.is_some() && draft.contains(['\n', '\t']) {
        return Err("A PDF heading edit must stay on one source text line".into());
    }
    if flow.fragment && draft.contains('\n') {
        return Err("Keep this text on one line. Add lines in the source editor.".into());
    }
    if flow.list_item && draft.contains('\n')
        && draft.split('\n').any(|line| line.trim().is_empty())
    {
        return Err("A line break needs text on both sides inside the list item.".into());
    }
    let edits = differences(&flow.text, draft);
    if ambiguous_protected_edit(source, flow, draft, &edits) {
        return Err("The edit matches more than one formatted passage. Select more text or edit the source.".into());
    }
    let mut patches = Vec::new();
    let mut at = 0;
    let mut edit_index = 0;
    for piece in &flow.pieces {
        let next = at + piece.text.len();
        let original = &source[piece.source.clone()];
        let mut value = String::new();
        let mut written = 0;
        let mut changed = false;
        let mut preserve_boundary = false;
        let mut starts_with_empty_line = false;
        let mut ends_with_empty_line = false;
        while let Some((range, insert)) = edits.get(edit_index) {
            let boundary_insertion = range.is_empty() && range.start == next && next > at;
            if range.start >= next && !boundary_insertion {
                break;
            }
            let left = range.start.saturating_sub(at);
            let right = range.end.saturating_sub(at).min(piece.text.len());
            preserve_boundary = boundary_insertion
                && !changed
                && !(original.starts_with('\\') && piece.text.chars().count() > 1);
            if !preserve_boundary {
                value.push_str(&piece.text[written..left]);
            }
            if range.start >= at {
                starts_with_empty_line |= (range.start == 0
                    || flow.text[..range.start].ends_with('\n'))
                    && insert.starts_with('\n');
                ends_with_empty_line |= range.end == flow.text.len() && insert.ends_with('\n');
                value.push_str(insert);
            }
            written = right;
            changed = true;
            if range.end > next {
                break;
            }
            edit_index += 1;
        }
        if changed {
            value.push_str(&piece.text[written..]);
            let mut replacement = String::new();
            if preserve_boundary {
                replacement.push_str(original);
            }
            let generated_start = replacement.len();
            if starts_with_empty_line {
                replacement.push_str(EMPTY_LINE);
            }
            let line_ending = if value.contains('\n') {
                let at = if preserve_boundary {
                    piece.source.end
                } else {
                    piece.source.start
                };
                line_ending_at(source, at)
            } else {
                "\n"
            };
            let mut encoded = encode(
                &value,
                explicit_break || flow.hard_lines || flow.list_item,
                line_ending,
            );
            if edits.len() == 1 {
                // Between two authored words an ordinary space is enough.
                let from = if preserve_boundary { piece.source.end } else { piece.source.start };
                let visible = |byte: Option<&u8>| byte.is_some_and(|byte| byte.is_ascii_alphanumeric() || b".,;:!?)".contains(byte));
                let bytes = source.as_bytes();
                if from > flow.range.start && value.starts_with(' ') && !value.starts_with("  ") && value.len() > 1
                    && visible(bytes.get(from - 1)) && !separates_control_word_at(source, from)
                {
                    encoded.remove(0);
                }
                if piece.source.end < flow.range.end && value.ends_with(' ') && !value.ends_with("  ") && value.len() > 1
                    && visible(bytes.get(piece.source.end))
                {
                    encoded.truncate(encoded.len() - 2);
                    encoded.push(' ');
                }
            }
            replacement.push_str(&encoded);
            if ends_with_empty_line {
                replacement.push_str(EMPTY_LINE);
            }
            if replacement.is_empty() && separates_control_word(source, &piece.source) {
                replacement.push_str("{}");
            }
            patches.push((piece.source.clone(), replacement, generated_start));
        }
        at = next;
    }
    if edit_index != edits.len() {
        return Err("The inline selection is stale".into());
    }
    let insert_empty_line = draft.is_empty() && flow.heading.is_none();
    let generated = patches
        .iter()
        .map(|(_, text, start)| &text[*start..])
        .chain(insert_empty_line.then_some(EMPTY_LINE));
    validate_generated_inline_commands(document, source, flow.range.start, generated)?;
    let mut updated = source.to_owned();
    for (range, replacement, _) in patches.into_iter().rev() {
        updated.replace_range(range, &replacement);
    }
    if insert_empty_line {
        updated.insert_str(flow.range.start, EMPTY_LINE);
    }
    let end = flow.range.end + updated.len() - source.len();
    Ok((updated, flow.range.start..end))
}
#[cfg(test)]
mod tests {
    use super::*;

    const EXAMPLE: &str = include_str!("../../../resources/main.tex");

    #[test]
    fn inline_underline_toggles_one_source_run_and_marks_only_the_rule_side() {
        let source = "\\begin{document}\r\nFirst café word.\r\n\\end{document}";
        let start = "First ".len();
        let selection = start..start + "café".len();
        let flow = &inline_flows(source)[0];
        let (styled, range, rule) = plan_inline_format(source, flow, selection.clone(), "underline").unwrap();
        let rule = rule.unwrap();
        assert!(rule.added);
        assert_eq!(styled, source.replace("café", "\\underline{café}"));
        assert_eq!(&styled[rule.range.clone()], "\\underline{café}");
        let reference = mark_inline_underline_reference(&styled, range.clone(), "id", rule.range.clone(), false).unwrap();
        assert!(reference.contains(r"{\relax$\hbox{café}\mathsurround=0pt$\relax}"));
        assert!(reference.contains("/TexloomUnderlineReference BMC"));
        assert!(!reference.contains("TexloomUnderline_"));
        let marked = mark_inline_underline_probe(&styled, range, "id", Some(rule.range), false).unwrap();
        assert!(marked.contains(r"\pdfliteral direct{/TexloomUnderline_id BMC}"));
        assert!(marked.contains(r"\special{pdf:code /Texloom_id BMC}"));
        assert!(marked.contains(r"\special{pdf:code /TexloomUnderline_id BMC}"));
        assert!(marked.contains(concat!(
            r"\fi\fi\fi{}\underline{café}\ifdefined\XeTeXversion",
            r"\expandafter\ifx\csname if@RTL\expandafter\endcsname\csname iftrue\endcsname",
            r"\special{pdf:code /TexloomUnderline_id BMC}\else\special{pdf:code EMC}"
        )));
        assert!(mark_inline_underline_probe(source, flow.range.clone(), "bad id", None, false).is_err());

        let flow = &inline_flows(&styled)[0];
        assert!(plan_inline_format(&styled, flow, start..start + 1, "underline").is_err());
        let (restored, _, rule) = plan_inline_format(&styled, flow, selection, "underline").unwrap();
        let rule = rule.unwrap();
        assert!(!rule.added);
        assert_eq!(&styled[rule.range], "\\underline{café}");
        assert_eq!(restored, source);
    }

    #[test]
    fn inline_underline_preserves_source_wrapping_and_crlf() {
        let source = "\\begin{document}\r\nFirst target\r\n  word stays here.\r\n\\end{document}";
        let flow = &inline_flows(source)[0];
        assert_eq!(flow.text, "First target word stays here.");
        let selection = "First ".len().."First target word".len();
        let (styled, _, rule) = plan_inline_format(source, flow, selection.clone(), "underline").unwrap();
        assert_eq!(styled, source.replace("target\r\n  word", "\\underline{target\r\n  word}"));
        assert!(rule.unwrap().added);

        let flow = &inline_flows(&styled)[0];
        assert_eq!(flow.text, "First target word stays here.");
        let (restored, _, rule) = plan_inline_format(&styled, flow, selection, "underline").unwrap();
        assert!(!rule.unwrap().added);
        assert_eq!(restored, source);
    }

    #[test]
    fn inline_edits_retain_existing_underlines_and_give_each_box_a_private_marker() {
        let source = r"\begin{document}First \underline{target} word and \underline{another}.\end{document}";
        let flow = &inline_flows(source)[0];
        let (updated, range) = edit_inline_flow(source, flow, "First targets word and another.").unwrap();
        assert!(updated.contains(r"\underline{targets} word and \underline{another}"));
        let underlines = inline_underline_ranges(&updated, range.clone()).unwrap();
        assert_eq!(underlines.iter().map(|rule| &updated[rule.clone()]).collect::<Vec<_>>(),
            [r"\underline{targets}", r"\underline{another}"]);
        let marked = mark_inline_underline_probe(&updated, range, "id", Some(underlines[0].clone()), false).unwrap();
        assert!(marked.contains("/TexloomUnderline_id BMC"));
        assert!(marked.contains("/TexloomUnderline_id-existing-0 BMC"));
        assert!(!marked.contains("/TexloomUnderline_id-existing-1 BMC"));

        let nested = r"\underline{outer \underline{inner}}";
        assert!(inline_underline_ranges(nested, 0..nested.len()).is_err());
    }

    #[test]
    fn only_plain_prose_after_an_opaque_logo_line_can_start_inside_a_pdf_row() {
        let source = concat!(
            "\\begin{document}\r\n",
            "Reported by pdf\\LaTeX{} and Xe\\LaTeX{}.\r\n",
            "The range was 2--4 and it ran again.\r\n",
            "The next source line continues.\r\n\r\n",
            "An independent paragraph.\r\n\r\n",
            "Contains a logo \\LaTeX{} with a command \\section{Unsupported}.\r\n",
            "No partial permission here.\r\n\r\n",
            "Or an explicit break after \\LaTeX{} \\\\\r\n",
            "No partial permission after this either.\r\n",
            "\\end{document}",
        );
        let flows = inline_flows(source);
        assert!(flows[0].partial_start);
        assert!(flows[1..].iter().all(|flow| !flow.partial_start));
        assert_eq!(flows[0].text, "The range was 2–4 and it ran again. The next source line continues.");
        let draft = flows[0].text.replace("again", "twice");
        assert_eq!(edit_inline_flow(source, &flows[0], &draft).unwrap().0, source.replace("again", "twice"));
    }

    #[test]
    fn included_prose_projects_punctuation_and_preserves_untouched_tex_bytes() {
        let chapter = "First: 2--4 and A---B in ``quoted text''.\r\n";
        let sources = crate::document::Sources::from([
            ("main.tex".into(), "\\begin{document}\n\\input{./parts/chapter}\n\\end{document}".into()),
            ("parts/chapter.tex".into(), chapter.into()),
        ]);
        let (file, flow) = project_inline_flows(&sources, "main.tex").remove(0);
        assert_eq!(file, "parts/chapter.tex");
        assert_eq!(flow.text, "First: 2–4 and A—B in “quoted text”.");
        assert_eq!(&chapter[flow.range.clone()], chapter.trim_end());

        let draft = flow.text.replace("First", "Next").replace("text", "prose");
        assert_eq!(edit_inline_flow(chapter, &flow, &draft).unwrap().0,
            chapter.replace("First", "Next").replace("text", "prose"));
    }

    #[test]
    fn punctuation_ligatures_are_single_edit_and_formatting_tokens() {
        let source = "\\begin{document}\n2--4, A---B and ``hello''.\n\\end{document}";
        let flow = inline_flows(source).remove(0);
        let draft = "24, A–B and hello”.";
        let (edited, range) = edit_inline_flow(source, &flow, draft).unwrap();
        assert_eq!(&edited[range], r"24, A\textendash{}B and hello''.");
        assert_eq!(inline_flows(&edited)[0].text, draft);

        let start = flow.text.find('—').unwrap();
        let (bold, _) = format_inline_flow(source, &flow, start..start + '—'.len_utf8(), "bold").unwrap();
        assert_eq!(bold, source.replace("A---B", r"A\textbf{---}B"));
        assert_eq!(inline_flows(&bold)[0].text, flow.text);
    }

    #[test]
    fn punctuation_ligatures_do_not_span_groups_commands_or_typewriter_text() {
        let source = concat!(
            "\\begin{document}\n",
            r"Group 2-{}-4; literal \texttt{\emph{A---B} and ``code''}; ",
            r"roman \texttt{\textrm{A---B}}; explicit \textquotesingle{}\textquotesingle{} and \textemdash{}.",
            "\n\\end{document}"
        );
        let flow = inline_flows(source).remove(0);
        assert_eq!(flow.text, "Group 2--4; literal A---B and ``code''; roman A—B; explicit '' and —.");
        let draft = flow.text.replace("Group", "Split");
        assert_eq!(edit_inline_flow(source, &flow, &draft).unwrap().0, source.replace("Group", "Split"));
    }

    #[test]
    fn literal_punctuation_retains_individual_source_positions_in_custom_fonts() {
        let source = concat!(
            "\\begin{document}\r\n",
            "Literal \\textit{A---B} and ``code'' have \\textendash{} here.\r\n",
            "\\end{document}"
        );
        let pages = inline_flows(source);
        assert_eq!(pages[0].text, "Literal A—B and “code” have – here.");
        let literal = literal_inline_flow(source, &pages[0]).unwrap();
        assert_eq!(literal.range, pages[0].range);
        assert_eq!(literal.text, "Literal A---B and ``code'' have – here.");

        let draft = literal.text.replace("A---B", "A--B").replace("code''", "code'");
        assert_eq!(edit_inline_flow(source, &literal, &draft).unwrap().0,
            source.replace("A---B", "A--B").replace("code''", "code'"));
        let dash = literal.text.find("---").unwrap();
        let (formatted, _) = format_inline_flow(source, &literal, dash..dash + 1, "bold").unwrap();
        assert_eq!(formatted, source.replace("A---B", r"A\textbf{-}--B"));

        let explicit = "\\begin{document}\n\\texttt{Code A--B} and \\textendash{}.\n\\end{document}";
        assert!(literal_inline_flow(explicit, &inline_flows(explicit)[0]).is_none());
    }

    #[test]
    fn repeated_punctuation_with_different_source_tokens_is_ambiguous() {
        let source = "\\begin{document}\nA--\\textendash{}B\n\\end{document}";
        let flow = inline_flows(source).remove(0);
        assert_eq!(flow.text, "A––B");
        assert!(edit_inline_flow(source, &flow, "A–B").is_err());
    }

    #[test]
    fn inline_typography_retains_nonbreaking_spaces_and_symbol_commands() {
        let source = "\\begin{document}\r\nA 256~MiB limit and rows 2\\textendash{}4 need 64\\nobreakspace{}KiB.\r\n\\end{document}";
        let flow = inline_flows(source).remove(0);
        assert_eq!(flow.text, "A 256\u{a0}MiB limit and rows 2–4 need 64\u{a0}KiB.");
        let draft = flow.text.replace("256", "512").replace("need", "use");
        assert_eq!(edit_inline_flow(source, &flow, &draft).unwrap().0,
            source.replace("256", "512").replace("need", "use"));
        let start = flow.text.find("256").unwrap();
        assert_eq!(format_inline_flow(source,&flow,start..start+"256\u{a0}MiB".len(),"bold").unwrap().0,
            source.replace("256~MiB", "\\textbf{256~MiB}"));
    }

    #[test]
    fn inline_format_preserves_exact_text_and_source_separators() {
        let source = "\\begin{document}\r\nBefore café \\& notes.\r\n\r\nNext.\r\n\\end{document}";
        let phrase = "café &";
        let flow = inline_flows(source).remove(0);
        let start = flow.text.find(phrase).unwrap();
        let selection = start..start + phrase.len();
        let (bold, body) = format_inline_flow(source, &flow, selection.clone(), "bold").unwrap();
        assert_eq!(bold, source.replace("café \\&", "\\textbf{café \\&}"));
        let formatted = inline_flows(&bold).remove(0);
        assert_eq!(formatted.range, body);
        assert_eq!(formatted.text, flow.text);
        let (restored, _) = format_inline_flow(&bold, &formatted, selection, "bold").unwrap();
        assert_eq!(restored, source);
    }

    #[test]
    fn inline_format_respects_literal_and_style_boundaries() {
        let source = r"\newcommand{\Name}{Jon}
\begin{document}
Before \Name{} and \textbf{important} notes.
\end{document}";
        let flow = inline_flows(source).remove(0);
        let selected = |word: &str| {
            let start = flow.text.find(word).unwrap();
            start..start+word.len()
        };
        assert!(format_inline_flow(source, &flow, selected("Jon"), "bold").is_err());
        assert!(format_inline_flow(source, &flow, selected("important notes"), "italic").is_err());
        assert!(format_inline_flow(source, &flow, selected("port"), "bold").is_err());
        let (italic, _) = format_inline_flow(source, &flow, selected("important"), "italic").unwrap();
        assert_eq!(italic, source.replace("important", r"\textit{important}"));
        let combined = r"\newcommand{\Name}{Jon}
\begin{document}
\Name\textbf{notes}
\end{document}";
        let flow = inline_flows(combined).remove(0);
        let start = flow.text.find("notes").unwrap();
        assert!(format_inline_flow(combined, &flow, start..start+5, "bold").is_err());
    }

    fn update(source: &str, prefix: &str, text: &str) -> String {
        let flow = inline_flows(source)
            .into_iter()
            .find(|flow| flow.text.starts_with(prefix))
            .unwrap();
        edit_inline_flow(source, &flow, text).unwrap().0
    }

    #[test]
    fn list_items_edit_the_body_without_changing_counters_or_labels() {
        let source = concat!(
            "\\begin{document}\r\n\\begin{enumerate}\r\n",
            "\\item\\label{it:first} First \\textbf{line}\r\n  continues.\r\n",
            "\\item Neighbour text.\r\n\\end{enumerate}\r\n\\end{document}"
        );
        let items: Vec<_> = inline_flows(source).into_iter().filter(|flow| flow.list_item).collect();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].text, "First line continues.");
        assert_eq!(items[1].text, "Neighbour text.");
        let (edited, range) = edit_inline_flow(source, &items[0], "First line extends.").unwrap();
        assert_eq!(edited, source.replace("continues", "extends"));
        assert_eq!(&edited[range], "First \\textbf{line}\r\n  extends.");
        assert!(edit_inline_flow(source, &items[0], "\nFirst line").is_err());
    }

    #[test]
    fn list_item_projection_keeps_plain_nested_items_and_skips_opaque_items() {
        let source = concat!(
            "\\begin{document}\n\\newcommand{\\stored}{\\begin{itemize}\\item Stored text.\\end{itemize}}\n\\begin{itemize}\n",
            "\\item[Custom] Labelled text.\n",
            "\\item Nested parent.\n\\begin{itemize}\n\\item Inner item.\n\\end{itemize}\n",
            "\\item A math value $x$.\n",
            "\\item Last supported item.\n\\end{itemize}\n\\end{document}"
        );
        let items: Vec<_> = inline_flows(source).into_iter().filter(|flow| flow.list_item).collect();
        assert_eq!(items.iter().map(|item| item.text.as_str()).collect::<Vec<_>>(),
            ["Inner item.", "Last supported item."]);
        assert!(items.iter().all(|item| is_editable_plain_bullet(source, item)));
        assert!(join_inline_bullets(source, &items[0], &items[1]).is_err());
    }


    #[test]
    fn list_line_breaks_preserve_labels_other_items_and_crlf() {
        let source = "\\begin{document}\r\n\\begin{enumerate}\r\n\\item\\label{item:first} First line Second line.\r\n\\item Neighbour.\r\n\\end{enumerate}\r\n\\end{document}";
        let first = |source: &str| inline_flows(source).into_iter()
            .find(|flow| flow.list_item && flow.text.starts_with("First")).unwrap();
        let flow = first(source);
        let (changed, _) = edit_inline_flow(source, &flow, "First line\nSecond line.").unwrap();
        assert_eq!(changed, source.replace("First line Second", "First line\\\\\r\nSecond"));
        assert_eq!(first(&changed).text, "First line\nSecond line.");
        assert_eq!(edit_inline_flow(&changed, &first(&changed), "First lineSecond line.").unwrap().0,
            source.replace("First line Second", "First lineSecond"));
        assert!(edit_inline_flow(source, &flow, "First line\n\nSecond line.").is_err());
        assert!(edit_inline_flow(source, &flow, "First line Second line.\n").is_err());
        let multi_paragraph = source.replace("First line Second", "First line\r\n\r\nSecond");
        assert!(!inline_flows(&multi_paragraph).iter().any(|flow| flow.text.starts_with("First")));
    }
    #[test]
    fn shipped_signature_is_one_flow_and_only_edited_macro_use_expands() {
        let flow = inline_flows(EXAMPLE)
            .into_iter()
            .find(|flow| flow.text.starts_with("Best"))
            .unwrap();
        assert_eq!(flow.text, "Best regards,\nDr. Example Researcher\nHead of the Example Department\nExample University");
        let expected = EXAMPLE.replace(r"\textbf{\PersonName}", r"\textbf{Dr. Sample Researcher}");
        let draft = flow.text.replace("Dr. Example", "Dr. Sample");
        assert_eq!(
            edit_inline_flow(EXAMPLE, &flow, &draft).unwrap().0,
            expected
        );
    }

    #[test]
    fn disjoint_edits_leave_macro_and_separators_intact() {
        let source = EXAMPLE.replace("\r\n", "\n").replace('\n', "\r\n");
        let flow = inline_flows(&source)
            .into_iter()
            .find(|flow| flow.text.starts_with("Best"))
            .unwrap();
        let draft = flow
            .text
            .replace("Best", "Kind")
            .replace("University", "College");
        let updated = edit_inline_flow(&source, &flow, &draft).unwrap().0;
        assert_eq!(
            updated,
            source
                .replace("Best", "Kind")
                .replace("University", "College")
        );
        let joined = draft.replace("Researcher\nHead", "ResearcherHead");
        assert_eq!(
            update(&updated, "Kind", &joined),
            updated.replace("\\\\[2pt]\r\nHead", "Head")
        );
    }

    #[test]
    fn deleting_a_break_does_not_accidentally_extend_a_control_word() {
        let source = EXAMPLE.replace(r"\textbf{\PersonName}", r"\PersonName");
        let flow = inline_flows(&source)
            .into_iter()
            .find(|flow| flow.text.starts_with("Best"))
            .unwrap();
        let draft = flow.text.replace("Researcher\nHead", "ResearcherHead");
        let updated = edit_inline_flow(&source, &flow, &draft).unwrap().0;
        assert!(updated.contains(r"\PersonName{}Head"));
        assert_eq!(
            inline_flows(&updated)
                .into_iter()
                .find(|flow| flow.text.starts_with("Best"))
                .unwrap()
                .text,
            draft
        );
    }

    #[test]
    fn blank_lines_tabs_and_literal_characters_round_trip() {
        let source =
            "\\documentclass{article}\r\n\\begin{document}\r\nText.\r\n\\end{document}\r\n";
        let draft = "Text.\n\nCafé\t&_%\\#{}^~\n";
        let updated = update(source, "Text", draft);
        assert_eq!(inline_flows(&updated)[0].text, draft);
        assert!(
            updated.contains(r"\&\_\%\textbackslash{}\#\{\}\textasciicircum{}\textasciitilde{}")
        );
        assert_eq!(
            update(source, "Text", ""),
            source.replace("Text.", r"\mbox{}")
        );
    }

    #[test]
    fn a_trailing_space_remains_in_the_projected_flow() {
        let source = "\\documentclass{article}\n\\begin{document}\nText.\n\\end{document}\n";
        let updated = update(source, "Text", "Text. ");
        assert_eq!(inline_flows(&updated)[0].text, "Text. ");
    }

    #[test]
    fn ambiguous_repeated_letters_preserve_formatting_and_macro_provenance() {
        let preamble = "\\documentclass{article}\n\\newcommand{\\A}{a}\n\\begin{document}\n";
        for body in [r"\textbf{a}a", r"\A{}\A"] {
            let source = format!("{preamble}{body}\n\\end{{document}}");
            let flow = &inline_flows(&source)[0];
            assert_eq!(flow.text, "aa");
            assert!(edit_inline_flow(&source, flow, "a")
                .unwrap_err()
                .contains("more than one formatted passage"));
        }
        let source = format!("{preamble}aaa\n\\end{{document}}");
        assert_eq!(update(&source, "aaa", "aa"), source.replace("aaa", "aa"));
    }

    #[test]
    fn unsupported_regions_bound_flows() {
        let source = r"\documentclass{article}
\begin{document}
Before

\begin{verbatim}
literal text
\end{verbatim}

A \textbf{bold} \emph{term}.

\section{A heading}
After
\end{document}";
        let texts: Vec<_> = inline_flows(source)
            .into_iter()
            .map(|flow| flow.text)
            .collect();
        assert_eq!(texts, ["Before", "A bold term.", "A heading", "After"]);
    }
}

#[cfg(test)]
mod heading_flow_tests {
    use super::*;

    #[test]
    fn headings_edit_only_their_mandatory_arguments() {
        let source = "\\documentclass{article}\n\\begin{document}\n\
                      \\section{First numbered title}\\label{sec:first}\n\
                      A body paragraph.\n\n\
                      \\subsection[Short]{Colored \\textit{long} title}\n\
                      \\section*{An unnumbered title}\n\\end{document}\n";
        let flows = inline_flows(source);
        let headings: Vec<_> = flows.iter().filter(|flow| flow.heading.is_some()).collect();
        assert_eq!(headings.len(), 3);
        assert_eq!(&source[headings[0].range.clone()], "First numbered title");
        assert_eq!(headings[0].heading, Some(InlineHeading {
            command_start: source.find("\\section{First").unwrap(),
            after: source.find("{sec:first}").unwrap() + "{sec:first}".len(),
            numbered: true,
        }));
        assert!(headings[1].heading.unwrap().numbered);
        assert!(!headings[2].heading.unwrap().numbered);
        let probe = mark_heading_probe(source, headings[0].heading.unwrap(), headings[0].range.end, "title").unwrap();
        assert_eq!(probe, source.replace(
            "\\section{First numbered title}",
            "\\TexloomLiteral{/Texloom_title BMC}\\section{First numbered title}\\TexloomLiteral{EMC}",
        ));
        assert!(mark_heading_probe(source, headings[0].heading.unwrap(), headings[0].range.end, "bad id").is_err());
        let (edited, _) = edit_inline_flow(source, headings[1], "Colored longer title").unwrap();
        assert_eq!(edited, source.replace("\\textit{long}", "\\textit{longer}"));
        assert_eq!(
            edit_inline_flow(source, headings[0], "").unwrap().0,
            source.replace("{First numbered title}", "{}")
        );
        assert!(edit_inline_flow(source, headings[0], "Split\nheader").is_err());
        assert!(edit_inline_flow(source, headings[0], "Insert\ttab").is_err());
    }

    #[test]
    fn included_headings_keep_their_source_identity_and_opaque_titles_are_excluded() {
        let main = "\\begin{document}\n\\input{./parts/chapter}\n\\end{document}\n";
        let chapter = "\\subsection{Chapter detail}\n\
                       \\section{Math $x$ remains outside this scope}\n\
                       \\paragraph{Run-in title} body begins here.\n";
        let sources = crate::document::Sources::from([
            ("main.tex".into(), main.into()),
            ("parts/chapter.tex".into(), chapter.into()),
        ]);
        let flows = project_inline_flows(&sources, "main.tex");
        assert_eq!(flows.len(), 1);
        assert_eq!(flows[0].0, "parts/chapter.tex");
        assert_eq!(flows[0].1.text, "Chapter detail");
        assert!(flows[0].1.heading.is_some());
    }
}

#[cfg(test)]
#[test]
fn adjacent_plain_bullets_join_without_removing_reference_labels() {
    let original = "\\documentclass{article}\r\n\\begin{document}\r\n\\begin{itemize}\r\n  \\item\\label{keep:first} First sentence.\r\n  \\item Second sentence.\r\n  \\item Third.\r\n\\end{itemize}\r\n\\end{document}\r\n";
    let joined = original.replace(".\r\n  \\item Second", ". Second");
    let bullets: Vec<_> = inline_flows(original).into_iter().filter(|flow| flow.bullet_item).collect();
    let (updated, range) = join_inline_bullets(original, &bullets[0], &bullets[1]).unwrap();
    assert_eq!(updated, joined);
    assert_eq!(&updated[range], "First sentence. Second sentence.");
    assert!(join_inline_bullets(original, &bullets[0], &bullets[2]).is_err());
    let tagged = original.replace(r"\item Second", r"\item\label{keep:second} Second");
    let bullets: Vec<_> = inline_flows(&tagged).into_iter().filter(|flow| flow.bullet_item).collect();
    assert!(join_inline_bullets(&tagged, &bullets[0], &bullets[1]).is_err());
    let numbered = original.replace("{itemize}", "{enumerate}");
    let entries: Vec<_> = inline_flows(&numbered).into_iter().filter(|flow| flow.list_item).collect();
    assert!(join_inline_bullets(&numbered, &entries[0], &entries[1]).is_err());
}

#[test]
fn a_plain_paragraph_split_is_exact_and_preserves_language_and_line_endings() {
    let source = "\\documentclass{article}\r\n\\usepackage{polyglossia}\r\n\\begin{document}\r\n\\begin{hebrew}\r\nשלום עולם\r\n\\end{hebrew}\r\n\\end{document}\r\n";
    let flow = inline_flows(source).into_iter().find(|flow| flow.text == "שלום עולם").unwrap();
    let at = source.find(" עולם").unwrap();
    let selection = at..at + 1;
    let draft = "שלום\nעולם";
    let split = split_plain_paragraph(source, &flow, &selection, draft).unwrap();
    assert_eq!(split.source, source.replace("שלום עולם", "שלום\r\n\r\nעולם"));
    assert_eq!(split.split_offsets, Some((at,at+4)));
    assert!(edit_inline_paragraph_selection(source, &flow, &selection, Some(draft)).is_some());
    assert!(split_plain_paragraph(source, &flow, &selection, "שלום\nchanged").is_none());
    let hard_line = "\\begin{document}\nFirst part.\\\\\nNext part.\n\\end{document}";
    let flow = &inline_flows(hard_line)[0];
    let at = hard_line.find(" part").unwrap();
    assert!(split_plain_paragraph(hard_line, flow, &(at..at+1), "First\npart.").is_none());
}

#[test]
fn a_heading_continuation_preserves_the_short_title_and_attached_labels() {
    let source = "\\begin{document}\r\n\\section[Short]{Full title}\\label{sec:a}\\label{sec:b}\r\nFollowing.\r\n\\end{document}";
    let flow = &inline_flows(source)[0];
    let (updated, inserted) = insert_inline_continuation(source, flow, "Prices & terms.").unwrap();
    assert_eq!(&updated[inserted], "Prices \\& terms.");
    assert_eq!(updated, source.replace("{sec:b}", "{sec:b}\r\n\r\nPrices \\& terms.\r\n\r\n"));
    assert!(insert_inline_continuation(source, flow, "\n").is_err());
    assert!(insert_inline_continuation(source, flow, "Two\nlines").is_err());
}

#[test]
fn only_the_last_plain_top_level_numbered_item_allows_a_continuation() {
    let source = "\\begin{document}\n\\begin{enumerate}\n\\item First.\n\\item\\label{keep} Last.\n\\end{enumerate}\n\\end{document}";
    let flows = inline_flows(source);
    assert!(insert_inline_continuation(source, &flows[0], "New.").is_err());
    let (edited, range) = insert_inline_continuation(source, &flows[1], "New.").unwrap();
    assert_eq!(&edited[range], "New.");
    assert_eq!(edited, source.replace("Last.", "Last.\n\\item New.\n"));
    assert!(insert_inline_continuation(source, &flows[1], "[Custom]").is_err());
    let opaque = source.replace("Last.", "Last $x$.");
    assert!(!inline_flows(&opaque).iter().any(|flow| is_editable_numbered_tail(&opaque, flow)));
}

#[test]
fn multiline_clipboard_replacement_inserts_only_escaped_text_and_one_paragraph_break() {
    let source = "\\begin{document}\r\nQuiet tail\r\n\r\nhead remains.\r\n\r\nUnchanged.\r\n\\end{document}";
    let removed = "tail\r\n\r\nhead ";
    let start = source.find(removed).unwrap();
    let selection = start..start + removed.len();
    let flow = &inline_flows(source)[0];
    let plan = edit_inline_paragraph_selection(source, flow, &selection, Some("Quiet 15%\nNew & remains.")).unwrap();
    assert_eq!(plan.source, source.replace(removed, "15\\%\r\n\r\nNew \\&\\ "));
    let (left, right) = plan.split_offsets.unwrap();
    assert_eq!(&plan.source[left..right], "\r\n\r\n");
    assert!(edit_inline_paragraph_selection(source, flow, &selection, Some("Quiet 15%\nMiddle\nLast remains.")).is_none());
    assert!(edit_inline_paragraph_selection(source, flow, &selection, Some("Quiet 15%\n\tNew remains.")).is_none());
}

#[test]
fn literal_includes_share_a_line_with_page_breaks_only() {
    let source = |directive: &str| format!("\\begin{{document}}\r\nBefore.\r\n{directive}\r\nAfter.\r\n\\end{{document}}\r\n");
    let mut sources = crate::document::Sources::from([
        ("main.tex".into(), source(r"\clearpage \input{./sections/chapter}\newpage% continue")),
        ("sections/chapter.tex".into(), "Included prose.\r\n".into()),
    ]);
    let count_included = |sources: &crate::document::Sources| {
        project_inline_flows(sources, "main.tex").iter().filter(|(file, _)| *file == "sections/chapter.tex").count()
    };
    assert_eq!(count_included(&sources), 1);
    for unsupported in [
        r"\clearpageish\input{sections/chapter}",
        r"\clearpage\input{sections/chapter} visible text",
        r"\clearpage{\input{sections/chapter}}",
    ] {
        sources.insert("main.tex".into(), source(unsupported));
        assert_eq!(count_included(&sources), 0, "{unsupported}");
    }
    sources.insert("main.tex".into(), source("\\newpage\\input{sections/chapter}\r\n\\input{./sections/chapter.tex}"));
    assert_eq!(count_included(&sources), 0, "two literal uses stay ambiguous");
}


#[test]
fn an_opaque_second_use_protects_all_literal_occurrences_and_descendants() {
    for extra in [
        r"Some prose \input{./outer.tex}",
        r"{\input{./outer.tex}}",
        r"\iftrue \input{./outer.tex}\fi",
    ] {
        let main = format!("\\begin{{document}}\n\\input{{outer}}\n{extra}\n\\end{{document}}");
        let sources = crate::document::Sources::from([
            ("main.tex".into(), main),
            ("outer.tex".into(), "Outer prose.\n\\input{inside}\n".into()),
            ("inside.tex".into(), "Internal prose.\n".into()),
        ]);
        let mapped = project_inline_flows(&sources, "main.tex");
        assert!(mapped.iter().all(|(file, _)| *file == "main.tex"), "{extra}");
    }
}

#[test]
fn exact_change_keeps_the_authored_tex_atoms_outside_the_selection() {
    let source = "\\begin{document}\r\nA 256~MiB limit---needs 64\\nobreakspace{}KiB.\r\n\\end{document}";
    let flow = &inline_flows(source)[0];
    let from = source.find("limit").unwrap();
    let edit = edit_inline_paragraph_selection(
        source, flow, &(from..from+5), Some("A 256\u{a0}MiB quota—needs 64\u{a0}KiB."),
    ).unwrap();
    assert_eq!(edit.source, source.replace("limit", "quota"));
    let dash = source.find("---").unwrap();
    assert!(delete_inline_paragraph_selection(source, flow, &(dash..dash+1)).is_none());
    let deleted = delete_inline_paragraph_selection(source, flow, &(dash..dash+3)).unwrap();
    assert_eq!(deleted.source, source.replace("---", ""));
    let literal = literal_inline_flow(source, flow).unwrap();
    let deleted_one = delete_inline_paragraph_selection(source, &literal, &(dash..dash+1)).unwrap();
    assert_eq!(deleted_one.source, source.replace("---", "--"));
}
