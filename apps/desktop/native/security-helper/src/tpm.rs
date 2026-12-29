//! P-256 keys in the TPM, through CNG's "Microsoft Platform Crypto Provider".
//!
//! A key is created without a name, so Windows persists nothing: its opaque blob
//! (`BCRYPT_OPAQUE_KEY_BLOB`) is the key wrapped by the TPM's own storage key,
//! which only this TPM loads. Chromium keeps its unexportable keys the same way
//! (`crypto/unexportable_key_win.cc`). Deleting the desktop's record deletes the
//! key.

use windows_sys::Win32::Security::Cryptography::*;

use crate::cng::{CngKey, Handle, create_key, load_key, open_provider};
use crate::error::{HelperError, Result};
use crate::provider::{DeviceKey, KeyProvider, KeyUsage};
use crate::records::MAXIMUM_BLOB_BYTES;

pub struct Tpm;

impl KeyProvider for Tpm {
    type Key = CngKey;
    const CUSTODY: &'static str = "tpm";

    fn check(&self) -> Result<()> {
        platform_provider()?.supports_p256()
    }

    fn create(&self, usage: KeyUsage) -> Result<(CngKey, Vec<u8>)> {
        let provider = platform_provider()?;
        // A TPM 1.2, or one without this curve, has no key for Ryco.
        let key = create_key(&provider, usage, None).map_err(|_| HelperError::Unavailable)?;
        let blob = key.export(BCRYPT_OPAQUE_KEY_BLOB, MAXIMUM_BLOB_BYTES)?;
        // A blob that does not load again would only fail at the next launch.
        if load_key(&provider, usage, &blob)?.public_point()? != key.public_point()? {
            return Err(HelperError::OperationFailed);
        }
        Ok((key, blob))
    }

    fn load(&self, usage: KeyUsage, blob: &[u8]) -> Result<CngKey> {
        let provider = platform_provider()?;
        load_key(&provider, usage, blob)
            .or_else(|_| load_key(&provider, usage, blob))
            .map_err(
                // Windows has no one status for it. A TPM that makes a key now and
                // refuses this one twice was cleared or replaced since.
                |_| match create_key(&provider, usage, None) {
                    Ok(_) => HelperError::KeyLost,
                    Err(_) => HelperError::OperationFailed,
                },
            )
    }

    /// Windows keeps nothing of these keys: they go with their record.
    fn delete(&self, _usage: KeyUsage, _blob: &[u8]) -> Result<()> {
        Ok(())
    }
}

fn platform_provider() -> Result<Handle> {
    let provider =
        open_provider(MS_PLATFORM_CRYPTO_PROVIDER).map_err(|_| HelperError::Unavailable)?;
    // Whatever calls itself this provider must not be software. One that does
    // not say is the TPM's by definition.
    let software_only = provider
        .property_u32(NCRYPT_IMPL_TYPE_PROPERTY)
        .is_ok_and(|kind| {
            kind & NCRYPT_IMPL_SOFTWARE_FLAG != 0 && kind & NCRYPT_IMPL_HARDWARE_FLAG == 0
        });
    if software_only {
        Err(HelperError::Unavailable)
    } else {
        Ok(provider)
    }
}

#[cfg(test)]
mod tests {
    use p256::ecdsa::signature::hazmat::PrehashVerifier;
    use sha2::{Digest, Sha256};
    use windows_sys::core::w;

    use super::*;

    #[test]
    fn the_software_provider_never_passes_for_a_tpm() {
        let provider = open_provider(MS_KEY_STORAGE_PROVIDER).unwrap();
        let kind = provider.property_u32(NCRYPT_IMPL_TYPE_PROPERTY).unwrap();
        assert_eq!(kind & NCRYPT_IMPL_HARDWARE_FLAG, 0);
        assert!(open_provider(w!("No such provider")).is_err());
    }

    /// Skips, and says so, on a machine without a TPM.
    #[test]
    fn with_a_tpm_a_key_loads_again_and_works() {
        let usable = Tpm.check();
        let (key, blob) = match Tpm.create(KeyUsage::Signing) {
            Err(HelperError::Unavailable) => {
                assert_eq!(usable, Err(HelperError::Unavailable));
                eprintln!("skipped: no TPM here");
                return;
            }
            created => created.unwrap(),
        };
        assert_eq!(usable, Ok(()));
        let loaded = Tpm.load(KeyUsage::Signing, &blob).unwrap();
        assert_eq!(loaded.public_point(), key.public_point());
        let digest: [u8; 32] = Sha256::digest(b"payload").into();
        p256::ecdsa::VerifyingKey::from_sec1_bytes(&key.public_point().unwrap())
            .unwrap()
            .verify_prehash(
                &digest,
                &p256::ecdsa::Signature::from_slice(&loaded.sign_digest(&digest).unwrap()).unwrap(),
            )
            .unwrap();
        // Not one for the other, and not once it was altered.
        assert!(Tpm.load(KeyUsage::Wrapping, &blob).is_err());
        let mut altered = blob.clone();
        *altered.last_mut().unwrap() ^= 1;
        assert!(Tpm.load(KeyUsage::Signing, &altered).is_err());

        let created = crate::agreement::create(&Tpm).unwrap();
        let secret = crate::agreement::open(&Tpm, &created.record).unwrap();
        assert_eq!(crate::agreement::public_key(&secret), created.public_key);
    }
}
