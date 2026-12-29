import * as FS from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import {
  createDesktopStaticProtocolHandler,
  resolveDesktopStaticRequest,
} from "./desktopStaticProtocol.ts";

let directory: string;
let staticRoot: string;

beforeAll(() => {
  directory = FS.mkdtempSync(join(tmpdir(), "ryco-desktop-static-"));
  staticRoot = join(directory, "client");
  FS.mkdirSync(join(staticRoot, "assets", "folder.js"), { recursive: true });
  FS.mkdirSync(join(staticRoot, "docs"));
  // Shares the root's name as a prefix without being inside it.
  FS.mkdirSync(join(directory, "client-private"));
  FS.writeFileSync(join(staticRoot, "index.html"), "app");
  FS.writeFileSync(join(staticRoot, "docs", "index.html"), "docs");
  FS.writeFileSync(join(staticRoot, "assets", "app.js"), "script");
  FS.writeFileSync(join(staticRoot, "assets", "with space #1.png"), "image");
  FS.writeFileSync(join(directory, "secret.txt"), "secret");
  FS.writeFileSync(join(directory, "client-private", "secret.txt"), "secret");
});

afterAll(() => {
  FS.rmSync(directory, { recursive: true, force: true });
});

const resolve = (path: string) =>
  resolveDesktopStaticRequest({ staticRoot, requestUrl: `ryco://app${path}` });
const file = (...segments: string[]) => ({ kind: "file", path: join(staticRoot, ...segments) });

describe("resolveDesktopStaticRequest", () => {
  it("serves bundled files, ignoring the query and hash", async () => {
    expect(await resolve("/assets/app.js")).toEqual(file("assets", "app.js"));
    expect(await resolve("/assets/app.js?v=1#top")).toEqual(file("assets", "app.js"));
    expect(await resolve("/assets/with%20space%20%231.png")).toEqual(
      file("assets", "with space #1.png"),
    );
  });

  it("serves a folder's own index and the app for every other route", async () => {
    expect(await resolve("/docs")).toEqual(file("docs", "index.html"));
    for (const route of ["", "/", "/settings", "/env-1/thread/2", "/docs/unknown"]) {
      expect(await resolve(route), route).toEqual(file("index.html"));
    }
  });

  it("reports absent scripts, styles and images instead of serving the app document", async () => {
    for (const asset of [
      "/assets/gone.js",
      "/assets/gone.css",
      "/gone.png",
      "/nested/route/gone.svg",
      "/assets/folder.js",
    ]) {
      expect(await resolve(asset), asset).toEqual({ kind: "missing" });
    }
  });

  it("never leaves the static root", async () => {
    const isFile = vi.fn(async (_path: string) => true);
    for (const path of [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/..%2fsecret.txt",
      "/assets/..%2f..%2f..%2fsecret.txt",
      "/..%5csecret.txt",
      "/..%2fclient-private%2fsecret.txt",
      "/%2f%2fetc%2fpasswd.txt",
    ]) {
      const resolution = await resolveDesktopStaticRequest({
        staticRoot,
        requestUrl: `ryco://app${path}`,
        isFile,
      });
      const served = resolution.kind === "file" ? resolution.path : "";
      expect(served.startsWith(staticRoot + sep), path).toBe(true);
    }
    for (const [probed] of isFile.mock.calls)
      expect(probed.startsWith(staticRoot + sep)).toBe(true);
    expect(await resolve("/..%2fsecret.txt")).toEqual({ kind: "missing" });
    expect(await resolve("/assets/..%2f..%2fclient-private%2fsecret.txt")).toEqual({
      kind: "missing",
    });
  });

  it("serves the app when the URL cannot be read", async () => {
    expect(await resolve("/%E0%A4%A")).toEqual(file("index.html"));
    expect(await resolveDesktopStaticRequest({ staticRoot, requestUrl: "not a url" })).toEqual(
      file("index.html"),
    );
  });
});

describe("createDesktopStaticProtocolHandler", () => {
  const fetchFile = vi.fn(
    async (url: string, _init: { readonly headers: Record<string, string> }) =>
      new Response(FS.readFileSync(fileURLToPath(url), "utf8")),
  );

  it("answers with the file, passed on as an escaped file URL", async () => {
    const handle = createDesktopStaticProtocolHandler({ staticRoot, fetchFile });
    const response = await handle(new Request("ryco://app/assets/with%20space%20%231.png"));
    expect(await response.text()).toBe("image");
    expect(fetchFile).toHaveBeenLastCalledWith(
      pathToFileURL(join(staticRoot, "assets", "with space #1.png")).href,
      { headers: {} },
    );
    expect(await (await handle(new Request("ryco://app/settings"))).text()).toBe("app");
  });

  it("passes a range request on", async () => {
    const handle = createDesktopStaticProtocolHandler({ staticRoot, fetchFile });
    await handle(new Request("ryco://app/assets/app.js", { headers: { Range: "bytes=0-9" } }));
    expect(fetchFile).toHaveBeenLastCalledWith(expect.any(String), {
      headers: { Range: "bytes=0-9" },
    });
  });

  it("fails the request for an absent asset or a file that cannot be read", async () => {
    fetchFile.mockClear();
    const handle = createDesktopStaticProtocolHandler({ staticRoot, fetchFile });
    expect((await handle(new Request("ryco://app/desktop-boot.html"))).type).toBe("error");
    expect(fetchFile).not.toHaveBeenCalled();

    const broken = createDesktopStaticProtocolHandler({
      staticRoot,
      fetchFile: async () => {
        throw new Error("net::ERR_FAILED");
      },
    });
    expect((await broken(new Request("ryco://app/assets/app.js"))).type).toBe("error");
  });
});
