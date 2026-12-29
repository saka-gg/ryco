//! The X25519 key of the account's encrypted connections. Neither a TPM nor
//! Windows' key store has X25519, so it is kept sealed under a key that only a
//! P-256 key in there can derive, and lent to the desktop for one handshake at a
//! time.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

use crate::error::{HelperError, Result};
use crate::provider::{DeviceKey, KeyProvider, KeyUsage};
use crate::records;

const SHARED_INFO: &[u8] = b"ryco.desktop.x25519-wrap.v1";
const NONCE_BYTES: usize = 12;

pub struct CreatedAgreementKey {
    pub record: Vec<u8>,
    pub public_key: [u8; 32],
}

pub fn create<P: KeyProvider>(provider: &P) -> Result<CreatedAgreementKey> {
    let (wrapping, blob) = provider.create(KeyUsage::Wrapping)?;
    seal_new(provider, &wrapping, &blob).inspect_err(|_| {
        // Nobody would ever ask for it again.
        let _ = provider.delete(KeyUsage::Wrapping, &blob);
    })
}

fn seal_new<P: KeyProvider>(
    provider: &P,
    wrapping: &P::Key,
    blob: &[u8],
) -> Result<CreatedAgreementKey> {
    let mut secret = Zeroizing::new([0; 32]);
    let mut nonce = [0; NONCE_BYTES];
    getrandom::fill(secret.as_mut()).map_err(|_| HelperError::OperationFailed)?;
    getrandom::fill(&mut nonce).map_err(|_| HelperError::OperationFailed)?;
    let mut sealed = nonce.to_vec();
    sealed.extend(
        cipher(wrapping)?
            .encrypt(&Nonce::from(nonce), payload(secret.as_ref(), blob))
            .map_err(|_| HelperError::OperationFailed)?,
    );
    let record = records::encode(KeyUsage::Wrapping, blob, &sealed)?;
    // What cannot be opened again would only fail at the first handshake.
    if open(provider, &record)?.as_ref() != secret.as_ref() {
        return Err(HelperError::OperationFailed);
    }
    Ok(CreatedAgreementKey {
        record,
        public_key: public_key(&secret),
    })
}

pub fn open<P: KeyProvider>(provider: &P, record: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    let (blob, sealed) = records::decode(KeyUsage::Wrapping, record)?;
    let wrapping = provider.load(KeyUsage::Wrapping, blob)?;
    let (nonce, ciphertext) = sealed
        .split_first_chunk::<NONCE_BYTES>()
        .ok_or(HelperError::OperationFailed)?;
    let opened = Zeroizing::new(
        cipher(&wrapping)?
            .decrypt(&Nonce::from(*nonce), payload(ciphertext, blob))
            .map_err(|_| HelperError::OperationFailed)?,
    );
    let mut secret = Zeroizing::new([0; 32]);
    if opened.len() != secret.len() {
        return Err(HelperError::OperationFailed);
    }
    secret.copy_from_slice(&opened);
    Ok(secret)
}

pub fn public_key(secret: &[u8; 32]) -> [u8; 32] {
    PublicKey::from(&StaticSecret::from(*secret)).to_bytes()
}

fn cipher(wrapping: &impl DeviceKey) -> Result<Aes256Gcm> {
    let key = wrapping.wrapping_secret(SHARED_INFO)?;
    Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| HelperError::OperationFailed)
}

/// The sealed key belongs to this one key blob.
fn payload<'a>(message: &'a [u8], blob: &'a [u8]) -> Payload<'a, 'a> {
    Payload {
        msg: message,
        aad: blob,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::software::SoftwareProvider;

    #[test]
    fn opens_with_the_key_that_sealed_it_and_no_other() {
        let provider = SoftwareProvider::default();
        let created = create(&provider).unwrap();
        let secret = open(&provider, &created.record).unwrap();
        assert_eq!(public_key(&secret), created.public_key);

        let other = create(&provider).unwrap();
        assert_ne!(other.public_key, created.public_key);
        let (blob, _) = records::decode(KeyUsage::Wrapping, &other.record).unwrap();
        let (_, sealed) = records::decode(KeyUsage::Wrapping, &created.record).unwrap();
        let mixed = records::encode(KeyUsage::Wrapping, blob, sealed).unwrap();
        assert_eq!(open(&provider, &mixed), Err(HelperError::OperationFailed));
    }

    #[test]
    fn an_altered_record_does_not_open() {
        let provider = SoftwareProvider::default();
        let created = create(&provider).unwrap();
        for index in [
            created.record.len() - 1,
            created.record.len() - records::SEALED_BYTES,
        ] {
            let mut altered = created.record.clone();
            altered[index] ^= 1;
            assert_eq!(open(&provider, &altered), Err(HelperError::OperationFailed));
        }
    }
}
