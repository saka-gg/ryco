import * as Effect from "effect/Effect";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vite-plus/test";

import type { AcpSessionModeState } from "./AcpRuntimeModel.ts";
import {
  buildDevinAcpSpawnInput,
  devinApiKeyVariable,
  devinAuthStatusSignedOut,
  devinSessionMode,
  isDevinSignInRequiredError,
  resolveDevinAcpModelId,
  selectDevinAutoApprovedPermissionOptionId,
  selectDevinPermissionOptionId,
  setDevinSessionMode,
} from "./DevinAcpSupport.ts";

/** The modes Devin's `/mode` lists today. */
const CURRENT_MODES: AcpSessionModeState = {
  currentModeId: "normal",
  availableModes: [
    { id: "normal", name: "Normal" },
    { id: "accept-edits", name: "Accept Edits" },
    { id: "smart", name: "Smart" },
    { id: "plan", name: "Plan" },
    { id: "bypass", name: "Bypass" },
  ],
};

/** The modes Devin 3000.6.7 reported over ACP (recorded in Synara's Devin adapter tests). */
const DEVIN_3000_6_7_MODES: AcpSessionModeState = {
  currentModeId: "accept-edits",
  availableModes: [
    { id: "accept-edits", name: "Code" },
    { id: "smart", name: "Smart" },
    { id: "ask", name: "Ask" },
    { id: "plan", name: "Plan" },
    { id: "bypass", name: "Full Access" },
  ],
};

describe("buildDevinAcpSpawnInput", () => {
  it("runs `devin acp` as installed, with nothing added", () => {
    expect(buildDevinAcpSpawnInput({ binaryPath: "" }, "/tmp/project")).toEqual({
      command: "devin",
      args: ["acp"],
      cwd: "/tmp/project",
    });
    expect(
      buildDevinAcpSpawnInput({ binaryPath: "/opt/devin" }, "/tmp/project", { HOME: "/h" }),
    ).toEqual({ command: "/opt/devin", args: ["acp"], cwd: "/tmp/project", env: { HOME: "/h" } });
  });
});

describe("devinApiKeyVariable", () => {
  it("names the API key variable only when it has a value", () => {
    expect(devinApiKeyVariable({ WINDSURF_API_KEY: "k" })).toBe("WINDSURF_API_KEY");
    expect(devinApiKeyVariable({ WINDSURF_API_KEY: "  " })).toBeUndefined();
    expect(devinApiKeyVariable({})).toBeUndefined();
  });
});

describe("devinAuthStatusSignedOut", () => {
  it("reads a missing login from the exit code or the message", () => {
    expect(devinAuthStatusSignedOut({ code: 1, stdout: "", stderr: "" })).toBe(true);
    expect(devinAuthStatusSignedOut({ code: 0, stdout: "Not logged in", stderr: "" })).toBe(true);
    expect(
      devinAuthStatusSignedOut({
        code: 0,
        stdout: "Logged in as dev@example.com\nPlan: Pro",
        stderr: "",
      }),
    ).toBe(false);
  });
});

describe("isDevinSignInRequiredError", () => {
  it("recognizes ACP auth_required and Devin's own message", () => {
    expect(
      isDevinSignInRequiredError(
        new EffectAcpErrors.AcpRequestError({ code: -32000, errorMessage: "auth required" }),
      ),
    ).toBe(true);
    expect(
      isDevinSignInRequiredError(
        new EffectAcpErrors.AcpRequestError({ code: -32603, errorMessage: "Not logged in" }),
      ),
    ).toBe(true);
    expect(
      isDevinSignInRequiredError(
        new EffectAcpErrors.AcpRequestError({ code: -32603, errorMessage: "boom" }),
      ),
    ).toBe(false);
    expect(isDevinSignInRequiredError(new Error("Not logged in"))).toBe(false);
  });
});

describe("resolveDevinAcpModelId", () => {
  it("keeps the session's model for the default slug", () => {
    expect(resolveDevinAcpModelId("default")).toBe("");
    expect(resolveDevinAcpModelId(undefined)).toBe("");
    expect(resolveDevinAcpModelId(" opus ")).toBe("opus");
  });
});

