/**
 * Opening Ryco when the user signs in, so a restarted machine is reachable from other devices
 * again without anyone opening the app.
 *
 * The system's own record is the only state: macOS keeps the login item (SMAppService), Windows
 * the `Run` registry value, Linux an XDG autostart entry. Nothing is mirrored in the desktop
 * settings file, so turning the item off in System Settings, Task Manager or the desktop's
 * startup tool is what the row shows next time.
 *
 * A login launch is recognized by `LAUNCHED_AT_LOGIN_ARG` (Windows, Linux) or by the launch
 * Apple event (macOS reports it as `wasOpenedAtLogin`); main then keeps its window in the
 * background (`main.ts`, `holdStartupReveal`).
 */
import * as Path from "node:path";

import type { DesktopLaunchAtLoginState } from "@ryco/contracts";

/** Passed by the Windows `Run` value and the Linux autostart entry; never typed by a person. */
export const LAUNCHED_AT_LOGIN_ARG = "--ryco-launched-at-login";

/** Marks the Linux autostart entries this app writes, so it never rewrites someone else's. */
const LINUX_AUTOSTART_MARKER = "X-Ryco-Autostart=true";

/** System Settings → General → Login Items (macOS 13+). */
export const MAC_LOGIN_ITEMS_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.LoginItems-Settings.extension";

/** The part of Electron's `app` this module uses. */
export interface LoginItemsApi {
  getLoginItemSettings(options?: {
    readonly type?: "mainAppService";
    readonly path?: string;
    readonly args?: string[];
  }): {
    readonly openAtLogin: boolean;
    readonly wasOpenedAtLogin?: boolean;
    readonly status?: string;
    readonly executableWillLaunchAtLogin?: boolean;
  };
  setLoginItemSettings(settings: {
    readonly openAtLogin: boolean;
    readonly type?: "mainAppService";
    readonly path?: string;
    readonly args?: string[];
  }): void;
}

export interface LaunchAtLoginFileSystem {
  /** The file's text, or null when it does not exist. */
  read(path: string): string | null;
  write(path: string, contents: string): void;
  remove(path: string): void;
}

export interface LaunchAtLoginDeps {
  readonly platform: NodeJS.Platform;
  /** Only a packaged build may register: a development run would register bare Electron. */
  readonly packaged: boolean;
  readonly loginItems: LoginItemsApi;
  /** `process.execPath`: what the Windows `Run` value starts. */
  readonly execPath: string;
  /** `$APPIMAGE`: the AppImage file a Linux build runs from (its `execPath` is a temporary mount). */
  readonly appImagePath: string | undefined;
  /** Where the Linux autostart entry lives (`resolveLinuxAutostartPath`). */
  readonly linuxAutostartPath: string;
  readonly displayName: string;
  readonly fileSystem: LaunchAtLoginFileSystem;
  readonly log: (message: string) => void;
}

export interface LaunchAtLoginController {
  state(): DesktopLaunchAtLoginState;
  /** Registers or removes the login item, then reads back what the system now holds. */
  set(enabled: boolean): DesktopLaunchAtLoginState;
  /**
   * Points an enabled Linux entry at the AppImage this launch runs from: the updater can replace
   * a versioned AppImage with a file of another name, which would leave the entry dangling.
   */
  repair(): void;
}

const UNSUPPORTED: DesktopLaunchAtLoginState = {
  supported: false,
  enabled: false,
  requiresApproval: false,
};

export function resolveLinuxAutostartPath(input: {
  readonly xdgConfigHome: string | undefined;
  readonly home: string;
  readonly linuxName: string;
}): string {
  // XDG: a relative XDG_CONFIG_HOME is invalid and must be ignored.
  const configHome =
    input.xdgConfigHome && Path.isAbsolute(input.xdgConfigHome)
      ? input.xdgConfigHome
      : Path.join(input.home, ".config");
  return Path.join(configHome, "autostart", `${input.linuxName}.desktop`);
}

/**
 * One argument of a desktop entry's `Exec` key: quoted, with the characters the spec reserves
 * inside quotes escaped, then the string-value escape for backslashes applied on top, and `%`
 * doubled so it is not read as a field code.
 */
export function quoteDesktopExecArgument(value: string): string {
  const quoted = `"${value.replace(/(["`$\\])/g, "\\$1")}"`;
  return quoted.replace(/\\/g, "\\\\").replace(/%/g, "%%");
}

function linuxAutostartExecutable(deps: LaunchAtLoginDeps): string {
  return deps.appImagePath && deps.appImagePath.length > 0 ? deps.appImagePath : deps.execPath;
}

function linuxAutostartExecLine(executable: string): string {
  return `Exec=${quoteDesktopExecArgument(executable)} ${LAUNCHED_AT_LOGIN_ARG}`;
}

