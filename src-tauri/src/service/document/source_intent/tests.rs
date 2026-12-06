use super::*;

const SOURCE: &str = "\u{feff}\\documentclass{article}\r\n\\begin{document}\r\nRepeated.\r\n\r\nRepeated.\r\n\r\nTail.\r\n\\end{document}\r\n";
fn fixture(test: impl FnOnce(&Backend, &Project, &Path)) {
    let root = std::env::temp_dir().join(format!("texloom-source-intent-{}", Uuid::new_v4().simple()));
    fs::create_dir_all(root.join("project")).unwrap();
    fs::write(root.join("project/main.tex"), SOURCE).unwrap();
    let backend = Backend::new(root.join("app"));
    let project = backend.open_project(Some(root.join("project/main.tex").to_string_lossy().into_owned())).unwrap();
    test(&backend, &project, &root);
    drop(backend);
    fs::remove_dir_all(root).unwrap();
}
fn targets(b: &Backend, p: &Project, base: u64) -> Vec<SourceTarget> {
    b.document_source_targets(&p.id, base, "main.tex").unwrap().targets
}
fn applied(reply: &SourceDraftReply, from: u64, revision: u64, changed: bool) {
    assert!(matches!(&reply.outcome, SourceDraftOutcome::SourceDraftApplied {
        from_revision: f, revision: r, changed: c, render_verification: "unresolved"
    } if (*f,*r,*c) == (from,revision,changed)));
}
fn refused(reply: &SourceDraftReply, requested: u64, observed: u64, expected: SourceDraftRefusalReason) {
    assert!(matches!(&reply.outcome, SourceDraftOutcome::SourceDraftRefused { requested_revision, observed_revision, reason }
        if (*requested_revision,*observed_revision,*reason)==(requested,observed,expected)));
}

#[test]
fn paused_draft_recovery_preserves_old_drafts_and_allows_edit_save_and_close() {
    fixture(|_, project, root| {
        let recovery_store = root.join("paused-app/.source-recovery");
        fs::create_dir_all(&recovery_store).unwrap();
        let old_draft = recovery_store.join("existing-draft");
        fs::write(&old_draft, "retained").unwrap();
        let backend = Backend::new(root.join("paused-app")).with_draft_recovery(false);
        let input = root.join("project/main.tex");
        let opened = backend.open_project(Some(input.to_string_lossy().into_owned())).unwrap();
        assert_eq!(opened.sources, project.sources);
        let intent = DraftSourceIntent::ReplaceLiteralParagraph {
            target: targets(&backend, &opened, 0)[0].handle.clone(),
            text: "Updated paragraph.".into(),
        };
        let reply = backend.document_source_intent(&opened.id, 0, &"1".repeat(32), intent).unwrap();
        applied(&reply, 0, 1, true);
        assert!(reply.snapshot.recovery.draft_id.is_none());
        assert_eq!(fs::read_to_string(&input).unwrap(), SOURCE);
        assert!(backend.typing_drafts().is_err());
        assert!(backend.open_typing_draft("existing-draft").is_err());
        assert!(backend.discard_typing_draft("existing-draft").is_err());
        assert!(backend.retry_typing_recovery(&opened.id, 1).is_err());
        backend.save_document(&opened.id, 1).unwrap();
        assert_eq!(fs::read_to_string(&input).unwrap(), reply.snapshot.sources["main.tex"]);
        backend.close_document_checked(&opened.id, 1, true).unwrap();
        assert_eq!(fs::read_to_string(old_draft).unwrap(), "retained");
        assert_eq!(fs::read_dir(recovery_store).unwrap().count(), 1);
    });
}

