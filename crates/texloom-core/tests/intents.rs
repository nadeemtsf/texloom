use std::collections::BTreeMap;
use texloom_core::document::{intent::*, structure::*, *};

fn document(body: &str) -> String {
    format!("\u{feff}\\documentclass{{article}}\r\n\\begin{{document}}\r\n{body}\r\n\\end{{document}}\r\n")
}
fn state(body: &str) -> Session {
    Session::new(
        BTreeMap::from([
            ("main.tex".into(), document(body)),
            ("keep.sty".into(), "% unrelated\r\n".into()),
        ]),
        Profile {
            main: "main.tex".into(),
            engine: "auto".into(),
        },
    )
    .unwrap()
}
fn target(s: &Session, occurrence: usize) -> EntityReference {
    let p = s.source_projection("main.tex").unwrap();
    let index = p
        .regions()
        .iter()
        .enumerate()
        .filter(|(_, r)| r.kind() == RegionKind::PlainParagraph)
        .nth(occurrence)
        .unwrap()
        .0;
    p.entity_reference(index).unwrap()
}

#[test]
fn append_intent_preserves_exact_main_boundary_and_uses_shared_history() {
    let mut s = state("Existing paragraph.\r\n% keep this comment");
    let original = s.sources().clone();
    let source = &original["main.tex"];
    let end = source.find("\\end{document}").unwrap();
    let text = "שלום \\input{other} & 50%";
    let escaped = "שלום \\textbackslash{}input\\{other\\} \\& 50\\%";
    let inserted = format!("\r\n\r\n{escaped}\r\n\r\n");
    let intent = || SourceIntent::AppendLiteralParagraph { text: format!("  {text}  ") };
    let plan = s.plan_source_intent(intent()).unwrap();
    let stale = s.plan_source_intent(intent()).unwrap();
    assert_eq!(plan.kind(), OperationKind::InsertText);
    assert_eq!(
        plan.source_patch(),
        Patch {
            base: Revision(0),
            files: vec![FileChange::Edit {
                file: "main.tex".into(),
                edits: vec![Replacement {
                    range: end..end,
                    expected: String::new(),
                    text: inserted.clone(),
                }],
            }],
            profile: None,
        }
    );
    let candidate = plan.candidate_sources(&s).unwrap();
    assert_eq!(candidate["main.tex"], format!("{}{inserted}{}", &source[..end], &source[end..]));
    assert_eq!(candidate["keep.sty"], original["keep.sty"]);
    assert_eq!(
        plan.required_proof(),
        &RequiredProof::LiteralParagraphInsertion { range: end + 4..end + 4 + escaped.len() }
    );
    assert_eq!(plan.candidate_source(&state("Different.")), Err(EditError::ForeignSession));
    let receipt = s.apply_source_intent_draft(plan).unwrap();
    assert_eq!(receipt.revision(), Revision(1));
    assert_eq!(s.sources(), &candidate);
    assert!(s.undo().unwrap());
    assert_eq!(s.sources(), &original);
    assert_eq!(stale.candidate_source(&s), Err(EditError::StaleRevision));
    assert!(s.redo().unwrap());
    assert_eq!(s.sources(), &candidate);
}

#[test]
fn append_intent_refuses_invalid_payloads_and_incomplete_main_document() {
    let s = state("Existing paragraph.");
    for (text, error) in [
        (" \t ".into(), PlanError::EmptyLiteral),
        ("one\ntwo".into(), PlanError::ParagraphBreakRequiresStructuralIntent),
        ("one\u{2028}two".into(), PlanError::ParagraphBreakRequiresStructuralIntent),
        ("one\ttwo".into(), PlanError::ControlCharacter),
        ("é".repeat(128_001), PlanError::LiteralTooLarge),
    ] {
        assert_eq!(s.plan_source_intent(SourceIntent::AppendLiteralParagraph { text }).err(), Some(error));
    }
    let incomplete = Session::new(
        Sources::from([
            ("main.tex".into(), "\\begin{document}\nExisting paragraph.".into()),
            ("other.tex".into(), document("Another complete document.")),
        ]),
        s.profile().clone(),
    ).unwrap();
    assert_eq!(
        incomplete.plan_source_intent(SourceIntent::AppendLiteralParagraph { text: "New paragraph.".into() }).err(),
        Some(PlanError::MissingDocumentEnvironment)
    );
}