/** Newlines would end the key early: a display name never holds one, but keep the file valid. */
function desktopEntryString(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

export function linuxAutostartEntry(input: {
  readonly displayName: string;
  readonly executable: string;
}): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    `Name=${desktopEntryString(input.displayName)}`,
    `Comment=${desktopEntryString(`Start ${input.displayName} in the background when you sign in`)}`,
    linuxAutostartExecLine(input.executable),
    "Terminal=false",
    "NoDisplay=true",
    "X-GNOME-Autostart-enabled=true",
    LINUX_AUTOSTART_MARKER,
    "",
  ].join("\n");
}

/** Whether an autostart entry runs: desktops turn one off with `Hidden` or the GNOME key. */
function linuxAutostartEntryEnabled(contents: string): boolean {
  return (
    !/^Hidden\s*=\s*true\s*$/im.test(contents) &&
    !/^X-GNOME-Autostart-enabled\s*=\s*false\s*$/im.test(contents)
  );
}

/** Whether this process was started by the login item rather than by a person. */
export function wasLaunchedAtLogin(input: {
  readonly platform: NodeJS.Platform;
  readonly argv: ReadonlyArray<string>;
  readonly loginItems: Pick<LoginItemsApi, "getLoginItemSettings">;
}): boolean {
  if (input.argv.includes(LAUNCHED_AT_LOGIN_ARG)) return true;
  if (input.platform !== "darwin") return false;
  try {
    return input.loginItems.getLoginItemSettings().wasOpenedAtLogin === true;
  } catch {
    return false;
  }
}

export function createLaunchAtLogin(deps: LaunchAtLoginDeps): LaunchAtLoginController {
  const supported =
    deps.packaged &&
    (deps.platform === "darwin" || deps.platform === "win32" || deps.platform === "linux");
  // Windows compares the `Run` value against exactly this command line.
  const windowsItem = { path: deps.execPath, args: [LAUNCHED_AT_LOGIN_ARG] };

  const state = (): DesktopLaunchAtLoginState => {
    if (!supported) return UNSUPPORTED;
    switch (deps.platform) {
      case "darwin": {
        const settings = deps.loginItems.getLoginItemSettings({ type: "mainAppService" });
        if (settings.status === undefined) {
          return { supported, enabled: settings.openAtLogin, requiresApproval: false };
        }
        return {
          supported,
          enabled: settings.status === "enabled",
          requiresApproval: settings.status === "requires-approval",
        };
      }
      case "win32": {
        const settings = deps.loginItems.getLoginItemSettings(windowsItem);
        // Turned off in Task Manager or Settings → Startup apps: the value stays, but never runs.
        return {
          supported,
          enabled: settings.openAtLogin && settings.executableWillLaunchAtLogin !== false,
          requiresApproval: false,
        };
      }
      default: {
        const contents = deps.fileSystem.read(deps.linuxAutostartPath);
        return {
          supported,
          enabled: contents !== null && linuxAutostartEntryEnabled(contents),
          requiresApproval: false,
        };
      }
    }
  };

  const set = (enabled: boolean): DesktopLaunchAtLoginState => {
    if (!supported) return UNSUPPORTED;
    switch (deps.platform) {
      case "darwin":
        deps.loginItems.setLoginItemSettings({ openAtLogin: enabled, type: "mainAppService" });
        break;
      case "win32":
        deps.loginItems.setLoginItemSettings({ openAtLogin: enabled, ...windowsItem });
        break;
      default:
        if (enabled) {
          deps.fileSystem.write(
            deps.linuxAutostartPath,
            linuxAutostartEntry({
              displayName: deps.displayName,
              executable: linuxAutostartExecutable(deps),
            }),
          );
        } else {
          deps.fileSystem.remove(deps.linuxAutostartPath);
        }
    }
    const next = state();
    deps.log(
      `launch at login requested=${enabled} enabled=${next.enabled} requiresApproval=${next.requiresApproval}`,
    );
    return next;
  };

  const repair = (): void => {
    if (!supported || deps.platform !== "linux") return;
    const contents = deps.fileSystem.read(deps.linuxAutostartPath);
    if (contents === null || !contents.includes(LINUX_AUTOSTART_MARKER)) return;
    if (!linuxAutostartEntryEnabled(contents)) return;
    const executable = linuxAutostartExecutable(deps);
    if (contents.split(/\r?\n/).includes(linuxAutostartExecLine(executable))) return;
    deps.fileSystem.write(
      deps.linuxAutostartPath,
      linuxAutostartEntry({ displayName: deps.displayName, executable }),
    );
    deps.log("launch at login entry now points at the running AppImage");
  };

  return { state, set, repair };
}
