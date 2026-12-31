import { describe, expect, it } from "vite-plus/test";

import { parseAutomationsSearch } from "./automationsSearch";

describe("parseAutomationsSearch", () => {
  const checkout = { env: "local", project: "ryco" };
  const schedule = { ...checkout, automation: "auto-1" };

  it("only opens a named schedule on a complete checkout", () => {
    expect(parseAutomationsSearch({ ...schedule, mode: "edit" })).toEqual({
      ...schedule,
      mode: "edit",
    });
    expect(parseAutomationsSearch({ ...schedule, mode: "unknown", other: 1 })).toEqual(schedule);
    expect(parseAutomationsSearch({ ...checkout, mode: "edit" })).toEqual(checkout);
    expect(parseAutomationsSearch({ ...schedule, mode: "new" })).toEqual({
      ...checkout,
      mode: "new",
    });
  });

  it("drops malformed or partial targets instead of editing the last project", () => {
    expect(parseAutomationsSearch({})).toEqual({});
    expect(parseAutomationsSearch({ ...schedule, env: 1 })).toEqual({});
    expect(parseAutomationsSearch({ ...schedule, project: "   ", mode: "new" })).toEqual({});
    expect(parseAutomationsSearch({ ...schedule, project: "a".repeat(257) })).toEqual({});
    expect(parseAutomationsSearch({ ...checkout, automation: [], mode: "edit" })).toEqual(checkout);
    expect(parseAutomationsSearch({ env: " local ", project: " ryco " })).toEqual(checkout);
  });
});