#[test]
fn paragraph_reordering_cannot_cross_a_structural_boundary() {
    for boundary in [
        r"\section{Title}",
        r"\chapter{Title}\label{ch:title}",
        r"\part*{Title}",
        "\\section[Short]{Title}\r\n\\label{sec:title}",
        r"\newpage",
        r"\clearpage",
    ] {
        let s = state(&format!("Before.\r\n{boundary}\r\nAfter.\r\n\r\nNext."));
        assert!(matches!(
            s.plan_visual_paragraph_order(&target(&s, 0), &target(&s, 1), ParagraphPosition::After),
            Err(PlanError::ExpectedContinuousParagraphs)
        ));
        assert!(s.plan_visual_paragraph_order(
            &target(&s, 1), &target(&s, 2), ParagraphPosition::After
        ).is_ok());
    }
}

#[test]
fn explicit_paragraph_breaks_keep_their_source_slots_during_reorder() {
    let s = state("First.\r\n  \\par\t\r\nSecond.\r\n\r\nThird.");
    let planned = s.plan_visual_paragraph_order(
        &target(&s, 0), &target(&s, 2), ParagraphPosition::After
    ).unwrap();
    let candidate = planned.intent.candidate_sources(&s).unwrap();
    assert_eq!(candidate["main.tex"], document("Second.\r\n  \\par\t\r\nThird.\r\n\r\nFirst."));
    assert_eq!(candidate["keep.sty"], s.sources()["keep.sty"]);
}

#[test]
fn paragraph_candidate_selection_follows_each_exact_occurrence_and_keeps_the_separator() {
    let s = state("Same.\r\n\r\nMiddle שלום.\r\n\\par\r\nSame.\r\n\r\nTail.");
    let source = &s.sources()["main.tex"];
    let old_first = source.find("Same.").unwrap();
    let old_last = source.rfind("Same.").unwrap();
    let old_separator = source.find("\\par").unwrap() + 2;
    let selected = Selection {
        file: "main.tex".into(),
        anchor: old_last + 4,
        head: old_last + 1,
        secondary: vec![(old_first + 1, old_first + 4), (old_separator, old_separator)],
    };
    let captured = s.source_selection(&selected).unwrap();
    let plan = s.plan_visual_paragraph_order(
        &target(&s, 2), &target(&s, 0), ParagraphPosition::Before,
    ).unwrap();
    let candidate = plan.intent.candidate_sources(&s).unwrap();
    let after = &candidate["main.tex"];
    let new_first = after.find("Same.").unwrap();
    let new_second = after.rfind("Same.").unwrap();
    let new_separator = after.find("\\par").unwrap() + 2;
    assert_eq!(after, &document("Same.\r\n\r\nSame.\r\n\\par\r\nMiddle שלום.\r\n\r\nTail."));
    assert_eq!(plan.intent.candidate_selection(&s, &captured).unwrap(), Some(Selection {
        file: "main.tex".into(),
        anchor: new_first + 4,
        head: new_first + 1,
        secondary: vec![(new_second + 1, new_second + 4), (new_separator, new_separator)],
    }));
    assert!(s.selection().is_none());
    assert_eq!(s.resolve_source_selection(&captured), Ok(&selected));

    let crossing = s.source_selection(&Selection {
        secondary: vec![(old_first + 1, old_last + 2)],
        ..selected.clone()
    }).unwrap();
    assert!(plan.intent.candidate_selection(&s, &crossing).unwrap().is_none());
    let foreign = Session::from_checkpoint(s.checkpoint()).unwrap();
    let foreign_selection = foreign.source_selection(&selected).unwrap();
    assert_eq!(plan.intent.candidate_selection(&s, &foreign_selection), Err(EditError::ForeignSession));
}

