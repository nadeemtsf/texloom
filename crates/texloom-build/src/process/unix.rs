use super::*;
use std::{
    os::unix::process::CommandExt,
    process::{Command, Stdio},
    thread,
    time::Instant,
};
/// CPU ticks and I/O calls of every process in the group.
/// Writing to the output pipe is an I/O call too.
#[cfg(target_os = "linux")]
fn group_activity(group: u32) -> Option<Activity> {
    let group = group.to_string();
    let (mut ticks, mut io) = (0u64, 0u64);
    for entry in std::fs::read_dir("/proc").ok()?.flatten() {
        if !entry.file_name().to_string_lossy().bytes().all(|byte| byte.is_ascii_digit()) {
            continue;
        }
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else { continue };
        // The command name can contain spaces, so count fields after it.
        let fields: Vec<_> = stat.rsplit_once(')')?.1.split_whitespace().collect();
        if fields.get(2) != Some(&group.as_str()) {
            continue;
        }
        for value in fields.get(11..15)? {
            ticks = ticks.wrapping_add(value.parse().ok()?);
        }
        let counters = std::fs::read_to_string(entry.path().join("io")).ok()?;
        for line in counters.lines() {
            if let Some(calls) = line.strip_prefix("syscr: ").or(line.strip_prefix("syscw: ")) {
                io = io.wrapping_add(calls.parse().ok()?);
            }
        }
    }
    let per_second = u64::try_from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) }).ok().filter(|n| *n > 0)?;
    Some(Activity { cpu: Duration::from_millis(ticks.saturating_mul(1000) / per_second), io })
}
#[cfg(not(target_os = "linux"))]
fn group_activity(_: u32) -> Option<Activity> {
    None
}
pub(super) fn run(spec: &CommandSpec<'_>, cancel: &Cancellation) -> io::Result<Output> {
    let mut command = Command::new(spec.program);
    command
        .args(spec.args)
        .current_dir(spec.directory)
        .envs(spec.env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    let memory = spec.memory_bytes as libc::rlim_t;
    unsafe {
        command.pre_exec(move || {
            let limit = libc::rlimit {
                rlim_cur: memory,
                rlim_max: memory,
            };
            if libc::setrlimit(libc::RLIMIT_AS, &limit) != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
    let out = child
        .stdout
        .take()
        .ok_or_else(|| io::Error::other("Missing compiler stdout"))?;
    let err = child
        .stderr
        .take()
        .ok_or_else(|| io::Error::other("Missing compiler stderr"))?;
    let out = thread::spawn(move || Capture::read(out));
    let err = thread::spawn(move || Capture::read(err));
    let started = Instant::now();
    let mut timed_out = false;
    let mut cancelled = false;
    let mut stalled = false;
    let mut watch = StallWatch::new(spec.stall);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status.success()),
            Ok(None) => {}
            Err(e) => break Err(e),
        }
        cancelled = cancel.cancelled();
        timed_out = spec.timeout.is_some_and(|limit| started.elapsed() >= limit);
        if cancelled || timed_out {
            break Ok(false);
        }
        stalled = watch.stalled(|| group_activity(child.id()));
        if stalled {
            break Ok(false);
        }
        thread::sleep(Duration::from_millis(25));
    };
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.wait();
    let (mut text, a) = out
        .join()
        .map_err(|_| io::Error::other("Output reader failed"))?
        .finish();
    let (error, b) = err
        .join()
        .map_err(|_| io::Error::other("Error reader failed"))?
        .finish();
    text.push_str(&error);
    Ok(Output {
        success: status? && !timed_out && !cancelled && !stalled,
        cancelled,
        timed_out,
        stalled,
        truncated: a || b,
        text,
    })
}
