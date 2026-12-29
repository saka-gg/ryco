import { expect, it, vi } from "vite-plus/test";

import { createPhoneUpdates } from "./updates.ts";

it("keeps why a run stopped without a result until it is dismissed or started again", () => {
  const read = vi.fn((): never => {
    throw new Error("The machines could not be read.");
  });
  const updates = createPhoneUpdates({
    supervisor: { list: () => [], read: () => null, subscribe: () => () => undefined },
    machines: { read, subscribe: () => () => undefined },
    randomUUID: () => "request",
  });
  updates.start();
  expect(updates.stopped()).toBe("Update everything stopped\nThe machines could not be read.");
  updates.dismiss();
  expect(updates.stopped()).toBeNull();
});
