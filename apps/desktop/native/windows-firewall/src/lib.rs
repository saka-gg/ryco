//! Whether Windows Firewall lets the account's other devices reach Ryco on this
//! PC, and the two rules that let them.
//!
//! Reading needs no rights. Setting does: the tool then starts itself once more
//! through Windows' own prompt (UAC), with a command that names nothing but the
//! app's file name. The app is always the one it is installed with, one folder
//! above it, so the elevated run cannot be pointed at another program.

pub mod policy;
#[cfg(windows)]
pub mod system;
