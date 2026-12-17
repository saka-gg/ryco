import { describe, expect, it } from "vite-plus/test";

import {
  createLaunchAtLogin,
  LAUNCHED_AT_LOGIN_ARG,
  linuxAutostartEntry,
  quoteDesktopExecArgument,
  resolveLinuxAutostartPath,
  wasLaunchedAtLogin,
  type LaunchAtLoginDeps,
  type LoginItemsApi,
} from "./launchAtLogin.ts";

const AUTOSTART = "/home/ada/.config/autostart/ryco.desktop";

function memoryFileSystem(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    read: (path: string) => files.get(path) ?? null,
    write: (path: string, contents: string) => void files.set(path, contents),
    remove: (path: string) => void files.delete(path),
  };
}

function fakeLoginItems(
  read: (
    options?: Parameters<LoginItemsApi["getLoginItemSettings"]>[0],
  ) => ReturnType<LoginItemsApi["getLoginItemSettings"]>,
) {
  const writes: Array<Parameters<LoginItemsApi["setLoginItemSettings"]>[0]> = [];
  const reads: Array<Parameters<LoginItemsApi["getLoginItemSettings"]>[0]> = [];
  const api: LoginItemsApi = {
    getLoginItemSettings: (options) => {
      reads.push(options);
      return read(options);
    },
    setLoginItemSettings: (settings) => void writes.push(settings),
  };
  return { api, writes, reads };
}

function deps(overrides: Partial<LaunchAtLoginDeps>): LaunchAtLoginDeps {
  return {
    platform: "linux",
    packaged: true,
    loginItems: fakeLoginItems(() => ({ openAtLogin: false })).api,
    execPath: "/tmp/.mount_Ryco/ryco",
    appImagePath: "/home/ada/Apps/Ryco.AppImage",
    linuxAutostartPath: AUTOSTART,
    displayName: "Ryco",
    fileSystem: memoryFileSystem(),
    log: () => undefined,
    ...overrides,
  };
}

describe("launch at login", () => {
  it("is unsupported in a development run, which would register bare Electron", () => {
    const fileSystem = memoryFileSystem();
    const controller = createLaunchAtLogin(deps({ packaged: false, fileSystem }));
    expect(controller.set(true)).toEqual({
      supported: false,
      enabled: false,
      requiresApproval: false,
    });
    expect(fileSystem.files.size).toBe(0);
  });

  it("registers the macOS main app and reads SMAppService's status back", () => {
    let status = "not-registered";
    const items = fakeLoginItems(() => ({ openAtLogin: status === "enabled", status }));
    const controller = createLaunchAtLogin(deps({ platform: "darwin", loginItems: items.api }));
    expect(controller.state()).toEqual({
      supported: true,
      enabled: false,
      requiresApproval: false,
    });

    status = "enabled";
    expect(controller.set(true).enabled).toBe(true);
    expect(items.writes).toEqual([{ openAtLogin: true, type: "mainAppService" }]);

    // Turned off under System Settings → Login Items: registered, but needs approval.
    status = "requires-approval";
    expect(controller.state()).toEqual({ supported: true, enabled: false, requiresApproval: true });
  });

  it("writes a Windows Run value that marks the launch and honors Task Manager's switch", () => {
    let launches = { openAtLogin: false, executableWillLaunchAtLogin: false };
    const items = fakeLoginItems(() => launches);
    const controller = createLaunchAtLogin(
      deps({
        platform: "win32",
        execPath: "C:\\Users\\ada\\AppData\\Local\\Programs\\Ryco\\Ryco.exe",
        loginItems: items.api,
      }),
    );
    launches = { openAtLogin: true, executableWillLaunchAtLogin: true };
    expect(controller.set(true).enabled).toBe(true);
    const item = {
      path: "C:\\Users\\ada\\AppData\\Local\\Programs\\Ryco\\Ryco.exe",
      args: [LAUNCHED_AT_LOGIN_ARG],
    };
    expect(items.writes).toEqual([{ openAtLogin: true, ...item }]);
    expect(items.reads.at(-1)).toEqual(item);

    // Disabled under Startup apps: the value is still there, but Windows will not run it.
    launches = { openAtLogin: true, executableWillLaunchAtLogin: false };
    expect(controller.state().enabled).toBe(false);
  });

  it("writes and removes a Linux autostart entry that starts the AppImage", () => {
    const fileSystem = memoryFileSystem();
    const controller = createLaunchAtLogin(deps({ fileSystem }));
    expect(controller.set(true)).toEqual({
      supported: true,
      enabled: true,
      requiresApproval: false,
    });
    const entry = fileSystem.files.get(AUTOSTART) ?? "";
    expect(entry).toContain(`Exec="/home/ada/Apps/Ryco.AppImage" ${LAUNCHED_AT_LOGIN_ARG}`);
    expect(entry.startsWith("[Desktop Entry]\n")).toBe(true);

    expect(controller.set(false).enabled).toBe(false);
    expect(fileSystem.files.has(AUTOSTART)).toBe(false);
  });

  it("reads a Linux entry the desktop turned off as off", () => {
    const entry = linuxAutostartEntry({ displayName: "Ryco", executable: "/opt/Ryco/ryco" });
    for (const contents of [
      `${entry}Hidden=true\n`,
      entry.replace("X-GNOME-Autostart-enabled=true", "X-GNOME-Autostart-enabled=false"),
    ]) {
      const controller = createLaunchAtLogin(
        deps({ fileSystem: memoryFileSystem({ [AUTOSTART]: contents }) }),
      );
      expect(controller.state().enabled).toBe(false);
    }
  });

  it("repoints an enabled Linux entry at the AppImage this launch runs from", () => {
    const stale = linuxAutostartEntry({
      displayName: "Ryco",
      executable: "/home/ada/Apps/Ryco-0.1.62.AppImage",
    });
    const fileSystem = memoryFileSystem({ [AUTOSTART]: stale });
    createLaunchAtLogin(
      deps({ fileSystem, appImagePath: "/home/ada/Apps/Ryco-0.1.63.AppImage" }),
    ).repair();
    expect(fileSystem.files.get(AUTOSTART)).toContain('Exec="/home/ada/Apps/Ryco-0.1.63.AppImage"');
  });

  it("leaves Linux entries it did not write, or that are turned off, alone", () => {
    const foreign = '[Desktop Entry]\nExec="/somewhere/else"\n';
    const off = `${linuxAutostartEntry({ displayName: "Ryco", executable: "/old" })}Hidden=true\n`;
    for (const contents of [foreign, off]) {
      const fileSystem = memoryFileSystem({ [AUTOSTART]: contents });
      createLaunchAtLogin(deps({ fileSystem })).repair();
      expect(fileSystem.files.get(AUTOSTART)).toBe(contents);
    }
  });

  it("falls back to the executable outside an AppImage", () => {
    const fileSystem = memoryFileSystem();
    createLaunchAtLogin(
      deps({ fileSystem, appImagePath: undefined, execPath: "/opt/Ryco/ryco" }),
    ).set(true);
    expect(fileSystem.files.get(AUTOSTART)).toContain('Exec="/opt/Ryco/ryco"');
  });
});

