/**
 * Whether Windows Firewall lets the account's other devices reach Ryco on this
 * PC, and the one press that allows it (`DesktopBridge.windowsFirewall`).
 *
 * All of it is `ryco-windows-firewall.exe` (native/windows-firewall): this
 * module starts it with the app's file name and reads one word. Only `allow`
 * asks for an administrator, through Windows' own prompt, and only the window's
 * button calls it.
 */
import * as ChildProcess from "node:child_process";
import * as Path from "node:path";

import type { DesktopWindowsFirewallAnswer, DesktopWindowsFirewallState } from "@ryco/contracts";

const HELPER_FILE_NAME = "ryco-windows-firewall.exe";
const STATE_TIMEOUT_MS = 10_000;
/** Windows' prompt waits two minutes for the person. */
const ALLOW_TIMEOUT_MS = 180_000;
/** The page where a network is made private; it lists the one this PC is on. */
const NETWORK_SETTINGS_URL = "ms-settings:network-status";

const ANSWERS: ReadonlySet<string> = new Set<DesktopWindowsFirewallAnswer>([
  "open",
  "closed",
  "public-network",
  "managed",
  "unknown",
  "declined",
]);

export type RunFirewallHelper = (
  file: string,
  args: ReadonlyArray<string>,
  timeoutMs: number,
) => Promise<string>;

const runHelper: RunFirewallHelper = (file, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    ChildProcess.execFile(
      file,
      [...args],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 4_096, windowsHide: true },
      (error, stdout) => (error === null ? resolve(stdout) : reject(error)),
    );
  });

export function createWindowsFirewall(input: {
  readonly resourcesPath: string;
  readonly executable: string;
  readonly openExternal: (url: string) => Promise<void>;
  readonly run?: RunFirewallHelper;
}) {
  const run = input.run ?? runHelper;
  const app = Path.win32.basename(input.executable);
  const ask = async (
    command: "status" | "allow",
    timeoutMs: number,
  ): Promise<DesktopWindowsFirewallAnswer> => {
    try {
      const helper = Path.join(input.resourcesPath, HELPER_FILE_NAME);
      const { state } = JSON.parse(await run(helper, [command, app], timeoutMs)) as {
        readonly state?: unknown;
      };
      return typeof state === "string" && ANSWERS.has(state)
        ? (state as DesktopWindowsFirewallAnswer)
        : "unknown";
    } catch {
      return "unknown";
    }
  };
  let allowing: Promise<DesktopWindowsFirewallAnswer> | null = null;
  return async (call: unknown): Promise<DesktopWindowsFirewallAnswer | null> => {
    switch (call) {
      case "state": {
        const state = await ask("status", STATE_TIMEOUT_MS);
        return state === "declined" ? "unknown" : (state satisfies DesktopWindowsFirewallState);
      }
      case "allow":
        // One prompt at a time, however often the button is pressed.
        allowing ??= ask("allow", ALLOW_TIMEOUT_MS).finally(() => (allowing = null));
        return allowing;
      case "openNetworkSettings":
        await input.openExternal(NETWORK_SETTINGS_URL);
        return null;
      default:
        throw new Error("Invalid Windows Firewall request.");
    }
  };
}
