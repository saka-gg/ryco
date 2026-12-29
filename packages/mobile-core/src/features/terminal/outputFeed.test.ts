import { describe, expect, it, vi } from "vite-plus/test";

import { createOutputFeed } from "./outputFeed.ts";

const start = () => {
  const receive = vi.fn();
  return { receive, feed: createOutputFeed({ receive, onChange: () => undefined }) };
};
const write = (sequence: number, data: string, terminalId = "a") =>
  ({ type: "write", terminalId, sequence, data }) as const;

describe("the output that waits for the emulators", () => {
  it("answers for a row only once it was read", () => {
    const { feed, receive } = start();
    feed.send(write(1, "one"));
    feed.send(write(2, "two"));
    feed.progress(1);
    expect(receive.mock.calls).toEqual([[{ type: "written", terminalId: "a", sequence: 1 }]]);
    expect(feed.read().map((row) => row.data)).toEqual(["two"]);
    feed.progress(1);
    expect(receive).toHaveBeenCalledTimes(1);
  });

  it("drops what a fresh scrollback replaces, of that terminal only", () => {
    const { feed } = start();
    feed.send(write(1, "old"));
    feed.send(write(1, "other", "b"));
    feed.send({ type: "hydrate", terminalId: "a", hydration: 1, history: "new" });
    expect(feed.read().map(({ kind, data }) => [kind, data])).toEqual([
      ["write", "other"],
      ["replace", "new"],
    ]);
  });

  it("holds back half a character until the rest comes", () => {
    const { feed } = start();
    const face = "\u{1F600}";
    feed.send(write(1, `a${face[0]}`));
    feed.send(write(2, `${face[1]}b`));
    expect(feed.read().map((row) => row.data)).toEqual(["a", `${face}b`]);
  });

  it("knows a password prompt, of the terminal that asks", () => {
    const { feed } = start();
    feed.send(write(1, "Pass"));
    feed.send(write(2, "word: "));
    expect(feed.asksForSecret("a")).toBe(true);
    expect(feed.asksForSecret("b")).toBe(false);
    feed.send(write(3, "\r\n$ "));
    expect(feed.asksForSecret("a")).toBe(false);
  });
});
