import { describe, expect, it } from "vite-plus/test";

import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
} from "./updateMachine.ts";

describe("updateMachine", () => {
  it("clears transient errors when a check starts", () => {
    const state = reduceDesktopUpdateStateOnCheckStart(
      {
        ...createInitialDesktopUpdateState("1.0.0", "latest"),
        enabled: true,
        status: "error",
        message: "network",
        errorContext: "check",
        canRetry: true,
      },
      "2026-03-04T00:00:00.000Z",
    );

    expect(state.status).toBe("checking");
    expect(state.message).toBeNull();
    expect(state.errorContext).toBeNull();
    expect(state.canRetry).toBe(false);
  });

  it("records a check failure without exposing an action", () => {
    const state = reduceDesktopUpdateStateOnCheckFailure(
      {
        ...createInitialDesktopUpdateState("1.0.0", "latest"),
        enabled: true,
        status: "checking",
      },
      "network unavailable",
      "2026-03-04T00:00:00.000Z",
    );

    expect(state.status).toBe("error");
    expect(state.errorContext).toBe("check");
    expect(state.canRetry).toBe(true);
  });

  it("preserves available version on download failure for retry", () => {
    const state = reduceDesktopUpdateStateOnDownloadFailure(
      {
        ...createInitialDesktopUpdateState("1.0.0", "latest"),
        enabled: true,
        status: "downloading",
        availableVersion: "1.1.0",
        downloadPercent: 43,
      },
      "checksum mismatch",
    );

    expect(state.status).toBe("available");
    expect(state.availableVersion).toBe("1.1.0");
    expect(state.errorContext).toBe("download");
    expect(state.canRetry).toBe(true);
  });

  it("transitions to downloaded and then preserves install retry state", () => {
    const downloaded = reduceDesktopUpdateStateOnDownloadComplete(
      {
        ...createInitialDesktopUpdateState("1.0.0", "latest"),
        enabled: true,
        status: "downloading",
        availableVersion: "1.1.0",
      },
      "1.1.0",
    );
    const failedInstall = reduceDesktopUpdateStateOnInstallFailure(
      downloaded,
      "backend shutdown timed out",
    );

    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.downloadedVersion).toBe("1.1.0");
    expect(failedInstall.status).toBe("downloaded");
    expect(failedInstall.errorContext).toBe("install");
    expect(failedInstall.canRetry).toBe(true);
  });

  it("clears stale download state when no update is available", () => {
    const state = reduceDesktopUpdateStateOnNoUpdate(
      {
        ...createInitialDesktopUpdateState("1.0.0", "latest"),
        enabled: true,
        status: "error",
        availableVersion: "1.1.0",
        downloadedVersion: "1.1.0",
        message: "old failure",
        errorContext: "download",
        canRetry: true,
      },
      "2026-03-04T00:00:00.000Z",
    );

    expect(state.status).toBe("up-to-date");
    expect(state.availableVersion).toBeNull();
    expect(state.downloadedVersion).toBeNull();
    expect(state.message).toBeNull();
    expect(state.errorContext).toBeNull();
  });

  it("tracks available, download start, and progress cleanly", () => {
    const available = reduceDesktopUpdateStateOnUpdateAvailable(
      {
        ...createInitialDesktopUpdateState("1.0.0", "latest"),
        enabled: true,
        status: "checking",
      },
      "1.1.0",
      "2026-03-04T00:00:00.000Z",
    );
    const downloading = reduceDesktopUpdateStateOnDownloadStart(available);
    const progress = reduceDesktopUpdateStateOnDownloadProgress(downloading, 55.5);

    expect(available.status).toBe("available");
    expect(available.channel).toBe("latest");
    expect(downloading.status).toBe("downloading");
    expect(downloading.downloadPercent).toBe(0);
    expect(progress.downloadPercent).toBe(55.5);
    expect(progress.errorContext).toBeNull();
  });

  it("keeps a failed download's reason when a later check finds the same version", () => {
    const at = "2026-03-04T00:00:00.000Z";
    const failed = reduceDesktopUpdateStateOnDownloadFailure(
      {
        ...createInitialDesktopUpdateState("1.0.0", "latest"),
        enabled: true,
        status: "downloading",
        availableVersion: "1.1.0",
      },
      "not signed by the application owner",
    );
    const again = reduceDesktopUpdateStateOnUpdateAvailable(
      reduceDesktopUpdateStateOnCheckStart(failed, at),
      "1.1.0",
      at,
    );
    expect(again).toMatchObject({
      status: "available",
      message: "not signed by the application owner",
      errorContext: "download",
      canRetry: true,
    });

    // A newer version starts clean.
    const newer = reduceDesktopUpdateStateOnUpdateAvailable(
      reduceDesktopUpdateStateOnCheckStart(failed, at),
      "1.2.0",
      at,
    );
    expect(newer).toMatchObject({ message: null, errorContext: null, canRetry: false });
  });

  it("starts without a remote install and keeps one through every transition", () => {
    const initial = createInitialDesktopUpdateState("1.0.0", "latest");
    expect(initial.remoteInstall).toBeNull();

    const remoteInstall = {
      requestId: "req-1",
      targetVersion: "1.1.0",
      phase: "downloading",
      restartAt: null,
      message: null,
    } as const;
    const state = { ...initial, enabled: true, status: "idle" as const, remoteInstall };
    const at = "2026-03-04T00:00:00.000Z";
    for (const next of [
      reduceDesktopUpdateStateOnCheckStart(state, at),
      reduceDesktopUpdateStateOnCheckFailure(state, "network", at),
      reduceDesktopUpdateStateOnUpdateAvailable(state, "1.1.0", at),
      reduceDesktopUpdateStateOnNoUpdate(state, at),
      reduceDesktopUpdateStateOnDownloadStart(state),
      reduceDesktopUpdateStateOnDownloadProgress(state, 10),
      reduceDesktopUpdateStateOnDownloadFailure(state, "disk full"),
      reduceDesktopUpdateStateOnDownloadComplete(state, "1.1.0"),
      reduceDesktopUpdateStateOnInstallFailure(state, "denied"),
    ]) {
      expect(next.remoteInstall).toBe(remoteInstall);
    }
  });
});
