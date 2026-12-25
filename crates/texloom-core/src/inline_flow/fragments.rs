//! Text that sits inside commands, table cells and mixed lines.
//!
//! A résumé or letter often passes its text to local commands. This scanner
//! reads those arguments without expanding TeX. It may offer a range that is
//! never typeset; the PDF match and the private marker proof reject those.
use super::*;
use std::{cell::RefCell, collections::HashMap};

const MAX_DEPTH: usize = 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Parameter {
    Mandatory,
    Optional,
    Star,
}

#[derive(Clone, Copy)]
struct Macro<'a> {
    source: &'a str,
    parameters: usize,
    signature: [Parameter; 9],
    body: (usize, usize),
}

/// Local commands with arguments, collected from every project source.
pub(super) struct Macros<'a> {
    commands: HashMap<&'a str, Vec<Macro<'a>>>,
    environments: BTreeSet<&'a str>,
    typeset: RefCell<HashMap<&'a str, [bool; 9]>>,
}

struct Declaration<'a> {
    command: Option<(&'a str, Macro<'a>)>,
    environment: Option<&'a str>,
    end: usize,
}

fn star(source: &str, at: usize) -> usize {
    let next = skip_space(source, at);
    if source.as_bytes().get(next) == Some(&b'*') { next + 1 } else { at }
}

fn declared_name(source: &str, at: usize) -> Option<(&str, usize)> {
    let at = skip_space(source, at);
    if source.as_bytes().get(at) == Some(&b'{') {
        let (inner, end) = argument(source, at).ok()?;
        let name = source[inner].trim();
        return (name.starts_with('\\') && command(name, 0).1 == name.len()).then_some((name, end));
    }
    (source.as_bytes().get(at) == Some(&b'\\')).then(|| command(source, at))
}

fn declaration<'a>(source: &'a str, name: &str, after: usize) -> Option<Declaration<'a>> {
    let mut signature = [Parameter::Mandatory; 9];
    match name {
        "\\newcommand" | "\\renewcommand" | "\\providecommand" | "\\DeclareRobustCommand"
        | "\\newenvironment" | "\\renewenvironment" => {
            let environment = name.ends_with("environment");
            let at = star(source, after);
            let (defined, mut at) = if environment {
                let (inner, end) = argument(source, at).ok()?;
                (source[inner].trim(), end)
            } else {
                declared_name(source, at)?
            };
            let mut parameters = 0;
            if let Some((count, end)) = crate::adapters::optional(source, at).ok()? {
                parameters = source[count].trim().parse().ok().filter(|count| *count <= 9)?;
                at = end;
                if let Some((_, end)) = crate::adapters::optional(source, at).ok()? {
                    signature[0] = Parameter::Optional;
                    at = end;
                }
            }
            let (body, mut end) = argument(source, at).ok()?;
            if environment {
                end = argument(source, end).ok()?.1;
                return Some(Declaration { command: None, environment: Some(defined), end });
            }
            let body = (body.start, body.end);
            Some(Declaration {
                command: Some((defined, Macro { source, parameters, signature, body })),
                environment: None,
                end,
            })
        }
        "\\NewDocumentCommand" | "\\RenewDocumentCommand" | "\\ProvideDocumentCommand" | "\\DeclareDocumentCommand" => {
            let (defined, at) = declared_name(source, after)?;
            let (specification, at) = argument(source, at).ok()?;
            let (body, end) = argument(source, at).ok()?;
            let mut parameters = 0;
            let mut letters = source[specification.clone()].char_indices();
            let mut known = true;
            while let Some((offset, letter)) = letters.next() {
                let parameter = match letter {
                    ' ' | '\n' | '\r' | '\t' | '+' => continue,
                    'm' => Parameter::Mandatory,
                    's' => Parameter::Star,
                    'o' => Parameter::Optional,
                    'O' => {
                        let from = specification.start + offset + 1;
                        let Ok((_, end)) = argument(&source[..specification.end], from) else {
                            known = false;
                            break;
                        };
                        while letters.as_str().len() > specification.end - end {
                            letters.next();
                        }
                        Parameter::Optional
                    }
                    _ => {
                        known = false;
                        break;
                    }
                };
                if parameters == 9 {
                    known = false;
                    break;
                }
                signature[parameters] = parameter;
                parameters += 1;
            }
            let body = (body.start, body.end);
            Some(Declaration {
                command: known.then_some((defined, Macro { source, parameters, signature, body })),
                environment: None,
                end,
            })
        }
        "\\def" | "\\gdef" => {
            let (defined, at) = declared_name(source, after)?;
            let open = at + source[at..].find('{')?;
            let pattern = source[at..open].trim();
            let (body, end) = argument(source, open).ok()?;
            let parameters = pattern.len() / 2;
            let plain = parameters <= 9 && (1..=parameters).map(|n| format!("#{n}")).collect::<String>() == pattern;
            let body = (body.start, body.end);
            Some(Declaration {
                command: plain.then_some((defined, Macro { source, parameters, signature, body })),
                environment: None,
                end,
            })
        }
        _ => None,
    }
}

