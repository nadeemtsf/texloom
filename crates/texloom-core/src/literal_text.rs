//! Editing a literal run never serializes or rewrites its command scaffold.
use crate::{
    argument, command, command_letter, comment_end, escape_text, explicit_text_symbol,
    is_text_accent, may_extend_control_word, skip_literal, skip_space, validate_movable_text,
    Result,
};
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

#[derive(Clone, Debug, PartialEq)]
pub struct LiteralRun {
    pub range: Range<usize>,
    pub text: String,
    pub styles: Vec<String>,
}
#[derive(Clone, Debug)]
pub struct TextModel {
    pub runs: Vec<LiteralRun>,
    pub protected: Vec<String>,
    local_commands: HashMap<String, LocalArguments>,
    control_word_ends: HashSet<usize>,
}
#[derive(Clone, Debug)]
pub struct LiteralEdit {
    pub id: usize,
    pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum LocalArguments {
    NoneDeclared,
    Opaque,
}

// A declaration can change the meaning of a built-in spelling even when
// its body cannot be accepted as a simple text macro.
fn local_commands(source: &str) -> HashMap<String, LocalArguments> {
    let mut names = HashMap::new();
    let mut offset = 0;
    while offset < source.len() {
        match source.as_bytes()[offset] {
            b'%' => offset = comment_end(source, offset),
            b'\\' => {
                let (declaration, end) = command(source, offset);
                offset = end;
                if let Some(after) = skip_literal(source, declaration, end) {
                    offset = after;
                    continue;
                }
                let simple = matches!(
                    declaration,
                    "\\newcommand" | "\\renewcommand" | "\\providecommand"
                );
                if !simple
                    && !matches!(
                        declaration,
                        "\\DeclareRobustCommand"
                            | "\\NewDocumentCommand"
                            | "\\RenewDocumentCommand"
                            | "\\ProvideDocumentCommand"
                            | "\\DeclareDocumentCommand"
                            | "\\NewExpandableDocumentCommand"
                            | "\\RenewExpandableDocumentCommand"
                            | "\\ProvideExpandableDocumentCommand"
                            | "\\DeclareExpandableDocumentCommand"
                            | "\\NewCommandCopy"
                            | "\\RenewCommandCopy"
                            | "\\DeclareCommandCopy"
                            | "\\DeclareTextCommand"
                            | "\\DeclareTextCommandDefault"
                            | "\\ProvideTextCommandDefault"
                            | "\\DeclareTextSymbol"
                            | "\\def"
                            | "\\gdef"
                            | "\\edef"
                            | "\\xdef"
                            | "\\let"
                            | "\\futurelet"
                    )
                {
                    continue;
                }
                let mut name = skip_space(source, end);
                if source.as_bytes().get(name) == Some(&b'*') {
                    name = skip_space(source, name + 1);
                }
                let braced = source.as_bytes().get(name) == Some(&b'{');
                if braced {
                    name = skip_space(source, name + 1);
                }
                if source.as_bytes().get(name) != Some(&b'\\') {
                    continue;
                }
                let (name, after) = command(source, name);
                let mut tail = skip_space(source, after);
                if braced {
                    if source.as_bytes().get(tail) != Some(&b'}') {
                        continue;
                    }
                    tail = skip_space(source, tail + 1);
                }
                let arguments =
                    if simple && name != "\\\\" && source.as_bytes().get(tail) == Some(&b'{') {
                        LocalArguments::NoneDeclared
                    } else {
                        LocalArguments::Opaque
                    };
                names
                    .entry(name.to_owned())
                    .and_modify(|prior| {
                        if arguments == LocalArguments::Opaque {
                            *prior = arguments;
                        }
                    })
                    .or_insert(arguments);
            }
            _ => offset += 1,
        }
    }
    names
}

fn document_commands(document: &str) -> HashMap<String, LocalArguments> {
    let limit = crate::document_bounds(document).map_or(document.len(), |(_, _, end)| end);
    local_commands(&document[..limit])
}

pub(crate) fn validate_inline_style_command(
    name: &str,
    document: &str,
    included_prefix: &str,
) -> Result<()> {
    if document.len() > 4_000_000 || included_prefix.len() > 4_000_000 {
        return Err("Text exceeds the supported limit".into());
    }
    if document_commands(document).contains_key(name)
        || local_commands(included_prefix).contains_key(name)
    {
        return Err(format!(
            "This style uses the locally redefined command {name}. Edit it in the source editor."
        ));
    }
    Ok(())
}

// Recognize only forms that the plain-text writer can reproduce exactly.
fn literal_escape<'a>(source: &str, name: &'a str, end: usize) -> Option<(&'a str, usize)> {
    match name {
        "\\%" | "\\&" | "\\$" | "\\#" | "\\_" | "\\{" | "\\}" => Some((&name[1..], end)),
        "\\textbackslash" | "\\textasciitilde" | "\\textasciicircum"
            if source.get(end..)?.starts_with("{}") =>
        {
            Some((explicit_text_symbol(name)?, end + 2))
        }
        _ => None,
    }
}

