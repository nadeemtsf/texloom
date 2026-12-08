use std::collections::BTreeMap;
use texloom_core::document::{
    intent::{ParagraphOrderPlan, ParagraphPosition},
    structure::RegionKind,
    Profile, Selection, Session, VisualHistorySelection,
};

const MAIN: &str = "main.tex";
const OTHER: &str = "unused.tex";
const REPEATED: &str = "A café.";
const MIDDLE: &str = "The middle passage is much longer.";
const TAIL: &str = "Unmoved tail.";
const SOURCE: &str = "\u{feff}\\documentclass{article}\r\n\\begin{document}\r\nA café.\r\n\r\nThe middle passage is much longer.\r\n\r\nA café.\r\n\r\nUnmoved tail.\r\n\\end{document}\r\n";

fn project() -> Session {
    Session::new(
        BTreeMap::from([
            (MAIN.into(), SOURCE.into()),
            (OTHER.into(), "\u{feff}% No edit to this file.\r\n".into()),
        ]),
        Profile {
            main: MAIN.into(),
            engine: "auto".into(),
        },
    )
    .unwrap()
}

fn move_first_after_third(session: &Session) -> ParagraphOrderPlan {
    let projection = session.source_projection(MAIN).unwrap();
    let choices: Vec<_> = projection
        .regions()
        .iter()
        .enumerate()
        .filter(|(_, region)| region.kind() == RegionKind::PlainParagraph)
        .map(|(index, _)| projection.entity_reference(index).unwrap())
        .collect();
    assert_eq!(choices.len(), 4);
    session
        .plan_visual_paragraph_order(&choices[0], &choices[2], ParagraphPosition::After)
        .unwrap()
}

#[test]
fn reorder_preserves_neighbor_end_and_backward_secondary_coordinates_by_occurrence() {
    let session = project();
    let moved = move_first_after_third(&session);
    let first = SOURCE.find(REPEATED).unwrap();
    let third = SOURCE.rfind(REPEATED).unwrap();
    let middle = SOURCE.find(MIDDLE).unwrap();
    let before = Selection {
        file: MAIN.into(),
        anchor: middle + MIDDLE.len(),
        head: middle + MIDDLE.len(),
        secondary: vec![(third + REPEATED.len(), third + 2), (first + 2, first)],
    };
    let after = moved
        .intent
        .candidate_selection(&session, &session.source_selection(&before).unwrap())
        .unwrap()
        .unwrap();
    let new = moved.intent.candidate_source(&session).unwrap();
    let new_middle = new.find(MIDDLE).unwrap();
    let new_third = new.find(REPEATED).unwrap();
    let new_first = new.rfind(REPEATED).unwrap();
    assert_eq!(after.anchor, new_middle + MIDDLE.len());
    assert_eq!(after.head, new_middle + MIDDLE.len());
    assert_eq!(
        after.secondary,
        vec![
            (new_third + REPEATED.len(), new_third + 2),
            (new_first + 2, new_first)
        ]
    );

    let different_file = Selection {
        file: OTHER.into(),
        anchor: 3,
        head: 3,
        secondary: Vec::new(),
    };
    assert_eq!(
        moved
            .intent
            .candidate_selection(
                &session,
                &session.source_selection(&different_file).unwrap()
            )
            .unwrap(),
        Some(different_file)
    );
}

#[test]
fn explicit_invalidation_survives_history_and_recovered_checkpoint() {
    for secondary in [false, true] {
        let mut session = project();
        let before_sources = session.sources().clone();
        let moved = move_first_after_third(&session);
        let third = SOURCE.rfind(REPEATED).unwrap();
        let middle = SOURCE.find(MIDDLE).unwrap();
        let tail = SOURCE.find(TAIL).unwrap();
        let (anchor, head, secondary) = if secondary {
            (middle, middle + 3, vec![(tail + 2, third + 2)])
        } else {
            (tail + 2, third + 2, Vec::new())
        };
        let before = Selection {
            file: MAIN.into(),
            anchor,
            head,
            secondary,
        };
        let after_sources = moved.intent.candidate_sources(&session).unwrap();
        assert_eq!(after_sources[MAIN].rfind(REPEATED), Some(third));
        assert_eq!(after_sources[OTHER], before_sources[OTHER]);
        assert_eq!(
            moved
                .intent
                .candidate_selection(&session, &session.source_selection(&before).unwrap())
                .unwrap(),
            None
        );
        let prepared = session.prepare(moved.intent.source_patch()).unwrap();
        let choice = VisualHistorySelection {
            before: Some(before.clone()),
            after: None,
        };
        session
            .commit_visual_with_resolved_selection(prepared, choice)
            .unwrap();
        assert_eq!(session.sources(), &after_sources);
        assert!(session.selection().is_none());
        assert_eq!(session.history_len(), 1);

        let checkpoint = session.checkpoint();
        #[cfg(feature = "recovery-serde")]
        let checkpoint = serde_json::from_slice(&serde_json::to_vec(&checkpoint).unwrap()).unwrap();
        let mut recovered = Session::from_checkpoint(checkpoint).unwrap();
        assert_eq!(recovered.sources(), &after_sources);
        assert!(recovered.selection().is_none());
        assert!(recovered.undo().unwrap());
        assert_eq!(recovered.sources(), &before_sources);
        assert_eq!(recovered.selection(), Some(&before));
        assert!(recovered.redo().unwrap());
        assert_eq!(recovered.sources(), &after_sources);
        assert!(recovered.selection().is_none());
    }
}
