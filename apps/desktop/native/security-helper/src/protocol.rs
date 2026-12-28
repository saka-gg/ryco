//! Requests and answers, one JSON object per line. The same as the macOS
//! helper's, so the desktop drives both the same way: exact keys, canonical
//! base64, bounded sizes, and an answer that carries nothing of the request.
//! Nothing persists between requests: each one brings its own key record.

use std::io::{BufRead, Read, Write};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

use crate::agreement;
use crate::error::{HelperError, Result};
use crate::provider::{DeviceKey, KeyProvider, KeyUsage};
use crate::{records, signature};

const MAXIMUM_REQUEST_BYTES: usize = 128 * 1024;
const MAXIMUM_PAYLOAD_BYTES: usize = 64 * 1024;

type Request = Map<String, Value>;

/// Answers every line until the input ends.
pub fn serve<P: KeyProvider>(
    provider: &P,
    input: impl Read,
    mut output: impl Write,
) -> std::io::Result<()> {
    let mut input = std::io::BufReader::new(input);
    let mut answered = false;
    loop {
        let mut line = Vec::new();
        let limit = (MAXIMUM_REQUEST_BYTES + 1) as u64;
        let read = input.by_ref().take(limit).read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        let ended = line.last() == Some(&b'\n');
        if ended {
            line.pop();
        }
        if line.len() > MAXIMUM_REQUEST_BYTES {
            // An oversized line cannot be resynchronised: answer it and stop.
            return write_answer(&mut output, &Err(HelperError::InvalidRequest));
        }
        let mut answer = parse(&line).and_then(|request| perform(provider, &request));
        line.zeroize();
        write_answer(&mut output, &answer)?;
        if let Ok(fields) = &mut answer {
            forget(fields);
        }
        answered = true;
    }
    if !answered {
        write_answer(&mut output, &Err(HelperError::InvalidRequest))?;
    }
    Ok(())
}

fn write_answer(output: &mut impl Write, answer: &Result<Request>) -> std::io::Result<()> {
    let mut line = match answer {
        Ok(fields) => {
            let mut body = fields.clone();
            body.insert("ok".into(), true.into());
            let line = serde_json::to_vec(&body);
            forget(&mut body);
            line
        }
        Err(error) => serde_json::to_vec(&json!({ "error": error.code(), "ok": false })),
    }?;
    line.push(b'\n');
    let written = output.write_all(&line).and_then(|()| output.flush());
    line.zeroize();
    written
}

fn forget(fields: &mut Request) {
    for (_, value) in fields.iter_mut() {
        if let Value::String(text) = value {
            text.zeroize();
        }
    }
}

fn parse(line: &[u8]) -> Result<Request> {
    match serde_json::from_slice(line) {
        Ok(Value::Object(request)) => Ok(request),
        _ => Err(HelperError::InvalidRequest),
    }
}

fn text<'a>(request: &'a Request, key: &str) -> Result<&'a str> {
    request
        .get(key)
        .and_then(Value::as_str)
        .ok_or(HelperError::InvalidRequest)
}

fn exact_keys(request: &Request, keys: &[&str]) -> Result<()> {
    let exact = request.len() == keys.len() && keys.iter().all(|key| request.contains_key(*key));
    exact.then_some(()).ok_or(HelperError::InvalidRequest)
}

fn bytes(request: &Request, key: &str, maximum: usize) -> Result<Vec<u8>> {
    let encoded = text(request, key)?;
    // The standard engine takes canonical base64 only: padded, no stray bits.
    let decoded = STANDARD
        .decode(encoded)
        .map_err(|_| HelperError::InvalidRequest)?;
    let bounded = !decoded.is_empty() && decoded.len() <= maximum;
    bounded
        .then_some(decoded)
        .ok_or(HelperError::InvalidRequest)
}

fn record(request: &Request) -> Result<Vec<u8>> {
    bytes(request, "keyRecord", records::MAXIMUM_RECORD_BYTES)
}

