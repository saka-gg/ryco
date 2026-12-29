import type { EnvironmentConnection } from "@ryco/client-runtime/connection";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import type { EnvironmentId } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually, settle } from "../../test/support/eventually.ts";
import { createPullRequestReads } from "../features/pullRequests/pullRequestReads.ts";
import { createMobileQueryReader } from "./mobileQueryReader.ts";

const ENV = "env-a" as EnvironmentId;
const input = { environmentId: ENV, cwd: "/work/app" };

const listIssueLabels = vi.fn(async () => [{ name: "bug" }]);
const listeners = new Set<() => void>();
let connection: EnvironmentConnection | null;
let focused: boolean;

const connect = () => {
  const session = {};
  const next: Partial<EnvironmentConnection> = {
    client: Object.assign({} as WsRpcClient, { sourceControl: { listIssueLabels } }),
    shellSnapshotReadiness: { read: () => session, subscribe: () => () => undefined },
  };
  connection = next as EnvironmentConnection;
  for (const listener of [...listeners]) listener();
};
const disconnect = () => {
  connection = null;
  for (const listener of [...listeners]) listener();
};

const { pullRequestRepositoryLabelsQuery: query, resetForTests } = createPullRequestReads({
  readClient: () => connection?.client ?? null,
  readSession: () => connection?.shellSnapshotReadiness.read() ?? null,
});

function open() {
  const onChange = vi.fn();
  const reader = createMobileQueryReader(query, {
    supervisor: {
      read: () => connection,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    isFocused: () => focused,
    onChange,
  });
  return { reader, onChange };
}

beforeEach(() => {
  resetForTests();
  listeners.clear();
  connection = null;
  focused = true;
  listIssueLabels.mockClear();
});

afterEach(() => expect(listeners.size).toBe(0));

describe("a mobile query's reader", () => {
  it("reads what it is shown, and says so", async () => {
    connect();
    const { reader, onChange } = open();
    reader.show(input, ENV);
    await eventually(() => expect(reader.read().data).toEqual([{ name: "bug" }]));
    expect(reader.read().isCurrent).toBe(true);
    expect(onChange).toHaveBeenCalled();
    reader.show({ ...input }, ENV);
    await settle();
    expect(listIssueLabels).toHaveBeenCalledTimes(1);
    reader.stop();
  });

  it("asks nothing while the input is switched off", async () => {
    connect();
    const { reader } = open();
    reader.show({ ...input, enabled: false }, ENV);
    await settle();
    expect(reader.read()).toMatchObject({ data: null, isLoading: false });
    expect(listIssueLabels).not.toHaveBeenCalled();
    reader.stop();
  });

  it("reads again after a reconnect, a covered screen only when it is back", async () => {
    connect();
    const { reader } = open();
    reader.show(input, ENV);
    await eventually(() => expect(reader.read().isCurrent).toBe(true));
    disconnect();
    expect(reader.read()).toMatchObject({ data: [{ name: "bug" }], isCurrent: false });
    connect();
    await eventually(() => expect(listIssueLabels).toHaveBeenCalledTimes(2));

    focused = false;
    disconnect();
    connect();
    await settle();
    expect(listIssueLabels).toHaveBeenCalledTimes(2);
    focused = true;
    reader.onFocus();
    await eventually(() => expect(listIssueLabels).toHaveBeenCalledTimes(3));
    reader.stop();
  });
});
