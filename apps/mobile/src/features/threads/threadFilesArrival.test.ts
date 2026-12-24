import { describe, expect, it } from "vite-plus/test";

import { composerCanSend } from "@ryco/mobile-core/features/composer/model/composerFooterModel";
import {
  beginLocalThreadArrival,
  threadFilesArrivalNotice,
  useLocalThreadArrivals,
} from "./threadFilesArrival";

const arriving = { kind: "thread.files-arriving", payload: { machineLabel: "Laptop" } };
const arrived = { kind: "thread.files-arrived", payload: {} };

function canSend(filesArrivalNotice: string | null, sendBlock: string | null = null) {
  return composerCanSend({
    hasContent: true,
    sending: false,
    disabled: false,
    filesArrivalNotice,
    sendBlock,
  });
}

describe("Files still arriving in the native composer", () => {
  it("holds Send even for moves begun on a different device, then retains unrelated blocks", () => {
    const notice = threadFilesArrivalNotice([arriving], true, undefined);
    expect(notice).toContain("Files still arriving from Laptop");
    expect(canSend(notice)).toBe(false);
    // Both live and restored activities must agree, regardless of iteration order.
    for (const activities of [
      [arriving, arrived],
      [arrived, arriving],
    ]) {
      const ready = threadFilesArrivalNotice(activities, true, undefined);
      expect(ready).toBeNull();
      expect(canSend(ready)).toBe(true);
      expect(canSend(ready, "File still uploading")).toBe(false);
    }
  });

  it("keeps a transfer with missing display metadata blocked and leaves other threads alone", () => {
    const notice = threadFilesArrivalNotice([{ ...arriving, payload: null }], false, undefined);
    expect(notice).toContain("another computer");
    expect(canSend(notice)).toBe(false);
    expect(canSend(threadFilesArrivalNotice([], true, undefined))).toBe(true);
    expect(canSend(threadFilesArrivalNotice(undefined, false, undefined))).toBe(true);
  });

  it("bridges shell to live detail on this phone only for the destination and current move", () => {
    const read = (key: string) => useLocalThreadArrivals.getState()[key];
    const first = beginLocalThreadArrival("studio:t9", "Laptop");
    const second = beginLocalThreadArrival("studio:t9", "Office");
    first();
    const notice = threadFilesArrivalNotice([], false, read("studio:t9"));
    expect(notice).toContain("Office");
    expect(notice).toContain("return to the original thread");
    expect(canSend(notice)).toBe(false);
    expect(canSend(threadFilesArrivalNotice([], false, read("laptop:t9")))).toBe(true);
    expect(canSend(threadFilesArrivalNotice([arrived], true, read("studio:t9")))).toBe(true);
    second();
    expect(read("studio:t9")).toBeUndefined();
    expect(canSend(threadFilesArrivalNotice([arriving], true, read("studio:t9")))).toBe(false);
  });
});