fn answer(fields: impl IntoIterator<Item = (&'static str, String)>) -> Result<Request> {
    Ok(fields
        .into_iter()
        .map(|(key, value)| (key.to_owned(), Value::String(value)))
        .collect())
}

fn perform<P: KeyProvider>(provider: &P, request: &Request) -> Result<Request> {
    match text(request, "operation")? {
        "hardware.check" => {
            exact_keys(request, &["operation"])?;
            provider.check()?;
            answer([("backing", P::CUSTODY.to_owned())])
        }
        "signing.create" => {
            exact_keys(request, &["operation"])?;
            let (key, blob) = provider.create(KeyUsage::Signing)?;
            let record = records::encode(KeyUsage::Signing, &blob, &[])?;
            answer([
                ("backing", P::CUSTODY.to_owned()),
                ("keyRecord", STANDARD.encode(record)),
                ("publicKey", STANDARD.encode(key.public_point()?)),
            ])
        }
        "signing.inspect" => {
            exact_keys(request, &["operation", "keyRecord"])?;
            let key = signing_key(provider, request)?;
            answer([
                ("backing", P::CUSTODY.to_owned()),
                ("publicKey", STANDARD.encode(key.public_point()?)),
            ])
        }
        "signing.sign" => {
            exact_keys(request, &["operation", "keyRecord", "payload"])?;
            let payload = bytes(request, "payload", MAXIMUM_PAYLOAD_BYTES)?;
            let key = signing_key(provider, request)?;
            let raw = key.sign_digest(&Sha256::digest(payload).into())?;
            answer([("signature", STANDARD.encode(signature::to_der(&raw)))])
        }
        "agreement.create" => {
            exact_keys(request, &["operation"])?;
            let created = agreement::create(provider)?;
            answer([
                ("keyRecord", STANDARD.encode(created.record)),
                ("publicKey", STANDARD.encode(created.public_key)),
            ])
        }
        "agreement.inspect" => {
            exact_keys(request, &["operation", "keyRecord"])?;
            let secret = agreement::open(provider, &record(request)?)?;
            answer([("publicKey", STANDARD.encode(agreement::public_key(&secret)))])
        }
        "agreement.borrow" => {
            exact_keys(request, &["operation", "keyRecord"])?;
            let secret = agreement::open(provider, &record(request)?)?;
            answer([("secretKey", STANDARD.encode(secret.as_ref()))])
        }
        "key.delete" => {
            exact_keys(request, &["operation", "keyRecord"])?;
            let record = record(request)?;
            let (usage, blob) = records::key(&record)?;
            provider.delete(usage, blob)?;
            answer([])
        }
        _ => Err(HelperError::InvalidRequest),
    }
}

fn signing_key<P: KeyProvider>(provider: &P, request: &Request) -> Result<P::Key> {
    let record = record(request)?;
    let (blob, _) = records::decode(KeyUsage::Signing, &record)?;
    provider.load(KeyUsage::Signing, blob)
}

#[cfg(test)]
mod tests {
    use p256::ecdsa::signature::Verifier;

    use super::*;
    use crate::software::SoftwareProvider;

    fn ask(provider: &SoftwareProvider, input: impl AsRef<[u8]>) -> Vec<Value> {
        let mut output = Vec::new();
        serve(provider, input.as_ref(), &mut output).unwrap();
        assert_eq!(output.last(), Some(&b'\n'));
        output
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice(line).unwrap())
            .collect()
    }

    fn one(provider: &SoftwareProvider, request: Value) -> Value {
        let mut answers = ask(provider, format!("{request}\n"));
        assert_eq!(answers.len(), 1);
        answers.remove(0)
    }

    fn keys(value: &Value) -> Vec<&str> {
        value
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect()
    }

    fn refused(code: &str) -> Value {
        json!({ "ok": false, "error": code })
    }

    #[test]
    fn signs_with_the_key_it_made() {
        let provider = SoftwareProvider::default();
        let created = one(&provider, json!({ "operation": "signing.create" }));
        assert_eq!(keys(&created), ["backing", "keyRecord", "ok", "publicKey"]);
        assert_eq!(created["backing"], "tpm");
        let record = &created["keyRecord"];
        let inspected = one(
            &provider,
            json!({ "operation": "signing.inspect", "keyRecord": record }),
        );
        assert_eq!(keys(&inspected), ["backing", "ok", "publicKey"]);
        assert_eq!(inspected["publicKey"], created["publicKey"]);

        let payload = STANDARD.encode("a DPoP proof");
        let signed = one(
            &provider,
            json!({ "operation": "signing.sign", "keyRecord": record, "payload": payload }),
        );
        assert_eq!(keys(&signed), ["ok", "signature"]);
        let point = STANDARD
            .decode(created["publicKey"].as_str().unwrap())
            .unwrap();
        let der = STANDARD
            .decode(signed["signature"].as_str().unwrap())
            .unwrap();
        p256::ecdsa::VerifyingKey::from_sec1_bytes(&point)
            .unwrap()
            .verify(
                b"a DPoP proof",
                &p256::ecdsa::Signature::from_der(&der).unwrap(),
            )
            .unwrap();
    }

    #[test]
    fn lends_the_agreement_key_it_announced() {
        let provider = SoftwareProvider::default();
        let created = one(&provider, json!({ "operation": "agreement.create" }));
        assert_eq!(keys(&created), ["keyRecord", "ok", "publicKey"]);
        let record = &created["keyRecord"];
        let inspected = one(
            &provider,
            json!({ "operation": "agreement.inspect", "keyRecord": record }),
        );
        assert_eq!(
            inspected,
            json!({ "ok": true, "publicKey": created["publicKey"] })
        );
        let lent = one(
            &provider,
            json!({ "operation": "agreement.borrow", "keyRecord": record }),
        );
        assert_eq!(keys(&lent), ["ok", "secretKey"]);
        let secret = STANDARD
            .decode(lent["secretKey"].as_str().unwrap())
            .unwrap();
        let public = agreement::public_key(&secret.try_into().unwrap());
        assert_eq!(created["publicKey"], STANDARD.encode(public));
        // One key's record never works as the other's.
        assert_eq!(
            one(
                &provider,
                json!({ "operation": "signing.inspect", "keyRecord": record })
            ),
            refused("operation_failed")
        );
    }

    #[test]
    fn deletes_the_key_of_either_record_and_can_be_asked_twice() {
        let provider = SoftwareProvider::default();
        for made in ["signing", "agreement"] {
            let created = one(&provider, json!({ "operation": format!("{made}.create") }));
            let record = &created["keyRecord"];
            let delete = json!({ "operation": "key.delete", "keyRecord": record });
            assert_eq!(one(&provider, delete.clone()), json!({ "ok": true }));
            assert_eq!(
                one(
                    &provider,
                    json!({ "operation": format!("{made}.inspect"), "keyRecord": record })
                ),
                refused("key_lost")
            );
            assert_eq!(one(&provider, delete), json!({ "ok": true }));
        }
        assert_eq!(
            one(
                &provider,
                json!({ "operation": "key.delete", "keyRecord": STANDARD.encode("nothing") })
            ),
            refused("operation_failed")
        );
    }

    #[test]
    fn answers_line_by_line_and_a_last_one_without_an_end() {
        let provider = SoftwareProvider::default();
        let answers = ask(
            &provider,
            "{\"operation\":\"nothing\"}\n\n{\"operation\":\"agreement.create\"}",
        );
        assert_eq!(answers[0], refused("invalid_request"));
        assert_eq!(answers[1], refused("invalid_request"));
        assert_eq!(answers[2]["ok"], true);
        assert_eq!(ask(&provider, ""), [refused("invalid_request")]);
    }

    #[test]
    fn takes_exact_canonical_bounded_requests_only() {
        let provider = SoftwareProvider::default();
        let created = one(&provider, json!({ "operation": "signing.create" }));
        let record = created["keyRecord"].as_str().unwrap();
        for bad in [
            json!([]),
            json!({}),
            json!({ "operation": 1 }),
            json!({ "operation": "signing.create", "extra": true }),
            json!({ "operation": "signing.inspect" }),
            json!({ "operation": "signing.inspect", "keyRecord": "" }),
            json!({ "operation": "signing.inspect", "keyRecord": format!("{record}\n") }),
            json!({ "operation": "signing.inspect", "keyRecord": record.trim_end_matches('=').to_owned() + "*" }),
            json!({ "operation": "signing.sign", "keyRecord": record, "payload": "" }),
            json!({
                "operation": "signing.sign",
                "keyRecord": record,
                "payload": STANDARD.encode(vec![0; MAXIMUM_PAYLOAD_BYTES + 1]),
            }),
        ] {
            assert_eq!(one(&provider, bad), refused("invalid_request"));
        }
        // The largest payload the desktop signs fits one line.
        let payload = STANDARD.encode(vec![1; MAXIMUM_PAYLOAD_BYTES]);
        let signed = one(
            &provider,
            json!({ "operation": "signing.sign", "keyRecord": record, "payload": payload }),
        );
        assert_eq!(signed["ok"], true);
        // Nothing after an oversized line is read.
        let mut input = vec![b' '; MAXIMUM_REQUEST_BYTES + 1];
        input.extend(b"\n{\"operation\":\"signing.create\"}\n");
        assert_eq!(ask(&provider, input), [refused("invalid_request")]);
    }

    #[test]
    fn says_that_there_is_no_tpm_and_that_a_key_is_gone() {
        let provider = SoftwareProvider::default();
        let check = json!({ "operation": "hardware.check" });
        assert_eq!(
            one(&provider, check.clone()),
            json!({ "ok": true, "backing": "tpm" })
        );
        let created = one(&provider, json!({ "operation": "signing.create" }));
        let agreement = one(&provider, json!({ "operation": "agreement.create" }));
        let inspect = json!({ "operation": "signing.inspect", "keyRecord": created["keyRecord"] });
        let borrow =
            json!({ "operation": "agreement.borrow", "keyRecord": agreement["keyRecord"] });
        provider.epoch.set(1);
        assert_eq!(one(&provider, inspect.clone()), refused("key_lost"));
        assert_eq!(one(&provider, borrow), refused("key_lost"));
        provider.missing.set(true);
        assert_eq!(one(&provider, check), refused("unavailable"));
        assert_eq!(one(&provider, inspect), refused("unavailable"));
        assert_eq!(
            one(&provider, json!({ "operation": "agreement.create" })),
            refused("unavailable")
        );
    }
}
