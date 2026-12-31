import { EnvironmentId } from "@ryco/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WorkLogEntry } from "../../session-logic";
import { ChapterStepDetail } from "./ChapterStepDetail";

function blockOf(entry: Partial<WorkLogEntry>): string {
  const markup = renderToStaticMarkup(
    <ChapterStepDetail
      id="panel"
      entry={{
        id: "step",
        createdAt: "2026-04-13T12:00:00.000Z",
        label: "Step",
        tone: "tool",
        ...entry,
      }}
      routeThreadKey="environment-local:thread-1"
      environmentId={EnvironmentId.make("environment-local")}
    />,
  );
  return (/<pre[^>]*>(.*?)<\/pre>/su.exec(markup)?.[1] ?? markup).replaceAll("&quot;", '"');
}

describe("ChapterStepDetail", () => {
  it("shows a command over what it printed, without terminal colours", () => {
    expect(
      blockOf({
        itemType: "command_execution",
        command: "bun run test",
        detail: "Bash: bun run test",
        output: "\u001b[32mok\u001b[0m 3 tests\n",
        exitCode: 1,
      }),
    ).toBe("$ bun run test\nok 3 tests");
  });

  it("keeps what a command's detail adds to it", () => {
    expect(
      blockOf({ itemType: "command_execution", command: "rm x", detail: "Denied by the user" }),
    ).toBe("$ rm x\nDenied by the user");
  });

  it("names the whole path a read or an edit touched", () => {
    expect(blockOf({ toolTitle: "Read", detail: '{"file_path":"/repo/src/a.ts"}' })).toBe(
      "/repo/src/a.ts",
    );
    expect(blockOf({ itemType: "file_change", changedFiles: ["/repo/a.ts", "/repo/b.ts"] })).toBe(
      "/repo/a.ts\n/repo/b.ts",
    );
  });

  it("colours the lines of an edit's diff", () => {
    const block = blockOf({
      itemType: "file_change",
      changedFiles: ["/repo/a.ts"],
      output: "@@ -1 +1 @@\n-old\n+new",
    });
    expect(block).toMatch(/text-destructive">-old</u);
    expect(block).toMatch(/text-success">\+new</u);
  });

  it("says when a step left nothing to show", () => {
    expect(blockOf({})).toContain("No output was captured.");
  });
});