impl<'a> Macros<'a> {
    pub(super) fn new(sources: &'a crate::document::Sources, main: &str) -> Self {
        let mut macros = Self {
            commands: HashMap::new(),
            environments: BTreeSet::new(),
            typeset: RefCell::default(),
        };
        for (file, source) in sources {
            if file != main && ![".tex", ".sty", ".cls"].iter().any(|kind| file.ends_with(kind)) {
                continue;
            }
            let mut at = 0;
            while let Some(offset) = source[at..].find(['\\', '%']) {
                at += offset;
                if source.as_bytes()[at] == b'%' {
                    at = crate::comment_end(source, at);
                    continue;
                }
                let (name, after) = command(source, at);
                if let Some(end) = skip_literal(source, name, after) {
                    at = end;
                } else if let Some(found) = declaration(source, name, after) {
                    if let Some((name, body)) = found.command.filter(|(_, body)| body.parameters > 0) {
                        macros.commands.entry(name).or_default().push(body);
                    }
                    macros.environments.extend(found.environment);
                    at = found.end;
                } else {
                    at = after;
                }
            }
        }
        macros
    }

    /// Arguments that the command typesets rather than uses as a link target,
    /// file name, length or another setting.
    fn typeset_arguments(&self, name: &str, depth: usize) -> Option<(Macro<'a>, [bool; 9])> {
        let (&name, bodies) = self.commands.get_key_value(name)?;
        let first = bodies[0];
        if bodies.iter().any(|body| body.parameters != first.parameters || body.signature != first.signature) {
            return Some((first, [false; 9]));
        }
        if let Some(known) = self.typeset.borrow().get(name) {
            return Some((first, *known));
        }
        // A recursive command has no fixed argument use.
        self.typeset.borrow_mut().insert(name, [false; 9]);
        let mut text = [true; 9];
        for body in bodies {
            let (start, end) = body.body;
            let mut scan = Scan::new(body.source, &[], false, self);
            scan.uses = Some([0; 9]);
            scan.walk(start, end, depth + 1);
            let uses = scan.uses.unwrap_or_default();
            let raw = body.source.as_bytes();
            let mut total = [0usize; 9];
            let mut at = start;
            while at < end {
                match raw[at] {
                    b'\\' => at = command(body.source, at).1,
                    b'%' => at = crate::comment_end(body.source, at),
                    b'#' if raw.get(at + 1).is_some_and(|digit| (b'1'..=b'9').contains(digit)) => {
                        total[usize::from(raw[at + 1] - b'1')] += 1;
                        at += 2;
                    }
                    _ => at += 1,
                }
            }
            for index in 0..9 {
                text[index] &= uses[index] > 0 && uses[index] >= total[index];
            }
        }
        self.typeset.borrow_mut().insert(name, text);
        Some((first, text))
    }
}

