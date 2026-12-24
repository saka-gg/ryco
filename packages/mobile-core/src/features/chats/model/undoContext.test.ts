import type { EnvironmentApi } from "@ryco/contracts";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import { directRoleMayDispatch, readThreadUndoContext } from "./undoContext.ts";

const target = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const api = {} as EnvironmentApi;
const generation = {};
const local = {
  threadRevision: "1",
  parentRevision: {},
  threadTitle: "Fix the build",
  subscribe: () => () => undefined,
};

function connection(input: { generation?: object | null; ready?: boolean } = {}) {
  return {
    shellSnapshotReadiness: { read: () => input.generation ?? null, subscribe: () => () => {} },
    sessionReadiness: { read: () => input.ready ?? true, subscribe: () => () => {} },
  };
}

function read(overrides: Partial<Parameters<typeof readThreadUndoContext>[1]> = {}) {
  return readThreadUndoContext(target, {
    connection: connection({ generation }),
    api,
    readLocalContext: () => local,
    mayDispatch: () => true,
    supported: true,
    ...overrides,
  });
}

describe("the thread undo context", () => {
  it("carries the accepted shell generation and the thread's ordering fields", () => {
    expect(read()).toMatchObject({
      generation,
      threadRevision: "1",
      threadTitle: "Fix the build",
      supported: true,
    });
  });

  it("is absent until the machine is live, ready and may be written to", () => {
    expect(read({ connection: null })).toBeNull();
    expect(read({ connection: connection() })).toBeNull();
    expect(read({ connection: connection({ generation, ready: false }) })).toBeNull();
    expect(read({ api: undefined })).toBeNull();
    expect(read({ readLocalContext: () => null })).toBeNull();
    expect(read({ mayDispatch: () => false })).toBeNull();
  });

  it("leaves an unknown role to the node and stops a viewer", () => {
    expect(directRoleMayDispatch(null)).toBe(true);
    expect(directRoleMayDispatch("owner")).toBe(true);
    expect(directRoleMayDispatch("viewer")).toBe(false);
    expect(directRoleMayDispatch("client")).toBe(false);
  });
});
