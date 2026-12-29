//! P-256 keys in memory, for the tests of what surrounds the real ones. Never part of
//! the shipped helper (`#[cfg(test)]`).

use std::cell::{Cell, RefCell};

use p256::ecdsa::signature::hazmat::PrehashSigner;
use p256::elliptic_curve::sec1::ToEncodedPoint;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::error::{HelperError, Result};
use crate::provider::{DeviceKey, KeyProvider, KeyUsage, PublicPoint};

#[derive(Default)]
pub struct SoftwareProvider {
    /// As without a TPM.
    pub missing: Cell<bool>,
    /// As after the TPM was cleared: keys made before are gone.
    pub epoch: Cell<u8>,
    pub deleted: RefCell<Vec<Vec<u8>>>,
}

pub struct SoftwareKey(p256::SecretKey);

impl KeyProvider for SoftwareProvider {
    type Key = SoftwareKey;
    const CUSTODY: &'static str = "tpm";

    fn check(&self) -> Result<()> {
        if self.missing.get() {
            Err(HelperError::Unavailable)
        } else {
            Ok(())
        }
    }

    fn create(&self, usage: KeyUsage) -> Result<(SoftwareKey, Vec<u8>)> {
        if self.missing.get() {
            return Err(HelperError::Unavailable);
        }
        loop {
            let mut bytes = [0; 32];
            getrandom::fill(&mut bytes).unwrap();
            if let Ok(secret) = p256::SecretKey::from_slice(&bytes) {
                let mut blob = vec![self.epoch.get(), usage as u8];
                blob.extend(bytes);
                return Ok((SoftwareKey(secret), blob));
            }
        }
    }

    fn load(&self, usage: KeyUsage, blob: &[u8]) -> Result<SoftwareKey> {
        if self.missing.get() {
            return Err(HelperError::Unavailable);
        }
        if blob.len() != 34 || blob[1] != usage as u8 {
            return Err(HelperError::OperationFailed);
        }
        if blob[0] != self.epoch.get() || self.deleted.borrow().iter().any(|gone| gone == blob) {
            return Err(HelperError::KeyLost);
        }
        p256::SecretKey::from_slice(&blob[2..])
            .map(SoftwareKey)
            .map_err(|_| HelperError::OperationFailed)
    }

    fn delete(&self, _usage: KeyUsage, blob: &[u8]) -> Result<()> {
        self.deleted.borrow_mut().push(blob.to_vec());
        Ok(())
    }
}

impl DeviceKey for SoftwareKey {
    fn public_point(&self) -> Result<PublicPoint> {
        Ok(self
            .0
            .public_key()
            .to_encoded_point(false)
            .as_bytes()
            .try_into()
            .unwrap())
    }

    fn sign_digest(&self, digest: &[u8; 32]) -> Result<[u8; 64]> {
        let signature: p256::ecdsa::Signature = p256::ecdsa::SigningKey::from(&self.0)
            .sign_prehash(digest)
            .unwrap();
        Ok(signature.to_bytes().into())
    }

    fn wrapping_secret(&self, info: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
        let shared =
            p256::ecdh::diffie_hellman(self.0.to_nonzero_scalar(), self.0.public_key().as_affine());
        let mut hash = Sha256::new();
        hash.update(shared.raw_secret_bytes());
        hash.update(info);
        Ok(Zeroizing::new(hash.finalize().into()))
    }
}