/// Known commands: `t` marks a typeset argument and `s` one to leave alone.
fn known_arguments(name: &str) -> Option<&'static str> {
    Some(match name {
        "\\vspace" | "\\hspace" | "\\addvspace" | "\\label" | "\\ref" | "\\pageref" | "\\eqref" | "\\autoref" | "\\cref"
        | "\\Cref" | "\\nameref" | "\\cite" | "\\citep" | "\\citet" | "\\citeauthor" | "\\citeyear" | "\\parencite"
        | "\\textcite" | "\\footcite" | "\\nocite" | "\\includegraphics" | "\\input" | "\\include" | "\\color"
        | "\\pagestyle" | "\\thispagestyle" | "\\hypersetup" | "\\bibliography" | "\\bibliographystyle"
        | "\\addbibresource" | "\\geometry" | "\\url" | "\\nolinkurl" | "\\path" | "\\stepcounter" | "\\refstepcounter"
        | "\\pagenumbering" | "\\usepackage" | "\\RequirePackage" | "\\documentclass" | "\\graphicspath" | "\\bibitem"
        | "\\phantom" | "\\hphantom" | "\\vphantom" | "\\index" | "\\glossary" | "\\enlargethispage" | "\\linespread"
        | "\\setstretch" | "\\captionsetup" | "\\setlist" | "\\pagecolor" | "\\rowcolor" | "\\columncolor"
        | "\\cellcolor" | "\\arrayrulecolor" | "\\cline" | "\\cmidrule" | "\\special" | "\\fontfamily" | "\\fontseries"
        | "\\fontshape" | "\\fontencoding" | "\\setmainfont" | "\\setsansfont" | "\\setmonofont" | "\\fontspec"
        | "\\usetikzlibrary" | "\\tikzset" | "\\tikz" | "\\lstset" | "\\lstinputlisting" | "\\includepdf"
        | "\\selectlanguage" | "\\setdefaultlanguage" | "\\setotherlanguage" | "\\theoremstyle" | "\\hyphenation"
        | "\\newcounter" | "\\newlength" | "\\value" | "\\arabic" | "\\roman" | "\\Roman" | "\\alph" | "\\Alph"
        | "\\ensuremath" | "\\pdfbookmark" | "\\end" => "s",
        "\\setlength" | "\\addtolength" | "\\setcounter" | "\\addtocounter" | "\\fontsize" | "\\rule"
        | "\\newtheorem" | "\\numberwithin" | "\\settowidth" | "\\settoheight" | "\\newfontfamily" => "ss",
        "\\definecolor" | "\\addcontentsline" => "sss",
        "\\titlespacing" | "\\usefont" => "ssss",
        "\\titleformat" => "sssss",
        "\\href" | "\\textcolor" | "\\colorbox" | "\\parbox" | "\\raisebox" | "\\hyperlink" | "\\hypertarget"
        | "\\scalebox" | "\\rotatebox" | "\\foreignlanguage" => "st",
        "\\texorpdfstring" => "ts",
        "\\multicolumn" | "\\multirow" | "\\fcolorbox" | "\\resizebox" => "sst",
        _ => return None,
    })
}

fn known_environment(name: &str) -> Option<&'static str> {
    Some(match name.trim_end_matches('*') {
        "tabularx" | "tabulary" | "wrapfigure" | "list" => "ss",
        "tabular" if name.ends_with('*') => "ss",
        "tabular" | "longtable" | "minipage" | "multicols" | "adjustbox" | "spacing" | "thebibliography"
        | "textblock" | "adjustwidth" => "s",
        "center" | "flushleft" | "flushright" | "quote" | "quotation" | "verse" | "itemize" | "enumerate"
        | "description" | "figure" | "table" | "abstract" | "titlepage" | "document" => "",
        _ => return None,
    })
}

fn unscanned_environment(name: &str) -> bool {
    matches!(
        name.trim_end_matches('*'),
        "equation" | "align" | "alignat" | "flalign" | "gather" | "multline" | "eqnarray" | "math" | "displaymath"
            | "array" | "tikzpicture" | "pgfpicture" | "picture" | "axis" | "filecontents" | "comment"
    )
}

fn dollar_math_end(source: &str, start: usize) -> usize {
    let display = source[start..].starts_with("$$");
    let mut at = start + if display { 2 } else { 1 };
    while at < source.len() {
        match source.as_bytes()[at] {
            b'\\' => at = command(source, at).1,
            b'%' => at = crate::comment_end(source, at),
            b'$' => return (at + if display { 2 } else { 1 }).min(source.len()),
            _ => at += 1,
        }
    }
    source.len()
}

