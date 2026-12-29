import { describe, expect, it } from "vite-plus/test";

import {
  appCrashRecords,
  combineCrashLogs,
  type CrashLog,
  formatCrashReport,
  mergeCrashRecords,
  parseStartupCrashRecords,
  readAppCrashLog,
  readStartupCrashLog,
} from "./crashLogModel.ts";

const startupEntry = (timestamp: number, description: string) => ({
  timestamp,
  code: "JSRuntimeError",
  level: "fatal",
  message: [
    "ErrorRecovery fatal exception: Unhandled JS Exception",
    `Description: Unhandled JS Exception: ${description}`,
    "    at renderThread (/var/containers/Bundle/Application/ABC/Ryco.app/main.jsbundle:1:2345)",
    "    at <anonymous> (<anonymous>)",
  ].join("\n"),
});

const EMPTY: CrashLog = { status: "read", records: [] };

describe("crash log model", () => {
  it("reads expo-updates startup crashes like T3, and skips everything else", () => {
    const records = parseStartupCrashRecords([
      startupEntry(1_000, "TypeError: undefined is not an object"),
      { timestamp: 2_000, code: "JSRuntimeError", level: "error", message: "something else" },
      { timestamp: 3_000, code: "UpdateFailedToLoad", level: "fatal", message: "nope" },
    ]);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      timestamp: 1_000,
      description: "TypeError: undefined is not an object",
      frames: ["renderThread (main.jsbundle:1:2345)", "<anonymous>"],
      source: "startup",
    });
    expect(records[0]?.detail).not.toContain("/var/containers");
  });

  it("redacts expo-updates' log as it reads it, messages and frames alike", () => {
    const [record] = parseStartupCrashRecords([
      {
        timestamp: 1_000,
        code: "JSRuntimeError",
        level: "fatal",
        message: [
          "ErrorRecovery fatal exception: Unhandled JS Exception",
          "Description: Unhandled JS Exception: Error: open '/var/mobile/Containers/Data/Application/X/Documents/a.json'",
          "    at connect (wss://node.example/ws?wsToken=part-of-a-query)",
          "    at load (C:\\Users\\Laurin\\app\\main.js:3:4)",
        ].join("\n"),
      },
    ]);
    expect(record).toMatchObject({
      description: "Error: open 'a.json'",
      frames: ["connect (ws)", "load (main.js:3:4)"],
    });
    expect(record?.detail).not.toMatch(/Containers|wsToken|Laurin/u);
  });

  it("merges both sources newest first, keeping a crash both caught once", () => {
    const at = Date.parse("2026-10-31T06:00:00.000Z");
    const app = appCrashRecords([
      {
        at: "2026-10-31T06:00:01.000Z",
        message: "TypeError: undefined is not an object",
        stack: null,
      },
      {
        at: "2026-10-31T07:00:00.000Z",
        message: "Error: later",
        stack: "Error: later\n    at x (/a/b/c.js:1:1)",
      },
    ]);
    const merged = mergeCrashRecords(
      app,
      parseStartupCrashRecords([startupEntry(at, "TypeError: undefined is not an object")]),
    );
    expect(merged.map((record) => record.description)).toEqual([
      "Error: later",
      "TypeError: undefined is not an object",
    ]);
    expect(merged[0]?.frames).toEqual(["x (c.js:1:1)"]);
  });

  it("matches a multi-line message by its first line, the one expo-updates logs", () => {
    const at = Date.parse("2026-10-31T06:00:00.000Z");
    const app = appCrashRecords([
      {
        at: "2026-10-31T06:00:01.000Z",
        message: "Error: Rendered more hooks than during the previous render.\nSecond line.",
        stack: null,
      },
    ]);
    expect(app[0]?.description).toBe("Error: Rendered more hooks than during the previous render.");
    expect(app[0]?.detail).toContain("Second line.");
    const merged = mergeCrashRecords(
      app,
      parseStartupCrashRecords([
        startupEntry(at, "Error: Rendered more hooks than during the previous render."),
      ]),
    );
    expect(merged).toHaveLength(1);
  });

  it("puts the version, update and launch fallback above the crashes", () => {
    const report = formatCrashReport(combineCrashLogs(EMPTY, EMPTY), {
      version: "0.1.0",
      variant: "preview",
      buildNumber: "42",
      updateId: "update-1",
      channel: "preview",
      runtimeVersion: "fingerprint-1",
      emergencyLaunchReason: "Failed to launch /var/app/update.bundle",
    });
    expect(report.split("\n")).toEqual([
      "Ryco 0.1.0 (preview)",
      "Build: 42",
      "Runtime: fingerprint-1",
      "Channel: preview",
      "Update: update-1",
      "This launch fell back to the bundled version: Failed to launch update.bundle",
      "No crashes recorded.",
    ]);
  });

  describe("reading the logs", () => {
    const now = Date.parse("2026-10-31T06:00:00.000Z");
    const unavailable: CrashLog = { status: "unavailable" };
    const reportLines = (app: CrashLog, startup: CrashLog) =>
      formatCrashReport(combineCrashLogs(app, startup), {
        version: "0.1.0",
        variant: "production",
        buildNumber: null,
        updateId: null,
        channel: null,
        runtimeVersion: null,
        emergencyLaunchReason: null,
      }).split("\n");
    const header = ["Ryco 0.1.0 (production)", "Build: unknown"];

    it("tells an empty update log from a failed read and from updates being off", async () => {
      expect(await readStartupCrashLog({ enabled: true, readEntries: async () => [] })).toEqual(
        EMPTY,
      );
      expect(
        await readStartupCrashLog({
          enabled: true,
          readEntries: () => Promise.reject(new Error("log unreadable")),
        }),
      ).toEqual(unavailable);
      expect(
        await readStartupCrashLog({
          enabled: false,
          readEntries: () => Promise.reject(new Error("updates are off")),
        }),
      ).toEqual({ status: "disabled" });
    });

    it("reads a missing app log as empty, and a failing or damaged one as unavailable", () => {
      expect(readAppCrashLog(() => null, now)).toEqual(EMPTY);
      expect(readAppCrashLog(() => "[]", now)).toEqual(EMPTY);
      expect(readAppCrashLog(() => "[{", now)).toEqual(unavailable);
      expect(readAppCrashLog(() => "{}", now)).toEqual(unavailable);
      expect(
        readAppCrashLog(() => {
          throw new Error("no access");
        }, now),
      ).toEqual(unavailable);
    });

    it("says there were no crashes only when no read failed", () => {
      expect(reportLines(EMPTY, EMPTY)).toEqual([...header, "No crashes recorded."]);
      expect(reportLines(EMPTY, { status: "disabled" })).toEqual([
        ...header,
        "Startup crash log: off (updates are disabled)",
        "No crashes recorded.",
      ]);
      expect(reportLines(EMPTY, unavailable)).toEqual([
        ...header,
        "Startup crash log: could not be read",
        "Crash history incomplete: no crashes in the log that could be read.",
      ]);
      expect(reportLines(unavailable, unavailable)).toEqual([
        ...header,
        "Startup crash log: could not be read",
        "App crash log: could not be read",
        "Crash history unavailable.",
      ]);
      expect(reportLines(unavailable, { status: "disabled" }).at(-1)).toBe(
        "Crash history unavailable.",
      );
    });

    it("keeps the crashes one log had and notes that the other failed", () => {
      const startup: CrashLog = {
        status: "read",
        records: parseStartupCrashRecords([startupEntry(1_000, "Error: at launch")]),
      };
      const lines = reportLines(unavailable, startup);
      expect(lines).toContain("App crash log: could not be read");
      expect(lines.join("\n")).toContain("Error: at launch");
      expect(lines.join("\n")).not.toContain("No crashes recorded.");
    });
  });
});
