import { ORCHESTRATION_WS_METHODS, WS_METHODS } from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { BrowserWsRpcHarness } from "./wsRpcHarness";

type Reply = { readonly _tag: string; readonly requestId?: string; readonly exit?: unknown };

const harness = new BrowserWsRpcHarness();

function connect() {
  const replies: Reply[] = [];
  const client = {
    send: (data: string) => {
      const decoded = JSON.parse(data) as Reply | Reply[];
      replies.push(...(Array.isArray(decoded) ? decoded : [decoded]));
    },
  };
  harness.connect(client);
  const request = (id: string, tag: string, payload: unknown = {}) =>
    harness.onMessage(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }), client);
  return { replies, request };
}

afterEach(() => harness.disconnect());

describe("BrowserWsRpcHarness", () => {
  it("fails only the request a node does not serve, not the ones in flight beside it", async () => {
    let answer!: (value: unknown) => void;
    await harness.reset({
      isUnserved: (method) => method === WS_METHODS.subscribeWorktreeSetup,
      resolveUnary: () => new Promise((resolve) => (answer = resolve)),
    });
    const { replies, request } = connect();

    await request("1", ORCHESTRATION_WS_METHODS.dispatchCommand, {
      type: "thread.archive",
      commandId: "command-1",
      threadId: "thread-1",
    });
    await vi.waitFor(() => expect(answer).toBeDefined());
    await request("2", WS_METHODS.subscribeWorktreeSetup, { threadId: "thread-1" });

    // It comes from the server behind the harness, so not in the same tick.
    await vi.waitFor(() =>
      expect(replies).toEqual([
        {
          _tag: "Exit",
          requestId: "2",
          exit: {
            _tag: "Failure",
            cause: [
              { _tag: "Die", defect: `Unknown request tag: ${WS_METHODS.subscribeWorktreeSetup}` },
            ],
          },
        },
      ]),
    );
    expect(harness.requests.map(({ _tag }) => _tag)).toEqual([
      ORCHESTRATION_WS_METHODS.dispatchCommand,
      WS_METHODS.subscribeWorktreeSetup,
    ]);

    answer({ sequence: 1 });
    await vi.waitFor(() =>
      expect(replies.at(-1)).toMatchObject({ requestId: "1", exit: { _tag: "Success" } }),
    );
  });
});
