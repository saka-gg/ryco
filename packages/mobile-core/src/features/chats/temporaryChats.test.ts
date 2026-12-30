import { TEMPORARY_THREAD_TITLE } from "@ryco/shared/temporaryThreadTitle";
import { describe, expect, it } from "vite-plus/test";

import { homeChat, homeGroupSource, startedBy } from "./model/homeChatFixture.ts";
import { createUnsentWorkGate, namedInNotifications, outsideTheApp } from "./temporaryChats.ts";

const RULE = { afterMinutes: 60, onClose: false, onSettle: false };
interface Chat {
  readonly title: string;
  readonly temporary?: object;
}
const ordinary: Chat = { title: "Fix login" };
const brief: Chat = { title: "A secret plan", temporary: { rule: RULE } };

describe("what may be stored of a chat's unsent work", () => {
  const setup = () => {
    const known = new Map<string, boolean>([
      ["ordinary", false],
      ["brief", true],
    ]);
    return { known, gate: createUnsentWorkGate((key) => known.get(key) ?? null) };
  };

  it("is that of ordinary chats", () => {
    const { gate } = setup();
    gate.write(["ordinary", "brief"]);
    expect(["ordinary", "brief"].filter(gate.allows)).toEqual(["ordinary"]);
    expect(gate.isOutdated()).toBe(false);
  });

  it("is, of a chat nobody knows, only what was stored before", () => {
    const { gate } = setup();
    gate.wasRead(["stored"]);
    gate.write(["stored", "unheard-of"]);
    expect(["stored", "unheard-of"].filter(gate.allows)).toEqual(["stored"]);
  });

  it("does not take in a temporary chat that its machine just deleted", () => {
    const { gate, known } = setup();
    gate.write(["brief"]);
    known.delete("brief");
    gate.write(["brief"]);
    expect(gate.allows("brief")).toBe(false);
  });

  it("changes when a chat is kept, and when a stored one turns out to be temporary", () => {
    const { gate, known } = setup();
    gate.wasRead(["stored"]);
    gate.write(["brief", "stored"]);
    known.set("brief", false);
    expect(gate.isOutdated()).toBe(true);
    gate.write(["brief", "stored"]);
    expect(gate.isOutdated()).toBe(false);
    known.set("stored", true);
    expect(gate.isOutdated()).toBe(true);
    gate.write(["brief", "stored"]);
    expect(gate.allows("stored")).toBe(false);
  });
});

describe("outside the app", () => {
  it("has no temporary chats", () => {
    const source = homeGroupSource([
      homeChat("ordinary"),
      homeChat("brief", {}, { temporary: true }),
      homeChat("child", {}, startedBy("brief")),
    ]);
    const without = outsideTheApp(source);
    expect(without).toEqual({ ...source, threads: source.threads.slice(0, 1) });
    expect(outsideTheApp(without)).toBe(without);
  });

  it("names one in a notification only by what it is", () => {
    expect(namedInNotifications([ordinary, brief]).map(({ title }) => title)).toEqual([
      "Fix login",
      TEMPORARY_THREAD_TITLE,
    ]);
  });
});