#[test]
fn typed_draft_intent_uses_shared_history_and_keeps_render_proof_unresolved() {
    let mut s = state("Same.\r\n\r\nSame.\r\n\r\nTail.");
    let original = s.sources().clone();
    let offset = original["main.tex"].rfind("Same.").unwrap();
    s.set_selection(Selection {
        file: "main.tex".into(),
        anchor: offset,
        head: offset + 5,
        secondary: vec![],
    })
    .unwrap();
    let plan = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 1),
            text: "Revised & שלום.".into(),
        })
        .unwrap();
    let expected = plan.candidate_sources(&s).unwrap();
    let receipt = s.apply_source_intent_draft(plan).unwrap();
    assert_eq!(receipt.from_revision(), Revision(0));
    assert_eq!(receipt.revision(), Revision(1));
    assert!(receipt.changed());
    assert_eq!(receipt.kind(), OperationKind::ReplaceText);
    assert_eq!(
        receipt.required_proof(),
        &RequiredProof::LiteralParagraphReplacement {
            requested_text: "Revised & שלום.".into(),
        }
    );
    assert_eq!(
        receipt.layout_effect(),
        LayoutEffect::DocumentReflowRequiringVerification
    );
    assert_eq!(s.sources(), &expected);
    assert_eq!(s.history_len(), 1);
    assert!(
        s.selection().is_none(),
        "changed selection does not guess equal-text identity"
    );
    assert!(s.undo().unwrap());
    assert_eq!(s.sources(), &original);
    assert_eq!(s.selection().unwrap().anchor, offset);
    assert!(s.redo().unwrap());
    assert_eq!(s.sources(), &expected);
    assert_eq!(s.sources()["keep.sty"], original["keep.sty"]);
}

#[test]
fn draft_intents_reject_foreign_stale_and_restored_equal_source_plans() {
    let mut s = state("Same.");
    let mut foreign = state("Same.");
    let plan = s
        .plan_source_intent(SourceIntent::DeleteParagraphContent {
            target: target(&s, 0),
        })
        .unwrap();
    assert!(matches!(
        plan.candidate_sources(&foreign),
        Err(EditError::ForeignSession)
    ));
    assert!(matches!(
        foreign.apply_source_intent_draft(plan),
        Err(EditError::ForeignSession)
    ));
    assert!(!foreign.can_undo());
    let stale = s
        .plan_source_intent(SourceIntent::DeleteParagraphContent {
            target: target(&s, 0),
        })
        .unwrap();
    let newer = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: "Other.".into(),
        })
        .unwrap();
    s.apply_source_intent_draft(newer).unwrap();
    s.undo().unwrap();
    let before = s.sources().clone();
    let revision = s.revision();
    let history = s.history_len();
    assert!(matches!(
        stale.candidate_sources(&s),
        Err(EditError::StaleRevision)
    ));
    assert!(matches!(
        s.apply_source_intent_draft(stale),
        Err(EditError::StaleRevision)
    ));
    assert_eq!(s.sources(), &before);
    assert_eq!(s.revision(), revision);
    assert_eq!(s.history_len(), history);
    let external = state("Same.");
    let old_plan = external
        .plan_source_intent(SourceIntent::DeleteParagraphContent {
            target: target(&external, 0),
        })
        .unwrap();
    let mut restored = Session::from_checkpoint(external.checkpoint()).unwrap();
    assert!(matches!(
        restored.apply_source_intent_draft(old_plan),
        Err(EditError::ForeignSession)
    ));
}

#[test]
fn draft_operations_are_distinct_undo_steps_and_recover_the_redo_branch() {
    let mut s = state("Same.\r\n\r\nSame.\r\n\r\nTail.");
    let original = s.sources().clone();
    let replace = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: "Changed.".into(),
        })
        .unwrap();
    s.apply_source_intent_draft(replace).unwrap();
    let replaced = s.sources().clone();
    let delete = s
        .plan_source_intent(SourceIntent::DeleteParagraphContent {
            target: target(&s, 1),
        })
        .unwrap();
    s.apply_source_intent_draft(delete).unwrap();
    let deleted = s.sources().clone();
    assert_eq!(s.history_len(), 2);
    s.undo().unwrap();
    assert_eq!(s.sources(), &replaced);
    let mut restored = Session::from_checkpoint(s.checkpoint()).unwrap();
    assert!(restored.can_redo());
    restored.redo().unwrap();
    assert_eq!(restored.sources(), &deleted);
    restored.undo().unwrap();
    restored.undo().unwrap();
    assert_eq!(restored.sources(), &original);
    assert_eq!(restored.profile().engine, "auto");
}

