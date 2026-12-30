import { expect, it } from "vite-plus/test";

import { shortcutsAt, type Place } from "./model.ts";

const at = (place: Partial<Place>) =>
  shortcutsAt({ tab: "Chats", screen: null, front: null, inSheet: false, ...place })
    .map(({ key }) => key)
    .join("");
const DIGITS = "123456789";

it("offers what works where the app is", () => {
  expect(at({})).toBe(`nkf${DIGITS}`);
  // The list of chats is not what another tab shows.
  expect(at({ tab: "Settings" })).toBe("nkf");
  expect(at({ screen: "Thread", front: "Thread" })).toBe(`nk[${DIGITS}`);
  expect(at({ screen: "ThreadFiles", front: "ThreadFiles" })).toBe(`nk[${DIGITS}`);
  expect(at({ tab: "Tasks", screen: "Thread", front: "Thread" })).toBe(`nk[${DIGITS}`);
  expect(at({ screen: "Project", front: "Project" })).toBe("nk[");
  expect(at({ screen: "Search", front: "Search" })).toBe("n[");
});

it("jumps from a sheet, but neither searches in it nor opens New Task twice", () => {
  expect(at({ screen: "Thread", front: "NewTask", inSheet: true })).toBe(`[${DIGITS}`);
  expect(at({ screen: "Project", front: "ConnectionsNew", inSheet: true })).toBe("n[");
  expect(at({ screen: "no such screen", front: "no such screen" })).toBe("nk[");
});

it("gives every shortcut its own id and key", () => {
  const all = shortcutsAt({ tab: "Chats", screen: null, front: null, inSheet: false });
  expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
  expect(new Set(all.map(({ key }) => key)).size).toBe(all.length);
});
