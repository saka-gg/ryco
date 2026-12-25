import { expect, it } from "vitest";

import { onlyTestingArguments } from "../apps/ios/scripts/onlyTests.ts";

it("runs everything without --only", () => {
  expect(onlyTestingArguments()).toEqual([]);
  expect(onlyTestingArguments([])).toEqual([]);
});

it("takes the flag several times, and lists", () => {
  expect(
    onlyTestingArguments([
      "RycoUITests/ShellTests",
      "RycoUITests/ChatsTests, RycoTests",
      "RycoUITests/ShellTests",
    ]),
  ).toEqual([
    "-only-testing:RycoUITests/ShellTests",
    "-only-testing:RycoUITests/ChatsTests",
    "-only-testing:RycoTests",
  ]);
});

it.each(["", "RycoTests,"])("refuses a missing name in %j", (value) => {
  expect(() => onlyTestingArguments([value])).toThrow("--only names no test.");
});
