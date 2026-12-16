//! Immutable image imports. A source path contains the full content identity,
//! so history and draft records need no parallel mutable asset table.
use crate::snapshot::{check_plain, Fingerprint, Result};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};

const PREFIX: &str = "images/texloom-";
const STORE: &str = ".texloom-assets";
const MAX_IMAGE: u64 = 20 * 1024 * 1024;
const MAX_BYTES: u64 = 60 * 1024 * 1024;
type Sources = BTreeMap<String, String>;

fn fail(error: std::io::Error) -> String {
    format!("Image storage: {error}")
}

fn digest(name: &str) -> Option<&str> {
    let (hash, extension) = name.strip_prefix(PREFIX)?.split_once('.')?;
    (hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        && matches!(extension, "png" | "jpg" | "jpeg" | "pdf"))
    .then_some(hash)
}

pub fn owned(name: &str) -> bool {
    digest(name).is_some()
}

pub(crate) fn verify_identity(name: &str, fingerprint: &Fingerprint) -> Result<()> {
    if digest(name).is_some_and(|hash| hash != fingerprint.sha256) {
        return Err(format!("Image content changed: {name}"));
    }
    Ok(())
}

pub(crate) fn is_staged(root: &Path, name: &str, path: &Path) -> bool {
    owned(name) && staged(root, name) == path
}

pub(crate) fn verify_staged(
    root: &Path,
    name: &str,
    asset: &crate::snapshot::Dependency,
) -> Result<()> {
    directory(&root.join(STORE), false)?;
    check_plain(&asset.path)?;
    verify_identity(name, &asset.fingerprint)?;
    asset.verify()?;
    let published = root.join(name);
    if published.try_exists().map_err(fail)? {
        directory(&root.join("images"), false)?;
        read_image(&published, name)?;
    } else if asset
        .path
        .with_extension("saved")
        .try_exists()
        .map_err(fail)?
    {
        return Err(format!("A published image was removed: {name}"));
    }
    Ok(())
}

/// Pin even unrecognized or shared assets during a multi-file Save. The
/// manifest is compared to a fresh directory walk, never used to choose a
/// path to overwrite or delete.
pub(crate) fn inventory(root: &Path) -> Result<BTreeMap<String, Fingerprint>> {
    let mut files = BTreeMap::new();
    let mut total = 0;
    for path in crate::snapshot::files(root)? {
        if crate::snapshot::is_asset(&path) {
            let name = path.to_string_lossy().replace('\\', "/");
            let fingerprint = Fingerprint::file(&root.join(path))?;
            total += fingerprint.bytes;
            if total > MAX_BYTES {
                return Err("Project assets exceed 60 MiB".into());
            }
            verify_identity(&name, &fingerprint)?;
            files.insert(name, fingerprint);
        }
    }
    Ok(files)
}

// Deliberately count literal paths in macro definitions and comments too.
// Absence from this set is never evidence that a file can be deleted.
fn references(sources: &Sources) -> Result<BTreeSet<String>> {
    let mut names = BTreeSet::new();
    for source in sources.values() {
        for (at, _) in source.match_indices(PREFIX) {
            let rest = &source[at..];
            for length in [PREFIX.len() + 69, PREFIX.len() + 68] {
                if let Some(name) = rest.get(..length).filter(|name| owned(name)) {
                    if rest
                        .as_bytes()
                        .get(length)
                        .is_some_and(|b| b.is_ascii_alphanumeric())
                    {
                        continue;
                    }
                    names.insert(name.to_string());
                    if names.len() > 600 {
                        return Err("Too many referenced images".into());
                    }
                    break;
                }
            }
        }
    }
    Ok(names)
}

fn directory(path: &Path, create: bool) -> Result<()> {
    if create && !path.try_exists().map_err(fail)? {
        fs::create_dir(path).map_err(fail)?;
    }
    check_plain(path)?;
    if !path.is_dir() {
        return Err("Image storage must be a plain directory".into());
    }
    Ok(())
}

fn staged(root: &Path, name: &str) -> PathBuf {
    root.join(STORE)
        .join(format!("{}.blob", &name[PREFIX.len()..]))
}