#[test]
fn no_op_draft_preserves_revision_history_redo_and_selection_but_checks_owner() {
    let mut s = state("Same.");
    let other = state("Same.");
    let foreign_noop = other
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&other, 0),
            text: "Same.".into(),
        })
        .unwrap();
    assert!(matches!(
        s.apply_source_intent_draft(foreign_noop),
        Err(EditError::ForeignSession)
    ));
    let offset = s.sources()["main.tex"].find("Same.").unwrap();
    s.set_selection(Selection {
        file: "main.tex".into(),
        anchor: offset,
        head: offset,
        secondary: vec![],
    })
    .unwrap();
    let selection = s.selection().cloned();
    let plan = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: "Same.".into(),
        })
        .unwrap();
    let receipt = s.apply_source_intent_draft(plan).unwrap();
    assert!(!receipt.changed());
    assert_eq!(receipt.revision(), Revision(0));
    assert_eq!(s.history_len(), 0);
    assert_eq!(s.selection(), selection.as_ref());
    assert_eq!(
        receipt.required_proof(),
        &RequiredProof::LiteralParagraphReplacement {
            requested_text: "Same.".into()
        }
    );
    let changed = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: "Other.".into(),
        })
        .unwrap();
    s.apply_source_intent_draft(changed).unwrap();
    s.undo().unwrap();
    let revision = s.revision();
    let history = s.history_len();
    let noop = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: "Same.".into(),
        })
        .unwrap();
    s.apply_source_intent_draft(noop).unwrap();
    assert_eq!(s.revision(), revision);
    assert_eq!(s.history_len(), history);
    assert!(s.can_redo());
    s.redo().unwrap();
    assert!(s.sources()["main.tex"].contains("Other."));
}

#[test]
fn literal_replacement_escapes_raw_tex_and_keeps_all_unrelated_source() {
    let s = state("Before.\r\n\r\nTarget.\r\n\r\nAfter.");
    let original = s.sources().clone();
    let input = "\\input{evil} & % # _ $ ~ ^ שלום 😀";
    let plan = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 1),
            text: input.into(),
        })
        .unwrap();
    let escaped = "\\textbackslash{}input\\{evil\\} \\& \\% \\# \\_ \\$ \\textasciitilde{} \\textasciicircum{} שלום 😀";
    let candidate = plan.candidate_sources(&s).unwrap();
    assert_eq!(
        candidate["main.tex"],
        original["main.tex"].replace("Target.", escaped)
    );
    assert_eq!(candidate["keep.sty"], original["keep.sty"]);
    assert_eq!(plan.kind(), OperationKind::ReplaceText);
    assert_eq!(
        plan.required_proof(),
        &RequiredProof::LiteralParagraphReplacement {
            requested_text: input.into()
        }
    );
    assert_eq!(
        plan.layout_effect(),
        LayoutEffect::DocumentReflowRequiringVerification
    );
    assert_eq!(s.sources(), &original);
    assert_eq!(s.history_len(), 0);
    assert_eq!(s.revision(), Revision(0));
}

#[test]
fn deletion_targets_only_the_second_equal_paragraph_and_retains_separators() {
    let s = state("Same.\r\n\r\nSame.\r\n\r\nTail.");
    let original = s.sources().clone();
    let offset = original["main.tex"].rfind("Same.").unwrap();
    let plan = s
        .plan_source_intent(SourceIntent::DeleteParagraphContent {
            target: target(&s, 1),
        })
        .unwrap();
    let mut expected = original["main.tex"].clone();
    expected.replace_range(offset..offset + 5, "");
    let candidate = plan.candidate_sources(&s).unwrap();
    assert_eq!(candidate["main.tex"], expected);
    assert_eq!(candidate.len(), original.len());
    assert_eq!(candidate["keep.sty"], original["keep.sty"]);
    assert_eq!(plan.kind(), OperationKind::DeleteContent);
    assert_eq!(
        plan.required_proof(),
        &RequiredProof::ParagraphContentDeletion
    );
    let patch = plan.source_patch();
    assert!(patch.profile.is_none());
    let [FileChange::Edit { file, edits }] = patch.files.as_slice() else {
        panic!("not a one-file edit");
    };
    assert_eq!(file, "main.tex");
    assert_eq!(edits.len(), 1);
    assert_eq!(edits[0].range, offset..offset + 5);
    assert_eq!(edits[0].expected, "Same.");
    assert_eq!(edits[0].text, "");
    assert_eq!(s.sources(), &original);
    assert!(!s.can_undo());
}

