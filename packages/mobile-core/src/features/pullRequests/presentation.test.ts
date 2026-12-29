import { describe, expect, it } from "vite-plus/test";

import { hostReason } from "./presentation.ts";

describe("hostReason", () => {
  it("leaves out the operation, the command and the folder", () => {
    expect(
      hostReason(
        "Source control provider github failed in rerunWorkflow: VcsProcessExitError\n" +
          "HTTP 502: The server is busy.\n" +
          "VCS process failed in GitHubCli.execute: gh api -X POST runs/52 (/work/shop) exited with 1 - HTTP 502: The server is busy.",
      ),
    ).toBe("HTTP 502: The server is busy.");
    expect(
      hostReason(
        "Git command failed in GitVcsDriver.fetchOrigin: git fetch --prune origin +refs/heads/* (/work/shop) - fatal: The server is busy.",
      ),
    ).toBe("The server is busy.");
    expect(
      hostReason("Source control repository operation clone failed for github: No access."),
    ).toBe("No access.");
  });

  it("says in plain words that a command timed out or never started", () => {
    expect(
      hostReason(
        "VCS process timed out in GitHubCli.execute: gh pr view (/work/shop) after 30000ms",
      ),
    ).toBe("The command on the machine took too long.");
    expect(
      hostReason("VCS process failed to spawn in GitHubCli.execute: gh pr view (/work/shop)"),
    ).toBe("The command could not be started on the machine.");
    expect(
      hostReason("Git command failed in fetch: git fetch (/work/shop (old)) - fatal: No access."),
    ).toBe("No access.");
  });

  it("keeps every other sentence as it is", () => {
    const text = "The branch is protected.\nAsk an owner.";
    expect(hostReason(text)).toBe(text);
    expect(hostReason("VcsProcessExitError")).toBe("VcsProcessExitError");
    expect(hostReason(null)).toBeNull();
  });
});