fn decode(source: &str) -> String {
    let mut out = String::new();
    let mut offset = 0;
    while let Some(ch) = source[offset..].chars().next() {
        if ch == '\\' {
            let (name, end) = command(source, offset);
            if let Some((symbol, next)) = literal_escape(source, name, end) {
                out.push_str(symbol);
                offset = next;
                continue;
            }
        }
        out.push(ch);
        offset += ch.len_utf8();
    }
    out
}
fn literal(s: &str, range: Range<usize>, styles: &[String], model: &mut TextModel) -> Result<()> {
    let raw = &s[range.clone()];
    let text = raw.trim();
    if text.is_empty() {
        return Ok(());
    }
    let start = range.start + raw.len() - raw.trim_start().len();
    if model.runs.len() >= 128 {
        return Err("This text has too many independently editable runs. Use LaTeX mode.".into());
    }
    model.runs.push(LiteralRun {
        range: start..start + text.len(),
        text: decode(text),
        styles: styles.to_vec(),
    });
    Ok(())
}
fn scan(
    s: &str,
    range: Range<usize>,
    styles: &[String],
    depth: usize,
    model: &mut TextModel,
) -> Result<()> {
    if depth > 32 {
        return Err("Text formatting nesting exceeds the supported limit".into());
    }
    let mut i = range.start;
    let mut start = i;
    while i < range.end {
        let c = s[i..].chars().next().ok_or("Invalid text boundary")?;
        if c == '\\' {
            let (cmd, end) = command(s, i);
            let local = model.local_commands.get(cmd).copied();
            if local == Some(LocalArguments::Opaque) {
                return Err(format!("Use source editing for the locally defined command {cmd} with unknown arguments").into());
            }
            if local.is_none() {
                if let Some((_, next)) = literal_escape(&s[..range.end], cmd, end) {
                    i = next;
                    continue;
                }
            }
            literal(s, start..i, styles, model)?;
            let style = match cmd {
                "\\textbf" => Some("Bold"),
                "\\textit" | "\\emph" => Some("Italic"),
                "\\textsl" => Some("Slanted"),
                "\\textsc" => Some("Small caps"),
                "\\textsf" => Some("Sans serif"),
                "\\textrm" => Some("Roman"),
                "\\texttt" => Some("Monospace"),
                "\\underline" => Some("Underlined"),
                "\\mbox" => Some("Unbroken"),
                "\\textcolor" => Some("Coloured"),
                _ => None,
            };
            if model.protected.len() >= 1024 {
                return Err("Too many protected text commands. Use source editing.".into());
            }
            model.protected.push(cmd.into());
            if cmd.bytes().nth(1).is_some_and(command_letter) {
                model.control_word_ends.insert(end);
            }
            if let Some(style) = style.filter(|_| local.is_none()) {
                let cursor = if cmd == "\\textcolor" {
                    argument(s, end)?.1
                } else {
                    end
                };
                let (body, after) = argument(s, cursor)?;
                if after > range.end {
                    return Err("Formatting argument escaped its source range".into());
                }
                let mut nested = styles.to_vec();
                nested.push(style.into());
                scan(s, body, &nested, depth + 1, model)?;
                i = after;
            } else if is_text_accent(cmd) && local.is_none() {
                let scope = &s[..range.end];
                let operand = skip_space(scope, end);
                i = match scope.get(operand..).and_then(|tail| tail.chars().next()) {
                    Some('{') => argument(scope, operand)?.1,
                    Some('\\') => {
                        let (token, after) = command(scope, operand);
                        if model.local_commands.contains_key(token) {
                            return Err(
                                "Use source editing for a locally defined text accent operand"
                                    .into(),
                            );
                        }
                        if matches!(
                            token,
                            "\\oe" | "\\OE" | "\\ae" | "\\AE" | "\\ss" | "\\o" | "\\O"
                        ) {
                            model.control_word_ends.insert(after);
                        } else if !literal_escape(scope, token, after)
                            .is_some_and(|(_, end)| end == after)
                        {
                            return Err(
                                "Use source editing for an unbraced macro in a text accent".into(),
                            );
                        }
                        after
                    }
                    Some(c) => operand + c.len_utf8(),
                    None => return Err("A text accent is missing its argument".into()),
                };
            } else if local.is_some() {
                let scope = &s[..range.end];
                i = end;
                // A locally defined spelling is not a built-in formatting
                // command. Keep adjacent groups opaque across ignored trivia.
                loop {
                    let group = skip_space(scope, i);
                    if scope.as_bytes().get(group) != Some(&b'{') {
                        break;
                    }
                    i = argument(scope, group)?.1;
                }
            } else {
                i = end;
                // Control sequences, their explicit arguments and optional
                // forced-break spacing remain protected, including macros.
                while s.as_bytes().get(i) == Some(&b'{') {
                    i = argument(s, i)?.1;
                }
                if cmd == "\\\\" {
                    if let Some((_, after)) = crate::spacing::break_argument(s, end)? {
                        i = after;
                    } else if s.as_bytes().get(i) == Some(&b'*') {
                        i += 1;
                    }
                }
            }
            start = i;
            continue;
        }
        if c == '{' {
            literal(s, start..i, styles, model)?;
            let (body, after) = argument(s, i)?;
            if after > range.end {
                return Err("Group escaped its source range".into());
            }
            scan(s, body, styles, depth + 1, model)?;
            i = after;
            start = i;
            continue;
        }
        if c == '%' || c == '~' {
            literal(s, start..i, styles, model)?;
            i = if c == '%' { comment_end(s, i) } else { i + 1 };
            if model.protected.len() >= 1024 {
                return Err("Too many protected text commands. Use source editing.".into());
            }
            model.protected.push(
                if c == '%' {
                    "Comment"
                } else {
                    "Nonbreaking space"
                }
                .into(),
            );
            start = i;
            continue;
        }
        i += c.len_utf8();
    }
    literal(s, start..range.end, styles, model)
}
pub fn describe(fragment: &str, document: &str) -> Result<TextModel> {
    if fragment.len() > 4_000_000 || document.len() > 4_000_000 {
        return Err("Text exceeds the supported limit".into());
    }
    validate_movable_text(fragment, document)?;
    // Main-file definitions may also occur inside the document or a hook.
    // Treat recognized spellings conservatively without executing TeX.
    describe_with_commands(fragment, document_commands(document))
}

