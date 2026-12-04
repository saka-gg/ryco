import * as EffectAcpErrors from "effect-acp/errors";
import { describe, expect, it } from "vite-plus/test";

import type { AcpSessionModeState } from "./AcpRuntimeModel.ts";
import {
  antigravitySessionModeId,
  buildAntigravityAcpSpawnInput,
  isAntigravitySignInRequiredError,
  resolveAntigravityAcpModelId,
} from "./AntigravityAcpSupport.ts";

/** The modes `agy acp` 1.5 reports for a new session. */
const MODES: AcpSessionModeState = {
  currentModeId: "default",
  availableModes: [
    { id: "default", name: "Default" },
    { id: "accept-edits", name: "Accept edits" },
    { id: "auto", name: "Auto" },
    { id: "plan", name: "Plan" },
  ],
};

describe("buildAntigravityAcpSpawnInput", () => {
  it("runs the official ACP server as installed, with nothing added", () => {
    expect(buildAntigravityAcpSpawnInput({ binaryPath: "" }, "/tmp/project")).toEqual({
      command: "agy",
      args: ["acp"],
      cwd: "/tmp/project",
    });
    expect(
      buildAntigravityAcpSpawnInput({ binaryPath: "/opt/agy" }, "/tmp/project", { HOME: "/h" }),
    ).toEqual({ command: "/opt/agy", args: ["acp"], cwd: "/tmp/project", env: { HOME: "/h" } });
  });
});

describe("resolveAntigravityAcpModelId", () => {
  it("keeps the session's model for the default slug", () => {
    expect(resolveAntigravityAcpModelId("default")).toBe("");
    expect(resolveAntigravityAcpModelId(undefined)).toBe("");
    expect(resolveAntigravityAcpModelId(" gemini-4-neon-high ")).toBe("gemini-4-neon-high");
  });
});

describe("antigravitySessionModeId", () => {
  const mode = (
    runtimeMode: Parameters<typeof antigravitySessionModeId>[0]["runtimeMode"],
    interactionMode?: "plan" | "default",
    modeState: AcpSessionModeState | undefined = MODES,
  ) => antigravitySessionModeId({ runtimeMode, interactionMode, modeState });

  it("maps access modes to the agent's own modes", () => {
    expect(mode("approval-required")).toBe("default");
    expect(mode("auto-accept-edits")).toBe("accept-edits");
    expect(mode("auto")).toBe("auto");
    // Full access answers every request once instead of changing the CLI's permission rules.
    expect(mode("full-access")).toBe("default");
  });

  it("runs plan turns in plan mode whatever the access mode", () => {
    expect(mode("full-access", "plan")).toBe("plan");
    expect(mode("auto", "default")).toBe("auto");
  });

  it("falls back to default for a mode the session lacks, and sets none without modes", () => {
    const onlyDefault = { currentModeId: "default", availableModes: [MODES.availableModes[0]!] };
    expect(mode("auto", undefined, onlyDefault)).toBe("default");
    expect(
      antigravitySessionModeId({
        runtimeMode: "auto",
        interactionMode: undefined,
        modeState: undefined,
      }),
    ).toBeUndefined();
  });
});

describe("isAntigravitySignInRequiredError", () => {
  it("recognizes ACP auth_required only", () => {
    expect(
      isAntigravitySignInRequiredError(
        new EffectAcpErrors.AcpRequestError({
          code: -32000,
          errorMessage: "Authentication required",
        }),
      ),
    ).toBe(true);
    expect(
      isAntigravitySignInRequiredError(
        new EffectAcpErrors.AcpRequestError({ code: -32603, errorMessage: "Internal error" }),
      ),
    ).toBe(false);
    expect(isAntigravitySignInRequiredError(new Error("nope"))).toBe(false);
  });
});
