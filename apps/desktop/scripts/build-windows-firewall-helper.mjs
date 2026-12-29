import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildWindowsRustHelper } from "./build-windows-rust-helper.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const desktop = resolve(dirname(scriptPath), "..");

/** `resources/ryco-windows-firewall.exe` (native/windows-firewall). Windows only. */
export function buildWindowsFirewallHelper(
  desktopDirectory = desktop,
  { development = false } = {},
) {
  if (process.platform !== "win32") return;
  return buildWindowsRustHelper({
    desktopDirectory,
    source: "windows-firewall",
    binary: "ryco-windows-firewall",
    development,
    // It refuses to say anything without the app it belongs to.
    answers: (binary) => spawnSync(binary, []).status === 1,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  buildWindowsFirewallHelper(desktop, { development: process.argv.includes("--dev") });
}
