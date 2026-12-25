/**
 * The certificate of a throwaway Hub: made here, trusted by a simulator for one run, and taken
 * away again. Only one made here is ever added, because the shared simulators belong to everyone
 * on this Mac, and whoever holds an authority's key can read what a simulator sends.
 */
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

const defaultRecords = path.join(os.homedir(), "Library/Caches/ryco-native/hub-certificates");
const DAYS = "7";

/** Of the first certificate in the file, which is the one `simctl` adds. */
const fingerprint = (certificate: string): string =>
  new X509Certificate(fs.readFileSync(certificate)).fingerprint256.replaceAll(":", "");

const openssl = (...args: ReadonlyArray<string>) =>
  execFileSync("/usr/bin/openssl", args, { stdio: ["ignore", "ignore", "pipe"] });

/**
 * Writes an authority (`ca.pem`) and, signed by it, the certificate and key for the Hub to serve
 * `host` with (`server.pem`, `server.key`). Nobody can sign with the authority again: its key is
 * thrown away.
 */
export function createHubCertificate(
  directory: string,
  host: string,
  records: string = defaultRecords,
): void {
  fs.mkdirSync(directory, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-hub-certificate-"));
  const [authority, server, serverKey] = ["ca.pem", "server.pem", "server.key"].map((name) =>
    path.join(directory, name),
  ) as [string, string, string];
  const inScratch = (name: string) => path.join(scratch, name);
  try {
    fs.writeFileSync(
      inScratch("authority.cnf"),
      `[req]
distinguished_name = name
x509_extensions = extensions
prompt = no
[name]
CN = Ryco UI tests (throwaway)
[extensions]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign
subjectKeyIdentifier = hash
`,
    );
    // Its own name: with the authority's, OpenSSL takes the certificate for a self-signed one. The
    // system's openssl does not take the name from `-subj` here.
    fs.writeFileSync(
      inScratch("request.cnf"),
      `[req]
distinguished_name = name
prompt = no
[name]
CN = Ryco UI tests Hub
`,
    );
    fs.writeFileSync(
      inScratch("server.cnf"),
      `subjectAltName = ${net.isIP(host) ? "IP" : "DNS"}:${host}
basicConstraints = critical,CA:FALSE
extendedKeyUsage = serverAuth
`,
    );
    const authorityKey = inScratch("authority.key");
    for (const key of [authorityKey, serverKey]) {
      openssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", key);
      fs.chmodSync(key, 0o600);
    }
    openssl(
      ...["req", "-x509", "-new", "-sha256", "-days", DAYS, "-config", inScratch("authority.cnf")],
      ...["-key", authorityKey, "-out", authority],
    );
    openssl(
      ...["req", "-new", "-sha256", "-config", inScratch("request.cnf")],
      ...["-key", serverKey, "-out", inScratch("server.csr")],
    );
    openssl(
      ...["x509", "-req", "-sha256", "-days", DAYS, "-in", inScratch("server.csr")],
      ...["-CA", authority, "-CAkey", authorityKey, "-CAcreateserial"],
      ...["-CAserial", inScratch("serial"), "-extfile", inScratch("server.cnf"), "-out", server],
    );
    fs.mkdirSync(records, { recursive: true });
    fs.writeFileSync(path.join(records, fingerprint(authority)), "");
  } finally {
    fs.rmSync(scratch, { recursive: true });
  }
}

export function isHubCertificateOfOurs(
  certificate: string,
  records: string = defaultRecords,
): boolean {
  return fs.existsSync(path.join(records, fingerprint(certificate)));
}

/** Removes by the fingerprint the file has now, whatever becomes of the file in the meantime. */
export function hubCertificateTrust(simulator: string, certificate: string) {
  const added = fingerprint(certificate);
  return {
    add: () => {
      execFileSync("xcrun", ["simctl", "keychain", simulator, "add-root-cert", certificate], {
        stdio: "inherit",
      });
    },
    remove: () => distrustHubCertificate(simulator, added),
  };
}

/**
 * Takes the certificate with this fingerprint out of what the simulator trusts. `simctl` can only
 * add, and its `keychain reset` leaves them; so this removes the row it added, which counts at once.
 */
export function distrustHubCertificate(
  simulator: string,
  sha256: string,
  devices: string = path.join(os.homedir(), "Library/Developer/CoreSimulator/Devices"),
): void {
  const store = path.join(
    devices,
    simulator,
    "data/private/var/protected/trustd/private/TrustStore.sqlite3",
  );
  const row = `FROM tsettings WHERE sha256 = x'${sha256}'`;
  const left = fs.existsSync(store)
    ? execFileSync(
        "/usr/bin/sqlite3",
        ["-cmd", ".timeout 5000", store, `DELETE ${row}; SELECT count(*) ${row};`],
        { encoding: "utf8" },
      ).trim()
    : "no trust store";
  if (left !== "0") {
    throw new Error(
      `The simulator ${simulator} may still trust the certificate ${sha256} (${left}). Erase the simulator.`,
    );
  }
}
