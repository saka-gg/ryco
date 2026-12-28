//! P-256 keys in the TPM, through CNG's "Microsoft Platform Crypto Provider".
//!
//! A key is created without a name, so Windows persists nothing: its opaque blob
//! (`BCRYPT_OPAQUE_KEY_BLOB`) is the key wrapped by the TPM's own storage key,
//! which only this TPM loads. Chromium keeps its unexportable keys the same way
//! (`crypto/unexportable_key_win.cc`). Deleting the desktop's record deletes the
//! key.

use std::ptr::{null, null_mut};

use windows_sys::Win32::Security::Cryptography::*;
use windows_sys::core::{HRESULT, PCWSTR};
use zeroize::Zeroizing;

use crate::error::{HelperError, Result};
use crate::provider::{HardwareKey, KeyProvider, KeyUsage, PublicPoint};
use crate::records::MAXIMUM_BLOB_BYTES;

const FIELD_BYTES: usize = 32;
/// `BCRYPT_ECCKEY_BLOB`: the magic and the size of a coordinate, then `x` and `y`.
const ECC_BLOB_HEADER_BYTES: usize = 8;

pub struct Tpm;

impl KeyProvider for Tpm {
    type Key = CngKey;

    fn check(&self) -> Result<()> {
        let provider = platform_provider()?;
        for algorithm in [NCRYPT_ECDSA_P256_ALGORITHM, NCRYPT_ECDH_P256_ALGORITHM] {
            // SAFETY: `provider` is open and the algorithm is a constant.
            check(unsafe { NCryptIsAlgSupported(provider.0, algorithm, NCRYPT_SILENT_FLAG) })
                .map_err(|_| HelperError::Unavailable)?;
        }
        Ok(())
    }

    fn create(&self, usage: KeyUsage) -> Result<(CngKey, Vec<u8>)> {
        let provider = platform_provider()?;
        // A TPM 1.2, or one without this curve, has no key for Ryco.
        let key = create_key(&provider, usage).map_err(|_| HelperError::Unavailable)?;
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
                |_| match create_key(&provider, usage) {
                    Ok(_) => HelperError::KeyLost,
                    Err(_) => HelperError::OperationFailed,
                },
            )
    }
}

struct Handle(usize);

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: a provider, key or secret handle this module opened, freed once.
        unsafe { NCryptFreeObject(self.0) };
    }
}

fn check(status: HRESULT) -> Result<()> {
    (status >= 0)
        .then_some(())
        .ok_or(HelperError::OperationFailed)
}

fn opened(status: HRESULT, handle: usize) -> Result<Handle> {
    check(status)?;
    (handle != 0)
        .then_some(Handle(handle))
        .ok_or(HelperError::OperationFailed)
}

fn length(bytes: &[u8]) -> Result<u32> {
    u32::try_from(bytes.len()).map_err(|_| HelperError::OperationFailed)
}

fn open_provider(name: PCWSTR) -> Result<Handle> {
    let mut handle = 0;
    // SAFETY: `name` is a constant terminated string, `handle` is written.
    opened(
        unsafe { NCryptOpenStorageProvider(&mut handle, name, 0) },
        handle,
    )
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

impl Handle {
    fn property(&self, name: PCWSTR, buffer: &mut [u8]) -> Result<usize> {
        let mut written = 0;
        let size = length(buffer)?;
        // SAFETY: `buffer` holds `size` writable bytes, `name` is a constant.
        check(unsafe {
            NCryptGetProperty(self.0, name, buffer.as_mut_ptr(), size, &mut written, 0)
        })?;
        Ok(written as usize)
    }

    fn property_u32(&self, name: PCWSTR) -> Result<u32> {
        let mut value = [0; 4];
        let written = self.property(name, &mut value)?;
        (written == 4)
            .then(|| u32::from_le_bytes(value))
            .ok_or(HelperError::OperationFailed)
    }

    fn property_text(&self, name: PCWSTR) -> Result<String> {
        let mut value = [0; 128];
        let written = self.property(name, &mut value)?;
        let units: Vec<u16> = value[..written.min(128)]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|unit| u16::from_le_bytes(*unit))
            .take_while(|unit| *unit != 0)
            .collect();
        String::from_utf16(&units).map_err(|_| HelperError::OperationFailed)
    }
}

