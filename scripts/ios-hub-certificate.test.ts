import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import {
  createHubCertificate,
  distrustHubCertificate,
  isHubCertificateOfOurs,
} from "../apps/ios/scripts/hubCertificate.ts";

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-hub-certificate-test-"));
});
afterEach(() => fs.rmSync(root, { recursive: true }));
const inRoot = (...parts: ReadonlyArray<string>) => path.join(root, ...parts);
const read = (file: string) => new X509Certificate(fs.readFileSync(file));

// The tools are those of macOS, as is everything else of the iPhone app.
const onMac = it.skipIf(process.platform !== "darwin");

onMac("makes a certificate for the Hub and keeps no key to its authority", () => {
  createHubCertificate(inRoot("hub"), "hub.test", inRoot("records"));

  expect(fs.readdirSync(inRoot("hub")).toSorted()).toEqual(["ca.pem", "server.key", "server.pem"]);
  const [authority, server] = [read(inRoot("hub/ca.pem")), read(inRoot("hub/server.pem"))];
  expect(server.verify(authority.publicKey)).toBe(true);
  expect(server.checkHost("hub.test")).toBe("hub.test");
  expect([authority.ca, server.ca]).toEqual([true, false]);
});

onMac("knows its own certificates from any other", () => {
  createHubCertificate(inRoot("ours"), "localhost", inRoot("records"));
  createHubCertificate(inRoot("other"), "localhost", inRoot("elsewhere"));

  expect(isHubCertificateOfOurs(inRoot("ours/ca.pem"), inRoot("records"))).toBe(true);
  expect(isHubCertificateOfOurs(inRoot("other/ca.pem"), inRoot("records"))).toBe(false);
});

onMac("takes only its own certificate out of the simulator's trust store", () => {
  createHubCertificate(inRoot("ours"), "localhost", inRoot("records"));
  const directory = inRoot("devices/SIM/data/private/var/protected/trustd/private");
  fs.mkdirSync(directory, { recursive: true });
  const sql = (statement: string) =>
    execFileSync("/usr/bin/sqlite3", [path.join(directory, "TrustStore.sqlite3"), statement], {
      encoding: "utf8",
    }).trim();
  const ours = read(inRoot("ours/ca.pem")).fingerprint256.replaceAll(":", "");
  sql(`CREATE TABLE tsettings(sha256 BLOB); INSERT INTO tsettings VALUES (x'${ours}'), (x'AB');`);

  distrustHubCertificate("SIM", inRoot("ours/ca.pem"), inRoot("devices"));

  expect(sql("SELECT hex(sha256) FROM tsettings")).toBe("AB");
  expect(() => distrustHubCertificate("GONE", inRoot("ours/ca.pem"), inRoot("devices"))).toThrow(
    "Erase the simulator",
  );
});
