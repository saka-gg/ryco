import { describe, expect, it } from "vite-plus/test";

import { accountLabelChange, keepsAccountLabels } from "./hubAppAccount.logic";

describe("accountLabelChange", () => {
  it("sends a label only when it reads differently, and null when it is taken away", () => {
    expect(accountLabelChange("", null)).toEqual({});
    expect(accountLabelChange("  ", null)).toEqual({});
    expect(accountLabelChange(" sam@example.com ", null)).toEqual({
      accountLabel: "sam@example.com",
    });
    expect(accountLabelChange("sam@example.com ", "sam@example.com")).toEqual({});
    expect(accountLabelChange("work", "sam@example.com")).toEqual({ accountLabel: "work" });
    expect(accountLabelChange(" ", "sam@example.com")).toEqual({ accountLabel: null });
  });
});

describe("keepsAccountLabels", () => {
  const account = { label: null, reference: null };

  // An older Hub refuses a field it does not know, and the connection with it.
  it("asks for none where the Hub's own answers have no place for one", () => {
    expect(keepsAccountLabels([{}])).toBe(false);
    expect(keepsAccountLabels([{ account }])).toBe(true);
    expect(keepsAccountLabels([])).toBe(true);
  });
});