describe("devinSessionMode", () => {
  const mode = (
    runtimeMode: Parameters<typeof devinSessionMode>[0]["runtimeMode"],
    interactionMode?: "plan" | "default",
    modeState: AcpSessionModeState | undefined = CURRENT_MODES,
  ) => devinSessionMode({ runtimeMode, interactionMode, modeState });

  it("maps access modes to Devin's own modes", () => {
    expect(mode("approval-required")).toEqual({ _tag: "keep" });
    expect(mode("auto-accept-edits")).toEqual({ _tag: "set", modeId: "accept-edits" });
    expect(mode("auto")).toEqual({ _tag: "set", modeId: "smart" });
    expect(mode("full-access")).toEqual({ _tag: "set", modeId: "bypass" });
  });

  it("runs plan turns in plan mode whatever the access mode", () => {
    expect(mode("full-access", "plan")).toEqual({ _tag: "set", modeId: "plan" });
    expect(mode("approval-required", "plan")).toEqual({ _tag: "set", modeId: "plan" });
  });

  it("returns to the restrictive mode after a looser one", () => {
    expect(
      mode("approval-required", "default", { ...CURRENT_MODES, currentModeId: "bypass" }),
    ).toEqual({ _tag: "set", modeId: "normal" });
  });

  it("falls back to a more restrictive mode, never a looser one", () => {
    // An organization policy can remove Smart mode.
    const withoutSmart: AcpSessionModeState = {
      currentModeId: "normal",
      availableModes: CURRENT_MODES.availableModes.filter((entry) => entry.id !== "smart"),
    };
    expect(mode("auto", "default", withoutSmart)).toEqual({
      _tag: "set",
      modeId: "accept-edits",
    });
    const onlyPlan: AcpSessionModeState = {
      currentModeId: "plan",
      availableModes: [{ id: "plan", name: "Plan" }],
    };
    expect(mode("approval-required", "default", onlyPlan)._tag).toBe("unavailable");
    expect(mode("full-access", "default", onlyPlan)._tag).toBe("unavailable");
  });

  it("maps Devin 3000.6's mode set", () => {
    expect(mode("full-access", "default", DEVIN_3000_6_7_MODES)).toEqual({
      _tag: "set",
      modeId: "bypass",
    });
    expect(mode("auto-accept-edits", "default", DEVIN_3000_6_7_MODES)).toEqual({ _tag: "keep" });
    expect(mode("full-access", "plan", DEVIN_3000_6_7_MODES)).toEqual({
      _tag: "set",
      modeId: "plan",
    });
    // No mode at least as restrictive as "normal": the turn fails instead of auto-approving edits.
    expect(mode("approval-required", "default", DEVIN_3000_6_7_MODES)._tag).toBe("unavailable");
  });

  it("leaves a session that reports no modes as the CLI started it", () => {
    expect(
      devinSessionMode({
        runtimeMode: "full-access",
        interactionMode: "plan",
        modeState: undefined,
      }),
    ).toEqual({ _tag: "keep" });
  });
});

describe("setDevinSessionMode", () => {
  const runtime = (configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>) => {
    const calls: Array<readonly unknown[]> = [];
    return {
      calls,
      runtime: {
        getConfigOptions: Effect.succeed(configOptions),
        setConfigOption: (configId: string, value: string | boolean) =>
          Effect.sync(() => {
            calls.push(["setConfigOption", configId, value]);
            return { configOptions };
          }),
        request: (method: string, payload: unknown) =>
          Effect.sync(() => {
            calls.push(["request", method, payload]);
            return {};
          }),
      },
    };
  };

  it("uses the mode session option when Devin publishes one", () => {
    const { calls, runtime: fake } = runtime([
      {
        id: "permission_mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: "normal",
        options: [{ value: "normal", name: "Normal" }],
      },
    ]);
    Effect.runSync(setDevinSessionMode({ runtime: fake, sessionId: "s1", modeId: "plan" }));
    expect(calls).toEqual([["setConfigOption", "permission_mode", "plan"]]);
  });

  it("otherwise sends session/set_mode for the session", () => {
    const { calls, runtime: fake } = runtime([]);
    Effect.runSync(setDevinSessionMode({ runtime: fake, sessionId: "s1", modeId: "plan" }));
    expect(calls).toEqual([["request", "session/set_mode", { sessionId: "s1", modeId: "plan" }]]);
  });
});

describe("selectDevinPermissionOptionId", () => {
  const request = (
    options: EffectAcpSchema.RequestPermissionRequest["options"],
  ): EffectAcpSchema.RequestPermissionRequest => ({
    sessionId: "s1",
    toolCall: { toolCallId: "t1", title: "rm -rf build" },
    options,
  });
  const ONCE = { optionId: "allow-once", name: "Allow once", kind: "allow_once" } as const;
  const SESSION = {
    optionId: "allow-session",
    name: "Allow for this session",
    kind: "allow_always",
  } as const;
  const PROJECT = {
    optionId: "allow-project",
    name: "Allow in project",
    kind: "allow_always",
  } as const;
  const ALWAYS = { optionId: "allow-always", name: "Always allow", kind: "allow_always" } as const;
  const REJECT = { optionId: "reject", name: "Reject", kind: "reject_once" } as const;

  it("takes the session grant for 'for this chat'", () => {
    const req = request([ONCE, ALWAYS, PROJECT, SESSION, REJECT]);
    expect(selectDevinPermissionOptionId(req, "acceptForSession")).toBe("allow-session");
    expect(selectDevinAutoApprovedPermissionOptionId(req)).toBe("allow-session");
    expect(selectDevinPermissionOptionId(req, "accept")).toBe("allow-once");
    expect(selectDevinPermissionOptionId(req, "decline")).toBe("reject");
  });

  it("allows once rather than granting a project-wide or lasting permission", () => {
    const req = request([ONCE, PROJECT, ALWAYS, REJECT]);
    expect(selectDevinPermissionOptionId(req, "acceptForSession")).toBe("allow-once");
    expect(selectDevinAutoApprovedPermissionOptionId(req)).toBe("allow-once");
  });
});