#[test]
fn adjacent_reorder_protects_two_changed_ranges_in_one_history_entry() {
    fixture(|backend, project, root| {
        let list = targets(backend, project, 0);
        let operation = "8".repeat(32);
        let intent = DraftSourceIntent::MoveAdjacentParagraph {
            target: list[1].handle.clone(),
            neighbor: list[2].handle.clone(),
            position: DraftParagraphPosition::After,
        };
        let wire = serde_json::to_value(&intent).unwrap();
        assert_eq!(wire["kind"], "move_adjacent_paragraph");
        assert_eq!(wire["position"], "after");
        let reply = backend.document_source_intent(&project.id, 0, &operation, intent.clone()).unwrap();
        applied(&reply, 0, 1, true);
        let expected = SOURCE.replace("Repeated.\r\n\r\nTail.", "Tail.\r\n\r\nRepeated.");
        assert_eq!(reply.snapshot.sources["main.tex"], expected);
        assert_eq!(reply.snapshot.recovery.protected_revision, Some(1));
        assert_eq!(fs::read_to_string(root.join("project/main.tex")).unwrap(), SOURCE);
        assert_eq!(backend.document_history(&project.id, 1, false).unwrap().sources["main.tex"], SOURCE);
        let retry = backend.document_source_intent(&project.id, 0, &operation, intent).unwrap();
        applied(&retry, 0, 1, true);
        assert_eq!(retry.snapshot.revision, 2);
        assert_eq!(retry.snapshot.sources["main.tex"], SOURCE);
        assert_eq!(backend.document_history(&project.id, 2, true).unwrap().sources["main.tex"], expected);
    });
}

#[test]
fn adjacent_reorder_refuses_an_invalid_or_unrelated_neighbor() {
    fixture(|backend, project, _| {
        let list = targets(backend, project, 0);
        let before = serde_json::to_value(backend.document_snapshot(&project.id).unwrap()).unwrap();
        let request = |neighbor| DraftSourceIntent::MoveAdjacentParagraph {
            target: list[0].handle.clone(), neighbor, position: DraftParagraphPosition::After,
        };
        assert!(backend.document_source_intent(&project.id, 0, &"a".repeat(32), request("offset=42".into())).is_err());
        let unavailable = backend.document_source_intent(&project.id, 0, &"b".repeat(32), request("c".repeat(32))).unwrap();
        refused(&unavailable, 0, 0, SourceDraftRefusalReason::TargetUnavailable);
        let nonadjacent = backend.document_source_intent(&project.id, 0, &"c".repeat(32), request(list[2].handle.clone())).unwrap();
        refused(&nonadjacent, 0, 0, SourceDraftRefusalReason::ParagraphsNotAdjacent);
        assert_eq!(serde_json::to_value(nonadjacent.snapshot).unwrap(), before);
    });
}

#[test]
fn pre_mutation_refusal_has_a_stable_lookup_receipt_and_no_source_or_history_change() {
    fixture(|b,p,_| {
        let list=targets(b,p,0);
        let before=serde_json::to_value(b.document_snapshot(&p.id).unwrap()).unwrap();
        let op="9".repeat(32);
        let intent=DraftSourceIntent::ReplaceLiteralParagraph { target:list[1].handle.clone(),text:"Two\nparagraphs".into() };
        let refused=b.document_source_intent(&p.id,0,&op,intent.clone()).unwrap();
        let wire=serde_json::to_value(&refused).unwrap();
        assert_eq!(wire["outcome"]["status"],"source_draft_refused");
        assert_eq!(wire["outcome"]["reason"],"paragraph_break");
        assert_eq!(wire["snapshot"],before);
        assert_eq!(serde_json::to_value(b.document_source_intent_status(&p.id,&op).unwrap()).unwrap(),wire);
        assert_eq!(serde_json::to_value(b.document_source_intent(&p.id,0,&op,intent).unwrap()).unwrap(),wire);
    });
}

