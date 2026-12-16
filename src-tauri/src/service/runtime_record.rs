//! Optional native-only identity record for a private portable run. This
//! records observations, never an evaluation freeze or approval. Keep the
//! bounded records apart from prunable build workspaces. No IPC access.
mod attempt;
mod fonts;
mod package;
#[cfg(test)]
mod tests;

pub(super) use attempt::{Attempt, Stage};
use package::Package;
use serde::Serialize;
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{atomic::AtomicU64, Mutex},
};
use texloom_build::{
    engine::Outcome,
    scheduler::Cancellation,
    snapshot::{self, Fingerprint},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Problem {
    PackageUnavailable,
    PackageMismatch,
    PackageChanged,
    VerifierUnavailable,
    BuildChanged,
    UnsupportedEngine,
    FontInputChanged,
    Cancelled,
}

type Result<T> = std::result::Result<T, Problem>;

pub(super) struct Recorder {
    directory: PathBuf,
    next: AtomicU64,
    remaining: Mutex<usize>,
    resources: PathBuf,
    startup: Result<Package>,
    webview: Option<String>,
}

#[derive(Serialize)]
struct Record<'a> {
    schema: u8,
    kind: &'static str,
    freeze: &'static str,
    desktop_version: &'static str,
    os: &'static str,
    arch: &'static str,
    windows_version: Option<WindowsVersion>,
    installed_webview_version: Option<&'a str>,
    package: &'a Package,
    #[serde(flatten)]
    build: BuildRecord<'a>,
}

#[derive(Serialize)]
struct BuildRecord<'a> {
    inputs: Fingerprint,
    compiler_environment: Fingerprint,
    engine_banner: Fingerprint,
    support: Support<'a>,
    pdf: Option<&'a Fingerprint>,
    build_manifest: Fingerprint,
    compiler: &'a Fingerprint,
    engine: &'static str,
    version_numbers: Vec<&'a str>,
    fonts: Vec<fonts::Font>,
    eligible: bool,
    converged: bool,
}

// The same bytes can come from a project or from the app's fallback.
// Neither origin implies permission to migrate a saved support file.
#[derive(Serialize)]
struct Support<'a> {
    fingerprint: &'a Fingerprint,
    in_sources: bool,
    recorded_as_used: bool,
}

#[derive(Serialize)]
struct WindowsVersion {
    major: u32,
    minor: u32,
    build: u32,
}

fn windows_version() -> Option<WindowsVersion> {
    #[cfg(windows)]
    {
        let version = windows_version::OsVersion::current();
        (version.build > 0).then_some(WindowsVersion {
            major: version.major,
            minor: version.minor,
            build: version.build,
        })
    }
    #[cfg(not(windows))]
    {
        None
    }
}

impl Recorder {
    pub(super) fn opt_in(root: &Path, resources: &Path, verifier_ready: bool) -> Option<Self> {
        let flag = env::var_os("TEXLOOM_RECORD_RUNTIME");
        let directory = session_directory(flag.as_deref(), root)?;
        let startup = if verifier_ready {
            Package::capture(resources)
        } else {
            Err(Problem::VerifierUnavailable)
        };
        let webview = tauri::webview_version()
            .ok()
            .filter(|value| dotted_number(value));
        Some(Self {
            directory,
            next: AtomicU64::new(1),
            remaining: Mutex::new(16 * 1024 * 1024),
            resources: resources.into(),
            startup,
            webview,
        })
    }

    pub(super) fn record(
        &self,
        id: &str,
        output: &Outcome,
        engine: &str,
        support_in_sources: bool,
        cancel: &Cancellation,
    ) {
        if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) || cancel.cancelled()
        {
            return;
        }
        let data = match self.capture(output, engine, support_in_sources, cancel) {
            Ok(record) => serde_json::to_vec_pretty(&record),
            Err(problem) => serde_json::to_vec_pretty(&serde_json::json!({
                "schema": 1, "kind": "runtime_record_unavailable", "reason": problem,
                "freeze": "not_frozen"
            })),
        };
        if let Ok(bytes) = data {
            if !cancel.cancelled() {
                self.write(&format!("{id}.json"), &bytes);
            }
        }
    }

    fn write(&self, name: &str, data: &[u8]) {
        if snapshot::check_plain(&self.directory).is_err()
            || self.directory.canonicalize().ok().as_ref() != Some(&self.directory)
        {
            return;
        }
        // A new opt-in launch owns its own directory. Stop recording at
        // the cap rather than evicting evidence from this or a prior run.
        let Ok(mut remaining) = self.remaining.lock() else {
            return;
        };
        let charge = data.len().max(4096);
        if charge > *remaining {
            return;
        }
        let path = self.directory.join(name);
        // Evidence failures never turn an otherwise valid compile into an
        // error. Missing or partial records are unavailable to reviewers.
        if let Ok(mut file) = fs::File::create_new(path) {
            *remaining -= charge;
            if file.write_all(data).is_ok() {
                let _ = file.sync_data();
            }
        }
    }

    fn capture<'a>(
        &'a self,
        output: &'a Outcome,
        engine: &str,
        support_in_sources: bool,
        cancel: &Cancellation,
    ) -> Result<Record<'a>> {
        let package = self.startup.as_ref().map_err(|problem| *problem)?;
        let build = BuildRecord::capture(output, engine, support_in_sources, cancel)?;
        if &Package::capture(&self.resources)? != package {
            return Err(Problem::PackageChanged);
        }
        Ok(Record {
            schema: 1,
            kind: if output.ok {
                "portable_runtime_record"
            } else {
                "portable_runtime_failure"
            },
            freeze: "not_frozen",
            desktop_version: env!("CARGO_PKG_VERSION"),
            os: env::consts::OS,
            arch: env::consts::ARCH,
            windows_version: windows_version(),
            installed_webview_version: self.webview.as_deref(),
            package,
            build,
        })
    }
}

