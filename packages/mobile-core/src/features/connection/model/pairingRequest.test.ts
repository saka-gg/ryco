import { describe, expect, it } from "vite-plus/test";

import { InvalidPairingLinkError, readPairingAddress, readPairingLink } from "./pairingRequest.ts";

describe("readPairingLink", () => {
  it("reads a machine's own link", () => {
    expect(readPairingLink(" http://studio.local:3773/pair#token=ABC \n")).toEqual({
      httpBaseUrl: "http://studio.local:3773/",
      credential: "ABC",
      host: "studio.local:3773",
      address: "http://studio.local:3773",
      reach: "LAN · Direct",
      namesAnother: false,
    });
  });

  it("reads the machine an app link or a hosted link names", () => {
    const wrapped = encodeURIComponent("https://mac.tail.ts.net/pair#token=ABC");
    expect(readPairingLink(`ryco-native://pair?pairingUrl=${wrapped}`)).toMatchObject({
      host: "mac.tail.ts.net",
      reach: "Tailscale · Direct",
    });
    expect(readPairingLink("ryco://pair?host=studio.local:3773#token=ABC")).toMatchObject({
      address: "https://studio.local:3773",
      namesAnother: false,
    });
    expect(
      readPairingLink("https://app.ryco.space/pair?host=http://10.0.0.4:3773#token=ABC"),
    ).toMatchObject({ address: "http://10.0.0.4:3773", namesAnother: true });
  });

  it("shows a look-alike host as the name that is dialed", () => {
    expect(readPairingLink("https://ryсo.space/pair#token=ABC").host).toMatch(/^xn--/u);
  });

  it.each([
    "",
    "hello",
    "studio.local:3773",
    "http://studio.local:3773/pair",
    "ryco://pair#token=ABC",
    "javascript://studio.local/pair#token=ABC",
    "file:///pair#token=ABC",
    "http://studio.local@elsewhere.example/pair#token=ABC",
    "http://user:secret@studio.local/pair#token=ABC",
    "https://studio.local/pair?host=studio.local@elsewhere.example#token=ABC",
    "https://studio.local/pair?host=ftp://elsewhere.example#token=ABC",
  ])("refuses %j", (link) => {
    expect(() => readPairingLink(link)).toThrow(InvalidPairingLinkError);
  });
});

describe("readPairingAddress", () => {
  it("takes an address without a scheme as https and keeps a given one", () => {
    expect(readPairingAddress("studio.local:3773", " ABC ")).toMatchObject({
      httpBaseUrl: "https://studio.local:3773/",
      credential: "ABC",
    });
    expect(readPairingAddress("http://studio.local:3773", "ABC").address).toBe(
      "http://studio.local:3773",
    );
  });

  it("needs both", () => {
    expect(() => readPairingAddress("studio.local", " ")).toThrow("Enter the pairing code.");
    expect(() => readPairingAddress(" ", "ABC")).toThrow(InvalidPairingLinkError);
  });
});
