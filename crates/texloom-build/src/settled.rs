//! Start a build from the files that an earlier build of the same project left
//! settled. One run is enough when it reads those files, writes every one of
//! them again unchanged and needs no dependency that was not already hashed.
use crate::{
    engine::probe_environment,
    snapshot::{self, Dependency, Receipt},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

const MAX_FILES: usize = 600;
const MAX_BYTES: u64 = 16 * 1024 * 1024;
/// Results and logs. TeX does not read these back on a later pass.
const RESULTS: [&str; 4] = ["preview.pdf", "preview.log", "preview.fls", "preview.synctex.gz"];

type Files = BTreeMap<String, Vec<u8>>;

pub struct Settled {
    files: Files,
    toolchain_inputs: BTreeMap<PathBuf, Dependency>,
    project_root: PathBuf,
    main: String,
    invocation: PathBuf,
    compiler: Dependency,
    environment: BTreeMap<String, String>,
    arguments: Vec<String>,
    pub(crate) version: String,
    pub(crate) miktex: bool,
    pub(crate) runtime: String,
}

impl Settled {
    /// Copy the settled files of a completed, eligible build. Returns nothing
    /// for a build with a bibliography or with an input this cannot carry over.
    pub fn capture(receipt: &Receipt) -> Option<Self> {
        if !receipt.auxiliary_tools.is_empty() {
            return None;
        }
        let files = files(&receipt.directory.join(".out")).ok()??;
        let carried = |name: &String| {
            name.strip_prefix(".out/").is_some_and(|name| files.contains_key(name))
        };
        if !receipt.generated_inputs.iter().all(carried) {
            return None;
        }
        Some(Self {
            files,
            toolchain_inputs: receipt.toolchain_inputs.clone(),
            project_root: receipt.project_root.clone(),
            main: receipt.main.clone(),
            invocation: receipt.invocation.clone(),
            compiler: receipt.compiler.clone(),
            environment: probe_environment(&receipt.environment),
            arguments: receipt.arguments.clone(),
            version: receipt.engine_version.clone(),
            miktex: receipt.arguments.iter().any(|argument| argument == "--disable-installer"),
            runtime: crate::engine::runtime_banner(&receipt.directory)?,
        })
    }

    pub(crate) fn matches(&self, receipt: &Receipt) -> bool {
        self.project_root == receipt.project_root
            && self.main == receipt.main
            && self.invocation == receipt.invocation
            && self.compiler.path == receipt.compiler.path
            && self.compiler.fingerprint == receipt.compiler.fingerprint
            && self.environment == probe_environment(&receipt.environment)
    }

    pub(crate) fn same_arguments(&self, arguments: &[String]) -> bool {
        self.arguments == arguments
    }

    /// Hash the known dependencies before the first run, as a second pass would.
    pub(crate) fn restore(&self, receipt: &mut Receipt) -> Result<(), String> {
        let out = receipt.directory.join(".out");
        for (name, bytes) in &self.files {
            let path = out.join(name);
            fs::create_dir_all(path.parent().ok_or("Missing parent")?).map_err(|e| e.to_string())?;
            fs::write(path, bytes).map_err(|e| e.to_string())?;
        }
        receipt.toolchain_inputs = self.toolchain_inputs.clone();
        receipt.verify()
    }

    /// A file that this source no longer writes would stay behind and could
    /// still be read. That build has to start again from an empty folder.
    pub(crate) fn all_rewritten(&self, directory: &Path) -> Result<bool, String> {
        let out = directory.join(".out");
        let recorder = fs::read_to_string(out.join("preview.fls")).map_err(|e| e.to_string())?;
        let written: BTreeSet<_> = recorder.lines()
            .filter_map(|line| line.strip_prefix("OUTPUT "))
            .collect::<BTreeSet<_>>().into_iter()
            .filter_map(|name| directory.join(name.trim().trim_matches('"')).canonicalize().ok())
            .collect();
        Ok(self.files.keys().all(|name| {
            out.join(name).canonicalize().is_ok_and(|path| written.contains(&path))
        }))
    }

    pub(crate) fn unchanged(&self, directory: &Path) -> Result<bool, String> {
        Ok(files(&directory.join(".out"))?.as_ref() == Some(&self.files))
    }
}

/// Every file a later pass could read, or nothing if they exceed the limits.
fn files(root: &Path) -> Result<Option<Files>, String> {
    fn visit(root: &Path, directory: &Path, bytes: &mut u64, files: &mut Files) -> Result<bool, String> {
        for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            snapshot::check_plain(&path)?;
            if path.is_dir() {
                if !visit(root, &path, bytes, files)? {
                    return Ok(false);
                }
                continue;
            }
            let Some(name) = path.strip_prefix(root).ok().and_then(Path::to_str) else {
                return Ok(false);
            };
            let name = name.replace('\\', "/");
            if RESULTS.contains(&name.as_str()) {
                continue;
            }
            *bytes += fs::metadata(&path).map_err(|e| e.to_string())?.len();
            if *bytes > MAX_BYTES || files.len() == MAX_FILES {
                return Ok(false);
            }
            files.insert(name, fs::read(&path).map_err(|e| e.to_string())?);
        }
        Ok(true)
    }
    let (mut files, mut bytes) = (Files::new(), 0);
    Ok(visit(root, root, &mut bytes, &mut files)?.then_some(files))
}
