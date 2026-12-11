//! Monaco sees LF text without the leading UTF-8 BOM. Canonical buffers keep
//! their exact bytes; each edit is mapped back, never a whole-file serialization.
use super::{EditError, EditResult, Replacement};
use super::position::{EditorUtf16Offset, SourceByteOffset};

pub struct EditorProjection<'a> {
    source: &'a str,
    text: String,
    boundaries: Vec<usize>,
    has_lone_cr: bool,
}
impl<'a> EditorProjection<'a> {
    pub fn new(source: &'a str) -> Self {
        let start = if source.starts_with('\u{feff}') { 3 } else { 0 };
        let mut text = String::new();
        let mut boundaries = vec![start];
        let mut has_lone_cr = false;
        let mut chars = source
            .get(start..)
            .unwrap_or_default()
            .char_indices()
            .peekable();
        while let Some((offset, c)) = chars.next() {
            let mut end = start + offset + c.len_utf8();
            if c == '\r' {
                if chars.peek().is_some_and(|(_, c)| *c == '\n') {
                    chars.next();
                    end += 1;
                } else {
                    has_lone_cr = true;
                }
                text.push('\n');
            } else {
                text.push(c);
                if c.len_utf16() == 2 {
                    // Duplicate the end offset at the interior surrogate boundary.
                    // The first copy is invalid and the last is the real boundary.
                    boundaries.push(end);
                }
            }
            boundaries.push(end);
        }
        Self {
            source,
            text,
            boundaries,
            has_lone_cr,
        }
    }
    /// Count projected lines without allocating an editor buffer or offset map.
    pub fn line_count(source: &str) -> usize {
        let bytes = source.as_bytes();
        1 + bytes
            .iter()
            .enumerate()
            .filter(|(index, byte)| {
                **byte == b'\n' || **byte == b'\r' && bytes.get(index + 1) != Some(&b'\n')
            })
            .count()
    }

    pub fn text(&self) -> &str {
        &self.text
    }
    pub fn source_position(&self, offset: EditorUtf16Offset) -> EditResult<SourceByteOffset> {
        SourceByteOffset::checked(self.source, self.source_offset(offset.get())?)
    }
    pub fn editor_position(&self, offset: SourceByteOffset) -> EditResult<EditorUtf16Offset> {
        self.editor_offset(offset.get()).map(EditorUtf16Offset::new)
    }
    pub fn source_offset(&self, utf16: usize) -> EditResult<usize> {
        let &byte = self
            .boundaries
            .get(utf16)
            .ok_or(EditError::InvalidEditorOffset)?;
        if self.boundaries.get(utf16 + 1) == Some(&byte) {
            return Err(EditError::InvalidEditorOffset);
        }
        Ok(byte)
    }
    pub fn editor_offset(&self, byte: usize) -> EditResult<usize> {
        self.boundaries
            .partition_point(|&boundary| boundary <= byte)
            .checked_sub(1)
            .filter(|&index| self.boundaries[index] == byte)
            .ok_or(EditError::InvalidBoundary)
    }
    pub fn replacement(&self, start: usize, end: usize, text: &str) -> EditResult<Replacement> {
        if start > end {
            return Err(EditError::InvalidRange);
        }
        let range = self.source_offset(start)?..self.source_offset(end)?;
        let expected = self
            .source
            .get(range.clone())
            .ok_or(EditError::InvalidRange)?
            .to_string();
        let eol = line_ending_at(self.source, range.start);
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        Ok(Replacement {
            range,
            expected,
            text: if eol == "\n" {
                normalized
            } else {
                normalized.replace('\n', eol)
            },
        })
    }

    /// Preserve distinct editor line breaks at seams between raw replacements.
    /// Editor offsets never split an existing CRLF. A newly adjacent lone CR
    /// and LF therefore represent two logical breaks, even across deletions.
    pub fn preserve_line_break_seams(&self, edits: &mut [Replacement]) -> EditResult<()> {
        if !self.has_lone_cr || edits.is_empty() {
            return Ok(());
        }
        edits.sort_by_key(|edit| (edit.range.start, edit.range.end));
        let mut cursor = 0;
        let mut previous_cr = false;
        for index in 0..edits.len() {
            let range = edits[index].range.clone();
            if range.start < cursor || index > 0 && range.start == edits[index - 1].range.start {
                return Err(EditError::OverlappingEdits);
            }
            let gap = self.source.get(cursor..range.start).ok_or(EditError::InvalidRange)?;
            if !gap.is_empty() {
                if previous_cr && gap.starts_with('\n') {
                    edits[index - 1].text.push('\n');
                }
                previous_cr = gap.ends_with('\r');
            }
            let inserted = &mut edits[index].text;
            if previous_cr && inserted.starts_with('\n') {
                inserted.insert(0, '\r');
            }
            if !inserted.is_empty() {
                previous_cr = inserted.ends_with('\r');
            }
            cursor = range.end;
        }
        let tail = self.source.get(cursor..).ok_or(EditError::InvalidRange)?;
        if previous_cr && tail.starts_with('\n') {
            if let Some(last) = edits.last_mut() {
                last.text.push('\n');
            }
        }
        Ok(())
    }
}
pub(crate) fn terminator_width(source: &str) -> usize {
    if source.starts_with("\r\n") {
        2
    } else if source.starts_with(['\r', '\n']) {
        1
    } else {
        0
    }
}

pub(crate) fn source_line_end(tail: &str) -> usize {
    tail.find(['\r', '\n'])
        .map_or(tail.len(), |at| at + terminator_width(&tail[at..]))
}

pub(crate) fn line_ending_at(source: &str, position: usize) -> &'static str {
    // Prefer the current line's terminator. At EOF borrow the previous line.
    let suffix = source.get(position..).unwrap_or_default();
    for (i, c) in suffix.char_indices() {
        if c == '\r' {
            return if suffix.as_bytes().get(i + 1) == Some(&b'\n') {
                "\r\n"
            } else {
                "\r"
            };
        }
        if c == '\n' {
            return "\n";
        }
    }
    let prefix = source.get(..position).unwrap_or_default();
    for (i, c) in prefix.char_indices().rev() {
        if c == '\n' {
            return if i > 0 && prefix.as_bytes().get(i - 1) == Some(&b'\r') {
                "\r\n"
            } else {
                "\n"
            };
        }
        if c == '\r' {
            return "\r";
        }
    }
    "\n"
}