fn describe_with_commands(
    fragment: &str,
    local_commands: HashMap<String, LocalArguments>,
) -> Result<TextModel> {
    let mut model = TextModel {
        runs: Vec::new(),
        protected: Vec::new(),
        control_word_ends: HashSet::new(),
        local_commands,
    };
    scan(fragment, 0..fragment.len(), &[], 0, &mut model)?;
    Ok(model)
}

fn verify_replacement_commands(
    replacement: &str,
    local: &HashMap<String, LocalArguments>,
) -> Result<()> {
    let mut cursor = 0;
    while let Some(offset) = replacement[cursor..].find('\\') {
        let (name, end) = command(replacement, cursor + offset);
        if local.contains_key(name) {
            return Err(format!(
                "This replacement would use the locally redefined command {name}. Edit the character in the source editor."
            ).into());
        }
        cursor = end;
    }
    Ok(())
}

/// Check the commands the inline encoder actually wrote. Original bytes
/// carried through a splice are outside these fragments.
pub fn validate_generated_inline_commands<'a>(
    document: &str,
    source: &str,
    offset: usize,
    fragments: impl IntoIterator<Item = &'a str>,
) -> Result<()> {
    let mut generated = fragments
        .into_iter()
        .filter(|text| text.contains('\\'))
        .peekable();
    if generated.peek().is_none() {
        return Ok(());
    }
    let included_prefix = if source == document {
        ""
    } else {
        source.get(..offset).ok_or("The selected source changed.")?
    };
    if document.len() > 4_000_000 || included_prefix.len() > 4_000_000 {
        return Err("Text exceeds the supported limit".into());
    }
    let mut local = document_commands(document);
    local.extend(local_commands(included_prefix));
    for fragment in generated {
        verify_replacement_commands(fragment, &local)?;
    }
    Ok(())
}