#[test]
fn repeated_occurrence_is_exact_draft_history_and_retry_never_reexecutes_after_undo() {
    fixture(|b,p,root| {
        let list = targets(b,p,0);
        assert_eq!(list.len(),3);
        assert_eq!(list[0].text,list[1].text);
        let intent = DraftSourceIntent::DeleteParagraphContent { target: list[1].handle.clone() };
        let op = "a".repeat(32);
        let reply = b.document_source_intent(&p.id,0,&op,intent.clone()).unwrap();
        applied(&reply,0,1,true);
        let mut expected = SOURCE.to_string();
        let second = expected.rfind("Repeated.").unwrap();
        expected.replace_range(second..second+"Repeated.".len(),"");
        assert_eq!(reply.snapshot.sources["main.tex"],expected);
        assert_eq!(reply.snapshot.recovery.protected_revision,Some(1));
        assert_eq!(fs::read_to_string(root.join("project/main.tex")).unwrap(),SOURCE);
        let retry = b.document_source_intent(&p.id,0,&op,intent.clone()).unwrap();
        applied(&retry,0,1,true);
        assert_eq!(retry.snapshot.revision,1);
        let undo = b.document_history(&p.id,1,false).unwrap();
        assert_eq!(undo.sources["main.tex"],SOURCE);
        let after_undo = b.document_source_intent(&p.id,0,&op,intent).unwrap();
        applied(&after_undo,0,1,true);
        assert_eq!(after_undo.snapshot.revision,2);
        assert_eq!(after_undo.snapshot.sources["main.tex"],SOURCE);
        assert!(after_undo.snapshot.can_redo);
        let status = b.document_source_intent_status(&p.id,&op).unwrap();
        assert_eq!(serde_json::to_value(&status.outcome).unwrap(),serde_json::to_value(&reply.outcome).unwrap());
        assert_eq!(status.snapshot.revision,2);
        assert_eq!(b.document_history(&p.id,2,true).unwrap().sources["main.tex"],expected);
    });
}

#[test]
fn literal_draft_escapes_payload_and_changed_draft_cancels_candidate_and_build_only_once() {
    fixture(|b,p,_| {
        let list = targets(b,p,0);
        let prepared = b.document_prepare(&p.id,0,BTreeMap::from([("main.tex".into(),SOURCE.replace("Tail.","Other."))])).unwrap();
        let lease = b.scheduler.request_sequence(&p.id,1).unwrap().acquire().unwrap();
        let reply = b.document_source_intent(&p.id,0,&"b".repeat(32),DraftSourceIntent::ReplaceLiteralParagraph {
            target:list[1].handle.clone(),text:"New & \\input{private} ש".into()
        }).unwrap();
        applied(&reply,0,1,true);
        assert!(reply.snapshot.sources["main.tex"].contains("New \\& \\textbackslash{}input\\{private\\} ש"));
        assert_eq!(reply.snapshot.sources["main.tex"].matches("Repeated.").count(),1);
        assert!(lease.cancel.cancelled());
        assert!(!b.documents.lock().unwrap()[&p.id].pending.contains_key(&prepared.token));
    });
}

#[test]
fn no_op_keeps_redo_selection_pending_candidate_and_running_job() {
    fixture(|b,p,_| {
        let first = targets(b,p,0)[0].handle.clone();
        b.document_source_intent(&p.id,0,&"c".repeat(32),DraftSourceIntent::ReplaceLiteralParagraph { target:first,text:"Changed.".into() }).unwrap();
        b.document_history(&p.id,1,false).unwrap();
        let list = targets(b,p,2);
        b.document_selection(&p.id,2,"main.tex".into(),list[0].start,list[0].end,vec![]).unwrap();
        let before = b.document_snapshot(&p.id).unwrap();
        let prepared = b.document_prepare(&p.id,2,BTreeMap::from([("main.tex".into(),SOURCE.replace("Tail.","Other."))])).unwrap();
        let lease = b.scheduler.request_sequence(&p.id,1).unwrap().acquire().unwrap();
        let reply = b.document_source_intent(&p.id,2,&"d".repeat(32),DraftSourceIntent::ReplaceLiteralParagraph {
            target:list[0].handle.clone(),text:list[0].text.clone()
        }).unwrap();
        applied(&reply,2,2,false);
        assert!(reply.snapshot.can_redo);
        assert_eq!(serde_json::to_value(reply.snapshot.selection).unwrap(),serde_json::to_value(before.selection).unwrap());
        assert!(!lease.cancel.cancelled());
        assert!(b.documents.lock().unwrap()[&p.id].pending.contains_key(&prepared.token));
    });
}

