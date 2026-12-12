import { EnvironmentId, ThreadId } from "@ryco/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createThreadWindows,
  parseThreadWindowTarget,
  threadWindowUrl,
  projectThreadWindowState,
} from "./threadWindows.ts";

const target = { environmentId: EnvironmentId.make("node"), threadId: ThreadId.make("thread") };
class WindowStub {
  url = "";
  readonly webContents = { getURL: () => this.url };
  private destroyed = false;
  private closed?: () => void;
  isDestroyed() {
    return this.destroyed;
  }
  once(_event: "closed", callback: () => void) {
    this.closed = callback;
  }
  close() {
    this.destroyed = true;
    this.closed?.();
  }
}

function setup() {
  const reveal = vi.fn();
  const lastClosed = vi.fn();
  const create = vi.fn(() => new WindowStub());
  return {
    windows: createThreadWindows({ create, reveal, lastClosed }),
    reveal,
    lastClosed,
    create,
  };
}

describe("thread windows", () => {
  it("only projects the machine bound to the launch account, without sharing cache and queue data", () => {
    const owner = {
      environmentId: target.environmentId,
      access: { accountId: "account", nodeId: "node" },
      emit: vi.fn(),
    };
    const machine = {
      environmentId: target.environmentId,
      nodeId: "node",
      label: "Machine",
      online: true,
      nativeTrust: "verified",
      connectionState: "connected",
      canReadMetadata: true,
      canConnect: true,
      canMutate: true,
      effectiveRole: "owner",
      threadSettlementSupported: false,
      accessReasons: [],
    } as const;
    const other = EnvironmentId.make("other");
    const state = {
      status: "ready",
      accountId: "account",
      localEnvironmentId: other,
      machines: [
        machine,
        { ...machine, environmentId: other },
        { ...machine, nodeId: "replacement" },
      ],
      queuedEnvironmentIds: [other],
      activeConnectionCount: 3,
    } as const;
    expect(projectThreadWindowState(state, owner)).toEqual({
      status: "ready",
      accountId: "account",
      localEnvironmentId: null,
      machines: [machine],
      queuedEnvironmentIds: [],
      snapshots: [],
      activeConnectionCount: 1,
    });
    expect(projectThreadWindowState({ ...state, accountId: "other" }, owner)).toMatchObject({
      accountId: null,
      machines: [],
    });
    expect(projectThreadWindowState(state, { ...owner, access: null })).toMatchObject({
      accountId: null,
      machines: [],
    });
  });
  it("does not focus a stale window after a session change", () => {
    const create = vi.fn(() => new WindowStub());
    const windows = createThreadWindows({
      create,
      canReuse: () => false,
      reveal: vi.fn(),
      lastClosed: vi.fn(),
    });
    windows.open(target);
    windows.open(target);
    expect(create).toHaveBeenCalledTimes(2);
  });
  it("encodes only scoped ids in the renderer hash, including reserved route delimiters", () => {
    const base = "https://app.test/r/?dev=true#/";
    expect(threadWindowUrl(base, undefined)).toBe(base);
    expect(
      threadWindowUrl(base, {
        environmentId: EnvironmentId.make("remote/north"),
        threadId: ThreadId.make("abc?/##%"),
      }),
    ).toEqual("https://app.test/r/?dev=true#/remote%2Fnorth/abc%3F%2F%23%23%25");
  });
  it("rejects malformed or overloaded IPC requests without allocating a renderer", () => {
    const { windows, create } = setup();
    for (const bad of [
      null,
      [],
      { id: 1 },
      { ...target, url: "https://other.invalid" },
      ...[".", "..", "", " name", "\tcode", "\ud800", "x".repeat(2049), false].map(
        (environmentId) => ({ threadId: target.threadId, environmentId }),
      ),
    ]) {
      expect(parseThreadWindowTarget(bad)).toBeNull();
      expect(windows.open(bad)).toBe(false);
    }
    expect(create).not.toHaveBeenCalled();
  });
  it("coalesces pending and live opens by environment and thread, releasing closed windows", () => {
    const { windows, create, reveal, lastClosed } = setup();
    expect(windows.open(target)).toBe(true);
    const first = windows.list()[0]!;
    windows.open(target);
    first.url = "https://app.test/#/node/thread?panel=diff";
    windows.open(target);
    expect(reveal.mock.calls).toEqual([[first], [first]]);
    windows.open({ ...target, environmentId: EnvironmentId.make("other") });
    expect(create).toHaveBeenCalledTimes(2);
    first.close();
    expect(lastClosed).not.toHaveBeenCalled();
    windows.list()[0]?.close();
    expect(lastClosed).toHaveBeenCalledOnce();
    windows.open(target);
    expect(create).toHaveBeenCalledTimes(3);
  });
  it("leaves a window that navigated to a different chat alone", () => {
    const { windows, create, reveal } = setup();
    windows.open(target);
    const first = windows.list()[0]!;
    first.url = "https://app.test/#/node/another";
    windows.open(target);
    windows.open({ ...target, threadId: ThreadId.make("another") });
    expect(create).toHaveBeenCalledTimes(2);
    expect(reveal).toHaveBeenCalledExactlyOnceWith(first);
  });
});