/// Skip a literal TeX dimension after a primitive spacing command.
fn dimension_end(source: &str, at: usize) -> usize {
    let mut end = at;
    let mut rest = source[at..].trim_start_matches([' ', '=']);
    loop {
        let number = rest.trim_start_matches(|ch: char| ch.is_ascii_digit() || matches!(ch, '.' | '-' | '+'));
        let Some(unit) = number.get(..2).filter(|unit| {
            number.len() < rest.len() && unit.bytes().all(|byte| byte.is_ascii_lowercase())
        }) else {
            return end;
        };
        end = source.len() - (number.len() - unit.len());
        if unit == "fi" {
            // Infinite stretch is spelled fil, fill or filll.
            end = source.len() - source[end..].trim_start_matches('l').len();
        }
        let tail = source[end..].trim_start_matches(' ');
        let Some(next) = tail.strip_prefix("plus").or_else(|| tail.strip_prefix("minus")) else {
            return end;
        };
        rest = next.trim_start_matches(' ');
    }
}

struct Scan<'a, 'm> {
    source: &'a str,
    definitions: &'m [(String, String)],
    polyglossia: bool,
    macros: &'m Macros<'a>,
    flows: Vec<InlineFlow>,
    pieces: Vec<Piece>,
    start: Option<usize>,
    end: usize,
    gap: Option<Piece>,
    /// Parameter uses while reading a command body, otherwise `None`.
    uses: Option<[usize; 9]>,
}

impl<'a, 'm> Scan<'a, 'm> {
    fn new(source: &'a str, definitions: &'m [(String, String)], polyglossia: bool, macros: &'m Macros<'a>) -> Self {
        Self {
            source,
            definitions,
            polyglossia,
            macros,
            flows: Vec::new(),
            pieces: Vec::new(),
            start: None,
            end: 0,
            gap: None,
            uses: None,
        }
    }

    fn flush(&mut self) {
        self.gap = None;
        let start = self.start.take();
        let pieces = std::mem::take(&mut self.pieces);
        let text: String = pieces.iter().map(|piece| piece.text.as_str()).collect();
        let Some(start) = start else { return };
        if self.uses.is_some() || text.len() > 4096 || !text.chars().any(char::is_alphanumeric) {
            return;
        }
        self.flows.push(InlineFlow {
            range: start..self.end,
            text,
            heading: None,
            list_item: false,
            bullet_item: false,
            numbered_tail: false,
            partial_start: false,
            fragment: true,
            pieces,
            hard_lines: false,
        });
    }

    fn token(&mut self, at: usize, limit: usize) -> Option<usize> {
        let mut pieces = Vec::new();
        let next = parse_token(
            self.source, at, limit, self.definitions, &mut pieces, true, self.polyglossia, 0,
        )?;
        if pieces.iter().any(|piece| piece.text == "\n") {
            return None;
        }
        self.start.get_or_insert(at);
        self.pieces.extend(self.gap.take());
        self.pieces.extend(pieces);
        self.end = next;
        Some(next)
    }

    fn arguments(&mut self, pattern: &str, mut at: usize, limit: usize, depth: usize) -> usize {
        let source = &self.source[..limit];
        at = star(source, at);
        for kind in pattern.bytes() {
            while let Ok(Some((_, end))) = crate::adapters::optional(source, at) {
                at = end;
            }
            let from = skip_space(source, at);
            if let Ok((inner, end)) = argument(source, from) {
                if kind == b't' {
                    self.walk(inner.start, inner.end, depth + 1);
                }
                at = end;
            } else if kind == b's' && source.as_bytes().get(from) == Some(&b'\\') {
                // Lengths and counters can be named without braces.
                at = command(source, from).1;
            } else {
                break;
            }
        }
        at
    }

