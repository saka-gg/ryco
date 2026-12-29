import { describe, expect, it } from "vitest";

import { codexNotSteerableDetail, codexNotSteerableTurnKind } from "./codexSteering.ts";

describe("codexNotSteerableTurnKind", () => {
  it("reads the turn kind Codex refused to steer", () => {
    expect(
      codexNotSteerableTurnKind({
        message: "cannot steer a compact turn",
        codexErrorInfo: { activeTurnNotSteerable: { turnKind: "compact" } },
      }),
    ).toBe("compact");
    expect(
      codexNotSteerableTurnKind({
        codexErrorInfo: { activeTurnNotSteerable: { turnKind: "review" } },
      }),
    ).toBe("review");
  });

  it("still recognises the refusal when a newer Codex names no kind it can read", () => {
    expect(codexNotSteerableTurnKind({ codexErrorInfo: { activeTurnNotSteerable: {} } })).toBe(
      "unknown",
    );
  });

  it("is undefined for every other error", () => {
    expect(codexNotSteerableTurnKind(undefined)).toBeUndefined();
    expect(codexNotSteerableTurnKind("no active turn")).toBeUndefined();
    expect(codexNotSteerableTurnKind({ codexErrorInfo: "usageLimitExceeded" })).toBeUndefined();
    expect(
      codexNotSteerableTurnKind({ codexErrorInfo: { httpConnectionFailed: {} } }),
    ).toBeUndefined();
  });
});

describe("codexNotSteerableDetail", () => {
  it("says why the message waits, for each turn kind", () => {
    expect(codexNotSteerableDetail("compact")).toContain("compacting");
    expect(codexNotSteerableDetail("review")).toContain("review");
    expect(codexNotSteerableDetail("unknown")).toContain("stays queued");
  });
});
