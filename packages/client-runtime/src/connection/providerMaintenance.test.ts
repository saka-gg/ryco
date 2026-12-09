import { ProviderDriverKind, ServerProvider } from "@ryco/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import {
  isProviderUpdateEligible,
  isProviderUpdateManual,
  providerUpdateVersions,
  readProviderUpdateResult,
} from "./providerMaintenance.ts";

const driver = ProviderDriverKind.make("codex");
function provider(id = "codex-default"): ServerProvider {
  return Schema.decodeUnknownSync(ServerProvider)({
    instanceId: id,
    driver,
    enabled: true,
    installed: true,
    status: "ready",
    version: "1.0.0",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-02T00:00:00.000Z",
    models: [],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      canUpdate: true,
      updateCommand: null,
      checkedAt: null,
      message: null,
    },
  });
}
describe("provider update rules", () => {
  it("tells one-click updates from manual ones", () => {
    const base = provider();
    const manual = { ...base, versionAdvisory: { ...base.versionAdvisory!, canUpdate: false } };
    expect(isProviderUpdateEligible(base, [])).toBe(true);
    expect(isProviderUpdateEligible(base, [base.instanceId])).toBe(false);
    expect(isProviderUpdateEligible(manual, [])).toBe(false);
    expect(isProviderUpdateManual(manual)).toBe(true);
    expect(isProviderUpdateManual(base)).toBe(false);
    expect(isProviderUpdateManual({ ...manual, enabled: false })).toBe(false);
    expect(isProviderUpdateManual({ ...manual, installed: false })).toBe(false);
    expect(
      isProviderUpdateManual({
        ...manual,
        versionAdvisory: { ...manual.versionAdvisory, status: "current" },
      }),
    ).toBe(false);
    expect(providerUpdateVersions(base)).toEqual({ fromVersion: "1.0.0", toVersion: "1.1.0" });
    const { versionAdvisory: _advisory, ...withoutAdvisory } = base;
    expect(providerUpdateVersions(withoutAdvisory)).toEqual({
      fromVersion: "1.0.0",
      toVersion: null,
    });
  });

  it("reads one instance's terminal result out of an update answer", () => {
    const target = { instanceId: provider().instanceId, driver };
    const answer = (status: "succeeded" | "running") => ({
      providers: [
        {
          ...provider(),
          updateState: {
            status,
            startedAt: null,
            finishedAt: null,
            message: "Installed",
            output: null,
          },
        },
      ],
    });
    expect(readProviderUpdateResult(answer("succeeded"), target)).toEqual({
      status: "succeeded",
      message: "Installed",
    });
    expect(readProviderUpdateResult(answer("running"), target).status).toBe("unknown");
    expect(readProviderUpdateResult({ providers: [] }, target).status).toBe("unknown");
  });
});
