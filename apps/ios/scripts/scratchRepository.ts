/**
 * A Git repository with a history and a remote on disk, and changes to it of every kind a diff can
 * show.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const LARGE_LINES = 2500;

const large = (value: string) =>
  Array.from(
    { length: LARGE_LINES },
    (_, index) => `export const ${value}${index} = compute(${index}, "${value}"); // line ${index}`,
  ).join("\n") + "\n";

/** Minified data: lines far wider than any screen. */
const wide = (value: number) =>
  Array.from({ length: 12 }, (_, line) =>
    JSON.stringify(Array.from({ length: 300 }, (_, index) => `${line}-${index * value}`)),
  ).join("\n") + "\n";

const settings = (timeout: number, indent: string) =>
  [
    ...Array.from({ length: 40 }, (_, index) => `// Note ${index + 1} about these settings.`),
    "export function settings(name: string) {",
    `${indent}const timeout = ${timeout};`,
    `${indent}return { name, timeout, retries: 3 };`,
    "}",
    ...Array.from({ length: 40 }, (_, index) => `export const option${index} = ${index};`),
    "",
  ].join("\n");

const spaces = (indent: string) =>
  `export function spaces() {\n${indent}const one = 1;\n${indent}return one;\n}\n`;

const prose = Array.from({ length: 12 }, (_, index) => `Paragraph ${index + 1} of the guide.`);

const picture = (value: number) =>
  Buffer.from(Array.from({ length: 2048 }, (_, index) => (index * value) % 256));

/** Refuses a branch called `protected`, with a sentence of its own. */
const REFUSING_HOOK = `#!/bin/sh
while read -r old new ref; do
  if [ "$ref" = refs/heads/protected ]; then
    echo "This branch is protected." >&2
    exit 1
  fi
done
`;

const write = (folder: string, name: string, content: string | Uint8Array) => {
  const file = path.join(folder, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

/** Makes `folder` a repository on `main`, pushed to a bare one beside it. */
export function createRepository(folder: string, env: NodeJS.ProcessEnv): void {
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-C", folder, ...args], { env, stdio: ["ignore", "ignore", "pipe"] });
  const remote = `${folder}.git`;
  fs.mkdirSync(folder, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote], { env });
  write(remote, "hooks/pre-receive", REFUSING_HOOK);
  fs.chmodSync(path.join(remote, "hooks/pre-receive"), 0o755);
  git("init", "--quiet", "--initial-branch=main");
  write(folder, "assets/picture.bin", picture(7));
  write(folder, "data/wide.json", wide(1));
  write(folder, "docs/guide.md", `# Guide\n\n${prose.join("\n\n")}\n`);
  write(folder, "src/large.ts", large("before"));
  write(folder, "src/removed.ts", "export const removed = true;\nexport const reason = 1;\n");
  write(folder, "src/settings.ts", settings(10, "  "));
  write(folder, "src/spaces.ts", spaces("  "));
  git("add", "--all");
  git("commit", "--quiet", "--message", "Start");
  git("remote", "add", "origin", remote);
  git("push", "--quiet", "--set-upstream", "origin", "main");
  for (const branch of ["feature/search", "feature/share", "protected"]) git("branch", branch);
}

/** What an agent's turn does to such a repository; the second one only touches the settings. */
export function changeFiles(folder: string, turn: number): void {
  if (turn > 1) {
    write(folder, "src/settings.ts", settings(turn * 100, "  "));
    return;
  }
  write(folder, "assets/picture.bin", picture(11));
  write(folder, "data/wide.json", wide(3));
  fs.renameSync(path.join(folder, "docs/guide.md"), path.join(folder, "docs/handbook.md"));
  fs.appendFileSync(path.join(folder, "docs/handbook.md"), "\nOne more paragraph.\n");
  write(folder, "src/large.ts", large("after"));
  write(folder, "src/new.ts", "export const added = true;\n");
  fs.rmSync(path.join(folder, "src/removed.ts"));
  write(folder, "src/settings.ts", settings(20, "  "));
  write(folder, "src/spaces.ts", spaces("    "));
}
