use std::collections::{BTreeMap, VecDeque};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex,
};

#[derive(Clone, Default)]
pub struct Cancellation(Arc<AtomicBool>, Option<Arc<Cancellation>>);
impl Cancellation {
    /// Stops with this job, and can also be stopped without stopping it.
    pub fn child(&self) -> Self {
        Self(Arc::default(), Some(Arc::new(self.clone())))
    }
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
    }
    pub fn cancelled(&self) -> bool {
        self.0.load(Ordering::Acquire) || self.1.as_ref().is_some_and(|parent| parent.cancelled())
    }
    pub fn check(&self) -> Result<(), String> {
        if self.cancelled() {
            Err("Compilation cancelled or superseded".into())
        } else {
            Ok(())
        }
    }
}
struct Job {
    id: u64,
    cancel: Cancellation,
    sequence: Option<u64>,
}

#[derive(Default)]
struct State {
    next: u64,
    running: Option<u64>,
    queued: VecDeque<u64>,
    latest: BTreeMap<String, Job>,
    sequence_floor: BTreeMap<String, u64>,
}

impl State {
    fn forget(&mut self, project: &str, id: u64) {
        self.queued.retain(|queued| *queued != id);
        if self.latest.get(project).is_some_and(|job| job.id == id) {
            self.latest.remove(project);
        }
    }

    fn cancel(&mut self, project: &str, through: Option<u64>) {
        let Some(job) = self.latest.get(project) else { return };
        if through.is_some_and(|sequence| job.sequence.is_some_and(|n| n > sequence)) {
            return;
        }
        let id = job.id;
        job.cancel.cancel();
        self.forget(project, id);
    }
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    changed: Condvar,
}