#[test]
fn stale_foreign_and_reopened_handles_refuse_even_when_source_bytes_match() {
    fixture(|b,p,root| {
        let old = targets(b,p,0)[0].handle.clone();
        let other_path = root.join("other"); fs::create_dir_all(&other_path).unwrap();
        fs::write(other_path.join("main.tex"),SOURCE).unwrap();
        let other = b.open_project(Some(other_path.join("main.tex").to_string_lossy().into_owned())).unwrap();
        refused(&b.document_source_intent(&other.id,0,&"e".repeat(32),DraftSourceIntent::DeleteParagraphContent { target:old.clone() }).unwrap(),0,0,SourceDraftRefusalReason::TargetUnavailable);
        b.document_source_intent(&p.id,0,&"f".repeat(32),DraftSourceIntent::DeleteParagraphContent { target:old.clone() }).unwrap();
        b.document_history(&p.id,1,false).unwrap();
        refused(&b.document_source_intent(&p.id,2,&"1".repeat(32),DraftSourceIntent::DeleteParagraphContent { target:old.clone() }).unwrap(),2,2,SourceDraftRefusalReason::TargetUnavailable);
        b.close_document_checked(&p.id,2,false).unwrap();
        let reopened = b.open_project(Some(root.join("project/main.tex").to_string_lossy().into_owned())).unwrap();
        refused(&b.document_source_intent(&reopened.id,0,&"2".repeat(32),DraftSourceIntent::DeleteParagraphContent { target:old }).unwrap(),0,0,SourceDraftRefusalReason::TargetUnavailable);
        assert!(matches!(b.document_source_intent_status(&reopened.id,&"f".repeat(32)).unwrap().outcome,SourceDraftOutcome::Unknown));
    });
}

#[test]
fn receipt_payload_conflicts_capacity_and_unknown_lookup_cannot_mutate_source() {
    fixture(|b,p,_| {
        let target = targets(b,p,0)[0].handle.clone();
        let op = "3".repeat(32);
        let no_op = DraftSourceIntent::ReplaceLiteralParagraph { target:target.clone(),text:"Repeated.".into() };
        b.document_source_intent(&p.id,0,&op,no_op.clone()).unwrap();
        assert!(b.document_source_intent(&p.id,0,&op,DraftSourceIntent::DeleteParagraphContent { target:target.clone() }).is_err());
        for n in 1..MAX_OPERATIONS {
            b.document_source_intent(&p.id,0,&format!("{n:032x}"),no_op.clone()).unwrap();
        }
        assert!(b.document_source_intent(&p.id,0,&"4".repeat(32),no_op.clone()).is_err());
        applied(&b.document_source_intent(&p.id,0,&op,no_op).unwrap(),0,0,false);
        assert!(matches!(b.document_source_intent_status(&p.id,&"5".repeat(32)).unwrap().outcome,SourceDraftOutcome::Unknown));
        assert_eq!(b.document_snapshot(&p.id).unwrap().sources["main.tex"],SOURCE);
    });
}

#[test]
fn strict_tagged_request_rejects_extra_fields_invalid_combinations_and_limits() {
    use crate::document_protocol::SourceIntentRequest;
    let request = serde_json::json!({"projectId":"p","revision":0,"operationId":"a".repeat(32),
        "intent":{"kind":"delete_paragraph_content","target":"b".repeat(32)}});
    assert!(serde_json::from_value::<SourceIntentRequest>(request.clone()).is_ok());
    for extra in [serde_json::json!({"kind":"delete_paragraph_content","target":"b".repeat(32),"text":"wrong"}),
        serde_json::json!({"kind":"replace_literal_paragraph","target":"b".repeat(32)}),
        serde_json::json!({"kind":"delete_asset","target":"b".repeat(32)})] {
        let mut invalid=request.clone(); invalid["intent"]=extra;
        assert!(serde_json::from_value::<SourceIntentRequest>(invalid).is_err());
    }
    let mut extra=request; extra["offset"]=0.into();
    assert!(serde_json::from_value::<SourceIntentRequest>(extra).is_err());
    fixture(|b,p,_| {
        let handle=targets(b,p,0)[0].handle.clone();
        for (i,(text,reason)) in [("\n".into(),SourceDraftRefusalReason::ParagraphBreak),(" ".into(),SourceDraftRefusalReason::EmptyLiteral),
            ("\0".into(),SourceDraftRefusalReason::ControlCharacter),("x".repeat(256_001),SourceDraftRefusalReason::LiteralTooLarge)].into_iter().enumerate() {
            let reply=b.document_source_intent(&p.id,0,&format!("{:032x}",600+i),DraftSourceIntent::ReplaceLiteralParagraph { target:handle.clone(),text }).unwrap();
            refused(&reply,0,0,reason);
        }
        assert_eq!(b.document_snapshot(&p.id).unwrap().revision,0);
    });
}

