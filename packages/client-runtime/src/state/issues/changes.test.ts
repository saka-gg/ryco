import type { IssueChange, IssueChangeScope } from "@ryco/contracts";
import { expect, it, vi } from "vite-plus/test";
import { retainIssueChanges } from "./changes.ts";

function mockClient() {
  const stop = vi.fn();
  const subscribeChanges = vi.fn(
    (_input: { scope: IssueChangeScope }, _send: (value: IssueChange) => void) => stop,
  );
  return { subscribeChanges, stop };
}

it("shares list and detail subscriptions, drops stale callbacks, and refreshes on reconnect", () => {
  const client = mockClient();
  const current = mockClient();
  const invalidate = vi.fn();
  const scope = { kind: "repository", cwd: "/app" } as const;
  const list = retainIssueChanges(client, scope, invalidate);
  const detail = retainIssueChanges(client, scope, invalidate);
  expect(client.subscribeChanges).toHaveBeenCalledTimes(1);
  const send = client.subscribeChanges.mock.calls[0]![1];
  send({ kind: "resync", sequence: 0 });
  expect(invalidate).not.toHaveBeenCalled();
  list();
  list();
  expect(client.stop).not.toHaveBeenCalled();
  const ref = { tracker: "github", key: "4" } as const;
  send({ ...scope, ref });
  expect(invalidate).toHaveBeenCalledExactlyOnceWith(ref);
  send({ kind: "resync", sequence: 0 });
  expect(invalidate).toHaveBeenLastCalledWith(null);
  detail();
  expect(client.stop).toHaveBeenCalledTimes(1);
  const next = retainIssueChanges(current, scope, invalidate);
  send({ ...scope, ref });
  expect(invalidate).toHaveBeenCalledTimes(2);
  current.subscribeChanges.mock.calls[0]![1]({ kind: "resync", sequence: 7 });
  expect(invalidate).toHaveBeenCalledTimes(3);
  next();
});

it("reuses a scoped reset across remounts but never a reconnect, changed position or node restart", () => {
  const client = mockClient();
  const invalidate = vi.fn();
  const mount = (feed: string, sequence: number) => {
    const release = retainIssueChanges(client, { kind: "repository", cwd: "/a" }, invalidate);
    const send = client.subscribeChanges.mock.calls.at(-1)![1];
    send({ kind: "resync", feed, sequence });
    return { release, send };
  };
  mount("first", 4).release();
  mount("first", 4).release();
  expect(invalidate).toHaveBeenCalledTimes(1);
  const next = mount("first", 6);
  expect(invalidate).toHaveBeenCalledTimes(2);
  next.send({ kind: "resync", feed: "first", sequence: 6 });
  next.release();
  expect(invalidate).toHaveBeenCalledTimes(3);
  mount("second", 0).release();
  expect(invalidate).toHaveBeenCalledTimes(4);
});
