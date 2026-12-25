//! Build and durable recovery infrastructure, independent of Tauri and the UI.
pub mod engine;
pub mod assets;
mod bibliography;
pub mod project_io;
pub mod inspection_worker;
pub mod persistence;
pub mod process;
pub mod recovery;
pub mod scheduler;
pub mod settled;
pub mod snapshot;
pub mod verification;