#[test]
fn foreign_and_stale_targets_refuse_before_candidate_preparation() {
    let mut s = state("Same.");
    let other = state("Same.");
    assert!(matches!(
        s.plan_source_intent(SourceIntent::DeleteParagraphContent {
            target: target(&other, 0)
        }),
        Err(PlanError::Source(EditError::ForeignSession))
    ));
    let stale = target(&s, 0);
    let offset = s.sources()["main.tex"].find("Same.").unwrap();
    let change = s
        .prepare_source_edit(
            s.revision(),
            "main.tex",
            vec![Replacement {
                range: offset..offset + 5,
                expected: "Same.".into(),
                text: "Other.".into(),
            }],
        )
        .unwrap();
    s.commit_source_edit(change, None).unwrap();
    s.undo().unwrap();
    assert!(matches!(
        s.plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: stale,
            text: "New.".into()
        }),
        Err(PlanError::Source(EditError::StaleRevision))
    ));
}

#[test]
fn empty_control_and_structural_text_require_a_different_intent() {
    let s = state("Target.");
    for (input, expected) in [
        ("", PlanError::EmptyLiteral),
        ("  ", PlanError::EmptyLiteral),
        ("a\nb", PlanError::ParagraphBreakRequiresStructuralIntent),
        ("a\rb", PlanError::ParagraphBreakRequiresStructuralIntent),
        (
            "a\u{2029}b",
            PlanError::ParagraphBreakRequiresStructuralIntent,
        ),
        ("a\0b", PlanError::ControlCharacter),
        ("a\tb", PlanError::ControlCharacter),
    ] {
        let result = s.plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: input.into(),
        });
        assert!(matches!(result, Err(error) if error == expected));
    }
    assert!(matches!(
        s.plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: "x".repeat(256_001)
        }),
        Err(PlanError::LiteralTooLarge)
    ));
    assert_eq!(s.revision(), Revision(0));
    assert_eq!(s.history_len(), 0);
}

#[test]
fn same_literal_candidate_is_a_no_op_and_does_not_grant_render_authority() {
    let s = state("Target.");
    let plan = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: "Target.".into(),
        })
        .unwrap();
    assert!(!plan.changed());
    assert_eq!(plan.base_revision(), Revision(0));
    assert_eq!(&plan.candidate_sources(&s).unwrap(), s.sources());
    assert_eq!(
        plan.required_proof(),
        &RequiredProof::LiteralParagraphReplacement {
            requested_text: "Target.".into()
        }
    );
}

#[test]
fn draft_lane_can_reuse_the_exact_patch_and_history_without_claiming_visual_acceptance() {
    let mut s = state("مَرْحَبًا שלום 😀");
    let original = s.sources().clone();
    let plan = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 0),
            text: "New & literal".into(),
        })
        .unwrap();
    let candidate = plan.candidate_sources(&s).unwrap();
    // Explicit canonical source editing, not a verified geometric operation.
    let prepared = s.prepare(plan.source_patch()).unwrap();
    s.commit(prepared, Origin::Source, None).unwrap();
    assert_eq!(s.sources(), &candidate);
    assert_eq!(s.history_len(), 1);
    s.undo().unwrap();
    assert_eq!(s.sources(), &original);
    s.redo().unwrap();
    assert_eq!(s.sources(), &candidate);
}

#[test]
fn unsupported_formatted_or_dynamic_source_cannot_mint_a_literal_target() {
    for source in [
        "\\textbf{Formatted}",
        "\\Unknown{Dynamic}",
        "\\begin{quote}Nested\\end{quote}",
    ] {
        let s = state(source);
        let projection = s.source_projection("main.tex").unwrap();
        assert!((0..projection.regions().len()).all(|i| projection.entity_reference(i).is_none()));
    }
}

