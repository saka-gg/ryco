import {
  HUB_APP_NODE_CONCURRENT_CALLS_MAX,
  type HubAppCall,
  type HubAppCallOutcome,
  type HubAppCallResultInput,
} from "@ryco/contracts/hub-app-calls";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { makeHubAppResultPoster, startHubAppCalls, type HubAppCallsDeps } from "./hubAppCalls.ts";

const NOW = Date.UTC(2026, 11, 27, 12);
const REPLY_TOKEN = "t".repeat(43);
const PROMPT = "a very private prompt";

const callOf = (id: string, overrides: Partial<Record<keyof HubAppCall, unknown>> = {}) => ({
  version: 1,
  callId: `hcl_${id.padEnd(22, "0")}`,
  replyToken: REPLY_TOKEN,
  expiresAt: NOW + 55_000,
  connection: { connectionId: `hac_${"c".repeat(22)}`, name: "ChatGPT" },
  access: {
    role: "owner",
    permissions: ["threads:write"],
    maxRuntimeMode: "full-access",
    approvals: "none",
    projectIds: null,
  },
  operation: "threads.start",
  input: { prompt: PROMPT },
  ...overrides,
});

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

const harness = (overrides: Partial<HubAppCallsDeps> = {}) => {
  const ran: Array<HubAppCall> = [];
  const posted: Array<HubAppCallResultInput> = [];
  const warnings: Array<string> = [];
  const calls = startHubAppCalls({
    run: async (call) => {
      ran.push(call);
      return { kind: "ok", value: { callId: call.callId } };
    },
    post: async (result) => {
      posted.push(result);
      return "delivered";
    },
    now: Date.now,
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    onWarning: (message) => warnings.push(message),
    ...overrides,
  });
  return { calls, ran, posted, warnings };
};

