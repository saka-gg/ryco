import { HostedHubApiError } from "@ryco/client-runtime/authorization";
import { DesktopHubAccountCall } from "@ryco/contracts/desktop-hub-account";
import { DEFAULT_HUB_APP_ACCESS } from "@ryco/contracts/hub-apps";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import { runDesktopHubAccountCall, type DesktopHubAccountApi } from "./desktopHubAccount.ts";

const nodeId = `node_${"a".repeat(22)}`;
const connectionId = `hac_${"b".repeat(22)}`;
const CALLS = [
  { method: "getAccountProfile" },
  { method: "changeUsername", username: "sam" },
  { method: "listAccountSessions" },
  { method: "revokeAccountSession", sessionId: "session" },
  { method: "revokeOtherAccountSessions" },
  { method: "listNodes" },
  { method: "renameNode", nodeId, label: "MacBook" },
  { method: "revokeNode", nodeId, reasonCode: "owner_removed" },
  { method: "lookupNodeEnrollment", deviceCode: "ABCD-EFGH" },
  { method: "approveNodeEnrollment", deviceCode: "ABCD-EFGH" },
  { method: "denyNodeEnrollment", deviceCode: "ABCD-EFGH" },
  { method: "getHubApps" },
  { method: "updateHubApp", connectionId, input: { name: "ChatGPT", accountLabel: "work" } },
  { method: "disconnectHubApp", connectionId },
  {
    method: "createHubAppToken",
    input: { name: "Script", access: DEFAULT_HUB_APP_ACCESS, expiresInDays: 30 },
  },
  { method: "listHubAppActivity", connectionId },
] as const;
const decode = Schema.decodeUnknownSync(DesktopHubAccountCall);

/** A client whose every method records its name and arguments. */
const recording = (answer: (method: string, args: ReadonlyArray<unknown>) => Promise<unknown>) =>
  Object.fromEntries(
    CALLS.map(({ method }) => [method, (...args: ReadonlyArray<unknown>) => answer(method, args)]),
  ) as { readonly [Method in keyof DesktopHubAccountApi]: DesktopHubAccountApi[Method] };

describe("desktop Hub account calls", () => {
  it("runs each call as the client's method of that name, with what the call carries", async () => {
    const answer = vi.fn(async (method: string, _args: ReadonlyArray<unknown>) => method);
    for (const call of CALLS) {
      const { method, ...rest } = decode(call);
      expect(await runDesktopHubAccountCall(recording(answer), decode(call))).toEqual({
        ok: true,
        value: method,
      });
      expect(answer).toHaveBeenLastCalledWith(method, Object.values(rest));
    }
  });

  it("offers nothing that needs a person's proof again, and no request of its own making", () => {
    for (const call of [
      { method: "setPassword", input: { newPassword: "x" } },
      { method: "deleteAccount", input: {} },
      { method: "signOut" },
      { method: "getHubApps", path: "/api/admin/accounts" },
      { method: "renameNode", nodeId: "../accounts", label: "x" },
      { method: "updateHubApp", connectionId, input: { owner: "acct" } },
      {},
      null,
    ]) {
      expect(() => decode(call)).toThrow();
    }
  });

  it("answers a failure by its code, never with what was thrown", async () => {
    const failing = (cause: unknown) => recording(() => Promise.reject(cause));
    expect(
      await runDesktopHubAccountCall(
        failing(new HostedHubApiError("rate_limited", 429, 2_000)),
        decode({ method: "getHubApps" }),
      ),
    ).toEqual({ ok: false, code: "rate_limited", status: 429, retryAfterMs: 2_000 });
    expect(
      await runDesktopHubAccountCall(
        failing(new Error("token abc at /Users/sam")),
        decode({ method: "listNodes" }),
      ),
    ).toEqual({ ok: false, code: "unavailable", status: 503 });
  });
});