    fn local_arguments(&mut self, found: Macro<'a>, text: [bool; 9], mut at: usize, limit: usize, depth: usize) -> usize {
        let source = &self.source[..limit];
        for (parameter, typeset) in found.signature.into_iter().zip(text).take(found.parameters) {
            let inner = match parameter {
                Parameter::Star => {
                    at = star(source, at);
                    continue;
                }
                Parameter::Optional => match crate::adapters::optional(source, at) {
                    Ok(Some((inner, end))) => {
                        at = end;
                        inner
                    }
                    _ => continue,
                },
                Parameter::Mandatory => {
                    let from = skip_space(source, at);
                    match argument(source, from) {
                        Ok((inner, end)) => {
                            at = end;
                            inner
                        }
                        Err(_) if source.as_bytes().get(from) == Some(&b'\\') => {
                            at = command(source, from).1;
                            continue;
                        }
                        Err(_) => {
                            at = from + source[from..].chars().next().map_or(0, char::len_utf8);
                            continue;
                        }
                    }
                }
            };
            if typeset {
                self.walk(inner.start, inner.end, depth + 1);
            }
        }
        at
    }

    fn environment(&mut self, after: usize, limit: usize, depth: usize) -> usize {
        let source = &self.source[..limit];
        let Ok((name, body)) = argument(source, after) else { return after };
        let name = &source[name];
        if unscanned_environment(name) {
            return environment_end(source, body, name).map_or(limit, |(_, after)| after);
        }
        if let Some(pattern) = known_environment(name) {
            let mut at = self.arguments(pattern, body, limit, depth);
            if pattern.is_empty() && source[at..].starts_with('[') {
                at = crate::adapters::optional(source, at).ok().flatten().map_or(at, |(_, end)| end);
            }
            return at;
        }
        if self.macros.environments.contains(name) {
            return body;
        }
        // The settings of an unknown package environment are not page text.
        let mut at = body;
        while let Some(end) = match source.as_bytes().get(at) {
            Some(b'[') => crate::adapters::optional(source, at).ok().flatten().map(|(_, end)| end),
            Some(b'{') => argument(source, at).ok().map(|(_, end)| end),
            _ => None,
        } {
            at = end;
        }
        at
    }

    fn command(&mut self, at: usize, limit: usize, depth: usize) -> usize {
        let source = &self.source[..limit];
        let (name, after) = command(source, at);
        if let Some(end) = skip_literal(source, name, after) {
            self.flush();
            return end;
        }
        match name {
            "\\\\" => {
                self.flush();
                return line_break(source, after).unwrap_or(after);
            }
            "\\(" | "\\[" => {
                self.flush();
                let close = if name == "\\(" { "\\)" } else { "\\]" };
                return source[after..].find(close).map_or(limit, |offset| after + offset + 2);
            }
            "\\begin" => {
                self.flush();
                return self.environment(after, limit, depth);
            }
            "\\item" => {
                self.flush();
                if let Ok(Some((label, end))) = crate::adapters::optional(source, after) {
                    self.walk(label.start, label.end, depth + 1);
                    return end;
                }
                return after;
            }
            _ => {}
        }
        if let Some(found) = declaration(source, name, after) {
            self.flush();
            return found.end;
        }
        let macros = self.macros;
        if let Some((found, text)) = macros.typeset_arguments(name, depth) {
            self.flush();
            let end = self.local_arguments(found, text, after, limit, depth);
            self.flush();
            return end;
        }
        // Leave a rule outside the text range so its paint stays separate.
        let ruled = matches!(argument(source, after), Ok((inner, _))
            if name == "\\underline" || source[inner.clone()].contains("\\underline"));
        if !ruled {
            if let Some(next) = self.token(at, limit) {
                return next;
            }
        }
        self.flush();
        if let Some(pattern) = known_arguments(name) {
            let end = self.arguments(pattern, after, limit, depth);
            self.flush();
            return end;
        }
        if matches!(name, "\\kern" | "\\hskip" | "\\vskip") {
            return dimension_end(source, after);
        }
        // Read the braces of an unknown command as possible page text.
        let mut at = after;
        if source[at..].starts_with("*{") || source[at..].starts_with("*[") {
            at += 1;
        }
        while source[at..].starts_with('[') {
            match crate::adapters::optional(source, at) {
                Ok(Some((_, end))) => at = end,
                _ => break,
            }
        }
        if source[at..].starts_with("{}") {
            at += 2;
        }
        at
    }

