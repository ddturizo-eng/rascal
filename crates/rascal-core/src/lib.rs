//! Núcleo de Rascal. No depende de Tauri: el mismo crate servirá para el nodo Linux headless.

#[cfg(windows)]
pub mod job;
#[cfg(windows)]
pub mod ledger;
pub mod codex;
pub mod process;
pub mod pty;
pub mod shell;
