use super::*;
use serde_json::Value;
#[test]
fn profile_metadata_uses_the_same_recoverable_transaction_and_refuses_other_json(){
    let f=Fixture::new();let mut disk=f.disk();disk.track_project_profile().unwrap();let mut after=f.after();after.insert(crate::project_io::PROFILE.into(),"{\"schema\":1,\"main\":\"main.tex\",\"engine\":\"xelatex\"}".into());
    let result=disk.save_with(&after,|stage|if matches!(stage,Stage::AfterReplace(0)){Err("Injected failure".into())}else{Ok(())});assert!(result.is_err());f.assert_sources(&f.before);assert!(!f.root.join(crate::project_io::PROFILE).exists());
    let transaction=id(&f.root);recover(&f.root,&transaction,true).unwrap();f.assert_sources(&after);
    assert!(file_name("unrelated.json").is_err());assert!(file_name("nested/texloom-project.json").is_err());
}
struct Fixture { root:PathBuf, before:Sources }
impl Fixture {
    fn new()->Self {
        let root=std::env::temp_dir().join(format!("texloom-save-test-{}",identity()));
        fs::create_dir(&root).unwrap();
        let before=BTreeMap::from([("main.tex".into(),"\u{feff}Main \u{1f600}\r\nKeep\r\n".into()),("part.tex".into(),"Part\n".into())]);
        for (name,text) in &before {fs::write(root.join(name),text).unwrap();}
        Self{root:root.canonicalize().unwrap(),before}
    }
    fn disk(&self)->DiskSnapshot {DiskSnapshot::capture(&self.root,&self.before).unwrap()}
    fn after(&self)->Sources {
        let mut after=self.before.clone();after.insert("main.tex".into(),"\u{feff}New \u{1f600}\r\nKeep\r\n".into());
        after.insert("texloom-objects.sty".into(),"Portable style\r\n".into());after
    }
    fn assert_sources(&self,sources:&Sources) {
        for (name,text) in sources {assert_eq!(fs::read(self.root.join(name)).unwrap(),text.as_bytes(),"{name}");}
    }
}
impl Drop for Fixture {fn drop(&mut self){fs::remove_dir_all(&self.root).unwrap();}}
fn id(root:&Path)->String {pending(root).unwrap().into_iter().next().unwrap().id}
fn crash(f:&Fixture)->String {
    let mut disk=f.disk();let after=f.after();
    let interrupted=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||disk.save_with(&after,|s|{
        if matches!(s,Stage::AfterReplace(0)){panic!("simulated process interruption after first replacement")}Ok(())
    })));
    assert!(interrupted.is_err());let id=id(&f.root);
    assert_eq!(pending(&f.root).unwrap()[0].state,SaveState::Committing);id
}

