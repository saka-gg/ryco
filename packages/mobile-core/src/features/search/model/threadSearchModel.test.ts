import { MessageId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import type { InboxThreadRow } from "../../chats/model/inboxModel.ts";
import { chatSearchResult, inboxRowsOf, messageSearchResult } from "./threadSearchModel.ts";

const ROW = {
  key: "env:thread",
  environmentId: "env",
  threadId: "thread",
  title: "Fix login redirect loop",
  projectLabel: "web",
  statusLabel: "Needs input",
  state: "needs-input",
} as InboxThreadRow;

describe("thread search results", () => {
  it("describes a matched chat by project and status", () => {
    const result = chatSearchResult({ row: { ...ROW, wokeAt: "2026-01-14" }, age: "3d" });
    expect(result).toMatchObject({
      key: "env:thread",
      scope: "chats",
      icon: "exclamationmark.bubble",
      title: "Fix login redirect loop",
      detail: "web · Needs input",
      trailing: "3d",
      accessibilityLabel: "Fix login redirect loop, web · Needs input, 3d",
      route: { name: "Thread", params: { environmentId: "env", threadId: "thread" } },
      wokeAt: "2026-01-14",
    });
  });

  it("carries the matched message as the snippet", () => {
    const result = messageSearchResult({
      row: { ...ROW, state: "idle" } as InboxThreadRow,
      snippet: "the redirect URI must match exactly",
      age: "1w",
      messageId: MessageId.make("m1"),
    });
    expect(result).toMatchObject({
      scope: "messages",
      icon: "text.bubble",
      detail: "web",
      snippet: "the redirect URI must match exactly",
      trailing: "1w",
      route: { name: "Thread", params: { messageId: "m1" } },
    });
  });

  it("says of a temporary chat, and of a message in it, that it is one", () => {
    const row = { ...ROW, temporary: true } as InboxThreadRow;
    expect(chatSearchResult({ row, age: "3d" }).temporary).toBe(true);
    expect(chatSearchResult({ row: ROW, age: "3d" })).not.toHaveProperty("temporary");
    const messageId = MessageId.make("m1");
    expect(messageSearchResult({ row, age: "3d", snippet: "", messageId }).temporary).toBe(true);
  });

  it("names the delegating chat on a delegated task", () => {
    const child = { ...ROW, parentTitle: "Plan billing page" } as InboxThreadRow;
    expect(chatSearchResult({ row: child, age: "1h" }).detail).toBe(
      "web · from Plan billing page · Needs input",
    );
  });

  it("flattens sections in list order", () => {
    const a = { key: "a" } as InboxThreadRow;
    const b = { key: "b" } as InboxThreadRow;
    expect(
      inboxRowsOf([
        { key: "pinned", title: "Pinned", rows: [a] },
        { key: "active", title: "Active", rows: [b] },
      ]).map((row) => row.key),
    ).toEqual(["a", "b"]);
  });
});
