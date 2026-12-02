import { describe, expect, it } from "vite-plus/test";

import { resolveTerminalShellProfiles, terminalShellsCapability } from "./terminalShellProfiles.ts";

const env = {
  SystemRoot: "C:\\Windows",
  ProgramFiles: "C:\\Program Files",
  LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
};

const probes = (files: ReadonlyArray<string>, commands: Record<string, string> = {}) => ({
  exists: (filePath: string) => files.includes(filePath),
  resolveCommand: (command: string) => commands[command] ?? null,
});

const WINDOWS_POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const CMD = "C:\\Windows\\System32\\cmd.exe";

describe("resolveTerminalShellProfiles", () => {
  it("offers every shell installed on a Windows node, PowerShell 7 as the default", () => {
    const set = resolveTerminalShellProfiles(
      "win32",
      env,
      probes(
        [
          WINDOWS_POWERSHELL,
          CMD,
          "C:\\Program Files\\Git\\bin\\bash.exe",
          "C:\\Windows\\System32\\wsl.exe",
        ],
        { "pwsh.exe": "C:\\Program Files\\PowerShell\\7\\pwsh.exe" },
      ),
    );
    expect(set.defaultId).toBe("pwsh");
    expect(set.profiles).toEqual([
      {
        id: "pwsh",
        label: "PowerShell 7",
        candidate: { shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", args: ["-NoLogo"] },
      },
      {
        id: "powershell",
        label: "Windows PowerShell",
        candidate: { shell: WINDOWS_POWERSHELL, args: ["-NoLogo"] },
      },
      { id: "cmd", label: "Command Prompt", candidate: { shell: CMD } },
      {
        id: "git-bash",
        label: "Git Bash",
        candidate: { shell: "C:\\Program Files\\Git\\bin\\bash.exe", args: ["--login", "-i"] },
      },
      { id: "wsl", label: "WSL", candidate: { shell: "C:\\Windows\\System32\\wsl.exe" } },
    ]);
    expect(terminalShellsCapability(set)).toEqual({
      defaultId: "pwsh",
      profiles: [
        { id: "pwsh", label: "PowerShell 7" },
        { id: "powershell", label: "Windows PowerShell" },
        { id: "cmd", label: "Command Prompt" },
        { id: "git-bash", label: "Git Bash" },
        { id: "wsl", label: "WSL" },
      ],
    });
  });

  it("finds Git Bash next to the git on PATH and defaults to Windows PowerShell without 7", () => {
    const set = resolveTerminalShellProfiles(
      "win32",
      env,
      probes([WINDOWS_POWERSHELL, CMD, "D:\\Tools\\Git\\bin\\bash.exe"], {
        "git.exe": "D:\\Tools\\Git\\cmd\\git.exe",
      }),
    );
    expect(set.defaultId).toBe("powershell");
    expect(set.profiles.map((profile) => profile.id)).toEqual(["powershell", "cmd", "git-bash"]);
    expect(set.profiles.at(-1)?.candidate.shell).toBe("D:\\Tools\\Git\\bin\\bash.exe");
  });

  it("offers no choice elsewhere or with a single shell", () => {
    const linux = resolveTerminalShellProfiles("linux", env, probes([]));
    expect(linux.profiles).toEqual([]);
    expect(terminalShellsCapability(linux)).toBeUndefined();
    const single = resolveTerminalShellProfiles("win32", env, probes([CMD]));
    expect(terminalShellsCapability(single)).toBeUndefined();
  });
});