#[test]
fn external_changed_removed_and_new_files_are_conflicts_without_writes() {
    for kind in ["changed","removed","appeared"] {
        let f=Fixture::new();let mut disk=f.disk();let after=f.after();
        let name=if kind=="appeared"{"texloom-objects.sty"}else{"main.tex"};
        if kind=="removed"{fs::remove_file(f.root.join(name)).unwrap();}else{fs::write(f.root.join(name),"EXTERNAL").unwrap();}
        let outcome=disk.save(&after).unwrap();let SaveOutcome::Conflicts(conflicts)=outcome else{panic!("overwrote external source")};
        assert_eq!(conflicts.len(),1);assert_eq!(conflicts[0].kind,kind);assert_eq!(conflicts[0].file,name);
        assert!(!f.root.join(DIRECTORY).exists());
        if kind!="removed"{assert_eq!(fs::read(f.root.join(name)).unwrap(),b"EXTERNAL");}
        assert_eq!(fs::read(f.root.join("part.tex")).unwrap(),b"Part\n");
    }
}
#[test]
fn successful_save_preserves_bytes_and_handles_creation_deletion_and_nested_sources() {
    let f=Fixture::new();let mut disk=f.disk();let mut after=f.after();after.remove("part.tex");
    after.insert("chapters/\u{645}\u{631}\u{62d}\u{628}\u{627}.tex".into(),"\u{645}\u{631}\u{62d}\u{628}\u{627}\n".into());
    fs::write(f.root.join("main.texloom-saving"),b"UNRELATED").unwrap();
    assert!(matches!(disk.save(&after).unwrap(),SaveOutcome::Saved));f.assert_sources(&after);
    assert!(!f.root.join("part.tex").exists());assert_eq!(fs::read(f.root.join("main.texloom-saving")).unwrap(),b"UNRELATED");
    assert!(disk.conflicts(&after).unwrap().is_empty());assert!(pending(&f.root).unwrap().is_empty());
    assert!(matches!(disk.save(&after).unwrap(),SaveOutcome::Saved));
}
#[test]
fn a_failed_multi_file_save_rolls_back_and_retains_the_intended_bytes() {
    let f=Fixture::new();let mut disk=f.disk();let after=f.after();
    assert!(disk.save_with(&after,|s|if matches!(s,Stage::AfterReplace(0)){Err("injected disk/write error".into())}else{Ok(())}).is_err());
    f.assert_sources(&f.before);assert!(!f.root.join("texloom-objects.sty").exists());
    assert!(disk.conflicts(&f.before).unwrap().is_empty());
    let saves=pending(&f.root).unwrap();assert_eq!(saves.len(),1);assert_eq!(saves[0].state,SaveState::RolledBack);
    recover(&f.root,&saves[0].id,true).unwrap();f.assert_sources(&after);assert!(pending(&f.root).unwrap().is_empty());
}
#[test]
fn an_interrupted_save_can_finish_after_all_in_memory_state_is_lost() {
    let f=Fixture::new();let transaction=crash(&f);recover(&f.root,&transaction,true).unwrap();
    f.assert_sources(&f.after());assert!(pending(&f.root).unwrap().is_empty());
}
#[test]
fn an_interrupted_save_can_restore_originals_and_still_keep_the_pending_edit() {
    let f=Fixture::new();let transaction=crash(&f);recover(&f.root,&transaction,false).unwrap();
    f.assert_sources(&f.before);assert!(!f.root.join("texloom-objects.sty").exists());
    assert_eq!(pending(&f.root).unwrap()[0].state,SaveState::RolledBack);
    recover(&f.root,&transaction,true).unwrap();f.assert_sources(&f.after());
}
#[test]
fn external_edits_during_staging_or_recovery_are_never_rolled_over() {
    let f=Fixture::new();let mut disk=f.disk();
    assert!(disk.save_with(&f.after(),|s|{if matches!(s,Stage::Prepared){fs::write(f.root.join("main.tex"),b"EXTERNAL DURING SAVE").unwrap();}Ok(())}).is_err());
    let transaction=id(&f.root);
    assert!(recover(&f.root,&transaction,true).is_err());assert!(recover(&f.root,&transaction,false).is_err());
    assert_eq!(fs::read(f.root.join("main.tex")).unwrap(),b"EXTERNAL DURING SAVE");
    assert_eq!(fs::read(f.root.join("part.tex")).unwrap(),b"Part\n");
    assert!(!f.root.join("texloom-objects.sty").exists());
}
#[test]
fn corrupted_manifest_and_staged_bytes_cannot_authorize_recovery() {
    let f=Fixture::new();let transaction=crash(&f);let directory=f.root.join(DIRECTORY).join(&transaction);
    let manifest=fs::read(directory.join("manifest.json")).unwrap();
    let mut envelope:Value=serde_json::from_slice(&manifest).unwrap();envelope["sha256"]=serde_json::json!("0".repeat(64));
    fs::write(directory.join("manifest.json"),serde_json::to_vec(&envelope).unwrap()).unwrap();
    let original=fs::read(f.root.join("main.tex")).unwrap();assert!(recover(&f.root,&transaction,false).is_err());
    assert_eq!(fs::read(f.root.join("main.tex")).unwrap(),original);
    fs::write(directory.join("manifest.json"),manifest).unwrap();
    fs::write(directory.join("0000.old"),b"CORRUPTED BACKUP").unwrap();
    assert!(recover(&f.root,&transaction,false).is_err());assert_eq!(fs::read(f.root.join("main.tex")).unwrap(),original);
    fs::write(directory.join("0001.new"),b"CORRUPTED STAGED STYLE").unwrap();
    assert!(recover(&f.root,&transaction,true).is_err());assert!(!f.root.join("texloom-objects.sty").exists());
}
#[test]
fn unrecognized_save_folders_and_source_aliases_are_preserved_and_refused() {
    let f=Fixture::new();let mut disk=f.disk();
    for name in ["../outside.tex","nested//alias.tex","C:/outside.tex",".texloom-save/owner.tex"] {
        let mut after=f.after();after.insert(name.into(),"BAD".into());assert!(disk.save(&after).is_err());
    }
    fs::create_dir(f.root.join(DIRECTORY)).unwrap();fs::write(f.root.join(DIRECTORY).join("user-data"),b"KEEP").unwrap();
    assert!(disk.save(&f.after()).is_err());f.assert_sources(&f.before);
    assert_eq!(fs::read(f.root.join(DIRECTORY).join("user-data")).unwrap(),b"KEEP");
}
#[test]
fn two_texloom_instances_cannot_save_the_same_project_concurrently() {
    let f=Fixture::new();let mut one=f.disk();let mut two=f.disk();let after=f.after();
    assert!(matches!(one.save_with(&after,|stage|{
        if matches!(stage,Stage::Prepared){assert!(two.save(&after).is_err());}Ok(())
    }).unwrap(),SaveOutcome::Saved));f.assert_sources(&after);
}
#[test]
fn cleanup_is_flat_and_keeps_unknown_nested_content() {
    let f=Fixture::new();let mut disk=f.disk();let mut kept=None;
    assert!(matches!(disk.save_with(&f.after(),|stage|{
        if matches!(stage,Stage::Prepared){let folder=f.root.join(DIRECTORY).join(id(&f.root)).join("unknown");
            fs::create_dir(&folder).unwrap();fs::write(folder.join("keep"),b"KEEP").unwrap();kept=Some(folder);}
        Ok(())
    }).unwrap(),SaveOutcome::Saved));assert_eq!(fs::read(kept.unwrap().join("keep")).unwrap(),b"KEEP");
}
#[test]
fn a_moved_or_foreign_project_cannot_use_another_projects_journal() {
    let a=Fixture::new();let b=Fixture::new();let transaction=crash(&a);
    let base=journal_base(&b.root).unwrap();let target=base.join(&transaction);fs::create_dir(&target).unwrap();
    fs::copy(a.root.join(DIRECTORY).join(&transaction).join("manifest.json"),target.join("manifest.json")).unwrap();
    assert!(recover(&b.root,&transaction,true).is_err());b.assert_sources(&b.before);
}
#[cfg(windows)]
#[test]
fn a_locked_source_rolls_back_prior_replacements_and_can_be_recovered_after_unlock() {
    use std::os::windows::fs::OpenOptionsExt;
    let f=Fixture::new();let mut disk=f.disk();let mut after=f.after();after.insert("part.tex".into(),"Changed part".into());
    let lock=fs::OpenOptions::new().read(true).share_mode(1).open(f.root.join("part.tex")).unwrap();
    assert!(disk.save(&after).is_err());f.assert_sources(&f.before);let transaction=id(&f.root);drop(lock);
    recover(&f.root,&transaction,true).unwrap();f.assert_sources(&after);
}
#[cfg(unix)]
#[test]
fn symlinked_destinations_and_parents_cannot_escape_the_project() {
    let f=Fixture::new();let outside=Fixture::new();let mut disk=f.disk();
    std::os::unix::fs::symlink(&outside.root,f.root.join("link")).unwrap();
    let mut after=f.after();after.insert("link/main.tex".into(),"OVERWRITE".into());
    assert!(disk.save(&after).is_err());outside.assert_sources(&outside.before);
}

