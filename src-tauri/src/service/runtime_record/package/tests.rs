use super::super::tests::Sandbox;
use super::*;
use serde_json::{json, Value};

struct Portable {
    root: Sandbox,
    exe: std::path::PathBuf,
    pairing: Value,
    verifier: Value,
}

impl Portable {
    fn new() -> Self {
        let root = Sandbox::new();
        let exe = root.0.join("Texloom.exe");
        let folder = root.0.join("verification");
        fs::create_dir(&folder).unwrap();
        fs::write(&exe, b"application").unwrap();
        fs::write(folder.join("pdfium_worker.exe"), b"worker").unwrap();
        fs::write(folder.join("pdfium.dll"), b"library").unwrap();
        fs::write(folder.join("PDFIUM-NOTICE.txt"), b"notice").unwrap();
        let verifier = json!({
            "schema":2, "protocol":PROTOCOL, "pdfium":PDFIUM_VERSION,
            "worker_sha256":Fingerprint::bytes(b"worker").sha256,
            "dll_sha256":Fingerprint::bytes(b"library").sha256,
            "notice_sha256":Fingerprint::bytes(b"notice").sha256,
        });
        let pairing = json!({
            "schema":1, "kind":"desktop_build_pairing_receipt", "status":"complete",
            "trace_enabled":false, "source_head":null, "desktop":Fingerprint::bytes(b"application"),
            "resources":{
                "pdfium_worker.exe":Fingerprint::bytes(b"worker"),
                "pdfium.dll":Fingerprint::bytes(b"library"),
                "PDFIUM-NOTICE.txt":Fingerprint::bytes(b"notice"),
            }
        });
        let mut value = Self {
            root,
            exe,
            pairing,
            verifier,
        };
        value.save_verifier();
        value
    }

    fn save_verifier(&mut self) {
        let bytes = serde_json::to_vec(&self.verifier).unwrap();
        fs::write(
            self.root.0.join("verification/verifier-manifest.json"),
            &bytes,
        )
        .unwrap();
        self.pairing["resources"]["verifier-manifest.json"] = json!(Fingerprint::bytes(&bytes));
        self.save_pairing();
    }

    fn save_pairing(&self) {
        fs::write(
            self.root.0.join("BUILD-RECEIPT.json"),
            self.pairing.to_string(),
        )
        .unwrap();
    }

    fn read(&self) -> Result<Package> {
        Package::read(&self.exe, &self.root.0)
    }
}

#[test]
fn pairing_is_a_local_claim_and_cannot_override_embedded_native_pins() {
    let mut app = Portable::new();
    let first = app.read().unwrap();
    assert_eq!(first.source_head_claim, None);
    assert_eq!(first.check_pins(), Err(Problem::PackageMismatch));
    assert_eq!(
        first.receipt,
        file(&app.root.0.join("BUILD-RECEIPT.json")).unwrap()
    );
    let head = "a".repeat(40);
    app.pairing["source_head"] = json!(head);
    app.pairing["trace_enabled"] = json!(true);
    app.save_pairing();
    let second = app.read().unwrap();
    assert_eq!(second.source_head_claim.as_ref(), Some(&head));
    assert!(second.trace_enabled);
    assert_ne!(first, second);
    app.pairing.as_object_mut().unwrap().remove("source_head");
    app.save_pairing();
    assert_eq!(app.read().unwrap().source_head_claim, None);
    assert_eq!(
        Package::read(&app.exe, &app.root.0.join("verification")),
        Err(Problem::PackageMismatch)
    );
}

#[test]
fn fixed_file_names_sizes_and_bytes_must_match_the_pairing() {
    let app = Portable::new();
    for name in [
        "Texloom.exe",
        "verification/pdfium_worker.exe",
        "verification/pdfium.dll",
        "verification/PDFIUM-NOTICE.txt",
        "verification/verifier-manifest.json",
    ] {
        let path = app.root.0.join(name);
        let mut bytes = fs::read(&path).unwrap();
        bytes[0] ^= 1;
        fs::write(&path, &bytes).unwrap();
        assert_eq!(app.read(), Err(Problem::PackageMismatch));
        bytes[0] ^= 1;
        fs::write(&path, &bytes).unwrap();
    }
    let sidecar = app.root.0.join("BUILD-RECEIPT.json");
    fs::remove_file(&sidecar).unwrap();
    assert_eq!(app.read(), Err(Problem::PackageUnavailable));
    let mut padded = app.pairing.to_string();
    padded.push_str(&" ".repeat(65_537 - padded.len()));
    fs::write(&sidecar, padded).unwrap();
    assert_eq!(app.read(), Err(Problem::PackageMismatch));
}

#[test]
fn malformed_claims_and_unknown_resource_names_are_rejected() {
    let mut app = Portable::new();
    let original = app.pairing.clone();
    for (key, bad) in [
        ("schema", json!(2)),
        ("kind", json!("unrelated")),
        ("status", json!("pending")),
        ("source_head", json!("private file name")),
        ("source_head", json!("z".repeat(40))),
        ("trace_enabled", json!(1)),
    ] {
        app.pairing = original.clone();
        app.pairing[key] = bad;
        app.save_pairing();
        assert_eq!(app.read(), Err(Problem::PackageMismatch));
    }
    app.pairing = original;
    app.pairing["resources"]["../arbitrary.exe"] = json!(Fingerprint::bytes(b"unused"));
    app.save_pairing();
    assert_eq!(app.read(), Err(Problem::PackageMismatch));
}

#[test]
fn matched_sidecar_hash_does_not_override_an_inconsistent_verifier_manifest() {
    let mut app = Portable::new();
    let original = app.verifier.clone();
    for (key, bad) in [
        ("schema", json!(1)),
        ("protocol", json!(PROTOCOL + 1)),
        ("pdfium", json!("unknown")),
        ("worker_sha256", json!("different")),
        ("dll_sha256", json!("different")),
        ("notice_sha256", json!("different")),
    ] {
        app.verifier = original.clone();
        app.verifier[key] = bad;
        app.save_verifier();
        assert_eq!(app.read(), Err(Problem::PackageMismatch));
    }
}