pub fn apply(
    fragment: &str,
    expected: &str,
    document: &str,
    edits: &[LiteralEdit],
) -> Result<String> {
    apply_in_source(fragment, expected, document, edits, fragment, 0)
}

/// Take the line-ending style from the file that contains the selected text.
pub fn apply_in_source(
    fragment: &str,
    expected: &str,
    document: &str,
    edits: &[LiteralEdit],
    source: &str,
    fragment_start: usize,
) -> Result<String> {
    let fragment_end = fragment_start
        .checked_add(fragment.len())
        .ok_or("Invalid text range")?;
    if fragment != expected || source.get(fragment_start..fragment_end) != Some(fragment) {
        return Err("The selected content changed. Reopen its editor.".into());
    }
    if edits.len() > 128 || edits.iter().map(|e| e.text.len()).sum::<usize>() > 4_000_000 {
        return Err("Too many text edits".into());
    }
    let mut model = describe(fragment, document)?;
    if fragment_start > 0 && source != document && (!edits.is_empty() || fragment.contains("\\\\"))
    {
        if fragment_start > 4_000_000 {
            return Err("Text exceeds the supported limit".into());
        }
        let mut extra = local_commands(&source[..fragment_start]);
        if edits.is_empty() {
            // The same native planner also serves spacing-only edits.
            extra.retain(|name, _| name == "\\\\");
        }
        if !extra.is_empty() {
            let mut commands = std::mem::take(&mut model.local_commands);
            for (name, arguments) in extra {
                commands
                    .entry(name)
                    .and_modify(|prior| {
                        if arguments == LocalArguments::Opaque {
                            *prior = arguments;
                        }
                    })
                    .or_insert(arguments);
            }
            let scoped = describe_with_commands(fragment, commands)?;
            // The dialog described IDs using the main file. Never reinterpret
            // those IDs as a different set of runs in the containing file.
            if scoped.runs != model.runs || scoped.protected != model.protected {
                return Err("Local commands change the editable text runs. Edit this text in the source editor.".into());
            }
            model = scoped;
        }
    }
    let mut seen = HashSet::new();
    let mut patches = Vec::new();
    for edit in edits {
        if !seen.insert(edit.id) {
            return Err("Duplicate literal edit".into());
        }
        let run = model
            .runs
            .get(edit.id)
            .ok_or("The text run no longer exists")?;
        if edit.text.len() > 4_000_000 || edit.text.contains('\0') {
            return Err("Invalid literal text".into());
        }
        if edit.text == run.text {
            continue;
        }
        let text = edit.text.replace("\r\n", "\n").replace('\r', "\n");
        let mut replacement = escape_text(&text);
        verify_replacement_commands(&replacement, &model.local_commands)?;
        if model.control_word_ends.contains(&run.range.start)
            && (may_extend_control_word(&fragment[run.range.clone()])
                || may_extend_control_word(&replacement))
        {
            return Err("The replacement would change a protected LaTeX command".into());
        }
        if replacement.contains('\n') {
            let position = fragment_start + run.range.start;
            let eol = crate::document::projection::line_ending_at(source, position);
            if eol != "\n" {
                replacement = replacement.replace('\n', eol);
            }
        }
        patches.push((run.range.clone(), replacement));
    }
    patches.sort_by_key(|(range, _)| std::cmp::Reverse(range.start));
    let mut result = fragment.to_string();
    for (range, text) in patches {
        result.replace_range(range, &text)
    }
    if result.len() > 4_000_000 {
        return Err("Edited text exceeds the supported limit".into());
    }
    validate_movable_text(&result, document)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    const DOC:&str="\\documentclass{article}\n\\newcommand{\\Name}{Example}\n\\begin{document}\nText\n\\end{document}";
    #[test]
    fn nested_formatting_is_protected_while_words_remain_editable() {
        let s = "An \\textbf{office \\textit{file}} in \\textcolor{red}{Paris}.";
        let m = describe(s, DOC).unwrap();
        assert_eq!(
            m.runs.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(),
            vec!["An", "office", "file", "in", "Paris", "."]
        );
        assert_eq!(m.runs[2].styles, vec!["Bold", "Italic"]);
        let result = apply(
            s,
            s,
            DOC,
            &[
                LiteralEdit {
                    id: 2,
                    text: "document".into(),
                },
                LiteralEdit {
                    id: 4,
                    text: "Lyon".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(
            result,
            "An \\textbf{office \\textit{document}} in \\textcolor{red}{Lyon}."
        );
    }
    #[test]
    fn macros_comments_breaks_and_spacing_are_untouched() {
        let s = "Hello \\Name % keep this comment\r\n\\\\[2pt]\r\nDepartment";
        let m = describe(s, DOC).unwrap();
        assert_eq!(m.runs.len(), 2);
        assert_eq!(m.runs[1].text, "Department");
        assert_eq!(
            apply(
                s,
                s,
                DOC,
                &[LiteralEdit {
                    id: 1,
                    text: "Faculty".into()
                }]
            )
            .unwrap(),
            s.replace("Department", "Faculty")
        );
    }
    #[test]
    fn escaped_plain_text_roundtrips_without_rewriting_an_unchanged_run() {
        let s = "R\\&D \\textbf{A\\_B}";
        let m = describe(s, DOC).unwrap();
        assert_eq!(m.runs[0].text, "R&D");
        assert_eq!(
            apply(
                s,
                s,
                DOC,
                &[LiteralEdit {
                    id: 0,
                    text: "R&D".into()
                }]
            )
            .unwrap(),
            s
        );
        assert_eq!(
            apply(
                s,
                s,
                DOC,
                &[LiteralEdit {
                    id: 1,
                    text: "C_{D}%".into()
                }]
            )
            .unwrap(),
            "R\\&D \\textbf{C\\_\\{D\\}\\%}"
        );
    }
    #[test]
    fn stale_duplicate_or_missing_run_edits_are_refused() {
        let edit = LiteralEdit {
            id: 0,
            text: "B".into(),
        };
        assert!(apply("A", "old", DOC, &[edit.clone()]).is_err());
        assert!(apply("A", "A", DOC, &[edit.clone(), edit]).is_err());
        assert!(apply(
            "A",
            "A",
            DOC,
            &[LiteralEdit {
                id: 4,
                text: "B".into()
            }]
        )
        .is_err());
    }
    #[test]
    fn unicode_byte_ranges_and_windows_line_endings_remain_exact() {
        let s = "🙂 قبل \\textbf{école\r\nParis} بعد";
        assert_eq!(
            apply(
                s,
                s,
                DOC,
                &[LiteralEdit {
                    id: 1,
                    text: "école\nLyon".into()
                }]
            )
            .unwrap(),
            "🙂 قبل \\textbf{école\r\nLyon} بعد"
        );
    }
    #[test]
    fn unsupported_structure_and_deep_nesting_fail_explicitly() {
        for s in ["\\href{x}{y}", "\\unknown{X}", "\\textbf{unclosed"] {
            assert!(describe(s, DOC).is_err())
        }
        assert!(describe(&format!("{}A{}", "{".repeat(40), "}".repeat(40)), DOC).is_err());
    }
    #[test]
    fn deletion_keeps_the_formatting_container() {
        assert_eq!(
            apply(
                "A \\textbf{B} C",
                "A \\textbf{B} C",
                DOC,
                &[LiteralEdit {
                    id: 1,
                    text: String::new()
                }]
            )
            .unwrap(),
            "A \\textbf{} C"
        )
    }
}
