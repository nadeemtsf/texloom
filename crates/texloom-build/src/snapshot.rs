use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};
pub type Result<T> = std::result::Result<T, String>;
const MAX_SNAPSHOT_BYTES: u64 = 60 * 1024 * 1024;
fn fail(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn is_source(path: &Path) -> bool {
    matches!(
        extension(path).as_str(),
        "tex"
            | "sty"
            | "cls"
            | "bib"
            | "bst"
            | "cfg"
            | "def"
            | "clo"
            | "txt"
            | "md"
            | "bbl"
            | "bbx"
            | "cbx"
            | "lbx"
    )
}
pub fn is_asset(path: &Path) -> bool {
    matches!(
        extension(path).as_str(),
        "png" | "jpg" | "jpeg" | "pdf" | "svg" | "eps" | "otf" | "ttf" | "csv"
    )
}
fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
pub fn relative(name: &str) -> Result<PathBuf> {
    let path = PathBuf::from(name);
    if name.is_empty()
        || name.chars().any(|x| matches!(x, '\\' | ':' | '\0'))
        || path.is_absolute()
        || path
            .components()
            .any(|x| !matches!(x, Component::Normal(_)))
        || path
            .components()
            .next()
            .is_some_and(|x| x.as_os_str() == ".out")
    {
        return Err("Invalid snapshot-relative filename".into());
    }
    if path
        .components()
        .collect::<PathBuf>()
        .to_string_lossy()
        .replace('\\', "/")
        != name
    {
        return Err("Aliased snapshot filename".into());
    }
    Ok(path)
}
fn plain_metadata(path: &Path) -> Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path).map_err(fail)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(format!(
                "Reparse-point dependency requires an explicit import: {}",
                path.display()
            ));
        }
    }
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "Symlink dependency requires an explicit import: {}",
            path.display()
        ));
    }
    Ok(metadata)
}
pub fn check_plain(path:&Path)->Result<()> {plain_metadata(path).map(|_| ())}
pub(crate) fn files(root: &Path) -> Result<Vec<PathBuf>> {
    fn visit(root: &Path, dir: &Path, depth: usize, out: &mut Vec<PathBuf>) -> Result<()> {
        if depth > 20 {
            return Err("Project folder nesting exceeds 20 levels".into());
        }
        plain_metadata(dir)?;
        for e in fs::read_dir(dir).map_err(fail)? {
            let e = e.map_err(fail)?;
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.')
                || matches!(name.as_str(), "node_modules" | "target" | "builds")
            {
                continue;
            }
            let path = e.path();
            if plain_metadata(&path)?.is_dir() {
                visit(root, &path, depth + 1, out)?;
            } else if is_source(&path) || is_asset(&path) {
                out.push(path.strip_prefix(root).map_err(fail)?.to_path_buf());
                if out.len() > 600 {
                    return Err("Project exceeds 600 files".into());
                }
            }
        }
        Ok(())
    }
    let mut result = Vec::new();
    visit(root, root, 0, &mut result)?;
    result.sort();
    Ok(result)
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Fingerprint {
    pub bytes: u64,
    pub sha256: String,
}
impl Fingerprint {
    pub fn bytes(bytes: &[u8]) -> Self {
        Self {
            bytes: bytes.len() as u64,
            sha256: format!("{:x}", Sha256::digest(bytes)),
        }
    }
    pub fn file(path: &Path) -> Result<Self> {
        let mut file = fs::File::open(path).map_err(fail)?;
        const LIMIT: u64 = 256 * 1024 * 1024;
        let oversized = || format!("Dependency exceeds 256 MiB: {}", path.display());
        let mut hash = Sha256::new();
        let mut total = 0u64;
        let mut buffer = [0; 64 * 1024];
        loop {
            let n = file.read(&mut buffer).map_err(fail)?;
            if n == 0 {
                break;
            }
            // Small files skip the metadata lookup. The streaming limit still
            // applies if the length is unavailable or changes during the read.
            if total == 0 && n == buffer.len() && file.metadata().is_ok_and(|m| m.len() > LIMIT) {
                return Err(oversized());
            }
            total += n as u64;
            if total > LIMIT {
                return Err(oversized());
            }
            hash.update(&buffer[..n]);
        }
        Ok(Self {
            bytes: total,
            sha256: format!("{:x}", hash.finalize()),
        })
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Dependency {
    pub path: PathBuf,
    pub fingerprint: Fingerprint,
}
impl Dependency {
    pub fn capture(path: &Path) -> Result<Self> {
        let path = path.canonicalize().map_err(fail)?;
        let fingerprint = Fingerprint::file(&path)?;
        Ok(Self { path, fingerprint })
    }
    pub fn verify(&self) -> Result<()> {
        if self.path.canonicalize().map_err(fail)? != self.path
            || Fingerprint::file(&self.path)? != self.fingerprint
        {
            return Err(format!("Build dependency changed: {}", self.path.display()));
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AuxiliaryTool { pub invocation:PathBuf, pub binary:Dependency, pub version:String }
impl AuxiliaryTool {
    pub fn verify(&self)->Result<()> {self.binary.verify()?;if self.invocation.canonicalize().map_err(fail)?!=self.binary.path{return Err("Bibliography tool alias changed".into())}Ok(())}
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Receipt {
    pub schema: u32,
    pub directory: PathBuf,
    pub project_root: PathBuf,
    pub main: String,
    pub inputs: BTreeMap<String, Fingerprint>,
    pub assets: BTreeMap<String, Dependency>,
    pub toolchain_inputs: BTreeMap<PathBuf, Dependency>,
    pub compiler: Dependency,
    #[serde(default)]
    pub auxiliary_tools:BTreeMap<String,AuxiliaryTool>,
    pub invocation: PathBuf,
    pub engine_version: String,
    pub environment: BTreeMap<String, String>,
    pub arguments: Vec<String>,
    pub passes: usize,
    pub outputs: BTreeMap<String, Fingerprint>,
    pub used_project_inputs: BTreeSet<String>,
    pub generated_inputs: BTreeSet<String>,
}
impl Receipt {
    pub fn capture(
        root: &Path,
        directory: &Path,
        main: &str,
        sources: &BTreeMap<String, String>,
        support: &BTreeMap<String, String>,
        compiler: &Path,
    ) -> Result<Self> {
        if !sources.contains_key(main) || !main.ends_with(".tex") {
            return Err("Main .tex source is missing".into());
        }
        if sources.len() > 600 || sources.values().any(|x| x.len() > 4_000_000) {
            return Err("Source limits exceeded".into());
        }
        plain_metadata(root)?;
        let root = root.canonicalize().map_err(fail)?;
        if directory.exists() {
            return Err("Build directory must be new and private".into());
        }
        fs::create_dir_all(directory).map_err(fail)?;
        let directory = directory.canonicalize().map_err(fail)?;
        let mut r = Self {
            schema: 1,
            directory,
            project_root: root.clone(),
            main: main.into(),
            inputs: BTreeMap::new(),
            assets: BTreeMap::new(),
            toolchain_inputs: BTreeMap::new(),
            compiler: Dependency::capture(compiler)?,
            auxiliary_tools:BTreeMap::new(),
            invocation: if compiler.is_absolute() {
                compiler.into()
            } else {
                std::env::current_dir().map_err(fail)?.join(compiler)
            },
            engine_version: String::new(),
            environment: BTreeMap::new(),
            arguments: Vec::new(),
            passes: 0,
            outputs: BTreeMap::new(),
            used_project_inputs: BTreeSet::new(),
            generated_inputs: BTreeSet::new(),
        };
        let mut names = BTreeSet::new();
        let mut bytes = 0u64;
        for (name, text) in sources
            .iter()
            .chain(support.iter().filter(|(n, _)| !sources.contains_key(*n)))
        {
            let path = relative(name)?;
            if !is_source(&path) || !names.insert(name.to_ascii_lowercase()) {
                return Err("Invalid or case-colliding source filename".into());
            }
            bytes += text.len() as u64;
            if bytes > MAX_SNAPSHOT_BYTES {
                return Err("Snapshot exceeds 60 MiB".into());
            }
            r.write_input(name, text.as_bytes())?;
        }
        let imports = crate::assets::resolve(&root, sources)?;
        let mut project_files = files(&root)?;
        for (name, path) in &imports {
            if *path != root.join(name) {
                project_files.push(relative(name)?);
            }
        }
        for file in project_files {
            // The canonical source map defines text membership. Deleted files on disk
            // cannot silently reappear; external source conflict handling is separate.
            if !is_asset(&file) {
                continue;
            }
            let name = file.to_string_lossy().replace('\\', "/");
            if !names.insert(name.to_ascii_lowercase()) {
                return Err("Case-colliding asset filename".into());
            }
            let original = imports.get(&name).cloned().unwrap_or_else(|| root.join(&file));
            let metadata = plain_metadata(&original)?;
            let path = original.canonicalize().map_err(fail)?;
            let remaining = MAX_SNAPSHOT_BYTES - bytes;
            if metadata.len() > remaining {
                return Err("Snapshot exceeds 60 MiB".into());
            }
            let target = r.directory.join(&file);
            fs::create_dir_all(target.parent().ok_or("Missing parent")?).map_err(fail)?;
            let copied = fs::copy(&original, &target).map_err(fail)?;
            if copied > remaining {
                return Err("Snapshot exceeds 60 MiB".into());
            }
            // Start with the bytes supplied to TeX. The final receipt check
            // verifies the frozen copy and the original before TeX can run.
            let fingerprint = Fingerprint::file(&target)?;
            crate::assets::verify_identity(&name, &fingerprint)?;
            if fingerprint.bytes != copied {
                return Err("Asset changed while taking snapshot".into());
            }
            bytes += copied;
            r.inputs.insert(name.clone(), fingerprint.clone());
            r.assets.insert(name, Dependency { path, fingerprint });
        }
        if r.inputs.len() > 600 {
            return Err("Snapshot exceeds 600 inputs".into());
        }
        r.create_output_folders()?;
        r.verify()?;
        Ok(r)
    }
    fn create_output_folders(&self) -> Result<()> {
        let output = self.directory.join(".out");
        fs::create_dir_all(&output).map_err(fail)?;
        for parent in self.inputs.keys().filter_map(|name| Path::new(name).parent()) {
            fs::create_dir_all(output.join(parent)).map_err(fail)?;
        }
        Ok(())
    }
    /// Return an unfinished build to the state it had before its first run.
    pub(crate) fn clear_outputs(&mut self) -> Result<()> {
        fs::remove_dir_all(self.directory.join(".out")).map_err(fail)?;
        self.toolchain_inputs.clear();
        self.used_project_inputs.clear();
        self.generated_inputs.clear();
        self.create_output_folders()
    }
    fn write_input(&mut self, name: &str, bytes: &[u8]) -> Result<()> {
        let path = self.directory.join(relative(name)?);
        fs::create_dir_all(path.parent().ok_or("Missing parent")?).map_err(fail)?;
        fs::write(&path, bytes).map_err(fail)?;
        self.inputs.insert(name.into(), Fingerprint::bytes(bytes));
        Ok(())
    }
    pub fn verify(&self) -> Result<()> {
        self.compiler.verify()?;
        for tool in self.auxiliary_tools.values(){tool.verify()?;}
        if self.invocation.canonicalize().map_err(fail)? != self.compiler.path {
            return Err("Compiler alias changed".into());
        }
        let input_bytes: u128 = self.inputs.values()
            .map(|input| u128::from(input.bytes))
            .sum();
        if input_bytes < 8 * 1024 * 1024 {
            self.verify_frozen_inputs()?;
            return self.verify_remaining_dependencies();
        }
        // Snapshot files and original dependencies can be read independently.
        // Join both checks before returning, retaining the serial error priority.
        std::thread::scope(|scope| {
            let Ok(frozen_inputs) = std::thread::Builder::new()
                .spawn_scoped(scope, || self.verify_frozen_inputs())
            else {
                self.verify_frozen_inputs()?;
                return self.verify_remaining_dependencies();
            };
            let remaining = self.verify_remaining_dependencies();
            frozen_inputs.join().map_err(|_| "Frozen input verification failed")??;
            remaining
        })
    }
    fn verify_frozen_inputs(&self) -> Result<()> {
        for (name, expected) in &self.inputs {
            let path = self.directory.join(relative(name)?);
            plain_metadata(&path)?;
            if Fingerprint::file(&path)? != *expected {
                return Err(format!("Frozen build input changed: {name}"));
            }
        }
        Ok(())
    }
    fn verify_remaining_dependencies(&self) -> Result<()> {
        let mut actual: BTreeSet<_> = files(&self.project_root)?
            .into_iter()
            .filter(|p| is_asset(p))
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .collect();
        for (name, asset) in &self.assets {
            if crate::assets::is_staged(&self.project_root, name, &asset.path) {
                crate::assets::verify_staged(&self.project_root, name, asset)?;
                actual.insert(name.clone());
            }
        }
        if actual != self.assets.keys().cloned().collect() {
            return Err("Project assets were added, removed or renamed during this build".into());
        }
        for (name, asset) in &self.assets {
            if crate::assets::is_staged(&self.project_root, name, &asset.path) {
                continue;
            }
            let original = self.project_root.join(relative(name)?);
            plain_metadata(&original)?;
            if original.canonicalize().map_err(fail)? != asset.path {
                return Err(format!("Asset path changed: {name}"));
            }
            asset.verify()?;
        }
        for dependency in self.toolchain_inputs.values() {
            dependency.verify()?;
        }
        for (name, expected) in &self.outputs {
            if Fingerprint::file(&self.directory.join(name))? != *expected {
                return Err(format!("Build output changed: {name}"));
            }
        }
        Ok(())
    }
    pub fn seal_outputs(&mut self) -> Result<()> {
        self.seal_outputs_with_pdf(None)
    }

    pub(crate) fn seal_outputs_with_pdf(&mut self, delivered_pdf: Option<&[u8]>) -> Result<()> {
        for name in &self.generated_inputs {
            if name == ".out/preview.pdf" && delivered_pdf.is_some() {
                continue;
            }
            self.outputs
                .insert(name.clone(), Fingerprint::file(&self.directory.join(name))?);
        }
        for name in [
            "preview.pdf",
            "preview.synctex.gz",
            "preview.fls",
        ] {
            let output = format!(".out/{name}");
            if let ("preview.pdf", Some(bytes)) = (name, delivered_pdf) {
                // Bind the receipt to what was delivered. Verification still reads the file.
                self.outputs.insert(output, Fingerprint::bytes(bytes));
            } else {
                let path = self.directory.join(&output);
                if path.is_file() {
                    self.outputs.insert(output, Fingerprint::file(&path)?);
                }
            }
        }
        Ok(())
    }
    /// Recorder discovery is followed by another stable full pass. External inputs
    /// must live in the declared toolchain/font roots, not arbitrary user folders.
    pub fn record_inputs(&mut self, fls: &Path, roots: &[PathBuf]) -> Result<bool> {
        // Keep the existing limit both before allocation and while reading,
        // since the file can grow after the metadata lookup.
        const LIMIT: u64 = 4 * 1024 * 1024;
        let missing = || "The engine did not produce its required dependency recorder".to_string();
        let file = fs::File::open(fls).map_err(|_| missing())?;
        let length = file.metadata().map(|metadata| metadata.len()).unwrap_or(0);
        if length > LIMIT {
            return Err("Dependency recorder exceeds 4 MiB".into());
        }
        let mut contents = Vec::with_capacity(length as usize);
        file.take(LIMIT + 1).read_to_end(&mut contents).map_err(|_| missing())?;
        if contents.len() as u64 > LIMIT {
            return Err("Dependency recorder exceeds 4 MiB".into());
        }
        let text = std::str::from_utf8(&contents).map_err(|_| missing())?;
        let roots: Vec<_> = roots.iter().filter_map(|p| p.canonicalize().ok()).collect();
        let mut added = false;
        let mut seen = BTreeSet::new();
        for line in text.lines() {
            let Some(name) = line.strip_prefix("INPUT ") else {
                continue;
            };
            let name = name.trim().trim_matches('"');
            if matches!(name, "/dev/null" | "NUL" | "nul") || !seen.insert(name) {
                continue;
            }
            let p = PathBuf::from(name);
            let path = if p.is_absolute() {
                p
            } else {
                self.directory.join(p)
            };
            let path = path
                .canonicalize()
                .map_err(|e| format!("Recorded input unavailable: {name}: {e}"))?;
            if path.starts_with(self.directory.join(".out")) {
                self.generated_inputs.insert(
                    path.strip_prefix(&self.directory)
                        .map_err(fail)?
                        .to_string_lossy()
                        .replace('\\', "/"),
                );
                continue;
            }
            if let Ok(file) = path.strip_prefix(&self.directory) {
                let name = file.to_string_lossy().replace('\\', "/");
                if !self.inputs.contains_key(&name) {
                    return Err(format!(
                        "Untracked input created inside the snapshot: {name}"
                    ));
                }
                self.used_project_inputs.insert(name);
                continue;
            }
            if !roots.iter().any(|root| path.starts_with(root)) {
                return Err(format!(
                    "External dependency must be imported into the project: {}",
                    path.display()
                ));
            }
            if !self.toolchain_inputs.contains_key(&path) {
                self.toolchain_inputs
                    .insert(path.clone(), Dependency::capture(&path)?);
                added = true;
                if self.toolchain_inputs.len() > 5000 {
                    return Err("Too many toolchain dependencies".into());
                }
            }
        }
        Ok(added)
    }
    pub fn persist(&self) -> Result<()> {
        fs::write(
            self.directory.join("texloom-build-manifest.json"),
            serde_json::to_vec_pretty(self).map_err(fail)?,
        )
        .map_err(fail)
    }
}
pub fn toolchain_roots(compiler: &Path) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(parent) = compiler.parent() {
        roots.push(parent.into());
    }
    for ancestor in compiler.ancestors().skip(1) {
        if ancestor.file_name().is_some_and(|x| {
            ["miktex", "texlive"].contains(&x.to_string_lossy().to_ascii_lowercase().as_str())
        }) {
            roots.push(ancestor.into());
        }
    }
    #[cfg(windows)]
    {
        for var in ["APPDATA", "LOCALAPPDATA", "ProgramData"] {
            if let Some(root) = std::env::var_os(var) {
                roots.push(PathBuf::from(root).join("MiKTeX"));
            }
        }
        if let Some(root) = std::env::var_os("WINDIR") {
            roots.push(PathBuf::from(root).join("Fonts"));
        }
        if let Some(root) = std::env::var_os("LOCALAPPDATA") {
            roots.push(PathBuf::from(root).join("Microsoft/Windows/Fonts"));
        }
    }
    #[cfg(unix)]
    {
        roots.extend(
            [
                "/usr/share/texlive",
                "/usr/share/texmf",
                "/var/lib/texmf",
                "/etc/texmf",
                "/usr/share/fonts",
                "/usr/local/share/fonts",
                "/etc/fonts",
                "/usr/share/fontconfig",
                "/var/cache/fontconfig",
            ]
            .map(PathBuf::from),
        );
        if let Some(home) = std::env::var_os("HOME") {
            let home = PathBuf::from(home);
            roots.extend([
                home.join("texmf"),
                home.join(".cache/fontconfig"),
                home.join(".cache/texlive"),
            ]);
            if let Ok(entries) = fs::read_dir(&home) {
                for e in entries.flatten() {
                    let n = e.file_name().to_string_lossy().into_owned();
                    if n.strip_prefix(".texlive").is_some_and(|year| {
                        year.len() == 4 && year.bytes().all(|b| b.is_ascii_digit())
                    }) {
                        roots.push(e.path());
                    }
                }
            }
        }
    }
    roots
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn miktex_installation_root_includes_packages_beside_the_inner_miktex_folder() {
        let roots = toolchain_roots(Path::new("C:/Programs/MiKTeX/miktex/bin/x64/pdflatex.exe"));
        assert!(roots.contains(&PathBuf::from("C:/Programs/MiKTeX")));
    }

    #[test]
    fn large_receipts_check_frozen_files_and_original_assets_in_serial_error_order() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let root = std::env::temp_dir().join(format!(
            "texloom-receipt-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos(),
        ));
        fs::create_dir(&root).unwrap();
        let project = root.join("project");
        fs::create_dir(&project).unwrap();
        let original = project.join("image.png");
        let asset = fs::File::create(&original).unwrap();
        asset.set_len(8 * 1024 * 1024).unwrap();
        drop(asset);
        let compiler = root.join("engine");
        fs::write(&compiler, b"compiler fixture").unwrap();
        let receipt = Receipt::capture(
            &project,
            &root.join("build"),
            "main.tex",
            &BTreeMap::from([("main.tex".into(), "fixture".into())]),
            &BTreeMap::new(),
            &compiler,
        )
        .unwrap();
        let frozen = receipt.directory.join("main.tex");
        receipt.verify().unwrap();

        fs::write(&original, b"changed asset").unwrap();
        assert!(receipt.verify().unwrap_err().starts_with("Build dependency changed:"));
        fs::write(&frozen, b"changed input").unwrap();
        assert_eq!(receipt.verify().unwrap_err(), "Frozen build input changed: main.tex");
        fs::write(&frozen, b"fixture").unwrap();
        fs::copy(receipt.directory.join("image.png"), &original).unwrap();
        receipt.verify().unwrap();

        for path in [original, compiler, frozen, receipt.directory.join("image.png")] {
            fs::remove_file(path).unwrap();
        }
        for path in [receipt.directory.join(".out"), receipt.directory, project, root] {
            fs::remove_dir(path).unwrap();
        }
    }
}
