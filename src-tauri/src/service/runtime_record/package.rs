//! Read the portable pairing receipt as a claim about fixed local files.
//! The app's embedded pins remain authoritative for the native verifier.
#[cfg(test)]
mod tests;

use super::{Problem, Result};
use serde::{Deserialize, Serialize};
use std::{env, fs, io::Read, path::Path};
use texloom_build::{
    inspection_worker::{DLL_SHA256, PDFIUM_VERSION, PROTOCOL},
    snapshot::{self, Fingerprint},
};

#[derive(Deserialize)]
struct Pairing {
    schema: u32,
    kind: String,
    status: String,
    source_head: Option<String>,
    trace_enabled: bool,
    desktop: Fingerprint,
    resources: Resources,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Resources {
    #[serde(rename = "PDFIUM-NOTICE.txt")]
    notice: Fingerprint,
    #[serde(rename = "pdfium.dll")]
    library: Fingerprint,
    #[serde(rename = "pdfium_worker.exe")]
    worker: Fingerprint,
    #[serde(rename = "verifier-manifest.json")]
    manifest: Fingerprint,
}

#[derive(Deserialize)]
struct Verifier {
    schema: u32,
    protocol: u32,
    pdfium: String,
    worker_sha256: String,
    dll_sha256: String,
    notice_sha256: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub(super) struct Package {
    pub(super) desktop: Fingerprint,
    pub(super) receipt: Fingerprint,
    resources: Resources,
    // Staged builds have no source head. Only an external check can bind
    // them to the staged tree and matching archive.
    source_head_claim: Option<String>,
    trace_enabled: bool,
}

fn plain(path: &Path) -> Result<()> {
    snapshot::check_plain(path).map_err(|_| Problem::PackageUnavailable)
}

fn file(path: &Path) -> Result<Fingerprint> {
    plain(path)?;
    Fingerprint::file(path).map_err(|_| Problem::PackageUnavailable)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<(T, Fingerprint)> {
    plain(path)?;
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| Problem::PackageUnavailable)?
        .take(65_537)
        .read_to_end(&mut bytes)
        .map_err(|_| Problem::PackageUnavailable)?;
    if bytes.len() > 65_536 {
        return Err(Problem::PackageMismatch);
    }
    let value = serde_json::from_slice(&bytes).map_err(|_| Problem::PackageMismatch)?;
    Ok((value, Fingerprint::bytes(&bytes)))
}

impl Package {
    pub(super) fn capture(resources: &Path) -> Result<Self> {
        let executable = env::current_exe().map_err(|_| Problem::PackageUnavailable)?;
        let package = Self::read(&executable, resources)?;
        package.check_pins()?;
        Ok(package)
    }

    fn check_pins(&self) -> Result<()> {
        if self.resources.library.sha256 != DLL_SHA256
            || option_env!("TEXLOOM_WORKER_SHA256") != Some(self.resources.worker.sha256.as_str())
        {
            return Err(Problem::PackageMismatch);
        }
        Ok(())
    }

    fn read(executable: &Path, resources: &Path) -> Result<Self> {
        let root = executable.parent().ok_or(Problem::PackageUnavailable)?;
        plain(root)?;
        plain(resources)?;
        let canonical = |path: &Path| path.canonicalize().map_err(|_| Problem::PackageUnavailable);
        if canonical(root)? != canonical(resources)? {
            return Err(Problem::PackageMismatch);
        }
        let (pairing, receipt) = read_json::<Pairing>(&root.join("BUILD-RECEIPT.json"))?;
        if pairing.schema != 1
            || pairing.kind != "desktop_build_pairing_receipt"
            || pairing.status != "complete"
            || pairing.source_head.as_ref().is_some_and(|head| {
                !matches!(head.len(), 40 | 64) || !head.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
            || file(executable)? != pairing.desktop
        {
            return Err(Problem::PackageMismatch);
        }

        let folder = root.join("verification");
        plain(&folder)?;
        let (manifest, digest) = read_json::<Verifier>(&folder.join("verifier-manifest.json"))?;
        let expected = &pairing.resources;
        if digest != expected.manifest
            || manifest.schema != 2
            || manifest.protocol != PROTOCOL
            || manifest.pdfium != PDFIUM_VERSION
            || manifest.dll_sha256 != expected.library.sha256
            || manifest.worker_sha256 != expected.worker.sha256
            || manifest.notice_sha256 != expected.notice.sha256
            || file(&folder.join("pdfium_worker.exe"))? != expected.worker
            || file(&folder.join("pdfium.dll"))? != expected.library
            || file(&folder.join("PDFIUM-NOTICE.txt"))? != expected.notice
        {
            return Err(Problem::PackageMismatch);
        }
        Ok(Self {
            desktop: pairing.desktop,
            receipt,
            resources: pairing.resources,
            source_head_claim: pairing.source_head,
            trace_enabled: pairing.trace_enabled,
        })
    }
}
