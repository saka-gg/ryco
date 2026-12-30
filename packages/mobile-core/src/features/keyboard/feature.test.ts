import { expect, it } from "vite-plus/test";

import { startMachinesHost, STUDIO, thread } from "../../../test/support/chatsHost.ts";
import { settle } from "../../../test/support/eventually.ts";
import { keyboardContract } from "./contract.ts";
import { keyboardFeature } from "./feature.ts";

it("offers the tools of the chat in front, and no longer the terminal of an archived one", async () => {
  const host = await startMachinesHost(keyboardContract, keyboardFeature);
  host.addMachine(STUDIO, "Mac Studio", "owner");
  host.sync([thread("chat", {})]);
  const shortcuts = host.open("shortcuts", {
    tab: "Chats",
    screen: "Thread",
    front: "Thread",
    inSheet: false,
    chat: { environmentId: STUDIO, threadId: "chat" },
  });
  const tools = () =>
    shortcuts
      .read()
      .lists.shortcuts.filter(({ shift }) => shift)
      .map(({ key, title }) => `${key} ${title}`);
  expect(tools()).toEqual(["f Files", "t Terminal"]);

  host.sync([thread("chat", { archivedAt: "2026-01-01T00:00:00.000Z" })]);
  await settle();
  expect(tools()).not.toContain("t Terminal");
  expect(host.logged).toEqual([]);
  host.dispose();
});