#[test]
fn escaped_literal_candidates_can_be_projected_and_replaced_again() {
    let mut s = state("Before.\r\n\r\nTarget.\r\n\r\nAfter.");
    let original = s.sources()["main.tex"].clone();
    let first = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 1),
            text: "\\literal {x} ~ ^ & # _ $ %".into(),
        })
        .unwrap();
    let draft = s.prepare(first.source_patch()).unwrap();
    s.commit(draft, Origin::Source, None).unwrap();
    let projection = s.source_projection("main.tex").unwrap();
    assert_eq!(
        projection
            .regions()
            .iter()
            .filter(|r| r.kind() == RegionKind::PlainParagraph)
            .count(),
        3
    );
    let next = s
        .plan_source_intent(SourceIntent::ReplaceLiteralParagraph {
            target: target(&s, 1),
            text: "Second update.".into(),
        })
        .unwrap();
    assert_eq!(
        next.candidate_sources(&s).unwrap()["main.tex"],
        original.replace("Target.", "Second update.")
    );
}

#[test]
fn a_paragraph_moves_once_with_its_bytes_and_shared_undo() {
    let mut s = state("Same.\r\n\r\nLonger שלום.\r\n \t\r\nSame.\r\n\r\nTail.");
    let original = s.sources().clone();
    let offset = original["main.tex"].rfind("Same.").unwrap();
    let neighbor = original["main.tex"].find("Longer").unwrap();
    s.set_selection(Selection {
        file: "main.tex".into(),
        anchor: offset,
        head: offset + "Same.".len(),
        secondary: vec![],
    })
    .unwrap();

    let plan = s
        .plan_source_intent(SourceIntent::MoveAdjacentParagraph {
            target: target(&s, 2),
            neighbor: target(&s, 1),
            position: ParagraphPosition::Before,
        })
        .unwrap();
    let expected = document("Same.\r\n\r\nSame.\r\n \t\r\nLonger שלום.\r\n\r\nTail.");
    assert_eq!(plan.candidate_sources(&s).unwrap()["main.tex"], expected);
    let receipt = s.apply_source_intent_draft(plan).unwrap();
    assert_eq!(receipt.kind(), OperationKind::ReorderContent);
    assert!(receipt.changed());
    assert_eq!(
        receipt.required_proof(),
        &RequiredProof::ParagraphReorder {
            original_target: offset..offset + "Same.".len(),
            original_neighbor: neighbor..neighbor + "Longer שלום.".len(),
            position: ParagraphPosition::Before,
        }
    );
    assert_eq!(s.sources()["main.tex"], expected);
    assert_eq!(s.sources()["keep.sty"], original["keep.sty"]);
    let moved = s.selection().unwrap().clone();
    assert_eq!((moved.anchor, moved.head), (neighbor, neighbor + "Same.".len()));
    assert_eq!(s.history_len(), 1);
    assert!(s.undo().unwrap());
    assert_eq!(s.sources(), &original);
    assert_eq!(s.selection().unwrap().anchor, offset);
    assert!(s.redo().unwrap());
    assert_eq!(s.sources()["main.tex"], expected);
    assert_eq!(s.selection(), Some(&moved));
}

#[test]
fn adjacent_command_moves_the_selected_occurrence_and_preserves_comment_slots() {
    let mut s = state("Same.\r\n\r\nLong wrapped\r\nparagraph.\r\n% notes: café\r\n\r\nSame.");
    let original = s.sources().clone();
    let start = original["main.tex"].rfind("Same.").unwrap();
    let other = original["main.tex"].find("Long wrapped").unwrap();
    s.set_selection(Selection {
        file: "main.tex".into(),
        anchor: start + 3,
        head: start + 1,
        secondary: vec![],
    }).unwrap();
    let (plan, list) = s.plan_adjacent_document_order(
        "main.tex", start + 1..start + 3, ParagraphPosition::Before,
    ).unwrap();
    assert!(!list);
    let expected = document("Same.\r\n\r\nSame.\r\n% notes: café\r\n\r\nLong wrapped\r\nparagraph.");
    assert_eq!(plan.intent.candidate_sources(&s).unwrap()["main.tex"], expected);
    s.apply_source_intent_draft(plan.intent).unwrap();
    let moved = s.selection().unwrap().clone();
    assert_eq!((moved.anchor, moved.head), (other + 3, other + 1));
    assert_eq!(s.history_len(), 1);
    assert!(s.undo().unwrap());
    assert_eq!(s.sources(), &original);
    assert_eq!(s.selection().unwrap().anchor, start + 3);
    assert!(s.redo().unwrap());
    assert_eq!(s.selection(), Some(&moved));
    assert_eq!(s.sources()["main.tex"], expected);
}

