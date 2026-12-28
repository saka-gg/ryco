//! P-256 keys through CNG, Windows' key storage API: what the TPM's provider
//! (`tpm.rs`) and Windows' own (`windows_store.rs`) have in common.

use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::NTE_BAD_KEYSET;
use windows_sys::Win32::Security::Cryptography::*;
use windows_sys::core::{HRESULT, PCWSTR};
use zeroize::Zeroizing;

use crate::error::{HelperError, Result};
use crate::provider::{DeviceKey, KeyUsage, PublicPoint};

const FIELD_BYTES: usize = 32;
/// `BCRYPT_ECCKEY_BLOB`: the magic and the size of a coordinate, then `x` and `y`.
const ECC_BLOB_HEADER_BYTES: usize = 8;

/// What Windows keeps a persisted key under.
pub(crate) struct KeyName(Vec<u16>);

impl KeyName {
    pub(crate) fn new(name: &str) -> Self {
        Self(name.encode_utf16().chain([0]).collect())
    }

    fn as_ptr(&self) -> PCWSTR {
        self.0.as_ptr()
    }
}

pub(crate) struct Handle(usize);

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: a provider, key or secret handle this module opened, freed once.
        unsafe { NCryptFreeObject(self.0) };
    }
}

pub(crate) fn check(status: HRESULT) -> Result<()> {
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

pub(crate) fn open_provider(name: PCWSTR) -> Result<Handle> {
    let mut handle = 0;
    // SAFETY: `name` is a constant terminated string, `handle` is written.
    opened(
        unsafe { NCryptOpenStorageProvider(&mut handle, name, 0) },
        handle,
    )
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

    pub(crate) fn property_u32(&self, name: PCWSTR) -> Result<u32> {
        let mut value = [0; 4];
        let written = self.property(name, &mut value)?;
        (written == 4)
            .then(|| u32::from_le_bytes(value))
            .ok_or(HelperError::OperationFailed)
    }

    /// Whether every P-256 operation Ryco needs is there.
    pub(crate) fn supports_p256(&self) -> Result<()> {
        for algorithm in [NCRYPT_ECDSA_P256_ALGORITHM, NCRYPT_ECDH_P256_ALGORITHM] {
            // SAFETY: the provider is open and the algorithm is a constant.
            check(unsafe { NCryptIsAlgSupported(self.0, algorithm, NCRYPT_SILENT_FLAG) })
                .map_err(|_| HelperError::Unavailable)?;
        }
        Ok(())
    }

    /// Before the key is finalized. It is Windows' default; said, not assumed.
    fn forbid_export(&self) -> Result<()> {
        let policy = 0_u32.to_le_bytes();
        // SAFETY: `policy` holds the four readable bytes given.
        check(unsafe {
            NCryptSetProperty(
                self.0,
                NCRYPT_EXPORT_POLICY_PROPERTY,
                policy.as_ptr(),
                4,
                NCRYPT_PERSIST_FLAG | NCRYPT_SILENT_FLAG,
            )
        })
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

/// A new key in `provider`. Without a name Windows persists nothing of it.
pub(crate) fn create_key(
    provider: &Handle,
    usage: KeyUsage,
    name: Option<&KeyName>,
) -> Result<CngKey> {
    let algorithm = match usage {
        KeyUsage::Signing => NCRYPT_ECDSA_P256_ALGORITHM,
        KeyUsage::Wrapping => NCRYPT_ECDH_P256_ALGORITHM,
    };
    let mut handle = 0;
    // SAFETY: `provider` is open, the algorithm is a constant, and the name is
    // terminated, or null for a key that is not persisted.
    let status = unsafe {
        NCryptCreatePersistedKey(
            provider.0,
            &mut handle,
            algorithm,
            name.map_or(null(), KeyName::as_ptr),
            0,
            0,
        )
    };
    let handle = opened(status, handle)?;
    if name.is_some() {
        handle.forbid_export()?;
    }
    // SAFETY: the key was just created and is finalized once. Silent: no dialog
    // may appear from a process nobody sees.
    check(unsafe { NCryptFinalizeKey(handle.0, NCRYPT_SILENT_FLAG) })?;
    Ok(CngKey { handle, usage })
}

/// The unnamed key an opaque blob holds.
pub(crate) fn load_key(provider: &Handle, usage: KeyUsage, blob: &[u8]) -> Result<CngKey> {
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
    known(opened(status, handle)?, usage)
}

/// The key Windows keeps under `name`; `KeyLost` when there is none.
pub(crate) fn open_key(provider: &Handle, usage: KeyUsage, name: &KeyName) -> Result<CngKey> {
    let mut handle = 0;
    // SAFETY: `provider` is open and `name` is terminated.
    let status = unsafe {
        NCryptOpenKey(
            provider.0,
            &mut handle,
            name.as_ptr(),
            0,
            NCRYPT_SILENT_FLAG,
        )
    };
    if status == NTE_BAD_KEYSET {
        return Err(HelperError::KeyLost);
    }
    known(opened(status, handle)?, usage)
}

/// A loaded key, once it is what the record says.
fn known(handle: Handle, usage: KeyUsage) -> Result<CngKey> {
    let key = CngKey { handle, usage };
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
    /// Takes a persisted key out of Windows.
    pub(crate) fn delete(self) -> Result<()> {
        // SAFETY: the handle is open and used for nothing else.
        check(unsafe { NCryptDeleteKey(self.handle.0, NCRYPT_SILENT_FLAG) })?;
        // Deleting freed the handle.
        std::mem::forget(self);
        Ok(())
    }

    pub(crate) fn export(&self, format: PCWSTR, maximum: usize) -> Result<Vec<u8>> {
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

impl DeviceKey for CngKey {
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

/// The calls against Windows' own provider, which every Windows has, so the CI
/// runner proves the marshalling without a TPM.
#[cfg(test)]
mod tests {
    use p256::ecdsa::signature::hazmat::PrehashVerifier;
    use sha2::{Digest, Sha256};

    use super::*;

    #[test]
    fn signs_what_the_public_key_verifies() {
        let provider = open_provider(MS_KEY_STORAGE_PROVIDER).unwrap();
        let key = create_key(&provider, KeyUsage::Signing, None).unwrap();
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
        let key = create_key(&provider, KeyUsage::Wrapping, None).unwrap();
        p256::PublicKey::from_sec1_bytes(&key.public_point().unwrap()).unwrap();
        let secret = key.wrapping_secret(b"one").unwrap();
        assert_eq!(*secret, *key.wrapping_secret(b"one").unwrap());
        assert_ne!(*secret, *key.wrapping_secret(b"two").unwrap());
        let other = create_key(&provider, KeyUsage::Wrapping, None).unwrap();
        assert_ne!(*secret, *other.wrapping_secret(b"one").unwrap());
    }
}