    fn walk(&mut self, start: usize, limit: usize, depth: usize) {
        self.flush();
        if depth > MAX_DEPTH {
            return;
        }
        let mut at = start;
        while at < limit {
            let rest = &self.source[at..limit];
            let Some(ch) = rest.chars().next() else { break };
            at = match ch {
                '%' => {
                    self.flush();
                    crate::comment_end(&self.source[..limit], at)
                }
                '$' => {
                    self.flush();
                    dollar_math_end(&self.source[..limit], at)
                }
                '#' => {
                    self.flush();
                    let digit = rest.as_bytes().get(1).copied().unwrap_or_default();
                    match &mut self.uses {
                        Some(uses) if (b'1'..=b'9').contains(&digit) => {
                            uses[usize::from(digit - b'1')] += 1;
                            at + 2
                        }
                        _ => at + 1,
                    }
                }
                '\\' => self.command(at, limit, depth),
                _ if ch.is_ascii_whitespace() => {
                    let end = limit - rest.trim_start_matches(|c: char| c.is_ascii_whitespace()).len();
                    if EditorProjection::line_count(&self.source[at..end]) > 2 {
                        self.flush();
                    } else if self.start.is_some() {
                        self.gap = Some(Piece { source: at..end, text: " ".into(), style: None, generated: false });
                    }
                    end
                }
                _ => self.token(at, limit).unwrap_or_else(|| {
                    self.flush();
                    at + ch.len_utf8()
                }),
            };
        }
        self.flush();
    }
}

pub(super) fn fragments_in<'a>(
    source: &'a str,
    range: Range<usize>,
    definitions: &[(String, String)],
    polyglossia: bool,
    macros: &Macros<'a>,
) -> Vec<InlineFlow> {
    let mut scan = Scan::new(source, definitions, polyglossia, macros);
    scan.walk(range.start, range.end, 0);
    scan.flows
}

