import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "../apps/ios/scripts/launch-device.sh");

let bin = "";
beforeEach(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-launch-device-"));
});
afterEach(() => fs.rmSync(bin, { recursive: true }));

/** Runs the script with an `xcrun` that notes its arguments and answers with `answer`. */
function launch(answer: { readonly text: string; readonly code: number }, ...links: string[]) {
  const args = path.join(bin, "args");
  fs.writeFileSync(
    path.join(bin, "xcrun"),
    `#!/bin/bash\nprintf '%s\\n' "$@" > "$ARGS"\necho "$TEXT" >&2\nexit "$CODE"\n`,
    { mode: 0o755 },
  );
  const { status, stdout, stderr } = spawnSync(script, ["phone", "dev.ryco", ...links], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      ARGS: args,
      TEXT: answer.text,
      CODE: String(answer.code),
    },
  });
  return { status, stdout, stderr, args: fs.readFileSync(args, "utf8").trim().split("\n") };
}
const STARTED = { text: "Launched application", code: 0 };
const LOCKED = {
  text: 'Unable to launch dev.ryco because the device was not, or could not be, unlocked. (FBSOpenApplicationErrorDomain error 7: "Locked")',
  code: 1,
};

it("passes on only what it was given", () => {
  const plain = launch(STARTED, "", "");
  expect(plain.status).toBe(0);
  expect(plain.args).not.toContain("--environment-variables");
  expect(plain.args.at(-1)).toBe("dev.ryco");

  const { args } = launch(STARTED, "https://node/pair#token=a'b", "");
  const variables = args[args.indexOf("--environment-variables") + 1];
  expect(JSON.parse(variables!)).toEqual({ RYCO_PAIRING_URL: "https://node/pair#token=a'b" });
});

it("takes a locked phone for no failure and says what to do in one line", () => {
  const locked = launch(LOCKED);
  expect(locked).toMatchObject({ status: 0, stderr: "" });
  expect(locked.stdout.trim().split("\n")).toEqual([expect.stringContaining("open the app there")]);
  expect(launch(LOCKED, "https://node/pair").stdout).toContain("run this again");
});

it("keeps the words and the code of any other failure", () => {
  const failed = launch({ text: "The device is not connected.", code: 3 });
  expect(failed).toMatchObject({ status: 3, stdout: "", stderr: "The device is not connected.\n" });
});
