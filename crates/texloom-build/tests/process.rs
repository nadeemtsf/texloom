use std::{
    collections::BTreeMap,
    path::Path,
    time::{Duration, Instant},
};
use texloom_build::{
    process::{self, CommandSpec},
    scheduler::Cancellation,
};
fn run(args: &[String], cancel: &Cancellation, timeout: Option<Duration>) -> process::Output {
    run_with_stall(args, cancel, timeout, None)
}
fn run_with_stall(
    args: &[String],
    cancel: &Cancellation,
    timeout: Option<Duration>,
    stall: Option<Duration>,
) -> process::Output {
    process::run(
        &CommandSpec {
            program: Path::new(env!("CARGO_BIN_EXE_process_fixture")),
            args,
            directory: &std::env::current_dir().unwrap(),
            env: &BTreeMap::new(),
            timeout,
            stall,
            memory_bytes: 2 * 1024 * 1024 * 1024,
        },
        cancel,
    )
    .unwrap()
}
#[test]
fn native_argv_preserves_unicode_quotes_spaces_and_trailing_slashes() {
    for text in ["hello world", "a\"b", r"C:\a b\", "مرحبا 😀", ""] {
        let result = run(
            &["echo".into(), text.into()],
            &Cancellation::default(),
            Some(Duration::from_secs(5)),
        );
        assert!(result.success, "{}", result.text);
        assert_eq!(result.text, text);
    }
}
#[test]
fn large_child_output_is_fully_drained_without_deadlock() {
    let output = run(
        &["flood".into()],
        &Cancellation::default(),
        Some(Duration::from_secs(5)),
    );
    assert!(output.success);
    assert!(output.truncated);
    assert!(output.text.starts_with("FIRST"));
    assert!(output.text.ends_with("LAST"));
}
#[test]
fn cancellation_and_timeout_stop_descendants_and_close_their_pipes() {
    for timeout_case in [false, true] {
        let path = std::env::temp_dir().join(format!(
            "texloom-heartbeat-{}-{}-{}",
            std::process::id(),
            timeout_case,
            Instant::now().elapsed().as_nanos()
        ));
        let cancel = Cancellation::default();
        let worker_cancel = cancel.clone();
        let file = path.clone();
        let start = Instant::now();
        let worker = std::thread::spawn(move || {
            run(
                &["tree".into(), file.to_string_lossy().into()],
                &worker_cancel,
                if timeout_case {
                    Some(Duration::from_secs(5))
                } else {
                    None
                },
            )
        });
        while !path.exists() && !worker.is_finished() && start.elapsed() < Duration::from_secs(8) {
            std::thread::sleep(Duration::from_millis(20));
        }
        if !path.exists() {
            cancel.cancel();
            let result = worker.join().unwrap();
            panic!("Descendant did not start (timeout case={timeout_case}, timed_out={}, cancelled={}): {}",result.timed_out,result.cancelled,result.text);
        }
        let cancel_started = Instant::now();
        if !timeout_case {
            cancel.cancel();
        }
        let result = worker.join().unwrap();
        if !timeout_case {
            assert!(
                cancel_started.elapsed() < Duration::from_secs(2),
                "Cancellation did not finish promptly"
            );
        }
        assert!(!result.success);
        assert_eq!(result.timed_out, timeout_case);
        assert_eq!(result.cancelled, !timeout_case);
        let size = std::fs::metadata(&path).unwrap().len();
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(
            std::fs::metadata(&path).unwrap().len(),
            size,
            "Descendant survived job cleanup"
        );
        std::fs::remove_file(path).unwrap();
        assert!(start.elapsed() < Duration::from_secs(12));
    }
}
#[test]
fn a_frozen_process_is_ended_after_the_stall_limit() {
    let started = Instant::now();
    let result = run_with_stall(
        &["freeze".into()],
        &Cancellation::default(),
        None,
        Some(Duration::from_secs(2)),
    );
    assert!(result.stalled && !result.success && !result.cancelled && !result.timed_out);
    assert!(result.text.contains("before-freeze"));
    assert!(started.elapsed() >= Duration::from_secs(2));
    assert!(started.elapsed() < Duration::from_secs(20));
}
#[test]
fn stray_system_calls_do_not_hide_a_freeze() {
    let started = Instant::now();
    let result = run_with_stall(
        &["freeze-with-stray-calls".into()],
        &Cancellation::default(),
        Some(Duration::from_secs(20)),
        Some(Duration::from_secs(2)),
    );
    assert!(result.stalled && !result.timed_out);
    assert!(started.elapsed() >= Duration::from_secs(2));
}
/// Runs for five seconds, well past the two-second limit.
fn check_busy(mode: &str) -> process::Output {
    let started = Instant::now();
    let result = run_with_stall(
        &[mode.into()],
        &Cancellation::default(),
        None,
        Some(Duration::from_secs(2)),
    );
    assert!(result.success && !result.stalled, "{}", result.text);
    assert!(started.elapsed() >= Duration::from_secs(5));
    result
}
#[test]
fn a_slow_process_that_still_prints_is_never_taken_for_a_freeze() {
    assert_eq!(check_busy("slow").text.lines().count(), 50);
}
#[test]
fn a_silent_process_that_still_uses_cpu_is_never_taken_for_a_freeze() {
    assert_eq!(check_busy("quiet").text, "");
}
#[test]
fn work_in_a_descendant_keeps_an_idle_parent_running() {
    let path = std::env::temp_dir().join(format!("texloom-busy-child-{}", std::process::id()));
    let cancel = Cancellation::default();
    let stop = cancel.clone();
    let worker = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        stop.cancel();
    });
    let result = run_with_stall(
        &["tree".into(), path.to_string_lossy().into()],
        &cancel,
        None,
        Some(Duration::from_secs(2)),
    );
    worker.join().unwrap();
    std::fs::remove_file(path).unwrap();
    assert!(result.cancelled && !result.stalled);
}
#[test]
fn cancel_ends_a_frozen_process_without_waiting_for_the_stall_limit() {
    let cancel = Cancellation::default();
    let stop = cancel.clone();
    let worker = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(1));
        stop.cancel();
        Instant::now()
    });
    let result =
        run_with_stall(&["freeze".into()], &cancel, None, Some(process::STALL_LIMIT));
    let cancelled = worker.join().unwrap();
    assert!(result.cancelled && !result.stalled && !result.success);
    assert!(cancelled.elapsed() < Duration::from_secs(5));
}
