import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  HUB_APP_CALL_MAX_BYTES,
  HUB_APP_OPERATION_INPUTS,
  HUB_APP_OPERATION_RESULTS,
  HUB_APP_OPERATIONS,
  HubAppCall,
  HubAppCallResultInput,
} from "./hubAppCalls.ts";
import {
  DEFAULT_HUB_APP_ACCESS,
  HUB_APP_PERMISSIONS,
  HubAppAccess,
  HubAppAccount,
  HubAppUpdateInput,
} from "./hubApps.ts";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsPatch } from "./settings.ts";
import { RELAY_MAX_CONTROL_FRAME_BYTES } from "./relayConstants.ts";

describe("connected apps", () => {
  it("offers read access and supervised commands first, on every device", () => {
    expect(Schema.decodeUnknownSync(HubAppAccess)(DEFAULT_HUB_APP_ACCESS)).toEqual(
      DEFAULT_HUB_APP_ACCESS,
    );
    expect(DEFAULT_HUB_APP_ACCESS.permissions).not.toContain("projects:write");
    expect(DEFAULT_HUB_APP_ACCESS.maxRuntimeMode).not.toBe("full-access");
  });

  it("is off on a node until its owner turns it on", () => {
    expect(DEFAULT_SERVER_SETTINGS.hubApps).toEqual({
      enabled: false,
      maxRuntimeMode: "full-access",
      approvals: "none",
    });
    expect(Schema.decodeUnknownSync(ServerSettingsPatch)({ hubApps: { enabled: true } })).toEqual({
      hubApps: { enabled: true },
    });
  });

  it("refuses an update with a field it does not know", () => {
    const decode = Schema.decodeUnknownSync(HubAppUpdateInput);
    expect(decode({ name: " ChatGPT " })).toEqual({ name: "ChatGPT" });
    expect(() => decode({ name: "ChatGPT", owner: "acct" })).toThrow();
    expect(() =>
      decode({ access: { ...DEFAULT_HUB_APP_ACCESS, permissions: ["admin"] } }),
    ).toThrow();
  });
});

describe("connected app calls", () => {
  it("has an input, a result and a permission for every operation", () => {
    const operations = Object.keys(HUB_APP_OPERATIONS).toSorted();
    expect(Object.keys(HUB_APP_OPERATION_INPUTS).toSorted()).toEqual(operations);
    expect(Object.keys(HUB_APP_OPERATION_RESULTS).toSorted()).toEqual(operations);
    expect(new Set(Object.values(HUB_APP_OPERATIONS).flat())).toEqual(new Set(HUB_APP_PERMISSIONS));
  });

  it("lets whoever may ask for a change ask how it went", () => {
    expect(HUB_APP_OPERATIONS["requests.read"]).toEqual(["threads:write", "projects:write"]);
  });

  it("carries an operation the node may not know, for the node to refuse itself", () => {
    const call = {
      version: 1,
      callId: `hcl_${"c".repeat(22)}`,
      replyToken: "t".repeat(43),
      expiresAt: 1_800_000_000_000,
      connection: { connectionId: `hac_${"a".repeat(22)}`, name: "ChatGPT" },
      access: {
        role: "owner",
        permissions: ["threads:read"],
        maxRuntimeMode: "auto",
        approvals: "none",
        projectIds: null,
      },
      operation: "threads.future",
      input: { anything: true },
    };
    expect(Schema.decodeUnknownSync(HubAppCall)(call)).toEqual(call);
    expect(HUB_APP_CALL_MAX_BYTES).toBeLessThan(RELAY_MAX_CONTROL_FRAME_BYTES);
  });

  it("answers a value or a bounded message", () => {
    const decode = Schema.decodeUnknownSync(HubAppCallResultInput);
    const answer = { callId: `hcl_${"c".repeat(22)}`, replyToken: "t".repeat(43) };
    expect(() =>
      decode({ ...answer, outcome: { kind: "ok", value: { threads: [] } } }),
    ).not.toThrow();
    expect(() =>
      decode({
        ...answer,
        outcome: { kind: "error", code: "not-found", message: "x".repeat(1_001) },
      }),
    ).toThrow();
  });

  it("matches a person's words, not only ids, when a thread starts", () => {
    const decode = Schema.decodeUnknownSync(HUB_APP_OPERATION_INPUTS["threads.start"]);
    expect(
      decode({
        requestId: "req-1",
        project: "Ryco",
        prompt: "Fix the flaky test",
        model: "fable 5.2",
        effort: "high",
        workspace: "worktree",
      }),
    ).toMatchObject({ model: "fable 5.2", effort: "high" });
    expect(() => decode({ requestId: "req 1", project: "Ryco", prompt: "x" })).toThrow();
    expect(() => decode({ requestId: "req-1", project: "Ryco", prompt: "" })).toThrow();
  });

  it("takes an account label a person gives, and a short code for the assistant's own id", () => {
    const account = Schema.decodeUnknownSync(HubAppAccount);
    expect(account({ label: "sam@example.com", reference: "3F9A-01BC" })).toEqual({
      label: "sam@example.com",
      reference: "3F9A-01BC",
    });
    expect(account({ label: null, reference: null })).toEqual({ label: null, reference: null });
    // Never the assistant's id itself, which would link the account beyond this Hub.
    expect(() => account({ label: null, reference: "user-3f9a01bc77" })).toThrow();

    const update = Schema.decodeUnknownSync(HubAppUpdateInput);
    expect(update({ accountLabel: " work " })).toEqual({ accountLabel: "work" });
    expect(update({ accountLabel: null })).toEqual({ accountLabel: null });
    expect(() => update({ accountLabel: "  " })).toThrow();
    expect(() => update({ accountLabel: "x".repeat(121) })).toThrow();
  });
});
