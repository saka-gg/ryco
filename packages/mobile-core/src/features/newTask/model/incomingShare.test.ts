import { describe, expect, it } from "vite-plus/test";

import { joinSharedTexts, mergeIncomingShareText } from "./incomingShare.ts";

describe("incoming share text", () => {
  it("joins shared text and links once each", () => {
    expect(joinSharedTexts([" Look at this ", "https://ryco.dev", "", "Look at this"])).toBe(
      "Look at this\n\nhttps://ryco.dev",
    );
  });

  it("appends shared text after the user's own", () => {
    expect(mergeIncomingShareText("", "hi")).toBe("hi");
    expect(mergeIncomingShareText("Mine ", "hi")).toBe("Mine\n\nhi");
    expect(mergeIncomingShareText("Mine ", "")).toBe("Mine ");
  });
});
