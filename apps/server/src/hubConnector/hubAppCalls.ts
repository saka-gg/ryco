/**
 * hubAppCalls - Takes connected apps' requests off the relay connection and sends their answers
 * (`docs/hub-apps.md`).
 *
 * - `take` never blocks the connection: a request runs on its own, and its answer goes to the Hub
 *   over HTTPS with the request's single-use reply token.
 * - A call id runs once, however often it arrives. More than
 *   `HUB_APP_NODE_CONCURRENT_CALLS_MAX` at once are answered `rate-limited`.
 * - Nothing starts after `expiresAt`, and what still runs then is stopped: the Hub has given up on
 *   it. A clock far behind the Hub's never makes a request run longer than the Hub waits.
 * - An answer that could not be sent is tried again until then; a 404 says nobody waits any more.
 * - `cancelAll` stops what runs (the Hub revoked this node), `stop` does so for good.
 *
 * Nothing of a request, its answer or its token is ever logged.
 *
 * @module hubConnector/hubAppCalls
 */
import {
  HUB_APP_CALL_TIMEOUT_MS,
  HUB_APP_NODE_CONCURRENT_CALLS_MAX,
  HUB_APP_RESULTS_PATH,
  HubAppCall,
  HubAppCallId,
  HubAppReplyToken,
  type HubAppCallOutcome,
  type HubAppCallResultInput,
} from "@ryco/contracts/hub-app-calls";
import { Option, Schema } from "effect";

/** `gone`: the Hub no longer waits. `refused`: it will never take this answer. */
export type HubAppResultDelivery = "delivered" | "gone" | "refused" | "retry";

export interface HubAppCallsDeps {
  /** Does what the call asks and never rejects for a reason of the app's; aborted at its end. */
  readonly run: (call: HubAppCall, signal: AbortSignal) => Promise<HubAppCallOutcome>;
  readonly post: (
    result: HubAppCallResultInput,
    signal: AbortSignal,
  ) => Promise<HubAppResultDelivery>;
  readonly now: () => number;
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
  /** What went wrong, without anything of the call. */
  readonly onWarning?: (message: string) => void;
}

export interface HubAppCalls {
  /** One `node.hub-apps.call` frame's bytes. */
  readonly take: (call: Uint8Array) => void;
  readonly cancelAll: () => void;
  readonly stop: () => void;
  /** Settles once nothing runs (tests). */
  readonly idle: () => Promise<void>;
}

const RETRY_BASE_MS = 250;
const RETRY_MAX_MS = 4_000;
const FAILED_OUTCOME: HubAppCallOutcome = {
  kind: "error",
  code: "failed",
  message: "Ryco could not do this on the device. Try again, or look in Ryco on the device.",
};

const decodeCall = Schema.decodeUnknownOption(HubAppCall);
const isCallId = Schema.is(HubAppCallId);
const isReplyToken = Schema.is(HubAppReplyToken);

const error = (
  code: "invalid" | "rate-limited" | "failed",
  message: string,
): HubAppCallOutcome => ({
  kind: "error",
  code,
  message,
});

