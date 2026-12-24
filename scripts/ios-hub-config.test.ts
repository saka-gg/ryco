import * as fs from "node:fs";
import * as path from "node:path";

import { expect, it } from "vitest";

import { DEFAULT_HOSTED_APP_ORIGIN } from "../packages/shared/src/hostedApp.ts";

const repo = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(repo, file), "utf8");

/** The settings of an xcconfig file as Xcode reads them, without what it includes. */
function settings(file: string): ReadonlyMap<string, string> {
  return new Map(
    read(file)
      .split("\n")
      // A comment starts at "//", also within a value.
      .map((line) => line.replace(/\/\/.*$/u, "").match(/^(\w+)\s*=\s*(.*?)\s*$/u))
      .flatMap((match) => (match ? [[match[1]!, match[2]!.replaceAll("$()", "")] as const] : [])),
  );
}

it.each(["Development", "Preview", "Production"])(
  "signs the native app's %s build in to the Expo app's Hub",
  (variant) => {
    const file = `apps/ios/Config/${variant}.xcconfig`;
    const relyingParty = new RegExp(
      `\\n  ${variant.toLowerCase()}: \\{[^}]*relyingParty: "([^"]+)"`,
      "u",
    ).exec(read("apps/mobile/app.config.ts"))?.[1];
    expect(relyingParty).toBeDefined();
    expect(settings(file).get("RYCO_HUB_URL")).toBe(DEFAULT_HOSTED_APP_ORIGIN);
    expect(settings(file).get("RYCO_HUB_RELYING_PARTY")).toBe(relyingParty);
    // This machine's settings can only win from the last line.
    expect(read(file).trimEnd().split("\n").at(-1)).toBe('#include? "Local.xcconfig"');
  },
);