#[cfg(feature = "draft-recovery-tests")]
#[test]
fn recovery_failure_is_uncertain_cached_and_does_not_mutate_canonical_source() {
    fixture(|b,p,root| {
        let handle=targets(b,p,0)[0].handle.clone();
        // Remove the journal through the native test slot, then make its store
        // path unavailable. This is a synthetic I/O failure, not real data loss.
        b.documents.lock().unwrap().get_mut(&p.id).unwrap().protection = Default::default();
        let recovery=root.join("app/.source-recovery");
        let retained=root.join("retained-recovery");
        if recovery.exists() { fs::rename(&recovery,&retained).unwrap(); }
        fs::write(&recovery,"blocked synthetic store").unwrap();
        let op="7".repeat(32);
        let intent=DraftSourceIntent::DeleteParagraphContent { target:handle };
        let reply=b.document_source_intent(&p.id,0,&op,intent.clone()).unwrap();
        assert!(matches!(reply.outcome,SourceDraftOutcome::ProtectionUncertain { from_revision:0,.. }));
        assert_eq!(reply.snapshot.sources["main.tex"],SOURCE);
        assert_eq!(reply.snapshot.revision,0);
        fs::remove_file(&recovery).unwrap();
        if retained.exists() { fs::rename(retained,&recovery).unwrap(); }
        let retry=b.document_source_intent(&p.id,0,&op,intent).unwrap();
        assert!(matches!(retry.outcome,SourceDraftOutcome::ProtectionUncertain { .. }));
        assert_eq!(retry.snapshot.revision,0);
        assert!(b.document_source_intent(&p.id,0,&"0".repeat(32),DraftSourceIntent::DeleteParagraphContent { target:targets(b,p,0)[0].handle.clone() }).is_err());
        assert!(b.document_edit_delta(&p.id,0,"main.tex",vec![],None).is_err());
        assert!(b.document_history(&p.id,0,false).is_err());
        assert!(b.document_profile(&p.id,0,"main.tex".into(),"auto".into()).is_err());
        assert!(b.save_document(&p.id,0).is_err());
        assert!(b.retry_typing_recovery(&p.id,0).is_err());
        assert!(b.close_document_checked(&p.id,0,true).is_err());
        assert!(matches!(b.document_source_intent_status(&p.id,&op).unwrap().outcome,SourceDraftOutcome::ProtectionUncertain { .. }));
    });
}

