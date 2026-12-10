import { describe, expect, it } from "vite-plus/test";

import { previewTunnelSocketUrl } from "./previewTunnel";

describe("previewTunnelSocketUrl", () => {
  it("moves the connection's socket URL to the tunnel, with the port and only its token", async () => {
    const paths: string[] = [];
    const mint = previewTunnelSocketUrl(async (pathname) => {
      paths.push(pathname);
      return `wss://node.example:3773${pathname}?wsToken=fresh&label=x`;
    });

    expect(await mint(5173)).toBe(
      "wss://node.example:3773/ws/preview-tunnel?port=5173&wsToken=fresh",
    );
    expect(paths).toEqual(["/ws/preview-tunnel"]);
  });

  it("fails without a token rather than open an unauthenticated tunnel", async () => {
    const mint = previewTunnelSocketUrl(async () => "ws://127.0.0.1:3773/ws");
    await expect(mint(5173)).rejects.toThrow(/token/);
  });
});