fn read_image(path: &Path, name: &str) -> Result<Vec<u8>> {
    check_plain(path)?;
    if !path.is_file() {
        return Err(format!("Expected a regular image file: {name}"));
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(fail)?
        .take(MAX_IMAGE + 1)
        .read_to_end(&mut bytes)
        .map_err(fail)?;
    if bytes.len() as u64 > MAX_IMAGE
        || digest(name) != Some(Fingerprint::bytes(&bytes).sha256.as_str())
    {
        return Err(format!(
            "Image content changed: {name}. Restore the original or import a new image."
        ));
    }
    Ok(bytes)
}

// Never publish a partial file or use rename-over-existing. The link is to
// a fresh temporary copy, never to the original image or the retained blob.
fn install(target: &Path, bytes: &[u8], nonce: &str) -> Result<()> {
    let temp = target.with_file_name(format!(".texloom-{nonce}.tmp"));
    let mut file = File::create_new(&temp).map_err(fail)?;
    let result = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    let result = result.and_then(|_| fs::hard_link(&temp, target));
    let _ = fs::remove_file(temp);
    result.map_err(fail)
}

// Remember an existing project member too. A second import of the same
// bytes must not turn a later external deletion into a new installation.
fn remember_publication(blob: &Path, nonce: &str) -> Result<()> {
    let marker = blob.with_extension("saved");
    if marker.try_exists().map_err(fail)? {
        return check_plain(&marker);
    }
    install(&marker, b"published\n", nonce)
}

pub fn stage(root: &Path, extension: &str, bytes: &[u8], nonce: &str) -> Result<String> {
    let hash = Fingerprint::bytes(bytes).sha256;
    let name = format!("{PREFIX}{hash}.{extension}");
    if !owned(&name)
        || bytes.len() as u64 > MAX_IMAGE
        || nonce.len() != 32
        || !nonce.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("Invalid image import".into());
    }
    check_plain(root)?;
    let store = root.join(STORE);
    directory(&store, true)?;
    let blob = staged(root, &name);
    let target = root.join(&name);
    if target.try_exists().map_err(fail)? {
        directory(&root.join("images"), false)?;
        read_image(&target, &name)?;
        remember_publication(&blob, nonce)?;
    }
    if !blob.try_exists().map_err(fail)? {
        let mut total = bytes.len() as u64;
        for (index, entry) in fs::read_dir(&store).map_err(fail)?.enumerate() {
            let path = entry.map_err(fail)?.path();
            check_plain(&path)?;
            total = total.saturating_add(fs::metadata(path).map_err(fail)?.len());
            if index >= 1199 || total > 4 * MAX_BYTES {
                return Err(
                    "Image staging is full. Save a project copy to start a new history.".into(),
                );
            }
        }
        install(&blob, bytes, nonce)?;
    }
    read_image(&blob, &name)?;
    Ok(name)
}

/// Resolve the source paths once per operation. A modified published file
/// always wins the conflict check, even when a good staged copy exists.
pub fn resolve(root: &Path, sources: &Sources) -> Result<BTreeMap<String, PathBuf>> {
    let mut paths = BTreeMap::new();
    let mut total = 0;
    for name in references(sources)? {
        check_plain(root)?;
        let images = root.join("images");
        if images.try_exists().map_err(fail)? {
            directory(&images, false)?;
        }
        let target = root.join(&name);
        let path = if target.try_exists().map_err(fail)? {
            target
        } else {
            directory(&root.join(STORE), false)?;
            let blob = staged(root, &name);
            if blob.with_extension("saved").try_exists().map_err(fail)? {
                return Err(format!("A saved image was removed outside Texloom: {name}. Restore it before continuing."));
            }
            blob
        };
        total += read_image(&path, &name)?.len() as u64;
        if total > MAX_BYTES {
            return Err("Referenced images exceed 60 MiB".into());
        }
        paths.insert(name, path);
    }
    Ok(paths)
}

pub fn staged_files(root: &Path, sources: &Sources) -> Result<BTreeMap<String, Vec<u8>>> {
    let mut files = BTreeMap::new();
    for (name, path) in resolve(root, sources)? {
        if path != root.join(&name) {
            files.insert(name.clone(), read_image(&path, &name)?);
        }
    }
    Ok(files)
}

pub(crate) fn publish(root: &Path, sources: &Sources, nonce: &str) -> Result<()> {
    for (name, path) in resolve(root, sources)? {
        let target = root.join(&name);
        if path == target {
            // A matching file may also have appeared after staging.
            let store = root.join(STORE);
            if store.try_exists().map_err(fail)? {
                directory(&store, false)?;
                let blob = staged(root, &name);
                if blob.try_exists().map_err(fail)? {
                    remember_publication(&blob, nonce)?;
                }
            }
            continue;
        }
        let bytes = read_image(&path, &name)?;
        directory(&root.join("images"), true)?;
        install(&target, &bytes, nonce)?;
        read_image(&target, &name)?;
        remember_publication(&path, nonce)?;
    }
    Ok(())
}
