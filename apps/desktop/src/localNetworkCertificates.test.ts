import type { Session } from "electron";
import { describe, expect, it } from "vite-plus/test";

import { createLocalNetworkCertificates } from "./localNetworkCertificates.ts";

type VerifyProc = NonNullable<Parameters<Session["setCertificateVerifyProc"]>[0]>;

const OWN = Buffer.alloc(32, 0xfb);
const own = { address: "192.168.1.20", certificateSha256: OWN.toString("base64url") };

function session() {
  let proc: VerifyProc | null = null;
  const certificates = createLocalNetworkCertificates({
    setCertificateVerifyProc: (next) => {
      proc = next;
    },
  });
  const verdict = (hostname: string, digest: Buffer) => {
    if (proc === null) return "chromium's own";
    let result: number | null = null;
    proc(
      {
        hostname,
        certificate: { fingerprint: `sha256/${digest.toString("base64")}` },
      } as Parameters<VerifyProc>[0],
      (code) => {
        result = code;
      },
    );
    return result === 0 ? "accepted" : result === -3 ? "chromium's own" : result;
  };
  return { certificates, verdict };
}

describe("the certificates of the account's devices on the local network", () => {
  it("accepts exactly the named one at exactly its address, and leaves the rest to Chromium", () => {
    const { certificates, verdict } = session();
    expect(verdict("192.168.1.20", OWN)).toBe("chromium's own");
    expect(certificates.replace([own])).toBe(true);
    expect(verdict("192.168.1.20", OWN)).toBe("accepted");
    expect(verdict("192.168.1.20", Buffer.alloc(32, 1))).toBe("chromium's own");
    expect(verdict("192.168.1.21", OWN)).toBe("chromium's own");
    expect(verdict("example.com", OWN)).toBe("chromium's own");

    // The device made a new certificate: the old one is good no longer.
    const renewed = Buffer.alloc(32, 7);
    certificates.replace([{ ...own, certificateSha256: renewed.toString("base64url") }]);
    expect(verdict("192.168.1.20", OWN)).toBe("chromium's own");
    expect(verdict("192.168.1.20", renewed)).toBe("accepted");
    certificates.replace([]);
    expect(verdict("192.168.1.20", renewed)).toBe("chromium's own");
  });

  it("refuses a list with anything but private addresses and fingerprints, and keeps the last good one", () => {
    const { certificates, verdict } = session();
    certificates.replace([own]);
    for (const list of [
      null,
      "192.168.1.20",
      [null],
      [{ ...own, address: "hub.example.com" }],
      [{ ...own, address: "8.8.8.8" }],
      [{ ...own, address: "127.0.0.1" }],
      [own, { ...own, address: "192.168.1.20:443" }],
      [{ ...own, certificateSha256: "" }],
      [{ ...own, certificateSha256: `${own.certificateSha256}=` }],
      Array.from({ length: 513 }, () => own),
    ]) {
      expect(certificates.replace(list)).toBe(false);
    }
    expect(verdict("192.168.1.20", OWN)).toBe("accepted");
  });
});