fn session_directory(flag: Option<&std::ffi::OsStr>, root: &Path) -> Option<PathBuf> {
    if flag != Some(std::ffi::OsStr::new("1")) {
        return None;
    }
    snapshot::check_plain(root).ok()?;
    let directory = root
        .canonicalize()
        .ok()?
        .join(format!("runtime-records-{}", uuid::Uuid::new_v4().simple()));
    fs::create_dir(&directory).ok()?;
    Some(directory)
}

impl<'a> BuildRecord<'a> {
    fn capture(
        output: &'a Outcome,
        engine: &str,
        support_in_sources: bool,
        cancel: &Cancellation,
    ) -> Result<Self> {
        let engine = match engine {
            "pdflatex" => "pdflatex",
            "xelatex" => "xelatex",
            "lualatex" => "lualatex",
            _ => return Err(Problem::UnsupportedEngine),
        };
        let receipt = &output.receipt;
        let manifest = receipt.directory.join("texloom-build-manifest.json");
        let bytes = serde_json::to_vec_pretty(receipt).map_err(|_| Problem::BuildChanged)?;
        let build_manifest = Fingerprint::bytes(&bytes);
        snapshot::check_plain(&manifest).map_err(|_| Problem::BuildChanged)?;
        if Fingerprint::file(&manifest).map_err(|_| Problem::BuildChanged)? != build_manifest {
            return Err(Problem::BuildChanged);
        }
        let pdf = if output.ok {
            let fingerprint = receipt
                .outputs
                .get(".out/preview.pdf")
                .ok_or(Problem::BuildChanged)?;
            if output.pdf.is_empty() || Fingerprint::bytes(&output.pdf) != *fingerprint {
                return Err(Problem::BuildChanged);
            }
            Some(fingerprint)
        } else {
            // An interrupted pass may leave a PDF on disk. Only a PDF
            // returned to the editor is a delivered output.
            if !output.pdf.is_empty() || output.eligible {
                return Err(Problem::BuildChanged);
            }
            None
        };
        let support = super::OBJECT_STYLE_FILE;
        let fingerprint = receipt.inputs.get(support).ok_or(Problem::BuildChanged)?;
        let fonts = fonts::collect(receipt, cancel)?;
        if cancel.cancelled() {
            return Err(Problem::Cancelled);
        }
        receipt.verify().map_err(|_| Problem::BuildChanged)?;
        // The full banner belongs to the bound local manifest. Keep only
        // bounded numeric versions here, never arbitrary tool output.
        let version_numbers = receipt
            .engine_version
            .lines()
            .next()
            .unwrap_or_default()
            .split(|ch: char| !ch.is_ascii_digit() && ch != '.')
            .filter(|part| dotted_number(part))
            .take(8)
            .collect();
        Ok(Self {
            inputs: map_digest(&receipt.inputs)?,
            compiler_environment: map_digest(&receipt.environment)?,
            engine_banner: Fingerprint::bytes(receipt.engine_version.as_bytes()),
            support: Support {
                fingerprint,
                in_sources: support_in_sources,
                recorded_as_used: receipt.used_project_inputs.contains(support),
            },
            pdf,
            build_manifest,
            compiler: &receipt.compiler.fingerprint,
            engine,
            version_numbers,
            fonts,
            eligible: output.eligible,
            converged: output.converged,
        })
    }
}

// Compact, key-ordered JSON binds the names and values without retaining
// project filenames, environment overrides or workspace paths in the record.
fn map_digest<T: Serialize>(map: &std::collections::BTreeMap<String, T>) -> Result<Fingerprint> {
    let bytes = serde_json::to_vec(map).map_err(|_| Problem::BuildChanged)?;
    Ok(Fingerprint::bytes(&bytes))
}

fn dotted_number(value: &str) -> bool {
    value.len() <= 48
        && value.contains('.')
        && value
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}
