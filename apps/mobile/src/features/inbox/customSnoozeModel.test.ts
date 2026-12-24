import { describe, expect, it } from "vite-plus/test";

import {
  finishCustomSnooze,
  isCustomSnoozeRequested,
  requestCustomSnooze,
} from "./customSnoozeModel";

describe("custom snooze request", () => {
  it("resolves the chosen time, or null when a newer request replaces it", async () => {
    const first = requestCustomSnooze();
    expect(isCustomSnoozeRequested()).toBe(true);
    const second = requestCustomSnooze();
    await expect(first).resolves.toBeNull();
    finishCustomSnooze("2026-10-29T08:00:00.000Z");
    await expect(second).resolves.toBe("2026-10-29T08:00:00.000Z");
    expect(isCustomSnoozeRequested()).toBe(false);
  });
});