/// Read title information that the class prints from the preamble.
pub(super) fn title_fragments<'a>(
    source: &'a str,
    preamble_end: usize,
    definitions: &[(String, String)],
    polyglossia: bool,
    macros: &Macros<'a>,
) -> Vec<InlineFlow> {
    let preamble = &source[..preamble_end];
    let mut scan = Scan::new(source, definitions, polyglossia, macros);
    let mut at = 0;
    while let Some(offset) = preamble[at..].find(['\\', '%']) {
        at += offset;
        if preamble.as_bytes()[at] == b'%' {
            at = crate::comment_end(preamble, at);
            continue;
        }
        let (name, after) = command(preamble, at);
        if let Some(found) = declaration(preamble, name, after) {
            at = found.end;
            continue;
        }
        at = after;
        if !matches!(
            name,
            "\\title" | "\\subtitle" | "\\author" | "\\date" | "\\institute" | "\\name" | "\\firstname"
                | "\\familyname" | "\\address" | "\\position" | "\\quote" | "\\signature" | "\\phone" | "\\extrainfo"
        ) {
            continue;
        }
        while let Ok(Some((_, end))) = crate::adapters::optional(preamble, at) {
            at = end;
        }
        while let Ok((inner, end)) = argument(preamble, at) {
            scan.walk(inner.start, inner.end, 1);
            at = end;
        }
    }
    scan.flows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(preamble: &str, body: &str) -> Vec<String> {
        let source = format!("\\documentclass{{article}}\n{preamble}\n\\begin{{document}}\n{body}\n\\end{{document}}\n");
        let sources = crate::document::Sources::from([("main.tex".to_owned(), source)]);
        project_inline_fragments(&sources, "main.tex").into_iter().map(|(_, flow)| flow.text).collect()
    }

    #[test]
    fn resume_commands_offer_only_their_typeset_arguments() {
        let preamble = concat!(
            "\\newcommand{\\resumeItem}[1]{\\item\\small{{#1 \\vspace{-2pt}}}}\n",
            "\\newcommand{\\resumeSubheading}[4]{\\vspace{-2pt}\\item\n",
            "  \\begin{tabular*}{0.97\\textwidth}[t]{l@{\\extracolsep{\\fill}}r}\n",
            "    \\textbf{#1} & #2 \\\\ \\textit{\\small#3} & \\textit{\\small #4} \\\\\n",
            "  \\end{tabular*}\\vspace{-7pt}}\n",
            "\\newcommand{\\link}[2]{\\href{#1}{\\underline{#2}}}\n",
            "\\newcommand{\\mail}[1]{\\href{mailto:#1}{#1}}",
        );
        let body = concat!(
            "\\begin{center}\\textbf{\\Huge \\scshape Ada Example} \\\\ \\vspace{1pt}\n",
            "\\small 555-0100 $|$ \\mail{ada@example.org} $|$ \\link{https://example.org/a}{Example site}\\end{center}\n",
            "\\resumeSubheading\n  {North University}{Oslo, Norway}\n  {B.Sc. in Computing}{2019 -- 2023}\n",
            "\\resumeItem{Built a \\textbf{fast} parser, 40\\% smaller}\n",
        );
        assert_eq!(texts(preamble, body), [
            "Ada Example", "555-0100", "Example site", "North University", "Oslo, Norway",
            "B.Sc. in Computing", "2019 – 2023", "Built a fast parser, 40% smaller",
        ]);
    }

    #[test]
    fn table_cells_and_mixed_lines_split_at_layout_commands() {
        let body = concat!(
            "\\begin{tabular}{ll}Left cell & Right \\& last\\\\[2pt] \\multicolumn{2}{c}{Wide} \\end{tabular}\n\n",
            "\\noindent\\textbf{Languages}\\quad Python, C++\\hfill 10 results\\par\\hskip 2pt plus 1fil Tail\n",
            "\\begin{equation}x y\\end{equation} \\verb|raw text| % hidden words\nafter \\cite{key} \\label{name}end",
        );
        assert_eq!(texts("", body), [
            "Left cell", "Right & last", "Wide", "Languages", "Python, C++", "10 results", "Tail", "after", "end",
        ]);
    }

    #[test]
    fn accents_compose_and_empty_groups_keep_the_edited_start() {
        assert_eq!(texts("", r#"M\"alardalen Coll\`ege de Bethl\'{e}em, Stra\ss e, na\"{\i}ve"#),
            ["Mälardalen Collège de Bethléem, Straße, naïve"]);
        let source = "\\documentclass{article}\\begin{document}\\large{} {}-{}Text \\end{document}".to_owned();
        let start = source.find("{}-").unwrap();
        let sources = crate::document::Sources::from([("main.tex".to_owned(), source)]);
        let flows = project_inline_fragments(&sources, "main.tex");
        assert_eq!((flows[0].1.range.start, flows[0].1.text.as_str()), (start, "-Text"));
    }

    #[test]
    fn a_fragment_edit_changes_only_its_argument() {
        let source = concat!(
            "\\documentclass{article}\n\\newcommand{\\place}[2]{\\textbf{#1}\\hfill #2}\n",
            "\\begin{document}\n\\place{North \\emph{Hall}}{Oslo}\n\\end{document}\n",
        );
        let sources = crate::document::Sources::from([("main.tex".to_owned(), source.to_owned())]);
        let flows = project_inline_fragments(&sources, "main.tex");
        let flow = &flows[0].1;
        let (updated, range) = edit_inline_flow(source, flow, "North & East Hall").unwrap();
        assert_eq!(updated, source.replace("North \\emph", "North \\& East\\ \\emph"));
        assert_eq!(&updated[range], "North \\& East\\ \\emph{Hall}");
        assert!(edit_inline_flow(source, flow, "North\nHall").is_err());
        assert!(insert_inline_soft_break(source, flow, "North\nHall").is_err());
    }

    #[test]
    fn title_fields_are_read_from_the_preamble() {
        assert_eq!(texts("\\title{A Study of Rain}\\author{Ada Example\\thanks{North Hall}}", "\\maketitle"),
            ["A Study of Rain", "Ada Example", "North Hall"]);
    }
}
