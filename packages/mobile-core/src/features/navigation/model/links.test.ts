import { describe, expect, it } from "vite-plus/test";

import { INCOMING_SHARE_NEW_TASK_PATH, rewriteIncomingSharePath } from "./incomingSharePath.ts";
import { lockedLinkPolicy, resolveLink } from "./links.ts";

const locked = (link: string) => lockedLinkPolicy(link, resolveLink(link));

describe("links", () => {
  it("opens a route with the parameters of its path and query", () => {
    expect(resolveLink("ryco-native://threads/env/id?messageId=m1&messageId=m2")).toEqual({
      kind: "route",
      route: "Thread",
      parameters: { environmentId: "env", threadId: "id", messageId: "m1" },
    });
    expect(resolveLink("ryco-native:///projects/env/id/git/branches")).toEqual({
      kind: "route",
      route: "ProjectBranches",
      parameters: { environmentId: "env", projectId: "id" },
    });
    // The query cannot replace what the path says.
    expect(resolveLink("ryco-native://threads/env/id?threadId=other")).toMatchObject({
      parameters: { threadId: "id" },
    });
  });

  it("opens tabs, at the links earlier builds wrote too", () => {
    expect(resolveLink("ryco-native://")).toMatchObject({ kind: "tab", tab: "Chats" });
    expect(resolveLink("ryco-native://tasks/")).toMatchObject({ kind: "tab", tab: "Tasks" });
    expect(resolveLink("ryco-native://settings/statistics?tab=limits")).toEqual({
      kind: "tab",
      tab: "Usage",
      parameters: { tab: "limits" },
    });
  });

  it("reads what the share extension opens as a new task", () => {
    expect(rewriteIncomingSharePath("expo-sharing")).toBe(INCOMING_SHARE_NEW_TASK_PATH);
    expect(rewriteIncomingSharePath("/expo-sharing?x=1")).toBe(INCOMING_SHARE_NEW_TASK_PATH);
    expect(rewriteIncomingSharePath("tasks/new")).toBe("tasks/new");
    expect(resolveLink("ryco-native://expo-sharing")).toMatchObject({
      route: "NewTask",
      parameters: { share: "incoming" },
    });
  });

  it("keeps a file inside the workspace", () => {
    expect(resolveLink("ryco-native://threads/env/id/files/src/a%20b.ts?line=9")).toMatchObject({
      route: "ThreadFile",
      parameters: { path: "src/a b.ts", line: "9" },
    });
    expect(resolveLink("ryco-native://threads/env/id/files/%2E%2E/secret")).toEqual({
      kind: "unknown",
    });
  });

  it("tells pairing links from the rest", () => {
    const machine = "http://192.168.1.4:3773/pair#token=ABC";
    expect(resolveLink(`ryco-native://pair?pairingUrl=${encodeURIComponent(machine)}`)).toEqual({
      kind: "pairing",
      link: machine,
    });
    const hosted = `ryco-native://pair?host=${encodeURIComponent("http://192.168.1.4:3773")}#token=ABC`;
    expect(resolveLink(hosted)).toEqual({ kind: "pairing", link: hosted });
    expect(resolveLink("ryco-native://pair")).toEqual({ kind: "unknown" });
    expect(resolveLink("ryco-native://threads/env/id#token=ABC").kind).toBe("route");
  });

  it("answers unknown for what it cannot read", () => {
    for (const link of ["ryco-native://nowhere", "ryco-native://threads/env", "ryco-native://%"]) {
      expect(resolveLink(link), link).toEqual({ kind: "unknown" });
    }
  });

  it("keeps workspace links until the phone is paired", () => {
    expect(locked("ryco-native://threads/env/id")).toBe("wait");
    expect(locked("ryco-native://settings/about")).toBe("wait");
    expect(locked("ryco-native://connections/new")).toBe("open");
    expect(locked("ryco-native://pair?host=a#token=ABC")).toBe("open");
    expect(locked("ryco-native://connections")).toBe("ignore");
    expect(locked("ryco-native://threads/env")).toBe("ignore");
  });
});
