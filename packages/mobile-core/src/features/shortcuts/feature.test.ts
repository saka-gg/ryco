import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  LAPTOP,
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
        needsYou: { environmentId: STUDIO, path: "threads/studio/ask" },
      });
      expect(lists.chats.map(({ title }) => title)).toContain("Chat new");
      expect(lists.chats).toHaveLength(3);
      // Titles and where they lead, nothing else.
      expect(Object.keys(lists.chats[0]!).toSorted()).toEqual([
        "environmentId",
        "id",
        "path",
        "title",
      ]);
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

  it("leaves out temporary chats, and those their agents started", async () => {
    const outside = host.open("outside", {});
    host.addMachine(STUDIO, "Mac Studio", "owner");
    await host.run("reportPreviews", { shown: true });
    host.sync(
      [
        thread("gone", {
          hasPendingUserInput: true,
          temporary: {
            rule: { afterMinutes: 60, onClose: false, onSettle: false },
            since: minutesAgo(5),
          },
        }),
        thread("helper", {
          hasPendingUserInput: true,
          lineage: { parentThreadId: "gone", rootThreadId: "gone", relationship: "delegated" },
        }),
        thread("stays", { hasPendingUserInput: true, updatedAt: minutesAgo(50) }),
      ],
      { projects: [project("ryco", "ryco")] },
    );
    await eventually(() =>
      expect(outside.read()).toMatchObject({
        state: { status: "open", needsYou: { title: "Chat stays" } },
        lists: { chats: [{ title: "Chat stays" }] },
      }),
    );
    expect(outside.read().lists.chats).toHaveLength(1);
  });

  it("names the waiting chat only where alerts show their text", async () => {
    const outside = host.open("outside", {});
    host.addMachine(STUDIO, "Mac Studio", "owner");
    host.sync([thread("ask", { hasPendingUserInput: true })], {
      projects: [project("ryco", "ryco")],
    });
    const unnamed = { title: "A chat needs you", reason: null, path: "threads/studio/ask" };
    await eventually(() => expect(outside.read().state.needsYou).toMatchObject(unnamed));
    await host.run("reportPreviews", { shown: true });
    await eventually(() =>
      expect(outside.read().state.needsYou).toMatchObject({
        title: "Chat ask",
        reason: "Needs you",
      }),
    );

    // Titles are content this phone was told not to keep.
    host.core.preferences.updatePreferences({ rememberThreadContent: false });
    await eventually(() =>
      expect(outside.read()).toMatchObject({
        state: { status: "open", needsYou: unnamed },
        lists: { chats: [] },
      }),
    );
    host.core.preferences.updatePreferences({ rememberThreadContent: true });
    await eventually(() => expect(outside.read().lists.chats).toHaveLength(1));
  });

  it("lets go of what was saved for a machine that is not listed any more", async () => {
    const outside = host.open("outside", {});
    host.addMachine(STUDIO, "Mac Studio", "owner");
    host.addMachine(LAPTOP, "MacBook", "owner");
    const machines = () => outside.read().state.machines?.toSorted();
    await eventually(() => expect(machines()).toEqual([LAPTOP, STUDIO]));
    expect(outside.read().state.status).toBe("starting");
    host.core.registry.catalog.registryStore.getState().remove(LAPTOP);
    await eventually(() => expect(machines()).toEqual([STUDIO]));
  });

  it("has nobody waiting without chats", () => {
    expect(outsideChats([])).toEqual({ waiting: null, chats: [] });
  });
});
