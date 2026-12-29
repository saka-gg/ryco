//! P-256 keys in Windows' own key store (CNG's "Microsoft Software Key Storage
//! Provider"), for a PC without a usable TPM whose person allowed it.
//!
//! Windows encrypts them for the person's Windows account, uses them in a
//! process of its own and gives none of them out through this API. That is what
//! a program can expect of Windows, not of a chip: whoever controls that Windows
//! account can still get at them. So the desktop never calls these keys
//! hardware-backed (docs/desktop-hub.md).
//!
//! The record holds the name Windows keeps the key under. Deleting the record
//! leaves the key, so the desktop asks for `key.delete` first.

use windows_sys::Win32::Security::Cryptography::MS_KEY_STORAGE_PROVIDER;

use crate::cng::{CngKey, Handle, KeyName, create_key, open_key, open_provider};
use crate::error::{HelperError, Result};
use crate::provider::{DeviceKey, KeyProvider, KeyUsage};

const NAME_PREFIX: &str = "Ryco account key ";
const NAME_RANDOM_BYTES: usize = 16;

pub struct WindowsStore;

impl KeyProvider for WindowsStore {
    type Key = CngKey;
    const CUSTODY: &'static str = "windows";

    fn check(&self) -> Result<()> {
        provider()?.supports_p256()
    }

    fn create(&self, usage: KeyUsage) -> Result<(CngKey, Vec<u8>)> {
        let provider = provider()?;
        let name = new_name()?;
        let key = create_key(&provider, usage, Some(&KeyName::new(&name)))?;
        // A key that does not open again would only fail at the next launch.
        let opens = open_key(&provider, usage, &KeyName::new(&name))
            .and_then(|again| Ok(again.public_point()? == key.public_point()?));
        if opens != Ok(true) {
            let _ = key.delete();
            return Err(HelperError::OperationFailed);
        }
        Ok((key, name.into_bytes()))
    }

    fn load(&self, usage: KeyUsage, blob: &[u8]) -> Result<CngKey> {
        let name = name_of(blob)?;
        open_key(&provider()?, usage, &name)
    }

    fn delete(&self, usage: KeyUsage, blob: &[u8]) -> Result<()> {
        match self.load(usage, blob) {
            Ok(key) => key.delete(),
            Err(HelperError::KeyLost) => Ok(()),
            Err(error) => Err(error),
        }
    }
}

fn provider() -> Result<Handle> {
    open_provider(MS_KEY_STORAGE_PROVIDER).map_err(|_| HelperError::Unavailable)
}

fn new_name() -> Result<String> {
    let mut random = [0_u8; NAME_RANDOM_BYTES];
    getrandom::fill(&mut random).map_err(|_| HelperError::OperationFailed)?;
    let hex: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!("{NAME_PREFIX}{hex}"))
}

/// Only a name this module made: a record never opens a key of another program.
fn name_of(blob: &[u8]) -> Result<KeyName> {
    let name = std::str::from_utf8(blob).map_err(|_| HelperError::OperationFailed)?;
    let made_here = name.strip_prefix(NAME_PREFIX).is_some_and(|random| {
        random.len() == 2 * NAME_RANDOM_BYTES
            && random
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    });
    made_here
        .then(|| KeyName::new(name))
        .ok_or(HelperError::OperationFailed)
}

#[cfg(test)]
mod tests {
    use p256::ecdsa::signature::hazmat::PrehashVerifier;
    use sha2::{Digest, Sha256};
    use windows_sys::Win32::Security::Cryptography::{
        BCRYPT_ECCPRIVATE_BLOB, NCRYPT_PKCS8_PRIVATE_KEY_BLOB,
    };

    use super::*;

    #[test]
    fn a_key_opens_again_signs_and_is_gone_once_deleted() {
        assert_eq!(WindowsStore.check(), Ok(()));
        let (key, blob) = WindowsStore.create(KeyUsage::Signing).unwrap();
        let point = key.public_point().unwrap();
        drop(key);

        let opened = WindowsStore.load(KeyUsage::Signing, &blob).unwrap();
        assert_eq!(opened.public_point(), Ok(point));
        let digest: [u8; 32] = Sha256::digest(b"payload").into();
        p256::ecdsa::VerifyingKey::from_sec1_bytes(&point)
            .unwrap()
            .verify_prehash(
                &digest,
                &p256::ecdsa::Signature::from_slice(&opened.sign_digest(&digest).unwrap()).unwrap(),
            )
            .unwrap();
        assert!(WindowsStore.load(KeyUsage::Wrapping, &blob).is_err());

        WindowsStore.delete(KeyUsage::Signing, &blob).unwrap();
        drop(opened);
        assert_eq!(
            WindowsStore.load(KeyUsage::Signing, &blob).err(),
            Some(HelperError::KeyLost)
        );
        assert_eq!(WindowsStore.delete(KeyUsage::Signing, &blob), Ok(()));
    }

    #[test]
    fn windows_gives_no_private_key_out() {
        let (_, blob) = WindowsStore.create(KeyUsage::Signing).unwrap();
        let opened = WindowsStore.load(KeyUsage::Signing, &blob).unwrap();
        for format in [BCRYPT_ECCPRIVATE_BLOB, NCRYPT_PKCS8_PRIVATE_KEY_BLOB] {
            assert!(opened.export(format, 4096).is_err());
        }
        opened.delete().unwrap();
    }

    #[test]
    fn keeps_the_agreement_key_too() {
        let created = crate::agreement::create(&WindowsStore).unwrap();
        let secret = crate::agreement::open(&WindowsStore, &created.record).unwrap();
        assert_eq!(crate::agreement::public_key(&secret), created.public_key);
        let (usage, blob) = crate::records::key(&created.record).unwrap();
        WindowsStore.delete(usage, blob).unwrap();
        assert_eq!(
            crate::agreement::open(&WindowsStore, &created.record).err(),
            Some(HelperError::KeyLost)
        );
    }

    #[test]
    fn opens_no_name_it_did_not_make() {
        for name in [
            "",
            "Ryco account key ",
            "Another program's key",
            "Ryco account key 0123456789ABCDEF0123456789ABCDEF",
            "Ryco account key 0123456789abcdef0123456789abcdef\0",
        ] {
            assert_eq!(
                WindowsStore.load(KeyUsage::Signing, name.as_bytes()).err(),
                Some(HelperError::OperationFailed)
            );
        }
    }
}