#[cfg(feature = "draft-recovery-tests")]
#[test]
fn accepted_draft_recovers_exact_shared_history_without_operation_or_visual_authority() {
    let root=std::env::temp_dir().join(format!("texloom-intent-restart-{}",Uuid::new_v4().simple()));
    fs::create_dir_all(root.join("project")).unwrap();
    fs::write(root.join("project/main.tex"),SOURCE).unwrap();
    let backend=Backend::new(root.join("app"));
    let project=backend.open_project(Some(root.join("project/main.tex").to_string_lossy().into_owned())).unwrap();
    let handle=targets(&backend,&project,0)[1].handle.clone();
    let op="8".repeat(32);
    let reply=backend.document_source_intent(&project.id,0,&op,DraftSourceIntent::ReplaceLiteralParagraph { target:handle.clone(),text:"Recovered draft.".into() }).unwrap();
    applied(&reply,0,1,true);
    drop(backend);
    let backend=Backend::new(root.join("app"));
    let inventory=backend.typing_drafts().unwrap();
    assert_eq!(inventory.drafts.len(),1);
    let recovered=backend.open_typing_draft(&inventory.drafts[0].id).unwrap();
    assert_eq!(recovered.sources,reply.snapshot.sources);
    assert!(matches!(backend.document_source_intent_status(&recovered.id,&op).unwrap().outcome,SourceDraftOutcome::Unknown));
    refused(&backend.document_source_intent(&recovered.id,1,&"9".repeat(32),DraftSourceIntent::DeleteParagraphContent { target:handle }).unwrap(),1,1,SourceDraftRefusalReason::TargetUnavailable);
    assert_eq!(backend.document_history(&recovered.id,1,false).unwrap().sources["main.tex"],SOURCE);
    assert_eq!(fs::read_to_string(root.join("project/main.tex")).unwrap(),SOURCE);
    drop(backend);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(feature = "draft-recovery-tests")]