/// Run one compile job at a time and keep only the newest request per project.
/// A job for a visual text edit can run its private proof builds side by side.
/// A new tab's compilation waits its turn without cancelling another tab.
#[derive(Clone, Default)]
pub struct Scheduler(Arc<Shared>);
pub struct Ticket {
    shared: Arc<Shared>,
    project: String,
    pub id: u64,
    cancel: Cancellation,
}
pub struct Lease {
    shared: Arc<Shared>,
    pub id: u64,
    pub cancel: Cancellation,
}
impl Scheduler {
    pub fn request(&self, project: &str) -> Result<Ticket, String> {
        self.request_inner(project, None)
    }
    pub fn request_sequence(&self, project: &str, sequence: u64) -> Result<Ticket, String> {
        self.request_inner(project, Some(sequence))
    }
    fn request_inner(&self, project: &str, sequence: Option<u64>) -> Result<Ticket, String> {
        let mut state = self.0.state.lock().map_err(|error| error.to_string())?;
        if sequence.is_some_and(|seq| state.sequence_floor.get(project).is_some_and(|previous| seq <= *previous)) {
            return Err("Compilation already cancelled or superseded".into());
        }
        let id = state.next.checked_add(1).ok_or("Build sequence exhausted")?;
        if let Some(sequence) = sequence {
            state.sequence_floor.insert(project.into(), sequence);
        }
        state.cancel(project, None);
        state.next = id;
        let cancel = Cancellation::default();
        state.latest.insert(project.into(), Job { id, cancel: cancel.clone(), sequence });
        state.queued.push_back(id);
        self.0.changed.notify_all();
        Ok(Ticket { shared: self.0.clone(), project: project.into(), id, cancel })
    }
    pub fn cancel_project(&self, project: &str) {
        if let Ok(mut state) = self.0.state.lock() {
            state.cancel(project, None);
            self.0.changed.notify_all();
        }
    }
    pub fn release_project(&self, project: &str) {
        if let Ok(mut state) = self.0.state.lock() {
            state.cancel(project, None);
            state.sequence_floor.remove(project);
            self.0.changed.notify_all();
        }
    }
    pub fn cancel_sequence(&self, project: &str, sequence: u64) {
        if let Ok(mut state) = self.0.state.lock() {
            let fence = state.sequence_floor.entry(project.into()).or_default();
            *fence = (*fence).max(sequence);
            state.cancel(project, Some(sequence));
            self.0.changed.notify_all();
        }
    }
}
impl Ticket {
    pub fn acquire(self) -> Result<Lease, String> {
        let mut state = self.shared.state.lock().map_err(|error| error.to_string())?;
        loop {
            self.cancel.check()?;
            if state.latest.get(&self.project).is_none_or(|job| job.id != self.id) {
                return Err("Build superseded".into());
            }
            if state.running.is_none() && state.queued.front() == Some(&self.id) {
                state.queued.pop_front();
                state.running = Some(self.id);
                break;
            }
            state = self.shared.changed.wait(state).map_err(|error| error.to_string())?;
        }
        drop(state);
        Ok(Lease {
            shared: self.shared.clone(), id: self.id, cancel: self.cancel.clone(),
        })
    }
}
impl Drop for Ticket {
    fn drop(&mut self) {
        if let Ok(mut state) = self.shared.state.lock() {
            if state.running == Some(self.id) {
                return;
            }
            state.forget(&self.project, self.id);
            self.shared.changed.notify_all();
        }
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut state) = self.shared.state.lock() {
            if state.running == Some(self.id) {
                state.running = None;
                // A completed build still carries this cancellation token.
                // Retain it until the project cancels, supersedes or closes.
                self.shared.changed.notify_all();
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_newest_waiting_request_runs_and_active_job_gets_cancelled() {
        let scheduler = Scheduler::default();
        let active = scheduler.request("p").unwrap().acquire().unwrap();
        let old = scheduler.request("p").unwrap();
        let newest = scheduler.request("p").unwrap();
        assert!(active.cancel.cancelled());
        assert!(old.acquire().is_err());
        let worker = std::thread::spawn(move || newest.acquire().unwrap());
        drop(active);
        let next = worker.join().unwrap();
        assert!(!next.cancel.cancelled());
    }
    #[test]
    fn a_child_stops_with_its_job_but_cannot_stop_it() {
        let job = Cancellation::default();
        let (first, second) = (job.child(), job.child());
        first.cancel();
        assert!(first.cancelled() && !second.cancelled() && !job.cancelled());
        job.cancel();
        assert!(second.cancelled() && second.child().cancelled());
    }
    #[test]
    fn project_cancellation_does_not_cancel_another_project() {
        let s = Scheduler::default();
        let job = s.request("a").unwrap().acquire().unwrap();
        s.cancel_project("b");
        assert!(!job.cancel.cancelled());
        s.cancel_project("a");
        assert!(job.cancel.cancelled());
    }
    #[test]
    fn a_finished_build_retains_its_per_project_cancellation_token() {
        let scheduler = Scheduler::default();
        let first = scheduler.request_sequence("a", 3).unwrap().acquire().unwrap();
        let published = first.cancel.clone();
        drop(first);
        let other = scheduler.request_sequence("b", 1).unwrap().acquire().unwrap();
        scheduler.cancel_sequence("a", 2);
        assert!(!published.cancelled());
        scheduler.cancel_sequence("a", 3);
        assert!(published.cancelled());
        assert!(!other.cancel.cancelled());
    }
    #[test]
    fn cancellation_fence_also_rejects_a_job_that_has_not_started_yet() {
        let s = Scheduler::default();
        s.cancel_sequence("p", 4);
        assert!(s.request_sequence("p", 4).is_err());
        let newer = s.request_sequence("p", 5).unwrap().acquire().unwrap();
        s.cancel_sequence("p", 4);
        assert!(!newer.cancel.cancelled());
    }

    #[test]
    fn two_projects_wait_independently_and_a_dropped_ticket_releases_the_queue() {
        let scheduler = Scheduler::default();
        let first = scheduler.request("first").unwrap().acquire().unwrap();
        let dropped = scheduler.request("dropped").unwrap();
        let second = scheduler.request("second").unwrap();
        let replacement = scheduler.request("second").unwrap();
        assert!(!first.cancel.cancelled());
        assert!(second.acquire().is_err());
        drop(dropped);
        drop(first);
        let second = replacement.acquire().unwrap();
        assert!(!second.cancel.cancelled());
    }

    #[test]
    fn late_or_duplicate_requests_do_not_cancel_the_newer_job() {
        let scheduler = Scheduler::default();
        let incoming = scheduler.request_sequence("main", 7).unwrap().acquire().unwrap();
        assert!(scheduler.request_sequence("main", 6).is_err());
        assert!(scheduler.request_sequence("main", 7).is_err());
        assert!(!incoming.cancel.cancelled());
        drop(incoming);
        assert!(scheduler.request_sequence("main", 6).is_err());
        scheduler.release_project("main");
        assert!(scheduler.request_sequence("main", 1).unwrap().acquire().is_ok());
    }

    #[test]
    fn a_project_cancel_does_not_poison_other_queued_projects() {
        let scheduler = Scheduler::default();
        let first = scheduler.request("first").unwrap().acquire().unwrap();
        let second = scheduler.request_sequence("second", 3).unwrap();
        let third = scheduler.request_sequence("third", 3).unwrap();
        scheduler.cancel_sequence("second", 3);
        assert!(second.acquire().is_err());
        assert!(!first.cancel.cancelled());
        drop(first);
        assert!(!third.acquire().unwrap().cancel.cancelled());
    }
}