describe("quoteDesktopExecArgument", () => {
  it("escapes what the desktop entry spec reserves inside quotes", () => {
    expect(quoteDesktopExecArgument("/home/a b/Ryco.AppImage")).toBe('"/home/a b/Ryco.AppImage"');
    expect(quoteDesktopExecArgument('/x/"q"')).toBe('"/x/\\\\"q\\\\""');
    expect(quoteDesktopExecArgument("/x/$HOME`id`")).toBe('"/x/\\\\$HOME\\\\`id\\\\`"');
    expect(quoteDesktopExecArgument("/x/100%")).toBe('"/x/100%%"');
  });
});

describe("resolveLinuxAutostartPath", () => {
  it("uses an absolute XDG_CONFIG_HOME and ignores a relative one", () => {
    expect(
      resolveLinuxAutostartPath({ xdgConfigHome: "/cfg", home: "/home/ada", linuxName: "ryco" }),
    ).toBe("/cfg/autostart/ryco.desktop");
    expect(
      resolveLinuxAutostartPath({
        xdgConfigHome: "cfg",
        home: "/home/ada",
        linuxName: "ryco-nightly",
      }),
    ).toBe("/home/ada/.config/autostart/ryco-nightly.desktop");
  });
});

describe("wasLaunchedAtLogin", () => {
  const never = { getLoginItemSettings: () => ({ openAtLogin: true, wasOpenedAtLogin: false }) };

  it("recognizes the login argument on every platform", () => {
    for (const platform of ["win32", "linux", "darwin"] as const) {
      expect(
        wasLaunchedAtLogin({ platform, argv: ["ryco", LAUNCHED_AT_LOGIN_ARG], loginItems: never }),
      ).toBe(true);
      expect(wasLaunchedAtLogin({ platform, argv: ["ryco"], loginItems: never })).toBe(false);
    }
  });

  it("asks macOS whether the launch came from the login item", () => {
    const atLogin = {
      getLoginItemSettings: () => ({ openAtLogin: true, wasOpenedAtLogin: true }),
    };
    expect(wasLaunchedAtLogin({ platform: "darwin", argv: ["Ryco"], loginItems: atLogin })).toBe(
      true,
    );
    // Only macOS reports it; elsewhere the argument alone decides.
    expect(wasLaunchedAtLogin({ platform: "linux", argv: ["ryco"], loginItems: atLogin })).toBe(
      false,
    );
    const failing = {
      getLoginItemSettings: (): never => {
        throw new Error("unavailable");
      },
    };
    expect(wasLaunchedAtLogin({ platform: "darwin", argv: ["Ryco"], loginItems: failing })).toBe(
      false,
    );
  });
});
