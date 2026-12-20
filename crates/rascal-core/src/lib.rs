//! Núcleo de Rascal. No depende de Tauri: el mismo crate servirá para el nodo Linux headless.

#[cfg(windows)]
pub mod job;
#[cfg(windows)]
pub mod ledger;
pub mod claude;
pub mod codex;
pub mod opencode;
pub mod adapter;
pub mod attempt;
pub mod check;
pub mod git;
pub mod host;
pub mod contained;
pub mod editor;
pub mod process;
pub mod project;
pub mod pty;
pub mod shell;
pub mod task;
