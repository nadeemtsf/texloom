//! Bounded output is retained while pipes continue draining to EOF.
use crate::scheduler::Cancellation;
use std::{
    collections::BTreeMap,
    io::{self, Read},
    path::Path,
    time::{Duration, Instant},
};
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

/// How long a TeX or bibliography process may do no work.
/// Long enough for a network timeout, a virus scan or another program's lock.
pub const STALL_LIMIT: Duration = Duration::from_secs(120);

pub struct Output {
    pub success: bool,
    pub cancelled: bool,
    pub timed_out: bool,
    /// Ended after doing no work for the whole stall limit.
    pub stalled: bool,
    pub truncated: bool,
    pub text: String,
}
pub struct CommandSpec<'a> {
    pub program: &'a Path,
    pub args: &'a [String],
    pub directory: &'a Path,
    pub env: &'a BTreeMap<String, String>,
    /// Total running time, for short probes only.
    pub timeout: Option<Duration>,
    /// Time without CPU use, file reads or writes, however long the process runs.
    pub stall: Option<Duration>,
    pub memory_bytes: usize,
}
pub fn run(spec: &CommandSpec<'_>, cancel: &Cancellation) -> io::Result<Output> {
    cancel.check().map_err(io::Error::other)?;
    #[cfg(windows)]
    {
        windows::run(spec, cancel)
    }
    #[cfg(unix)]
    {
        unix::run(spec, cancel)
    }
}
/// Work done so far by every process in a tree.
#[derive(Clone, Copy)]
struct Activity {
    cpu: Duration,
    /// Number of reads and writes. Others are left out because Windows itself
    /// makes a few in a frozen process from time to time.
    io: u64,
}
/// Finds a frozen process tree without limiting how long a busy one may run.
struct StallWatch {
    limit: Option<Duration>,
    sampled: Instant,
    /// Work done when the quiet period began.
    activity: Option<Activity>,
    quiet: Duration,
}
impl StallWatch {
    const INTERVAL: Duration = Duration::from_millis(250);
    /// CPU time that shows work. A frozen process can still use a clock tick or two.
    const WORK: Duration = Duration::from_millis(100);

    fn new(limit: Option<Duration>) -> Self {
        Self { limit, sampled: Instant::now(), activity: None, quiet: Duration::ZERO }
    }

    /// `activity` returns nothing when it cannot be measured, which never
    /// counts as frozen.
    fn stalled(&mut self, activity: impl FnOnce() -> Option<Activity>) -> bool {
        let elapsed = self.sampled.elapsed();
        if self.limit.is_none() || elapsed < Self::INTERVAL {
            return false;
        }
        self.sampled = Instant::now();
        self.observe(elapsed, activity())
    }

    fn observe(&mut self, elapsed: Duration, activity: Option<Activity>) -> bool {
        let idle = activity.zip(self.activity).is_some_and(|(now, start)| {
            now.io == start.io && now.cpu.saturating_sub(start.cpu) < Self::WORK
        });
        if !idle {
            self.activity = activity;
            self.quiet = Duration::ZERO;
            return false;
        }
        // One long gap means that this computer slept, not that TeX was idle.
        self.quiet += elapsed.min(Self::INTERVAL * 4);
        self.limit.is_some_and(|limit| self.quiet >= limit)
    }
}
struct Capture {
    first: Vec<u8>,
    last: std::collections::VecDeque<u8>,
    total: usize,
    failed: bool,
}
impl Capture {
    const HALF: usize = 64 * 1024;
    fn read(mut stream: impl Read) -> Self {
        let mut c = Self {
            first: Vec::new(),
            last: Default::default(),
            total: 0,
            failed: false,
        };
        let mut buffer = [0; 8192];
        loop {
            match stream.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => {
                    c.total = c.total.saturating_add(n);
                    let first = n.min(Self::HALF - c.first.len());
                    c.first.extend_from_slice(&buffer[..first]);
                    let tail = &buffer[first..n];
                    // Each read fits in the tail buffer, so overflow comes from older bytes.
                    let excess = (c.last.len() + tail.len()).saturating_sub(Self::HALF);
                    c.last.drain(..excess);
                    c.last.extend(tail);
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    c.failed = true;
                    break;
                }
            }
        }
        c
    }
    fn finish(self) -> (String, bool) {
        let truncated = self.failed || self.total > Self::HALF * 2;
        let mut bytes = self.first;
        if truncated {
            bytes.extend_from_slice(b"\n[compiler output truncated or interrupted]\n");
        }
        bytes.extend(self.last);
        (String::from_utf8_lossy(&bytes).into_owned(), truncated)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn work(cpu: u64, io: u64) -> Option<Activity> {
        Some(Activity { cpu: Duration::from_millis(cpu), io })
    }
    #[test]
    fn only_continuous_inactivity_counts_as_a_stall() {
        let second = Duration::from_secs(1);
        for (cpu, io) in [(0, 11), (100, 10)] {
            let mut watch = StallWatch::new(Some(second * 3));
            for _ in 0..3 {
                assert!(!watch.observe(second, work(0, 10)));
            }
            assert!(!watch.observe(second, work(cpu, io)), "Work starts the period again");
            assert!(!watch.observe(second, work(cpu, io)));
            assert!(!watch.observe(second, work(cpu, io)));
            assert!(watch.observe(second, work(cpu, io)));
        }
    }
    #[test]
    fn stray_clock_ticks_do_not_hide_a_stall_but_slow_work_does() {
        let second = Duration::from_secs(1);
        let mut frozen = StallWatch::new(Some(second * 100));
        assert!((0..=100).any(|at| frozen.observe(second, work(at / 30 * 16, 10))));
        let mut slow = StallWatch::new(Some(second * 100));
        assert!((0..1000).all(|at| !slow.observe(second, work(at * 2, 10))));
    }
    #[test]
    fn sleep_and_unmeasured_activity_are_not_mistaken_for_a_stall() {
        let mut watch = StallWatch::new(Some(STALL_LIMIT));
        assert!(!watch.observe(Duration::from_secs(1), work(0, 10)));
        assert!(!watch.observe(Duration::from_secs(8 * 60 * 60), work(0, 10)));
        for _ in 0..1000 {
            assert!(!watch.observe(Duration::from_secs(1), None));
        }
        let mut unlimited = StallWatch::new(None);
        for _ in 0..1000 {
            assert!(!unlimited.observe(Duration::from_secs(1), work(0, 10)));
        }
    }
    #[test]
    fn read_failures_never_masquerade_as_complete_logs() {
        struct Broken;
        impl Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::other("read failed"))
            }
        }
        assert!(Capture::read(Broken).finish().1);
    }
    #[test]
    fn output_retains_the_exact_prefix_and_tail_at_the_capture_limit() {
        let limit = Capture::HALF * 2;
        for length in [limit - 1, limit, limit + 1, 1_000_000] {
            let bytes: Vec<_> = (0..length).map(|i| b'a' + (i % 26) as u8).collect();
            let (text, truncated) = Capture::read(bytes.as_slice()).finish();
            assert_eq!(truncated, length > limit);
            if truncated {
                let expected = [
                    &bytes[..Capture::HALF],
                    b"\n[compiler output truncated or interrupted]\n",
                    &bytes[length - Capture::HALF..],
                ].concat();
                assert_eq!(text.as_bytes(), expected);
            } else {
                assert_eq!(text.as_bytes(), bytes);
            }
        }
    }
}
