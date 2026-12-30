import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Has the shells of whoever lives in `home` look for programs in these folders first and then where
 * this process does. A server asks a login shell for its PATH, whose own folders would come first,
 * and with them this Mac's `xcrun`, `gh` and names.
 */
export function writeShellSetup(home: string, programs: ReadonlyArray<string>): string {
  const found = [...programs, process.env["PATH"] ?? ""].join(path.delimiter);
  // Without a setup of its own zsh greets a new person with questions, and a terminal runs nothing.
  const setup = `PS1='$ '\nexport PATH=${JSON.stringify(found)}\n`;
  for (const name of [".profile", ".bash_profile", ".zprofile", ".zshrc"]) {
    fs.writeFileSync(path.join(home, name), setup);
  }
  return found;
}
