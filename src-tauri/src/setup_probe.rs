//! Disposable compiler check shared by the pre- and post-install setup calls.
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};
use texloom_build::{
    engine::disable_miktex_font_package_installation,
    process::{self, CommandSpec},
    scheduler::Cancellation,
};
use uuid::Uuid;

const READY: i32 = 0;
const MISSING: i32 = 10;
const UNAVAILABLE: i32 = 11;
const ARTICLE: &str = include_str!("../../resources/templates/article.tex");

pub(crate) fn check(install_packages: bool) -> i32 {
    let engines: &[&str] = if install_packages {
        // The optional MiKTeX setup provisions the bundled Article.
        &["pdflatex"]
    } else {
        &["pdflatex", "xelatex", "lualatex"]
    };
    check_compilers(&compilers(engines), ARTICLE, install_packages)
}

fn compilers(engines: &[&str]) -> Vec<PathBuf> {
    engines
        .iter()
        .filter_map(|engine| crate::service::find_program(engine))
        .filter(|path| path.is_absolute())
        .collect()
}

fn check_compilers(compilers: &[PathBuf], source: &str, install_packages: bool) -> i32 {
    if compilers.is_empty() {
        return MISSING;
    }

    let directory = std::env::temp_dir().join(format!("texloom-latex-check-{}", Uuid::new_v4()));
    if fs::create_dir(&directory).is_err() {
        return UNAVAILABLE;
    }
    let ready = fs::write(directory.join("sample.tex"), source).is_ok()
        && compilers
            .iter()
            .any(|compiler| compile_sample(compiler, &directory, install_packages));
    let _ = fs::remove_dir_all(&directory);
    if ready {
        READY
    } else {
        UNAVAILABLE
    }
}

fn compile_sample(compiler: &Path, directory: &Path, install_packages: bool) -> bool {
    let run = |arguments: &[&str], environment: &BTreeMap<String, String>, seconds| {
        let args: Vec<_> = arguments.iter().map(|arg| (*arg).into()).collect();
        process::run(
            &CommandSpec {
                program: compiler,
                args: &args,
                directory,
                env: environment,
                timeout: Some(seconds),
                stall: None,
                memory_bytes: 2 * 1024 * 1024 * 1024,
            },
            &Cancellation::default(),
        )
        .ok()
    };
    let mut environment = BTreeMap::new();
    let Some(version) = run(&["--version"], &environment, Duration::from_secs(5))
        .filter(|result| result.success)
    else {
        return false;
    };
    let banner = version.text.to_ascii_lowercase();
    let mut arguments = vec![
        "-no-shell-escape",
        "-interaction=nonstopmode",
        "-halt-on-error",
    ];
    let miktex = banner.contains("miktex");
    if miktex {
        arguments.push(if install_packages {
            "--enable-installer"
        } else {
            disable_miktex_font_package_installation(&mut environment);
            "--disable-installer"
        });
    } else if !banner.contains("tex live") {
        return false;
    }
    arguments.push("sample.tex");
    let may_install = miktex && install_packages;
    let deadline = Instant::now() + Duration::from_secs(if may_install { 180 } else { 20 });
    let mut retry_delays = [1, 2, 4, 8, 15, 30].into_iter().map(Duration::from_secs);
    let output = directory.join("sample.pdf");
    loop {
        // A failed attempt must never satisfy a later compiler check.
        match fs::remove_file(&output) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return false,
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()).filter(|time| !time.is_zero()) else {
            return false;
        };
        let Some(result) = run(&arguments, &environment, remaining) else {
            return false;
        };
        if result.success {
            let mut header = [0; 5];
            return File::open(&output)
                .and_then(|mut pdf| pdf.read_exact(&mut header))
                .is_ok() && &header == b"%PDF-";
        }
        if !may_install || !package_database_locked(&result) {
            return false;
        }
        let Some(delay) = retry_delays.next() else { return false };
        if deadline.saturating_duration_since(Instant::now()) <= delay {
            return false;
        }
        // MiKTeX Console can still hold the package database after its wizard
        // exits. Wait for the lock to clear without stopping the updater.
        thread::sleep(delay);
    }
}

fn package_database_locked(result: &process::Output) -> bool {
    !result.success && !result.cancelled && !result.timed_out && !result.truncated
        && result.text.to_ascii_lowercase().contains("the package database is locked and cannot be accessed")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_retries_only_a_complete_package_database_lock_failure() {
        let lock_message = "The package database is locked and cannot be accessed";
        let mut output = process::Output {
            success: false, cancelled: false, timed_out: false, stalled: false, truncated: false,
            text: lock_message.into(),
        };
        assert!(package_database_locked(&output));
        output.timed_out = true;
        assert!(!package_database_locked(&output));
        output.timed_out = false;
        output.cancelled = true;
        assert!(!package_database_locked(&output));
        output.cancelled = false;
        output.truncated = true;
        assert!(!package_database_locked(&output));
        output.truncated = false;
        output.success = true;
        assert!(!package_database_locked(&output));
        output.success = false;
        output.text = "LaTeX Error: File `geometry.sty' not found.".into();
        assert!(!package_database_locked(&output));
    }
}
