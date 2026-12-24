import { describe, expect, it } from "vite-plus/test";

import {
  repositoryTaskUrlMatches,
  aggregateLocalTaskStatus,
  LOCAL_TASK_STATUS_ORDER,
} from "./localTasks.ts";

describe("aggregateLocalTaskStatus", () => {
  it("is todo without chats", () => {
    expect(aggregateLocalTaskStatus([])).toBe("todo");
  });

  it("ignores chats that are gone", () => {
    expect(aggregateLocalTaskStatus(["unavailable", "unavailable"])).toBe("todo");
    expect(aggregateLocalTaskStatus(["unavailable", "review"])).toBe("review");
  });

  it("takes the most urgent status", () => {
    expect(aggregateLocalTaskStatus(["review", "failed", "running", "starting", "needs-you"])).toBe(
      "needs-you",
    );
    expect(aggregateLocalTaskStatus(["review", "running", "starting"])).toBe("starting");
    expect(aggregateLocalTaskStatus(["review", "failed", "running"])).toBe("running");
    expect(aggregateLocalTaskStatus(["review", "failed"])).toBe("failed");
    expect(aggregateLocalTaskStatus(["review"])).toBe("review");
  });

  it("reads any iterable once, in the documented order", () => {
    function* statuses() {
      yield "review" as const;
      yield "needs-you" as const;
    }
    expect(aggregateLocalTaskStatus(statuses())).toBe("needs-you");
    expect(LOCAL_TASK_STATUS_ORDER).toEqual([
      "needs-you",
      "starting",
      "running",
      "failed",
      "review",
    ]);
  });
});

describe("repositoryTaskUrlMatches", () => {
  it("distinguishes issue and PR links across repositories while preserving bare references", () => {
    const url = "https://github.com/acme/demo/issues/42";
    expect(
      repositoryTaskUrlMatches(url, "https://github.com/Acme/Demo/issues/42/?view=all#comment"),
    ).toBe(true);
    expect(repositoryTaskUrlMatches(url, "https://github.com/acme/other/issues/42")).toBe(false);
    expect(repositoryTaskUrlMatches(url, "https://github.com/acme/demo/pull/42")).toBe(false);
    expect(repositoryTaskUrlMatches(url, "https://example.com/acme/demo/issues/42")).toBe(false);
    expect(repositoryTaskUrlMatches(url, undefined)).toBe(true);
  });
});