#[test]
fn project_copy_uses_editor_sources_and_keeps_original_external_edits_and_assets() {
    let original=Fixture::new();let parent=Fixture::new();let after=original.after();
    fs::write(original.root.join("main.tex"),b"EXTERNAL VERSION").unwrap();
    fs::write(original.root.join("image.png"),b"PNG BYTES").unwrap();
    let copy=copy_project(&original.root,&after,&parent.root).unwrap();
    for (name,text) in &after {assert_eq!(fs::read(copy.join(name)).unwrap(),text.as_bytes());}
    assert_eq!(fs::read(copy.join("image.png")).unwrap(),b"PNG BYTES");
    assert_eq!(fs::read(original.root.join("main.tex")).unwrap(),b"EXTERNAL VERSION");
    assert!(!copy.join(".texloom-copy-pending").exists());parent.assert_sources(&parent.before);
}
#[test]
fn project_copy_refuses_self_nesting_and_invalid_sources_before_creating_a_copy() {
    let original=Fixture::new();let parent=Fixture::new();let before=fs::read_dir(&parent.root).unwrap().count();
    assert!(copy_project(&original.root,&original.after(),&original.root).is_err());
    let mut invalid=original.after();invalid.insert("../escape.tex".into(),"BAD".into());
    assert!(copy_project(&original.root,&invalid,&parent.root).is_err());
    assert_eq!(fs::read_dir(&parent.root).unwrap().count(),before);original.assert_sources(&original.before);
}
#[test]
fn every_file_replacement_boundary_can_roll_back_and_recover_all_intended_actions() {
    for index in 0..3 {for after_replace in [false,true] {
        let f=Fixture::new();let mut disk=f.disk();let mut after=f.after();after.remove("part.tex");
        let failed=disk.save_with(&after,|stage|{
            let inject=if after_replace {matches!(stage,Stage::AfterReplace(i)if i==index)}
                else {matches!(stage,Stage::BeforeReplace(i)if i==index)};
            if inject {Err("injected replacement failure".into())} else {Ok(())}
        });
        assert!(failed.is_err());f.assert_sources(&f.before);assert!(!f.root.join("texloom-objects.sty").exists());
        recover(&f.root,&id(&f.root),true).unwrap();f.assert_sources(&after);assert!(!f.root.join("part.tex").exists());
    }}
}

