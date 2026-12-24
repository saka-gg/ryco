import { expect, it } from "vite-plus/test";

import { diffList } from "./delta.ts";
import { encodeJson } from "./json.ts";

it("replaces half a surrogate pair and nothing else", () => {
  const value = { text: 'a\ud83d "b" \n', path: "C:\\ud83d", pair: "😀", ["\ude00"]: 1 };
  expect(JSON.parse(encodeJson(value))).toEqual({
    text: 'a\ufffd "b" \n',
    path: "C:\\ud83d",
    pair: "😀",
    ["\ufffd"]: 1,
  });
});

it("sends the row again when streamed text completes a pair", () => {
  const row = (text: string) => [{ id: "a", text }];
  const streamed = { appendable: ["text"] };
  expect(diffList(row("a"), row("a\ud83d"), streamed)?.append).toHaveLength(1);
  expect(diffList(row("a\ud83d"), row("a😀"), streamed)).toEqual({ upsert: row("a😀") });
});
