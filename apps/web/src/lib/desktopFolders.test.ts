import { EnvironmentId } from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { readPrimaryEnvironmentDescriptorMock } = vi.hoisted(() => ({
  readPrimaryEnvironmentDescriptorMock: vi.fn((): { environmentId: EnvironmentId } | null => null),
}));

vi.mock("../environments/primary", () => ({
  readPrimaryEnvironmentDescriptor: readPrimaryEnvironmentDescriptorMock,
}));

import {
  isDesktopLocalEnvironment,
  mayNameFolder,
  openFolderInFileManager,
  shouldTryFolderInFileManager,
} from "./desktopFolders";

const LOCAL = EnvironmentId.make("local-node");
const REMOTE = EnvironmentId.make("remote-node");

function stubDesktopBridge(
  bridge: { openFolder?: (path: string) => Promise<boolean> } | undefined,
) {
  vi.stubGlobal("window", { desktopBridge: bridge });
}

afterEach(() => {
  vi.unstubAllGlobals();
  readPrimaryEnvironmentDescriptorMock.mockReset().mockReturnValue(null);
});

describe("mayNameFolder", () => {
  it("takes paths without a file extension, or ending in a separator, for possible folders", () => {
    expect(mayNameFolder("/repo/src/components")).toBe(true);
    expect(mayNameFolder("/repo/.github")).toBe(true);
    expect(mayNameFolder("/repo/src/")).toBe(true);
    expect(mayNameFolder("C:\\repo\\src\\")).toBe(true);
    expect(mayNameFolder("/repo/Makefile")).toBe(true);
  });

  it("takes names with an extension for files", () => {
    expect(mayNameFolder("/repo/src/app.ts")).toBe(false);
    expect(mayNameFolder("C:\\repo\\README.md")).toBe(false);
    expect(mayNameFolder("/repo/.env.local")).toBe(false);
    expect(mayNameFolder("")).toBe(false);
  });
});

describe("isDesktopLocalEnvironment", () => {
  it("holds only for the primary environment inside the Desktop app", () => {
    stubDesktopBridge({});
    expect(isDesktopLocalEnvironment({ environmentId: LOCAL, primaryEnvironmentId: LOCAL })).toBe(
      true,
    );
    expect(isDesktopLocalEnvironment({ environmentId: REMOTE, primaryEnvironmentId: LOCAL })).toBe(
      false,
    );
    expect(
      isDesktopLocalEnvironment({ environmentId: undefined, primaryEnvironmentId: LOCAL }),
    ).toBe(false);
    expect(isDesktopLocalEnvironment({ environmentId: LOCAL, primaryEnvironmentId: null })).toBe(
      false,
    );
  });

  it("never holds in a browser", () => {
    stubDesktopBridge(undefined);
    expect(isDesktopLocalEnvironment({ environmentId: LOCAL, primaryEnvironmentId: LOCAL })).toBe(
      false,
    );
  });
});

describe("shouldTryFolderInFileManager", () => {
  it("tries a possible folder on the Desktop app's own node", () => {
    stubDesktopBridge({ openFolder: async () => true });
    readPrimaryEnvironmentDescriptorMock.mockReturnValue({ environmentId: LOCAL });
    expect(
      shouldTryFolderInFileManager({ environmentId: LOCAL, path: "/repo/src", line: undefined }),
    ).toBe(true);
    // A line names a file; another node's folder is on another machine.
    expect(shouldTryFolderInFileManager({ environmentId: LOCAL, path: "/repo/src", line: 3 })).toBe(
      false,
    );
    expect(
      shouldTryFolderInFileManager({ environmentId: REMOTE, path: "/repo/src", line: undefined }),
    ).toBe(false);
    expect(
      shouldTryFolderInFileManager({ environmentId: LOCAL, path: "/repo/a.ts", line: undefined }),
    ).toBe(false);
  });

  it("keeps a Desktop app without the folder bridge on files", () => {
    stubDesktopBridge({});
    readPrimaryEnvironmentDescriptorMock.mockReturnValue({ environmentId: LOCAL });
    expect(
      shouldTryFolderInFileManager({ environmentId: LOCAL, path: "/repo/src", line: undefined }),
    ).toBe(false);
  });
});

describe("openFolderInFileManager", () => {
  it("reports what the Desktop app did, and false when it failed or is absent", async () => {
    stubDesktopBridge({ openFolder: async (path) => path === "/repo/src" });
    await expect(openFolderInFileManager("/repo/src")).resolves.toBe(true);
    await expect(openFolderInFileManager("/repo/a.ts")).resolves.toBe(false);
    stubDesktopBridge({ openFolder: async () => Promise.reject(new Error("ipc")) });
    await expect(openFolderInFileManager("/repo/src")).resolves.toBe(false);
    stubDesktopBridge(undefined);
    await expect(openFolderInFileManager("/repo/src")).resolves.toBe(false);
  });
});
