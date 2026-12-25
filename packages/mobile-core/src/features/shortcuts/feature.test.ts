import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  minutesAgo,
  project,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { eventually } from "../../../test/support/eventually.ts";
import { shortcutsContract } from "./contract.ts";
import { shortcutsFeature } from "./feature.ts";
import { outsideChats } from "./outsideModel.ts";

const gate = vi.hoisted(() => ({
  status: "unlocked" as "hydrating" | "locked" | "unlocked",
  changed: () => {},
}));
vi.mock("../access/source.ts", () => ({
  appAccessSource: () => ({
    read: () => gate.status,
    subscribe: (listener: () => void) => {
      gate.changed = listener;
      return () => undefined;
    },
  }),
}));

let host: Awaited<ReturnType<typeof start>>;
const start = () => startMachinesHost(shortcutsContract, shortcutsFeature);

beforeEach(async () => {
  gate.status = "unlocked";
  host = await start();
});
afterEach(() => host.dispose());

describe("what iOS shows outside the app", () => {
  it("keeps what is saved until a machine answered, lists the chats, and nothing once locked", async () => {
    const outside = host.open("outside", {});
    expect(outside.read().lists.chats).toEqual([]);
    expect(outside.read().state.status).toBe("starting");
    host.addMachine(STUDIO, "Mac Studio", "owner");
    host.sync(
      [
        thread("old", { updatedAt: minutesAgo(50) }),
        thread("ask", { hasPendingUserInput: true, updatedAt: minutesAgo(20) }),
        thread("new", { updatedAt: minutesAgo(1) }),
      ],
      { projects: [project("ryco", "ryco")] },
    );
    await eventually(() => {
      const { state, lists } = outside.read();
      expect(state).toMatchObject({
        status: "open",
        needsYou: { title: "Chat ask", path: "threads/studio/ask", reason: "Needs you" },
      });
      expect(lists.chats.map(({ title }) => title)).toContain("Chat new");
      expect(lists.chats).toHaveLength(3);
      // Titles and where they lead, nothing else.
      expect(Object.keys(lists.chats[0]!).toSorted()).toEqual(["id", "path", "title"]);
    });

    gate.status = "locked";
    gate.changed();
    await eventually(() =>
      expect(outside.read()).toMatchObject({
        state: { status: "locked", needsYou: null },
        lists: { chats: [] },
      }),
    );
  });

  it("has nobody waiting without chats", () => {
    expect(outsideChats([])).toEqual({ waiting: null, chats: [] });
  });
});