export function startHubAppCalls(deps: HubAppCallsDeps): HubAppCalls {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let stopped = false;
  /** Work started for a call, by its id: at most this many run, the rest only send a refusal. */
  let running = 0;
  const active = new Map<
    symbol,
    { readonly abort: AbortController; readonly done: Promise<void> }
  >();
  /** Call ids taken, until the Hub has given up on them. */
  const taken = new Map<string, number>();

  const forgetExpired = (now: number) => {
    for (const [callId, until] of taken) if (until <= now) taken.delete(callId);
  };

  const pause = (delayMs: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const end = () => {
        deps.clearTimeout(timer);
        signal.removeEventListener("abort", end);
        resolve();
      };
      const timer = deps.setTimeout(end, delayMs);
      signal.addEventListener("abort", end, { once: true });
    });

  const deliver = async (result: HubAppCallResultInput, until: number, signal: AbortSignal) => {
    for (let attempt = 0; !signal.aborted; attempt += 1) {
      const delivery = await deps.post(result, signal).catch(() => "retry" as const);
      if (delivery === "refused") deps.onWarning?.("The Hub refused a connected app's answer");
      if (delivery !== "retry") return;
      const delayMs = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
      if (deps.now() + delayMs >= until) {
        if (!signal.aborted) deps.onWarning?.("A connected app's answer could not be sent");
        return;
      }
      await pause(delayMs, signal);
    }
  };

  /** Runs `work` with an end: when the Hub gives up, or when everything is cancelled. */
  const start = (until: number, work: (signal: AbortSignal) => Promise<void>) => {
    const key = Symbol("hub-app-call");
    const abort = new AbortController();
    const timer = deps.setTimeout(() => abort.abort(), Math.max(0, until - deps.now()));
    const done = work(abort.signal)
      .catch(() => deps.onWarning?.("A connected app's request could not be answered"))
      .finally(() => {
        deps.clearTimeout(timer);
        active.delete(key);
      });
    active.set(key, { abort, done });
  };

  const parse = (bytes: Uint8Array): unknown => {
    try {
      return JSON.parse(decoder.decode(bytes)) as unknown;
    } catch {
      return undefined;
    }
  };

  const take = (bytes: Uint8Array) => {
    if (stopped) return;
    const now = deps.now();
    const value = parse(bytes);
    const envelope = (typeof value === "object" && value !== null ? value : {}) as Record<
      string,
      unknown
    >;
    const { callId, replyToken } = envelope;
    if (!isCallId(callId) || !isReplyToken(replyToken)) {
      deps.onWarning?.("The Hub sent a connected app's request this Ryco cannot read");
      return;
    }
    forgetExpired(now);
    if (taken.has(callId)) return;
    taken.set(callId, now + HUB_APP_CALL_TIMEOUT_MS);

    const refuse = (outcome: HubAppCallOutcome) =>
      start(now + HUB_APP_CALL_TIMEOUT_MS, (signal) =>
        deliver({ callId, replyToken, outcome }, now + HUB_APP_CALL_TIMEOUT_MS, signal),
      );

    const decoded = decodeCall(value);
    if (Option.isNone(decoded)) {
      refuse(
        error("invalid", "This device's Ryco cannot read this request. Update Ryco on the device."),
      );
      return;
    }
    const call = decoded.value;
    if (call.expiresAt <= now) {
      // Nobody waits any more, unless this device's clock is ahead: then this is how they learn.
      refuse(
        error(
          "failed",
          "The request reached the device too late, so nothing was done. If this keeps happening, check that the device's clock is right.",
        ),
      );
      return;
    }
    if (running >= HUB_APP_NODE_CONCURRENT_CALLS_MAX) {
      refuse(
        error(
          "rate-limited",
          "This device is answering too many requests of connected apps at once. Try again in a moment.",
        ),
      );
      return;
    }
    const until = Math.min(call.expiresAt, now + HUB_APP_CALL_TIMEOUT_MS);
    running += 1;
    start(until, async (signal) => {
      let outcome: HubAppCallOutcome;
      try {
        outcome = await deps.run({ ...call, expiresAt: until }, signal);
      } catch {
        outcome = FAILED_OUTCOME;
      } finally {
        running -= 1;
      }
      await deliver({ callId, replyToken, outcome }, until, signal);
    });
  };

  const cancelAll = () => {
    for (const { abort } of active.values()) abort.abort();
  };

  return {
    take,
    cancelAll,
    stop: () => {
      stopped = true;
      cancelAll();
    },
    idle: async () => {
      while (active.size > 0) await Promise.all([...active.values()].map(({ done }) => done));
    },
  };
}

/** `POST`s one answer to the Hub. The reply token inside authenticates it: no node proof. */
export const makeHubAppResultPoster =
  (deps: { readonly hubOrigin: string; readonly fetch?: typeof fetch }): HubAppCallsDeps["post"] =>
  async (result, signal) => {
    let response: Response;
    try {
      response = await (deps.fetch ?? fetch)(`${deps.hubOrigin}${HUB_APP_RESULTS_PATH}`, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(result),
        signal: AbortSignal.any([signal, AbortSignal.timeout(POST_TIMEOUT_MS)]),
      });
    } catch {
      return "retry";
    }
    // Only the status counts; an unread body would hold the connection.
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) return "delivered";
    if (response.status === 404) return "gone";
    return response.status === 408 || response.status === 429 || response.status >= 500
      ? "retry"
      : "refused";
  };

const POST_TIMEOUT_MS = 10_000;