#[test]
fn list_commands_swap_sibling_bodies_only_and_keep_their_surrounding_source() {
    for kind in ["itemize", "enumerate"] {
        let body = format!(
            "\\begin{{itemize}}\r\n\\item Outer\r\n  \\begin{{{kind}}}\r\n    \\item First\r\n      line two\r\n    % slot\r\n    \\item Second.\r\n  \\end{{{kind}}}\r\n\\item Last.\r\n\\end{{itemize}}"
        );
        let s = state(&body);
        let source = &s.sources()["main.tex"];
        let first = source.find("line two").unwrap();
        let second = source.find("Second.").unwrap();
        let (plan, list) = s.plan_adjacent_document_order(
            "main.tex", first..first, ParagraphPosition::After,
        ).unwrap();
        assert!(list);
        let expected = source.replace(
            "First\r\n      line two\r\n    % slot\r\n    \\item Second.",
            "Second.\r\n    % slot\r\n    \\item First\r\n      line two",
        );
        assert_eq!(plan.intent.candidate_sources(&s).unwrap()["main.tex"], expected);
        for (range, position) in [
            (first..first, ParagraphPosition::Before),
            (second..second, ParagraphPosition::After),
            (first..second + 2, ParagraphPosition::After),
        ] {
            assert!(s.plan_adjacent_document_order("main.tex", range, position).is_err());
        }
        assert_eq!(s.history_len(), 0);
    }
}

#[test]
fn adjacent_commands_refuse_ambiguous_list_and_paragraph_boundaries() {
    for body in [
        "First.\r\n\r\n\\section{Heading}\r\nSecond.",
        "First.\r\n% not a blank line\r\nSecond.",
        "\\begin{itemize}\r\n\\item First.\r\n\\item[Label] Second.\r\n\\end{itemize}",
        "\\begin{enumerate}\r\n\\item First.\r\n\\item \\custom{Second.}\r\n\\end{enumerate}",
    ] {
        let s = state(body);
        let start = s.sources()["main.tex"].find("First.").unwrap();
        assert!(s.plan_adjacent_document_order(
            "main.tex", start..start, ParagraphPosition::After,
        ).is_err(), "{body}");
        assert_eq!(s.history_len(), 0);
    }
}

#[test]
fn moving_after_its_neighbor_is_repeatable_without_an_extra_history_entry() {
    let mut s = state("Earlier.\r\n\r\nLater.");
    for (moved, neighbor, changed) in [(0, 1, true), (1, 0, false)] {
        let intent = SourceIntent::MoveAdjacentParagraph {
            target: target(&s, moved),
            neighbor: target(&s, neighbor),
            position: ParagraphPosition::After,
        };
        let plan = s.plan_source_intent(intent).unwrap();
        assert_eq!(
            s.apply_source_intent_draft(plan).unwrap().changed(),
            changed
        );
        assert_eq!(s.sources()["main.tex"], document("Later.\r\n\r\nEarlier."));
        assert_eq!(s.revision(), Revision(1));
        assert_eq!(s.history_len(), 1);
    }
}

#[test]
fn paragraph_reorder_refuses_crossing_content_and_opaque_boundaries() {
    for (body, neighbor) in [
        ("First.\r\n\r\nMiddle.\r\n\r\nLast.", 2),
        ("First.\r\n\r\n% Attached discussion\r\n\r\nLast.", 1),
        (
            "First.\r\n\r\n\\begin{quote}Other scope.\\end{quote}\r\n\r\nLast.",
            1,
        ),
        ("First.\r\n\r\nLast.", 0),
    ] {
        let s = state(body);
        assert!(matches!(
            s.plan_source_intent(SourceIntent::MoveAdjacentParagraph {
                target: target(&s, 0),
                neighbor: target(&s, neighbor),
                position: ParagraphPosition::After,
            }),
            Err(PlanError::ExpectedAdjacentParagraphs)
        ));
        assert_eq!(s.revision(), Revision(0));
        assert!(!s.can_undo());
    }
}

