use std::collections::BTreeMap;
use texloom_core::document::{
    projection::EditorProjection, FileChange, Origin, Patch, Profile, Session,
};

fn check_edit(raw: &str, changes: &[(usize, usize, &str)]) {
    let projection = EditorProjection::new(raw);
    let initial = projection.text();
    let offsets: Vec<_> = initial
        .char_indices()
        .map(|(byte, _)| (byte, initial[..byte].encode_utf16().count()))
        .chain(std::iter::once((
            initial.len(),
            initial.encode_utf16().count(),
        )))
        .collect();
    let mut expected = initial.to_owned();
    let mut edits = Vec::new();
    for &(start, end, text) in changes.iter().rev() {
        let (from, from_utf16) = offsets[start];
        let (to, to_utf16) = offsets[end];
        expected.replace_range(from..to, text);
        edits.push(projection.replacement(from_utf16, to_utf16, text).unwrap());
    }
    projection.preserve_line_break_seams(&mut edits).unwrap();
    let mut session = Session::new(
        BTreeMap::from([("main.tex".into(), raw.into())]),
        Profile {
            main: "main.tex".into(),
            engine: "auto".into(),
        },
    )
    .unwrap();
    let prepared = session
        .prepare(Patch {
            base: session.revision(),
            profile: None,
            files: vec![FileChange::Edit {
                file: "main.tex".into(),
                edits,
            }],
        })
        .unwrap();
    let changed = prepared.changed();
    session.commit(prepared, Origin::Source, None).unwrap();
    let result = session.sources()["main.tex"].clone();
    let actual = EditorProjection::new(&result);
    assert_eq!(
        actual.text(),
        expected,
        "raw: {raw:?}, changes: {changes:?}, result: {result:?}"
    );
    assert_eq!(
        EditorProjection::line_count(&result),
        expected.split('\n').count()
    );
    assert_eq!(result.starts_with('\u{feff}'), raw.starts_with('\u{feff}'));
    if changed {
        assert!(session.undo().unwrap());
        assert_eq!(session.sources()["main.tex"], raw);
        assert!(session.redo().unwrap());
        assert_eq!(session.sources()["main.tex"], result);
    }
}

#[test]
fn projected_newlines_survive_all_single_edits_over_mixed_ending_seams() {
    for raw in [
        "\u{feff}a\r🦀\nb\r\nc",
        "a\r\nb\nc\r",
        "a\rb\nc\r\n",
        "\r\r\n",
        "\u{feff}🦀\n\nZ\r\n",
        "a\r\nb\r\n",
        "\u{feff}a\rb\r",
    ] {
        let count = EditorProjection::new(raw).text().chars().count();
        for start in 0..=count {
            for end in start..=count {
                for text in ["", "\n", "\n\n", "x\n", "\nβ", "🦀"] {
                    check_edit(raw, &[(start, end, text)]);
                }
            }
        }
    }
}

#[test]
fn adjacent_editor_changes_preserve_their_independent_projected_newline_count() {
    for raw in ["\u{feff}a\r🦀\nb\r\nc", "a\r\nb\nc\r", "a\rb\nc\r\n"] {
        let count = EditorProjection::new(raw).text().chars().count();
        for start in 0..count {
            for middle in start + 1..=count {
                for end in middle..=count {
                    for first in ["", "\n", "α\n"] {
                        for second in ["", "\n", "\nβ"] {
                            check_edit(raw, &[(start, middle, first), (middle, end, second)]);
                        }
                    }
                }
            }
        }
    }
}