pub struct CngKey {
    handle: Handle,
    usage: KeyUsage,
}

fn create_key(provider: &Handle, usage: KeyUsage) -> Result<CngKey> {
    let algorithm = match usage {
        KeyUsage::Signing => NCRYPT_ECDSA_P256_ALGORITHM,
        KeyUsage::Wrapping => NCRYPT_ECDH_P256_ALGORITHM,
    };
    let mut handle = 0;
    // SAFETY: `provider` is open, the algorithm is a constant, and a null name
    // asks for a key that is not persisted.
    let status =
        unsafe { NCryptCreatePersistedKey(provider.0, &mut handle, algorithm, null(), 0, 0) };
    let handle = opened(status, handle)?;
    // SAFETY: the key was just created and is finalized once. Silent: no dialog
    // may appear from a process nobody sees.
    check(unsafe { NCryptFinalizeKey(handle.0, NCRYPT_SILENT_FLAG) })?;
    Ok(CngKey { handle, usage })
}

fn load_key(provider: &Handle, usage: KeyUsage, blob: &[u8]) -> Result<CngKey> {
    let mut handle = 0;
    let size = length(blob)?;
    // SAFETY: `provider` is open and `blob` holds `size` readable bytes.
    let status = unsafe {
        NCryptImportKey(
            provider.0,
            0,
            BCRYPT_OPAQUE_KEY_BLOB,
            null(),
            &mut handle,
            blob.as_ptr(),
            size,
            NCRYPT_SILENT_FLAG,
        )
    };
    let key = CngKey {
        handle: opened(status, handle)?,
        usage,
    };
    // The TPM's keys name the algorithm without the curve ("ECDSA"); the public
    // key's own header, read below, says which curve it is.
    let family = match usage {
        KeyUsage::Signing => "ECDSA",
        KeyUsage::Wrapping => "ECDH",
    };
    if !key
        .handle
        .property_text(NCRYPT_ALGORITHM_PROPERTY)?
        .starts_with(family)
    {
        return Err(HelperError::OperationFailed);
    }
    key.public_point()?;
    Ok(key)
}

impl CngKey {
    fn export(&self, format: PCWSTR, maximum: usize) -> Result<Vec<u8>> {
        let mut size = 0;
        // SAFETY: a null buffer of no size asks for the size only.
        check(unsafe {
            NCryptExportKey(
                self.handle.0,
                0,
                format,
                null(),
                null_mut(),
                0,
                &mut size,
                0,
            )
        })?;
        if size == 0 || size as usize > maximum {
            return Err(HelperError::OperationFailed);
        }
        let mut blob = vec![0; size as usize];
        let mut written = 0;
        // SAFETY: `blob` holds `size` writable bytes.
        check(unsafe {
            NCryptExportKey(
                self.handle.0,
                0,
                format,
                null(),
                blob.as_mut_ptr(),
                size,
                &mut written,
                0,
            )
        })?;
        (written == size)
            .then_some(blob)
            .ok_or(HelperError::OperationFailed)
    }
}

impl HardwareKey for CngKey {
    fn public_point(&self) -> Result<PublicPoint> {
        let blob = self.export(BCRYPT_ECCPUBLIC_BLOB, 256)?;
        let (curve, generic) = match self.usage {
            KeyUsage::Signing => (
                BCRYPT_ECDSA_PUBLIC_P256_MAGIC,
                BCRYPT_ECDSA_PUBLIC_GENERIC_MAGIC,
            ),
            KeyUsage::Wrapping => (
                BCRYPT_ECDH_PUBLIC_P256_MAGIC,
                BCRYPT_ECDH_PUBLIC_GENERIC_MAGIC,
            ),
        };
        let word =
            |at: usize| u32::from_le_bytes([blob[at], blob[at + 1], blob[at + 2], blob[at + 3]]);
        if blob.len() != ECC_BLOB_HEADER_BYTES + 2 * FIELD_BYTES || word(4) as usize != FIELD_BYTES
        {
            return Err(HelperError::OperationFailed);
        }
        // Some providers give the general header even for a named curve.
        let on_curve = word(0) == curve
            || (word(0) == generic
                && self.handle.property_text(NCRYPT_ECC_CURVE_NAME_PROPERTY)? == "nistP256");
        if !on_curve {
            return Err(HelperError::OperationFailed);
        }
        let mut point = [0x04; 1 + 2 * FIELD_BYTES];
        point[1..].copy_from_slice(&blob[ECC_BLOB_HEADER_BYTES..]);
        Ok(point)
    }

