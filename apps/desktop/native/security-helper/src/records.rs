//! What the desktop keeps (encrypted, by its own protected storage) and hands
//! back with each request. A record names its format and what it is for, and is
//! read as strictly as it is written: a signing key's record never opens as the
//! agreement key's.

use crate::error::{HelperError, Result};
use crate::provider::KeyUsage;

const VERSION: u8 = 1;
const SIGNING: u8 = 1;
const AGREEMENT: u8 = 2;
/// Version, kind and the key blob's length.
const HEADER_BYTES: usize = 4;
/// A TPM's P-256 key blob takes a few hundred bytes, a name in Windows' store 49.
pub const MAXIMUM_BLOB_BYTES: usize = 2 * 1024;
/// Nonce, 32 sealed bytes and the tag.
pub const SEALED_BYTES: usize = 12 + 32 + 16;
pub const MAXIMUM_RECORD_BYTES: usize = HEADER_BYTES + MAXIMUM_BLOB_BYTES + SEALED_BYTES;

fn kind(usage: KeyUsage) -> u8 {
    match usage {
        KeyUsage::Signing => SIGNING,
        KeyUsage::Wrapping => AGREEMENT,
    }
}

fn tail_bytes(usage: KeyUsage) -> usize {
    match usage {
        KeyUsage::Signing => 0,
        KeyUsage::Wrapping => SEALED_BYTES,
    }
}

pub fn encode(usage: KeyUsage, blob: &[u8], sealed: &[u8]) -> Result<Vec<u8>> {
    if blob.is_empty() || blob.len() > MAXIMUM_BLOB_BYTES || sealed.len() != tail_bytes(usage) {
        return Err(HelperError::OperationFailed);
    }
    let length = u16::try_from(blob.len()).map_err(|_| HelperError::OperationFailed)?;
    let mut record = Vec::with_capacity(HEADER_BYTES + blob.len() + sealed.len());
    record.extend([VERSION, kind(usage)]);
    record.extend(length.to_be_bytes());
    record.extend(blob);
    record.extend(sealed);
    Ok(record)
}

/// The key blob, and the sealed bytes after it.
pub fn decode(usage: KeyUsage, record: &[u8]) -> Result<(&[u8], &[u8])> {
    let (header, body) = record
        .split_at_checked(HEADER_BYTES)
        .ok_or(HelperError::OperationFailed)?;
    let length = usize::from(u16::from_be_bytes([header[2], header[3]]));
    if header[0] != VERSION
        || header[1] != kind(usage)
        || length == 0
        || length > MAXIMUM_BLOB_BYTES
        || body.len() != length + tail_bytes(usage)
    {
        return Err(HelperError::OperationFailed);
    }
    Ok(body.split_at(length))
}

/// What the record's key is for, and the key blob.
pub fn key(record: &[u8]) -> Result<(KeyUsage, &[u8])> {
    [KeyUsage::Signing, KeyUsage::Wrapping]
        .into_iter()
        .find_map(|usage| Some((usage, decode(usage, record).ok()?.0)))
        .ok_or(HelperError::OperationFailed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_opens_only_as_what_it_is() {
        let sealed = [7; SEALED_BYTES];
        let agreement = encode(KeyUsage::Wrapping, b"blob", &sealed).unwrap();
        assert_eq!(
            decode(KeyUsage::Wrapping, &agreement),
            Ok((&b"blob"[..], &sealed[..]))
        );
        assert_eq!(
            decode(KeyUsage::Signing, &agreement),
            Err(HelperError::OperationFailed)
        );
        let signing = encode(KeyUsage::Signing, b"blob", &[]).unwrap();
        assert_eq!(
            decode(KeyUsage::Signing, &signing),
            Ok((&b"blob"[..], &[][..]))
        );
        assert_eq!(
            decode(KeyUsage::Wrapping, &signing),
            Err(HelperError::OperationFailed)
        );
        assert_eq!(key(&agreement), Ok((KeyUsage::Wrapping, &b"blob"[..])));
        assert_eq!(key(&signing), Ok((KeyUsage::Signing, &b"blob"[..])));
        assert_eq!(key(b"nothing"), Err(HelperError::OperationFailed));
    }

    #[test]
    fn a_record_of_another_length_or_version_is_refused() {
        let record = encode(KeyUsage::Signing, b"blob", &[]).unwrap();
        let mut newer = record.clone();
        newer[0] = 2;
        let mut longer = record.clone();
        longer.push(0);
        let mut empty = record.clone();
        empty.truncate(HEADER_BYTES);
        empty[3] = 0;
        for bad in [
            &newer[..],
            &longer[..],
            &empty[..],
            &record[..record.len() - 1],
            &[],
        ] {
            assert_eq!(
                decode(KeyUsage::Signing, bad),
                Err(HelperError::OperationFailed)
            );
        }
        assert!(encode(KeyUsage::Signing, &[0; MAXIMUM_BLOB_BYTES + 1], &[]).is_err());
        assert!(encode(KeyUsage::Signing, b"blob", b"tail").is_err());
        assert!(encode(KeyUsage::Wrapping, b"blob", &[0; SEALED_BYTES - 1]).is_err());
    }
}
