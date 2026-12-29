use zeroize::Zeroizing;

use crate::error::Result;

/// An X9.63 uncompressed P-256 point.
pub type PublicPoint = [u8; 65];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyUsage {
    Signing,
    Wrapping,
}

/// Where the P-256 keys live: `tpm.rs`, or `windows_store.rs` where the person
/// allowed it for want of a TPM. The tests have one in memory so that everything
/// around it runs anywhere.
pub trait KeyProvider {
    type Key: DeviceKey;
    /// What the answers call it (`backing`).
    const CUSTODY: &'static str;

    /// Whether this device can hold such keys. Quick: it makes none.
    fn check(&self) -> Result<()>;
    /// A new key, and the blob that loads it again on this device only.
    fn create(&self, usage: KeyUsage) -> Result<(Self::Key, Vec<u8>)>;
    fn load(&self, usage: KeyUsage, blob: &[u8]) -> Result<Self::Key>;
    /// Forgets what is kept of a key outside its blob. A key already gone is fine.
    fn delete(&self, usage: KeyUsage, blob: &[u8]) -> Result<()>;
}

pub trait DeviceKey {
    fn public_point(&self) -> Result<PublicPoint>;
    /// ECDSA over a SHA-256 digest: `r` and `s`, 32 bytes each.
    fn sign_digest(&self, digest: &[u8; 32]) -> Result<[u8; 64]>;
    /// A symmetric key only this key can derive: SHA-256 over the agreement of
    /// the key with its own public half, followed by `info`.
    fn wrapping_secret(&self, info: &[u8]) -> Result<Zeroizing<[u8; 32]>>;
}
