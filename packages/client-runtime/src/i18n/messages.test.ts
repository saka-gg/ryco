import { describe, expect, it } from "vite-plus/test";

import {
  defineMessages,
  formatMessage,
  formatRichMessage,
  type MessageFormatContext,
} from "./messages.ts";

const context: MessageFormatContext = {
  pluralCategory: (count) => (count === 1 ? "one" : "other"),
  formatNumber: (value) => value.toLocaleString("en-US"),
};

describe("formatMessage", () => {
  it("returns a plain message as it is", () => {
    expect(formatMessage("Settings", undefined, context)).toBe("Settings");
  });

  it("fills placeholders and formats numbers", () => {
    expect(
      formatMessage("{device} has {count} chats", { device: "Mac", count: 1234 }, context),
    ).toBe("Mac has 1,234 chats");
  });

  it("keeps a placeholder without a value visible", () => {
    expect(formatMessage("On {device}", {}, context)).toBe("On {device}");
  });

  it("picks the plural form, an exact zero, and falls back to other", () => {
    const message = { zero: "No chats", one: "{count} chat", other: "{count} chats" };
    expect(formatMessage(message, { count: 1 }, context)).toBe("1 chat");
    expect(formatMessage(message, { count: 3 }, context)).toBe("3 chats");
    expect(formatMessage(message, { count: 0 }, context)).toBe("No chats");
    expect(formatMessage({ other: "{count} x" }, { count: 1 }, context)).toBe("1 x");
  });
});

describe("formatRichMessage", () => {
  it("renders tags and node placeholders in place", () => {
    const parts = formatRichMessage<{ readonly node: string }>(
      "Close <kbd>Esc {n}</kbd> for {who}",
      { kbd: (chunks: string) => ({ node: chunks }), n: 2, who: { node: "you" } },
      context,
    );
    expect(parts).toEqual(["Close ", { node: "Esc 2" }, " for ", { node: "you" }]);
  });

  it("leaves a tag without a renderer as its text", () => {
    expect(formatRichMessage("a <b>bold</b> c", {}, context)).toEqual(["a ", "bold", " c"]);
  });
});

describe("defineMessages", () => {
  it("keeps the id and source", () => {
    const namespace = defineMessages("test", { hello: "Hello" });
    expect(namespace).toEqual({ id: "test", source: { hello: "Hello" } });
  });
});