#[test]
fn discarding_a_recovery_draft_keeps_all_current_project_files_unchanged() {
    let f=Fixture::new();let transaction=crash(&f);
    let main=fs::read(f.root.join("main.tex")).unwrap();let part=fs::read(f.root.join("part.tex")).unwrap();
    discard_recovery(&f.root,&transaction).unwrap();
    assert_eq!(fs::read(f.root.join("main.tex")).unwrap(),main);
    assert_eq!(fs::read(f.root.join("part.tex")).unwrap(),part);
    assert!(pending(&f.root).unwrap().is_empty());
}
#[test]
fn cleanup_refuses_unexpected_bytes_even_under_a_recognized_backup_filename() {
    let f=Fixture::new();let mut disk=f.disk();let mut directory=None;
    assert!(matches!(disk.save_with(&f.after(),|stage|{
        if matches!(stage,Stage::Complete) {
            let path=f.root.join(DIRECTORY).join(id(&f.root));
            fs::write(path.join("0000.old"),b"UNKNOWN FILE CONTENT").unwrap();directory=Some(path);
        }Ok(())
    }).unwrap(),SaveOutcome::Saved));
    let directory=directory.unwrap();
    assert_eq!(fs::read(directory.join("0000.old")).unwrap(),b"UNKNOWN FILE CONTENT");
    let transaction=directory.file_name().unwrap().to_string_lossy().to_string();
    assert!(discard_recovery(&f.root,&transaction).is_err());
    assert_eq!(fs::read(directory.join("0000.old")).unwrap(),b"UNKNOWN FILE CONTENT");
    f.assert_sources(&f.after());
}

