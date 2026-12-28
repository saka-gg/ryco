/// `r` and `s`, as CNG gives them, in the DER form the desktop reads (the one
/// the Secure Enclave gives).
pub fn to_der(raw: &[u8; 64]) -> Vec<u8> {
    let (r, s) = raw.split_at(32);
    let mut body = integer(r);
    body.extend(integer(s));
    // At most 2 * (2 + 33) bytes: one length byte is enough.
    let mut der = vec![0x30, body.len() as u8];
    der.extend(body);
    der
}

fn integer(bytes: &[u8]) -> Vec<u8> {
    let start = bytes
        .iter()
        .position(|byte| *byte != 0)
        .unwrap_or(bytes.len() - 1);
    let digits = &bytes[start..];
    let padded = digits[0] & 0x80 != 0;
    let mut der = vec![0x02, digits.len() as u8 + u8::from(padded)];
    if padded {
        der.push(0);
    }
    der.extend(digits);
    der
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_minimal_positive_integers() {
        let mut raw = [0; 64];
        raw[31] = 0x01;
        raw[32] = 0x80;
        let der = to_der(&raw);
        assert_eq!(&der[..5], &[0x30, 38, 0x02, 0x01, 0x01]);
        assert_eq!(&der[5..9], &[0x02, 33, 0x00, 0x80]);
        assert_eq!(der.len(), 40);
    }

    #[test]
    fn agrees_with_an_independent_encoder() {
        for seed in 0..64u8 {
            let mut raw = [0; 64];
            for (index, byte) in raw.iter_mut().enumerate() {
                *byte = (index as u8)
                    .wrapping_mul(37)
                    .wrapping_add(seed.wrapping_mul(101));
            }
            // Keep both below the group order, and sometimes short.
            raw[0] = if seed % 3 == 0 { 0 } else { seed };
            raw[32] = if seed % 5 == 0 { 0 } else { seed | 0x80 } & 0xf0;
            let signature = p256::ecdsa::Signature::from_slice(&raw).unwrap();
            assert_eq!(to_der(&raw), signature.to_der().as_bytes());
        }
    }
}
