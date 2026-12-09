import { describe, expect, it } from "vite-plus/test";

import {
  forwardedPreviewUrl,
  isPreviewTunnelUrlFor,
  parsePreviewTunnelPort,
  parsePreviewTunnelRequest,
  previewLoopbackPort,
} from "./previewTunnel.ts";

describe("parsePreviewTunnelPort", () => {
  it("takes decimal ports from 1 to 65535 only", () => {
    expect(parsePreviewTunnelPort("1")).toBe(1);
    expect(parsePreviewTunnelPort("5173")).toBe(5173);
    expect(parsePreviewTunnelPort("65535")).toBe(65_535);
    for (const value of ["0", "65536", "080", "+80", "80.0", "0x50", " 80", "", "1e3", null]) {
      expect(parsePreviewTunnelPort(value), String(value)).toBeNull();
    }
  });
});

describe("parsePreviewTunnelRequest", () => {
  it("takes exactly one port and the socket token", () => {
    expect(parsePreviewTunnelRequest(new URLSearchParams("port=5173&wsToken=t"))).toEqual({
      port: 5173,
    });
  });

  it("refuses a host or any other parameter instead of ignoring it", () => {
    for (const query of [
      "port=5173&host=example.com",
      "port=5173&target=10.0.0.1",
      "port=5173&port=22",
      "wsToken=t",
      "port=99999",
    ]) {
      expect(parsePreviewTunnelRequest(new URLSearchParams(query)), query).toEqual({
        refusal: "invalid-request",
      });
    }
  });
});

describe("previewLoopbackPort", () => {
  it("names the port of this machine's http(s) addresses", () => {
    expect(previewLoopbackPort("http://localhost:5173/app?x=1")).toBe(5173);
    expect(previewLoopbackPort("http://127.0.0.1:3000")).toBe(3000);
    expect(previewLoopbackPort("http://[::1]:8080/")).toBe(8080);
    expect(previewLoopbackPort("http://0.0.0.0:4321/")).toBe(4321);
    expect(previewLoopbackPort("http://app.localhost:4000/")).toBe(4000);
    expect(previewLoopbackPort("http://localhost/")).toBe(80);
    expect(previewLoopbackPort("https://localhost/")).toBe(443);
  });

  it("leaves every other address alone", () => {
    for (const address of [
      "https://example.com:5173/",
      "http://192.168.1.10:5173/",
      "http://100.64.0.1:5173/",
      "file:///etc/passwd",
      "ws://localhost:5173/",
      "http://user:secret@localhost:5173/",
      "not a url",
    ]) {
      expect(previewLoopbackPort(address), address).toBeNull();
    }
  });
});

describe("forwardedPreviewUrl", () => {
  it("keeps path, query and fragment on localhost at the local port", () => {
    expect(forwardedPreviewUrl("http://0.0.0.0:5173/a/b?c=1#d", 5173)).toBe(
      "http://localhost:5173/a/b?c=1#d",
    );
    expect(forwardedPreviewUrl("https://127.0.0.1:8443/", 61000)).toBe("https://localhost:61000/");
  });
});

describe("isPreviewTunnelUrlFor", () => {
  it("accepts the tunnel path for exactly the port asked about", () => {
    expect(
      isPreviewTunnelUrlFor("ws://node:3773/ws/preview-tunnel?port=5173&wsToken=t", 5173),
    ).toBe(true);
    expect(isPreviewTunnelUrlFor("wss://node/ws/preview-tunnel?port=5173&wsToken=t", 5173)).toBe(
      true,
    );
  });

  it("refuses other paths, ports, schemes and credentials", () => {
    for (const url of [
      "ws://node/ws/preview-tunnel?port=22&wsToken=t",
      "ws://node/ws/preview-tunnel?port=5173&port=22",
      "ws://node/ws?port=5173",
      "http://node/ws/preview-tunnel?port=5173",
      "ws://user:pw@node/ws/preview-tunnel?port=5173",
      42,
      null,
    ]) {
      expect(isPreviewTunnelUrlFor(url, 5173), String(url)).toBe(false);
    }
  });
});