#[test]
fn staged_bytes_survive_undo_copy_and_archive_without_publishing_the_original() {
    let f = Fixture::new();
    let copy_parent = Fixture::new();
    let bytes = b"\x89PNG\r\n\x1a\nsynthetic";
    let name = crate::assets::stage(&f.root, "png", bytes, &identity()).unwrap();
    let mut archived = f.before.clone();
    archived.insert("part.tex".into(), format!("\\includegraphics{{{name}}}\n"));
    let published = f.root.join(&name);
    let staged = crate::assets::staged_files(&f.root, &archived).unwrap();
    assert_eq!(staged[&name], bytes);
    assert!(crate::assets::staged_files(&f.root, &f.before)
        .unwrap()
        .is_empty());
    assert_eq!(
        crate::assets::staged_files(&f.root, &archived).unwrap(),
        staged
    );
    let copy = copy_project(&f.root, &archived, &copy_parent.root).unwrap();
    assert_eq!(fs::read(copy.join(&name)).unwrap(), bytes);
    assert!(!copy.join(".texloom-assets").exists());
    assert!(!published.exists());
    let mut members = staged;
    members.insert("main.tex".into(), archived["part.tex"].as_bytes().to_vec());
    let zip = crate::project_io::archive_bytes(&members).unwrap();
    assert_eq!(
        crate::project_io::read_archive_bytes(&zip).unwrap(),
        members
    );
    members.insert(name.clone(), b"changed".to_vec());
    assert!(crate::project_io::archive_bytes(&members).is_err());
    f.assert_sources(&f.before);
}

#[test]
fn recovery_refuses_changed_shared_assets_and_retains_imports_after_rollback() {
    let f = Fixture::new();
    let mut disk = f.disk();
    let shared = f.root.join("shared.png");
    fs::write(&shared, b"shared bytes").unwrap();
    let bytes = b"\x89PNG\r\n\x1a\nretained";
    let name = crate::assets::stage(&f.root, "png", bytes, &identity()).unwrap();
    let mut after = f.after();
    after.insert("part.tex".into(), format!("\\includegraphics{{{name}}}\n"));
    let result = disk.save_with(&after, |event| {
        if matches!(event, Stage::AfterReplace(0)) {
            Err("injected after first source replacement".into())
        } else {
            Ok(())
        }
    });
    assert!(result.is_err());
    let transaction = id(&f.root);
    f.assert_sources(&f.before);
    assert_eq!(fs::read(f.root.join(&name)).unwrap(), bytes);
    fs::write(&shared, b"external").unwrap();
    assert!(recover(&f.root, &transaction, true).is_err());
    assert_eq!(fs::read(&shared).unwrap(), b"external");
    f.assert_sources(&f.before);
    fs::write(&shared, b"shared bytes").unwrap();
    recover(&f.root, &transaction, true).unwrap();
    f.assert_sources(&after);
    assert_eq!(fs::read(f.root.join(&name)).unwrap(), bytes);
    assert!(pending(&f.root).unwrap().is_empty());
}

#[test]
fn duplicate_import_of_an_already_published_asset_never_recreates_an_external_deletion() {
    let f = Fixture::new();
    let mut disk = f.disk();
    let bytes = b"\x89PNG\r\n\x1a\nalready in the project";
    let name = format!("images/texloom-{}.png", Fingerprint::bytes(bytes).sha256);
    fs::create_dir(f.root.join("images")).unwrap();
    let image = f.root.join(&name);
    fs::write(&image, bytes).unwrap();
    assert_eq!(
        crate::assets::stage(&f.root, "png", bytes, &identity()).unwrap(),
        name
    );
    let mut after = f.after();
    after.insert("part.tex".into(), format!("\\includegraphics{{{name}}}\n"));
    assert!(matches!(disk.save(&after).unwrap(), SaveOutcome::Saved));
    fs::remove_file(&image).unwrap();
    let mut later = after.clone();
    later.insert("main.tex".into(), "Edited again".into());
    assert!(disk.save(&later).is_err());
    assert!(!image.exists());
    assert!(crate::assets::resolve(&f.root, &later).is_err());
    f.assert_sources(&after);
}
