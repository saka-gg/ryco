import { describe, expect, it } from "vitest";

import {
  SELECTED_STATUS_RELAY_FEATURE,
  type SelectedStatusRelayFrame,
} from "../../../../packages/contracts/src/selectedStatusRelay.ts";
import { createSelectedStatusPublicationGate } from "./SelectedStatusPublicationGate.ts";

const selection = {
  grantId: "bd675e0c-24db-43b4-9f2b-e72ccb157830",
  accountId: "owner",
  projectId: "project",
  threadId: "thread",
};
const enabledSession = () => ({
  advertisedByNode: [SELECTED_STATUS_RELAY_FEATURE],
  acknowledgedByHub: [SELECTED_STATUS_RELAY_FEATURE],
});

function fixture() {
  let session: ReturnType<typeof enabledSession> | undefined = enabledSession();
  let ownsSelection = true;
  let revision: number | null = 0;
  let reads = 0;
  let release: (() => void) | undefined;
  const sent: SelectedStatusRelayFrame[] = [];

  const publish = createSelectedStatusPublicationGate({
    currentAuthenticatedSession: () => session,
    authority: {
      ownsVisibleSelection: (request) =>
        ownsSelection &&
        request.grantId === selection.grantId &&
        request.accountId === selection.accountId &&
        request.projectId === selection.projectId &&
        request.threadId === selection.threadId,
      readStatus: async () => {
        reads += 1;
        await new Promise<void>((done) => {
          release = done;
        });
        return "running";
      },
    },
    nextRevision: () => {
      revision = revision === null ? null : revision + 1;
      return revision;
    },
    now: () => 1_798_000_000_000,
    send: (connection, frame) => {
      if (connection !== session) return false;
      sent.push(frame);
      return true;
    },
  });
  return {
    publish,
    sent,
    reads: () => reads,
    finishRead: () => release?.(),
    revoke: () => {
      ownsSelection = false;
    },
    reconnect: () => {
      session = enabledSession();
    },
    disconnect: () => {
      session = undefined;
    },
    removeAcknowledgment: () => {
      session = { ...enabledSession(), acknowledgedByHub: [] };
    },
    loseRevision: () => {
      revision = null;
    },
  };
}

describe("unmounted selected-status relay publication lifecycle", () => {
  it("only sends the narrow projection over the current jointly enabled session", async () => {
    const f = fixture();
    const pending = f.publish(selection);
    f.finishRead();
    expect(await pending).toBe(true);
    expect(f.sent).toEqual([
      {
        type: "node.selected-status.publication",
        publication: {
          type: "status",
          grantId: selection.grantId,
          observation: { state: "running", revision: 1, observedAt: 1_798_000_000 },
        },
      },
    ]);
  });

  it("never reads an unselected or differently owned thread, or when offline or unacknowledged", async () => {
    const f = fixture();
    for (const drift of [
      { accountId: "another-account" },
      { projectId: "another-project" },
      { threadId: "another-thread" },
    ]) {
      expect(await f.publish({ ...selection, ...drift })).toBe(false);
    }
    f.removeAcknowledgment();
    expect(await f.publish(selection)).toBe(false);
    f.disconnect();
    expect(await f.publish(selection)).toBe(false);
    expect(f.reads()).toBe(0);
    expect(f.sent).toEqual([]);
  });

  it("discards the pending result on revocation, reconnect, or lost revision authority", async () => {
    for (const invalidate of ["revoke", "reconnect", "loseRevision"] as const) {
      const f = fixture();
      const pending = f.publish(selection);
      f[invalidate]();
      f.finishRead();
      expect(await pending).toBe(false);
      expect(f.sent).toEqual([]);
    }
  });
});
