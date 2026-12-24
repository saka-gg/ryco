import { expect, it, vi } from "vite-plus/test";

import { subscribeAll } from "./source.ts";

it("ends what it opened when a later source cannot be subscribed to", () => {
  const stops = [vi.fn(), vi.fn()];
  const refused = new Error("Not now.");
  expect(() =>
    subscribeAll(
      [
        () => stops[0]!,
        () => stops[1]!,
        () => {
          throw refused;
        },
      ],
      vi.fn(),
    ),
  ).toThrow(refused);
  for (const stop of stops) expect(stop).toHaveBeenCalledTimes(1);
});

it("ends every source once", () => {
  const stops = [vi.fn(), vi.fn()];
  const stop = subscribeAll(
    stops.map((end) => () => end),
    vi.fn(),
  );
  stop();
  stop();
  for (const end of stops) expect(end).toHaveBeenCalledTimes(1);
});
