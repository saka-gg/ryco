import { afterEach, expect, it } from "vitest";
import type { CuaReply } from "@ryco/shared/cuaDriverProtocol";
import { capability, cleanupFixtures, cuaRequest, fixture } from "./cuaDriverHost.fixtures.ts";

afterEach(cleanupFixtures);
const call = (endpoint: string, name: string, args: object = {}, extra: object = {}) =>
  cuaRequest<CuaReply>(endpoint, { method: "call", name, args, ...extra });

it("routes stateless observations to the verified read-only driver and keeps input and focus checks local", async () => {
  const f = await fixture(capability, { observerVersion: "0.85.0", inputDelayMs: 1 });
  for (const name of [
    "list_apps",
    "list_windows",
    "get_screen_size",
    "get_desktop_state",
    "get_cursor_position",
  ]) {
    expect(await call(f.endpoint, name)).toMatchObject({
      ok: true,
      result: { structuredContent: { observer: true } },
    });
  }
  expect(await call(f.endpoint, "list_windows", { include_keyboard_focus: true })).toMatchObject({
    ok: true,
    result: { structuredContent: { windows: [] } },
  });
  expect(
    await call(f.endpoint, "type_text", { pid: 42, window_id: 10, text: "hello" }),
  ).toMatchObject({ ok: true });
  const events = (await f.events()).map((row) => row.event);
  expect(events).toContain("dispatch");
  expect(events.filter((name) => name.startsWith("observer:"))).toHaveLength(5);
});
it("never dispatches to an observer with the wrong identity", async () => {
  const f = await fixture(capability, { observerVersion: "0.84.0" });
  expect(await call(f.endpoint, "list_windows")).toMatchObject({
    ok: true,
    result: { structuredContent: { windows: [] } },
  });
  expect((await f.events()).map((row) => row.event)).not.toContain("observer:list_windows");
});
it("blocks both foreground delivery forms and direct activation while retaining background input", async () => {
  const f = await fixture(capability, { backgroundOnly: true, inputDelayMs: 1 });
  const target = { pid: 42, window_id: 10, text: "hello" };
  for (const reply of [
    await call(f.endpoint, "type_text", target, { deliveryMode: "foreground" }),
    await call(f.endpoint, "type_text", { ...target, delivery_mode: "foreground" }),
    await call(f.endpoint, "bring_to_front", target),
  ])
    expect(reply).toMatchObject({ ok: false, effect: "not-dispatched" });
  expect(await call(f.endpoint, "type_text", target)).toMatchObject({ ok: true });
  expect((await f.events()).filter((row) => row.event === "dispatch")).toHaveLength(1);
});
it("isolates observer failure without replaying or restarting the input driver", async () => {
  const f = await fixture(capability, { observerVersion: "0.85.0", observerCrash: true });
  expect(await call(f.endpoint, "list_windows")).toMatchObject({ ok: false });
  expect(await call(f.endpoint, "list_windows")).toMatchObject({
    ok: true,
    result: { structuredContent: { windows: [] } },
  });
  const events = (await f.events()).map((row) => row.event);
  expect(events.filter((event) => event === "start")).toHaveLength(1);
  expect(events.filter((event) => event === "list-windows")).toHaveLength(1);
});