#[test]
fn moved_draft_selection_recovers_with_undo_and_redo() {
    let root = std::env::temp_dir().join(format!("texloom-move-restart-{}", Uuid::new_v4().simple()));
    let input = root.join("project/main.tex");
    fs::create_dir_all(root.join("project")).unwrap();
    fs::write(&input, SOURCE).unwrap();
    let backend = Backend::new(root.join("app"));
    let project = backend.open_project(Some(input.to_string_lossy().into_owned())).unwrap();
    let list = targets(&backend, &project, 0);
    let original = (list[1].end, list[1].start);
    backend.document_selection(&project.id, 0, "main.tex".into(), original.0, original.1, vec![]).unwrap();
    let intent = DraftSourceIntent::MoveAdjacentParagraph {
        target: list[1].handle.clone(),
        neighbor: list[2].handle.clone(),
        position: DraftParagraphPosition::After,
    };
    let reply = backend.document_source_intent(&project.id, 0, &"7".repeat(32), intent).unwrap();
    applied(&reply, 0, 1, true);
    assert_eq!(reply.snapshot.recovery.protected_revision, Some(1));
    let expected = SOURCE.replace("Repeated.\r\n\r\nTail.", "Tail.\r\n\r\nRepeated.");
    let start = EditorProjection::new(&expected).editor_offset(expected.rfind("Repeated.").unwrap()).unwrap();
    let moved = (start + "Repeated.".len(), start);
    let selection = reply.snapshot.selection.unwrap();
    assert_eq!((selection.anchor, selection.head), moved);
    drop(backend);

    let backend = Backend::new(root.join("app"));
    let inventory = backend.typing_drafts().unwrap();
    assert_eq!(inventory.drafts.len(), 1);
    let recovered = backend.open_typing_draft(&inventory.drafts[0].id).unwrap();
    assert_eq!(recovered.sources["main.tex"], expected);
    let snapshot = backend.document_snapshot(&recovered.id).unwrap();
    assert_eq!(snapshot.revision, 1);
    let selection = snapshot.selection.unwrap();
    assert_eq!((selection.anchor, selection.head), moved);
    let undo = backend.document_history(&recovered.id, 1, false).unwrap();
    assert_eq!(undo.sources["main.tex"], SOURCE);
    let selection = undo.selection.unwrap();
    assert_eq!((selection.anchor, selection.head), original);
    let redo = backend.document_history(&recovered.id, 2, true).unwrap();
    assert_eq!(redo.sources["main.tex"], expected);
    let selection = redo.selection.unwrap();
    assert_eq!((selection.anchor, selection.head), moved);
    assert_eq!(fs::read_to_string(&input).unwrap(), SOURCE);
    drop(backend);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn cached_refusal_is_not_replanned_after_later_changes_or_undo_and_payload_conflicts_refuse() {
    fixture(|b,p,_| {
        let target=targets(b,p,0)[1].handle.clone();
        let invalid=DraftSourceIntent::ReplaceLiteralParagraph { target:target.clone(),text:"\n".into() };
        let op="a".repeat(32);
        let first=b.document_source_intent(&p.id,0,&op,invalid.clone()).unwrap();
        refused(&first,0,0,SourceDraftRefusalReason::ParagraphBreak);
        let changed=b.document_source_intent(&p.id,0,&"b".repeat(32),DraftSourceIntent::DeleteParagraphContent { target }).unwrap();
        applied(&changed,0,1,true);
        let old=b.document_source_intent(&p.id,0,&op,invalid.clone()).unwrap();
        assert_eq!(serde_json::to_value(&old.outcome).unwrap(),serde_json::to_value(&first.outcome).unwrap());
        assert_eq!(old.snapshot.revision,1);
        assert_eq!(old.snapshot.sources,changed.snapshot.sources);
        b.document_history(&p.id,1,false).unwrap();
        let after_undo=b.document_source_intent(&p.id,0,&op,invalid).unwrap();
        refused(&after_undo,0,0,SourceDraftRefusalReason::ParagraphBreak);
        assert_eq!(after_undo.snapshot.revision,2);assert!(after_undo.snapshot.can_redo);
        assert_eq!(after_undo.snapshot.sources["main.tex"],SOURCE);
        assert!(b.document_source_intent(&p.id,0,&op,DraftSourceIntent::DeleteParagraphContent { target:"0".repeat(32) }).is_err());
    });
}

#[test]
fn clean_refusals_preserve_selection_redo_pending_visual_candidate_and_running_job() {
    fixture(|b,p,_| {
        let target=targets(b,p,0)[0].handle.clone();
        b.document_source_intent(&p.id,0,&"c".repeat(32),DraftSourceIntent::DeleteParagraphContent { target }).unwrap();
        b.document_history(&p.id,1,false).unwrap();
        let list=targets(b,p,2);
        b.document_selection(&p.id,2,"main.tex".into(),list[1].start,list[1].end,vec![]).unwrap();
        let before=serde_json::to_value(b.document_snapshot(&p.id).unwrap()).unwrap();
        let prepared=b.document_prepare(&p.id,2,BTreeMap::from([("main.tex".into(),SOURCE.replace("Tail.","Other."))])).unwrap();
        let lease=b.scheduler.request_sequence(&p.id,1).unwrap().acquire().unwrap();
        let reply=b.document_source_intent(&p.id,2,&"d".repeat(32),DraftSourceIntent::ReplaceLiteralParagraph { target:list[1].handle.clone(),text:"\n".into() }).unwrap();
        refused(&reply,2,2,SourceDraftRefusalReason::ParagraphBreak);
        assert_eq!(serde_json::to_value(reply.snapshot).unwrap(),before);
        assert!(b.documents.lock().unwrap()[&p.id].pending.contains_key(&prepared.token));
        assert!(!lease.cancel.cancelled());
    });
}

#[test]
fn revision_refusals_bind_the_observed_revision_and_remain_resolvable_at_capacity() {
    fixture(|b,p,_| {
        let target=targets(b,p,0)[0].handle.clone();
        let intent=DraftSourceIntent::DeleteParagraphContent { target };
        for n in 0..MAX_OPERATIONS {
            let reply=b.document_source_intent(&p.id,10,&format!("{:032x}",1000+n),intent.clone()).unwrap();
            refused(&reply,10,0,SourceDraftRefusalReason::RevisionChanged);
        }
        let retry=b.document_source_intent(&p.id,10,&format!("{:032x}",1000),intent.clone()).unwrap();
        refused(&retry,10,0,SourceDraftRefusalReason::RevisionChanged);
        assert!(b.document_source_intent(&p.id,0,&"f".repeat(32),intent).is_err());
        assert_eq!(b.document_snapshot(&p.id).unwrap().revision,0);
        assert!(matches!(b.document_source_intent_status(&p.id,&"f".repeat(32)).unwrap().outcome,SourceDraftOutcome::Unknown));
    });
}

#[cfg(feature = "benchmark")]
#[test]
fn benchmark_reply_ablation_uses_same_source_transaction_and_falls_back_after_cached_history() {
    fixture(|b,p,_| {
        let target=targets(b,p,0)[1].handle.clone();
        let op="a".repeat(32);
        let intent=DraftSourceIntent::DeleteParagraphContent {target};
        let reply=b.benchmark_source_intent_delta(&p.id,0,&op,intent.clone()).unwrap();
        assert!(matches!(reply.outcome,SourceDraftOutcome::SourceDraftApplied {from_revision:0,revision:1,changed:true,..}));
        let SourceDraftCostState::Delta {delta}=reply.state else {panic!("Expected fresh delta")};
        assert_eq!(delta.base_revision,0);assert_eq!(delta.revision,1);assert_eq!(delta.sources.len(),1);
        assert_eq!(delta.sources["main.tex"],b.document_snapshot(&p.id).unwrap().sources["main.tex"]);
        assert_eq!(delta.recovery.protected_revision,Some(1));
        b.document_history(&p.id,1,false).unwrap();
        let old=b.benchmark_source_intent_delta(&p.id,0,&op,intent).unwrap();
        assert!(matches!(old.outcome,SourceDraftOutcome::SourceDraftApplied {from_revision:0,revision:1,..}));
        let SourceDraftCostState::Snapshot {snapshot}=old.state else {panic!("Old receipt requires current full snapshot")};
        assert_eq!(snapshot.revision,2);assert_eq!(snapshot.sources["main.tex"],SOURCE);assert!(snapshot.can_redo);
        let target=targets(b,p,2)[0].handle.clone();
        let refused=b.benchmark_source_intent_delta(&p.id,2,&"b".repeat(32),DraftSourceIntent::ReplaceLiteralParagraph {target,text:"\n".into()}).unwrap();
        assert!(matches!(refused.outcome,SourceDraftOutcome::SourceDraftRefused {reason:SourceDraftRefusalReason::ParagraphBreak,..}));
        let SourceDraftCostState::Delta {delta}=refused.state else {panic!("Unchanged refusal needs metadata only")};
        assert_eq!(delta.revision,2);assert!(delta.sources.is_empty());assert!(delta.can_redo);
    });
}

#[test]
fn included_source_draft_replaces_the_selected_file_and_retains_exact_undo() {
    fixture(|_, _, root| {
        let main = SOURCE.replace("Tail.", "\\input{notes.tex}\r\n\r\nTail.");
        let notes = "\u{feff}  Repeated.\r\n\r\nAnother.\r\n";
        let path = root.join("project/main.tex");
        let included = root.join("project/notes.tex");
        fs::write(&path, &main).unwrap();
        fs::write(&included, notes).unwrap();
        let backend = Backend::new(root.join("included-app")).with_draft_recovery(false);
        let project = backend
            .open_project(Some(path.to_string_lossy().into_owned()))
            .unwrap();
        let main_targets = targets(&backend, &project, 0);
        let candidates = backend
            .document_source_targets(&project.id, 0, "notes.tex")
            .unwrap()
            .targets;
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].text, main_targets[0].text);
        let request = DraftSourceIntent::ReplaceLiteralParagraph {
            target: candidates[0].handle.clone(),
            text: "Updated & retained.".into(),
        };
        let reply = backend
            .document_source_intent(&project.id, 0, &"e".repeat(32), request)
            .unwrap();
        applied(&reply, 0, 1, true);
        assert_eq!(reply.snapshot.sources["main.tex"], main);
        assert_eq!(
            reply.snapshot.sources["notes.tex"],
            notes.replace("Repeated.", "Updated \\& retained.")
        );
        assert_eq!(fs::read(&included).unwrap(), notes.as_bytes());
        let undo = backend.document_history(&project.id, 1, false).unwrap();
        assert_eq!(undo.sources["notes.tex"], notes);
        assert_eq!(fs::read_to_string(path).unwrap(), main);
    });
}
