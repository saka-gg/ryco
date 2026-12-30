import { expect, it } from "vite-plus/test";

import { homeChat as chat, homeGroupSource, recorded, startedBy } from "./homeChatFixture.ts";
import { lastingThreads } from "./lastingThreads.ts";

it("shows nothing of a group's temporary chat outside the app, nor what it started", () => {
  const { threads } = homeGroupSource(
    [
      chat("host"),
      chat("one", {}, startedBy("host")),
      chat("brief", {}, { ...startedBy("host"), title: "private words", temporary: true }),
      chat("below", {}, startedBy("brief")),
      chat("far"),
      chat("friend"),
    ],
    {
      far: recorded({ startedBy: "brief" }),
      friend: recorded({ peers: ["brief", "below", "far"] }),
    },
  );
  const lasting = lastingThreads(threads);
  expect(lasting.map(({ id }) => id)).toEqual(["host", "one", "far", "friend"]);
  expect(JSON.stringify(lasting)).not.toMatch(/private words|brief|below/u);
  expect(lastingThreads(lasting)).toBe(lasting);
});