    fn sign_digest(&self, digest: &[u8; 32]) -> Result<[u8; 64]> {
        let mut signature = [0; 64];
        let mut written = 0;
        // SAFETY: both buffers are of the sizes given; ECDSA takes no padding.
        check(unsafe {
            NCryptSignHash(
                self.handle.0,
                null(),
                digest.as_ptr(),
                32,
                signature.as_mut_ptr(),
                64,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        })?;
        (written == 64)
            .then_some(signature)
            .ok_or(HelperError::OperationFailed)
    }

    fn wrapping_secret(&self, info: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
        let mut secret = 0;
        // SAFETY: the key is both halves of the agreement, open for the call.
        let status = unsafe {
            NCryptSecretAgreement(
                self.handle.0,
                self.handle.0,
                &mut secret,
                NCRYPT_SILENT_FLAG,
            )
        };
        let secret = opened(status, secret)?;
        let mut hash: Vec<u16> = "SHA256\0".encode_utf16().collect();
        let mut info = info.to_vec();
        let mut buffers = [
            BCryptBuffer {
                cbBuffer: (hash.len() * 2) as u32,
                BufferType: KDF_HASH_ALGORITHM,
                pvBuffer: hash.as_mut_ptr().cast(),
            },
            BCryptBuffer {
                cbBuffer: length(&info)?,
                BufferType: KDF_SECRET_APPEND,
                pvBuffer: info.as_mut_ptr().cast(),
            },
        ];
        let parameters = BCryptBufferDesc {
            ulVersion: BCRYPTBUFFER_VERSION,
            cBuffers: buffers.len() as u32,
            pBuffers: buffers.as_mut_ptr(),
        };
        let mut derived = Zeroizing::new([0; 32]);
        let mut written = 0;
        // SAFETY: the parameter buffers above outlive the call and `derived`
        // holds the 32 writable bytes given.
        check(unsafe {
            NCryptDeriveKey(
                secret.0,
                BCRYPT_KDF_HASH,
                &parameters,
                derived.as_mut_ptr(),
                32,
                &mut written,
                0,
            )
        })?;
        (written == 32)
            .then_some(derived)
            .ok_or(HelperError::OperationFailed)
    }
}

/// The calls against Windows' software provider, which every Windows has, so the
/// CI runner proves the marshalling without a TPM. The blob a TPM key is kept as
/// has no software counterpart; `with_a_tpm` covers it where there is one.
#[cfg(test)]
mod tests {
    use p256::ecdsa::signature::hazmat::PrehashVerifier;
    use sha2::{Digest, Sha256};
    use windows_sys::core::w;

    use super::*;

    #[test]
    fn signs_what_the_public_key_verifies() {
        let provider = open_provider(MS_KEY_STORAGE_PROVIDER).unwrap();
        let key = create_key(&provider, KeyUsage::Signing).unwrap();
        let digest: [u8; 32] = Sha256::digest(b"payload").into();
        let signature = key.sign_digest(&digest).unwrap();
        p256::ecdsa::VerifyingKey::from_sec1_bytes(&key.public_point().unwrap())
            .unwrap()
            .verify_prehash(
                &digest,
                &p256::ecdsa::Signature::from_slice(&signature).unwrap(),
            )
            .unwrap();
    }

    #[test]
    fn derives_one_wrapping_secret_per_key_and_purpose() {
        let provider = open_provider(MS_KEY_STORAGE_PROVIDER).unwrap();
        let key = create_key(&provider, KeyUsage::Wrapping).unwrap();
        p256::PublicKey::from_sec1_bytes(&key.public_point().unwrap()).unwrap();
        let secret = key.wrapping_secret(b"one").unwrap();
        assert_eq!(*secret, *key.wrapping_secret(b"one").unwrap());
        assert_ne!(*secret, *key.wrapping_secret(b"two").unwrap());
        let other = create_key(&provider, KeyUsage::Wrapping).unwrap();
        assert_ne!(*secret, *other.wrapping_secret(b"one").unwrap());
    }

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
