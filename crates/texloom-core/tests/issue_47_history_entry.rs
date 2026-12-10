use std::collections::BTreeMap;
use texloom_core::document::{FileChange, Origin, Patch, Profile, Replacement, Revision, Session};

fn replace(session: &mut Session, expected: &str, text: &str, origin: Origin) {
    let candidate = session
        .prepare(Patch {
            base: session.revision(),
            profile: None,
            files: vec![FileChange::Edit {
                file: "main.tex".into(),
                edits: vec![Replacement {
                    range: 0..expected.len(),
                    expected: expected.into(),
                    text: text.into(),
                }],
            }],
        })
        .unwrap();
    session.commit(candidate, origin, None).unwrap();
}

#[test]
fn traversing_source_history_never_reuses_a_canvas_identity() {
    let mut session = Session::new(
        BTreeMap::from([("main.tex".into(), "A".into())]),
        Profile {
            main: "main.tex".into(),
            engine: "auto".into(),
        },
    )
    .unwrap();
    assert_eq!(session.next_visual_history_revision(false), None);
    assert_eq!(session.next_visual_history_revision(true), None);
    replace(&mut session, "A", "B", Origin::Source);
    assert_eq!(session.next_visual_history_revision(false), None);
    replace(&mut session, "B", "Canvas", Origin::Canvas);
    let entry = Revision(2);
    assert_eq!(session.next_visual_history_revision(false), Some(entry));
    replace(&mut session, "Canvas", "Source", Origin::Source);
    assert_eq!(session.next_visual_history_revision(false), None);

    let mut resumed = Session::from_checkpoint(session.checkpoint()).unwrap();
    assert!(resumed.undo().unwrap());
    assert_eq!(resumed.next_visual_history_revision(false), Some(entry));
    assert!(resumed.undo().unwrap());
    assert_eq!(resumed.next_visual_history_revision(false), None);
    assert_eq!(resumed.next_visual_history_revision(true), Some(entry));
    assert!(resumed.redo().unwrap());
    assert_eq!(resumed.next_visual_history_revision(false), Some(entry));
    assert_eq!(resumed.next_visual_history_revision(true), None);
    assert!(resumed.undo().unwrap());
    replace(&mut resumed, "B", "Diverged", Origin::Source);
    assert_eq!(resumed.next_visual_history_revision(true), None);
    assert_eq!(resumed.next_visual_history_revision(false), None);
    replace(&mut resumed, "Diverged", "New canvas", Origin::Canvas);
    assert_eq!(
        resumed.next_visual_history_revision(false),
        Some(resumed.revision())
    );
    assert_ne!(resumed.revision(), entry);
}
