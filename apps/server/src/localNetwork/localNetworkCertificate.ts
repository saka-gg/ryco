/**
 * localNetworkCertificate - The certificate this node shows on its local
 * network (`docs/environment-routes.md`, "The local network").
 *
 * The node makes it once and keeps it with its other secrets. It names nothing
 * about the machine: a client accepts it only by its fingerprint, which the
 * node hands out over the end-to-end encrypted relay, so a certificate
 * authority or a host name would add nothing. Node can sign but not write
 * X.509, hence the few DER encoders below.
 *
 * @module localNetworkCertificate
 */
import * as Crypto from "node:crypto";

export interface LocalNetworkCertificate {
  readonly certificatePem: string;
  readonly privateKeyPem: string;
}

const der = (tag: number, ...parts: ReadonlyArray<Uint8Array>): Buffer => {
  const content = Buffer.concat(parts);
  const length: number[] = [];
  if (content.length < 0x80) length.push(content.length);
  else {
    for (let rest = content.length; rest > 0; rest = Math.floor(rest / 256)) {
      length.unshift(rest % 256);
    }
    length.unshift(0x80 | length.length);
  }
  return Buffer.concat([Uint8Array.from([tag, ...length]), content]);
};

const sequence = (...parts: ReadonlyArray<Uint8Array>) => der(0x30, ...parts);
const bytes = (...values: ReadonlyArray<number>) => Uint8Array.from(values);
/** RFC 5280: years from 2050 on are GeneralizedTime, earlier ones UTCTime. */
const time = (at: Date) => {
  const digits = at.toISOString().replace(/[-:T]/gu, "").slice(0, 14);
  return at.getUTCFullYear() >= 2050
    ? der(0x18, Buffer.from(`${digits}Z`))
    : der(0x17, Buffer.from(`${digits.slice(2)}Z`));
};

/** ecdsa-with-SHA256 (1.2.840.10045.4.3.2). */
const SIGNATURE_ALGORITHM = sequence(
  der(0x06, bytes(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02)),
);
/** commonName (2.5.4.3). */
const NAME = sequence(
  der(0x31, sequence(der(0x06, bytes(0x55, 0x04, 0x03)), der(0x0c, Buffer.from("Ryco")))),
);

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** A new P-256 key and a certificate over it, signed by itself. */
export function createLocalNetworkCertificate(nowMs: number): LocalNetworkCertificate {
  const { publicKey, privateKey } = Crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const serial = Crypto.randomBytes(16);
  // A positive integer without a leading zero octet.
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const body = sequence(
    der(0xa0, der(0x02, bytes(2))),
    der(0x02, serial),
    SIGNATURE_ALGORITHM,
    NAME,
    // Trust comes from the fingerprint, never from these dates; a clock that is
    // a day off must not matter either.
    sequence(time(new Date(nowMs - 2 * 24 * 60 * 60 * 1000)), time(new Date(nowMs + 20 * YEAR_MS))),
    NAME,
    publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = Crypto.sign("sha256", body, privateKey);
  const certificate = sequence(body, SIGNATURE_ALGORITHM, der(0x03, bytes(0), signature));
  return {
    certificatePem: `-----BEGIN CERTIFICATE-----\n${certificate
      .toString("base64")
      .replace(/.{1,64}/gu, "$&\n")}-----END CERTIFICATE-----\n`,
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/** The SHA-256 over the certificate's DER bytes, base64url, as a client pins it. */
export function certificateSha256(certificatePem: string): string {
  return Crypto.createHash("sha256")
    .update(new Crypto.X509Certificate(certificatePem).raw)
    .digest("base64url");
}
