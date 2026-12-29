import { describe, expect, it } from "vite-plus/test";

import {
  buildWorkflowRerunInput,
  workflowRerunNotice,
  workflowRerunTargetKey,
} from "./workflowRerun.ts";

describe("workflow re-runs", () => {
  it("builds the re-run request for the failed jobs or one job", () => {
    expect(buildWorkflowRerunInput("/w", "9", { target: "failed-jobs" })).toEqual({
      cwd: "/w",
      runId: "9",
      target: "failed-jobs",
    });
    const one = { target: "job", jobId: "j1", jobName: "build" } as const;
    expect(buildWorkflowRerunInput("/w", "9", one)).toEqual({
      cwd: "/w",
      runId: "9",
      target: "job",
      jobId: "j1",
    });
    expect(workflowRerunTargetKey(one)).toBe("job:j1");
    expect(workflowRerunNotice(one)).toBe("Re-run requested for build.");
  });
});
