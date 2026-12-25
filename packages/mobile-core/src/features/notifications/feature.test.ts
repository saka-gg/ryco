import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { startFakeHost } from "../../../test/support/fakeHost.ts";

const CHAT = { environmentId: "environment-1", threadId: "thread-1" };

let stop = () => {};
beforeEach(() => vi.resetModules());
afterEach(() => stop());

function launch() {
  const phone = startFakeHost();
  stop = phone.dispose;
  return phone;
}

describe("an alert that arrives while the app is in front", () => {
  it("shows unless its chat is on screen", async () => {
    const phone = launch();
    const shows = async (threadId: string | null) => {
      const answer = await phone.run("notifications.presentation", {
        environmentId: threadId === null ? null : CHAT.environmentId,
        threadId,
        remote: true,
      });
      return (answer as { readonly value: { readonly shows: boolean } }).value.shows;
    };
    await phone.run("notifications.showChat", { chat: CHAT });
    expect(await shows("thread-1")).toBe(false);
    expect(await shows("thread-2")).toBe(true);
    // A push that could not be opened names no chat.
    expect(await shows(null)).toBe(true);
    await phone.run("notifications.showChat", { chat: null });
    expect(await shows("thread-1")).toBe(true);
  });
});

describe("a tap on an alert", () => {
  const respond = async (phone: ReturnType<typeof launch>, fields: object = {}) => {
    const answer = await phone.run("notifications.respond", {
      ...CHAT,
      responseId: "alert-1",
      actionId: null,
      text: null,
      turnId: null,
      requestId: null,
      shown: { title: "", body: "", previewsAlways: true },
      ...fields,
    });
    return (answer as { readonly value: { readonly link: string | null } }).value.link;
  };

  it("leads to its chat, once", async () => {
    const phone = launch();
    expect(await respond(phone)).toBe("threads/environment-1/thread-1");
    expect(await respond(phone)).toBeNull();
    expect(await respond(phone, { responseId: "alert-2" })).toBe("threads/environment-1/thread-1");
  });

  it("does nothing for an alert that names no chat, or an action it does not know", async () => {
    const phone = launch();
    expect(await respond(phone, { environmentId: null, threadId: null })).toBeNull();
    expect(await respond(phone, { actionId: "ryco.other" })).toBeNull();
  });
});