const codeOf = (result: HubAppCallResultInput | undefined) =>
  result?.outcome.kind === "error" ? result.outcome.code : result?.outcome.kind;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("startHubAppCalls", () => {
  it("runs a call off the frame loop and answers with its id and token", async () => {
    const { calls, posted, warnings } = harness();
    calls.take(bytes(callOf("one")));
    expect(posted).toEqual([]);
    await calls.idle();
    const { callId } = callOf("one");
    expect(posted).toEqual([
      { callId, replyToken: REPLY_TOKEN, outcome: { kind: "ok", value: { callId } } },
    ]);
    expect(warnings).toEqual([]);
  });

  it("runs a call once however often it arrives", async () => {
    const { calls, ran, posted } = harness();
    calls.take(bytes(callOf("one")));
    calls.take(bytes(callOf("one")));
    await calls.idle();
    calls.take(bytes(callOf("one")));
    await calls.idle();
    expect(ran).toHaveLength(1);
    expect(posted).toHaveLength(1);
  });

  it("answers a call it cannot read, and drops one it cannot answer without a trace of it", async () => {
    const { calls, ran, posted, warnings } = harness();
    calls.take(bytes(callOf("bad", { version: 2 })));
    calls.take(bytes(callOf("worse", { access: { role: "king" } })));
    await calls.idle();
    expect(posted.map(codeOf)).toEqual(["invalid", "invalid"]);

    calls.take(bytes(callOf("none", { replyToken: "short" })));
    calls.take(new TextEncoder().encode(`{"prompt":"${PROMPT}`));
    calls.take(Uint8Array.of(0xff, 0xfe));
    await calls.idle();
    expect(ran).toEqual([]);
    expect(posted).toHaveLength(2);
    expect(warnings).toHaveLength(3);
    expect(warnings.join()).not.toContain(PROMPT);
    expect(warnings.join()).not.toContain("short");
  });

  it("starts nothing after a call expired, and says so once", async () => {
    const { calls, ran, posted } = harness();
    calls.take(bytes(callOf("late", { expiresAt: NOW })));
    await calls.idle();
    expect(ran).toEqual([]);
    expect(posted.map(codeOf)).toEqual(["failed"]);
  });

  it("stops what still runs when the Hub gives up, and sends nothing", async () => {
    let aborted = false;
    const { calls, posted } = harness({
      run: (_call, signal) =>
        new Promise<HubAppCallOutcome>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    });
    // The Hub's clock is an hour ahead: the call still ends when the Hub gives up on it.
    calls.take(bytes(callOf("slow", { expiresAt: NOW + 3_600_000 })));
    await vi.advanceTimersByTimeAsync(54_999);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await calls.idle();
    expect(aborted).toBe(true);
    expect(posted).toEqual([]);
  });

  it("works on so many at once and refuses more until one is answered", async () => {
    const waiting: Array<(outcome: HubAppCallOutcome) => void> = [];
    const { calls, posted } = harness({
      run: () => new Promise((resolve) => waiting.push(resolve)),
    });
    for (let index = 0; index <= HUB_APP_NODE_CONCURRENT_CALLS_MAX; index += 1) {
      calls.take(bytes(callOf(`call${index}x`)));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting).toHaveLength(HUB_APP_NODE_CONCURRENT_CALLS_MAX);
    expect(posted.map(codeOf)).toEqual(["rate-limited"]);

    waiting[0]!({ kind: "ok", value: null });
    await vi.advanceTimersByTimeAsync(0);
    calls.take(bytes(callOf("next")));
    expect(waiting).toHaveLength(HUB_APP_NODE_CONCURRENT_CALLS_MAX + 1);
    calls.stop();
  });

  it("sends an answer again until the Hub takes it", async () => {
    const deliveries = ["retry", "retry", "delivered"] as const;
    let attempts = 0;
    const { calls, warnings } = harness({ post: async () => deliveries[attempts++]! });
    calls.take(bytes(callOf("one")));
    await vi.advanceTimersByTimeAsync(249);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await calls.idle();
    expect(attempts).toBe(3);
    expect(warnings).toEqual([]);
  });

  it("gives up on an answer when the Hub did, or never takes it", async () => {
    let attempts = 0;
    const post = (delivery: "retry" | "gone" | "refused") =>
      harness({
        post: async () => {
          attempts += 1;
          return delivery;
        },
      });
    const forever = post("retry");
    forever.calls.take(bytes(callOf("one")));
    await vi.advanceTimersByTimeAsync(60_000);
    await forever.calls.idle();
    expect(attempts).toBeGreaterThan(5);
    expect(forever.warnings).toEqual(["A connected app's answer could not be sent"]);

    attempts = 0;
    const gone = post("gone");
    gone.calls.take(bytes(callOf("one")));
    await gone.calls.idle();
    expect(attempts).toBe(1);
    expect(gone.warnings).toEqual([]);

    const refused = post("refused");
    refused.calls.take(bytes(callOf("one")));
    await refused.calls.idle();
    expect(attempts).toBe(2);
    expect(refused.warnings).toEqual(["The Hub refused a connected app's answer"]);
  });

  it("answers a failure of its own without its cause", async () => {
    const { calls, posted } = harness({ run: async () => Promise.reject(new Error(PROMPT)) });
    calls.take(bytes(callOf("one")));
    await calls.idle();
    expect(posted.map(codeOf)).toEqual(["failed"]);
    expect(JSON.stringify(posted)).not.toContain(PROMPT);
  });

  it("ends everything when the node is revoked, and takes nothing after a stop", async () => {
    const started: Array<AbortSignal> = [];
    const { calls, posted } = harness({
      run: (_call, signal) => {
        started.push(signal);
        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      },
    });
    calls.take(bytes(callOf("one")));
    calls.cancelAll();
    await calls.idle();
    // The node may be enrolled again, and then serves apps again.
    calls.take(bytes(callOf("two")));
    expect(started).toHaveLength(2);
    calls.stop();
    await calls.idle();
    calls.take(bytes(callOf("three")));
    expect(started).toHaveLength(2);
    expect(started.every((signal) => signal.aborted)).toBe(true);
    expect(posted).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("makeHubAppResultPoster", () => {
  const result: HubAppCallResultInput = {
    callId: callOf("one").callId as HubAppCallResultInput["callId"],
    replyToken: REPLY_TOKEN,
    outcome: { kind: "ok", value: { projects: [] } },
  };
  const post = (response: () => Promise<Response>) => {
    const requests: Array<{ readonly url: string; readonly init: RequestInit }> = [];
    const poster = makeHubAppResultPoster({
      hubOrigin: "https://hub.example",
      fetch: (async (url: string, init: RequestInit) => {
        requests.push({ url, init });
        return response();
      }) as typeof fetch,
    });
    return { send: () => poster(result, new AbortController().signal), requests };
  };

  it("posts to the node's own Hub with nothing but the answer", async () => {
    const { send, requests } = post(async () => new Response(null, { status: 204 }));
    expect(await send()).toBe("delivered");
    expect(requests[0]?.url).toBe("https://hub.example/api/node/hub-apps/results");
    expect(requests[0]?.init).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(requests[0]?.init.body as string)).toEqual(result);
  });

  it("tells an answer nobody waits for from one worth sending again", async () => {
    const status = (code: number) => post(async () => new Response("no", { status: code })).send();
    expect(await status(404)).toBe("gone");
    expect(await status(400)).toBe("refused");
    expect(await status(413)).toBe("refused");
    expect(await status(429)).toBe("retry");
    expect(await status(503)).toBe("retry");
    expect(await post(async () => Promise.reject(new Error("offline"))).send()).toBe("retry");
  });
});
