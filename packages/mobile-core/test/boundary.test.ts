import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it } from "vite-plus/test";

const root = path.resolve(import.meta.dirname, "..");
const sources = fs
  .readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));

const FORBIDDEN =
  /(?:from|import)\s*\(?\s*["'](?:react(?:-native|-dom)?(?:\/[^"']*)?|expo(?:-[^"']*)?|@expo\/[^"']*|@effect\/atom-react[^"']*|node:[^"']+)["']/u;

describe("@ryco/mobile-core boundary", () => {
  it("imports no UI library, no Expo module and no Node built-in", () => {
    const offending = sources.filter((file) =>
      FORBIDDEN.test(fs.readFileSync(path.join(root, "src", file), "utf8")),
    );
    expect(offending).toEqual([]);
  });

  it("typechecks what ships without DOM or ambient types", () => {
    const { compilerOptions } = JSON.parse(
      fs.readFileSync(path.join(root, "tsconfig.json"), "utf8"),
    ) as { compilerOptions: { lib: string[]; types: string[] } };
    expect(compilerOptions).toMatchObject({ lib: ["ES2023"], types: [] });
  });

  it("installs the host's globals before anything else in the bundle loads", () => {
    const entry = fs.readFileSync(path.join(root, "src/entry.ts"), "utf8");
    expect(/from "([^"]+)"/u.exec(entry)?.[1]).toBe("./host/installGlobals.ts");
  });
});