#[test]
fn a_move_checks_the_neighbor_identity_and_revision_independently() {
    let mut s = state("First.\r\n\r\nLast.");
    let foreign = state("First.\r\n\r\nLast.");
    let plan = |s: &Session, neighbor| {
        s.plan_source_intent(SourceIntent::MoveAdjacentParagraph {
            target: target(s, 0),
            neighbor,
            position: ParagraphPosition::After,
        })
    };
    assert!(matches!(
        plan(&s, target(&foreign, 1)),
        Err(PlanError::Source(EditError::ForeignSession))
    ));
    let stale = target(&s, 1);
    let move_plan = plan(&s, target(&s, 1)).unwrap();
    s.apply_source_intent_draft(move_plan).unwrap();
    assert!(matches!(
        plan(&s, stale),
        Err(PlanError::Source(EditError::StaleRevision))
    ));
}

#[test]
fn paragraph_moves_stay_within_one_source_file() {
    let s = Session::new(
        BTreeMap::from([
            ("main.tex".into(), document("First.")),
            ("other.tex".into(), document("Second.")),
        ]),
        Profile {
            main: "main.tex".into(),
            engine: "auto".into(),
        },
    )
    .unwrap();
    let projection = s.source_projection("other.tex").unwrap();
    let neighbor = (0..projection.regions().len())
        .find_map(|index| projection.entity_reference(index))
        .unwrap();
    assert!(matches!(
        s.plan_source_intent(SourceIntent::MoveAdjacentParagraph {
            target: target(&s, 0),
            neighbor,
            position: ParagraphPosition::After,
        }),
        Err(PlanError::ExpectedAdjacentParagraphs)
    ));
}

#[test]
fn identical_paragraph_bytes_do_not_create_an_undetectable_source_move() {
    let mut s = state("Same.\r\n\r\nSame.");
    let plan = s
        .plan_source_intent(SourceIntent::MoveAdjacentParagraph {
            target: target(&s, 0),
            neighbor: target(&s, 1),
            position: ParagraphPosition::After,
        })
        .unwrap();
    assert!(!s.apply_source_intent_draft(plan).unwrap().changed());
    assert_eq!(s.revision(), Revision(0));
    assert!(!s.can_undo());
}

#[test]
fn an_included_literal_intent_updates_only_its_own_file_and_checks_the_parent_revision() {
    let main = document("Repeated text.\r\n\r\n\\input{notes.tex}\r\n\r\nClosing.");
    let notes = "\u{feff}  Repeated text.\r\n\r\nKeep me.\r\n";
    let mut s = Session::new(
        BTreeMap::from([("main.tex".into(), main.clone()), ("notes.tex".into(), notes.into())]),
        Profile { main: "main.tex".into(), engine: "auto".into() },
    ).unwrap();
    let (target, neighbor) = {
        let p = s.source_projection("notes.tex").unwrap();
        let mut refs = (0..p.regions().len()).filter_map(|index| p.entity_reference(index));
        (refs.next().unwrap(), refs.next().unwrap())
    };
    assert!(matches!(s.plan_visual_paragraph_order(&target, &neighbor, ParagraphPosition::After),
        Err(PlanError::ExpectedContinuousParagraphs)));

    let replacement = || SourceIntent::ReplaceLiteralParagraph { target: target.clone(), text: "A note & 50%.".into() };
    let plan = s.plan_source_intent(replacement()).unwrap();
    let candidate = plan.candidate_sources(&s).unwrap();
    assert_eq!(candidate["main.tex"], main);
    assert_eq!(candidate["notes.tex"], "\u{feff}  A note \\& 50\\%.\r\n\r\nKeep me.\r\n");
    let call = main.find("\\input{notes.tex}").unwrap();
    let removed_input = s.prepare_source_edit(s.revision(), "main.tex", vec![Replacement {
        range: call..call+"\\input{notes.tex}".len(),
        expected: "\\input{notes.tex}".into(),
        text: String::new(),
    }]).unwrap();
    s.commit_source_edit(removed_input, None).unwrap();
    assert!(s.plan_source_intent(replacement()).is_err());
    assert_eq!(s.sources()["notes.tex"], notes);
    assert_eq!(s.source_projection("notes.tex").unwrap().scope(), &SourceScope::Unresolved);
}
