import type { EnvironmentId, ProjectId, SourceControlChangeRequestDetail } from "@ryco/contracts";
import * as Option from "effect/Option";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const runtime = vi.hoisted(() => ({
  selectedNodes: [] as { environmentId: string; generation: number; sessionEstablished: boolean }[],
  appUrl: "https://team.ryco.dev",
  session: {},
  copy: vi.fn(),
}));
vi.mock("../../hostedHub/state", () => ({
  useMobileHostedConnectionsStore: Object.assign(
    (selector: (value: typeof runtime) => unknown) => selector(runtime),
    { getState: () => runtime },
  ),
}));
vi.mock("@ryco/mobile-core/hostedHub/runtimeConfig", () => ({
  getMobileHostedConfig: () => ({ appUrl: runtime.appUrl }),
}));
vi.mock("../../connection/environmentApi", () => ({
  readEnvironmentSession: () => runtime.session,
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: runtime.copy }));

import { useCopyWebReviewLink } from "./useCopyWebReviewLink";

const environmentId = "machine" as EnvironmentId;
const request = () => ({
  environmentId,
  projectId: "project" as ProjectId,
  number: 12,
  tab: "files" as const,
  file: "src/sub/file.ts",
  commit: "abc1234",
  detail: {
    data: {
      provider: "github",
      title: "A change",
      headRefName: "feature",
      state: "open",
      updatedAt: Option.none(),
      comments: [],
      truncated: false,
      number: 12,
      headSha: "abcdefabc",
      baseSha: "fedcbafed",
      baseRefName: "main",
      body: "hidden text",
      url: "https://github.com/acme/app/pull/12",
    } satisfies SourceControlChangeRequestDetail,
    isCurrent: true,
    liveSession: runtime.session,
  },
});
beforeEach(() => {
  runtime.session = {};
  runtime.selectedNodes = [{ environmentId, generation: 1, sessionEstablished: true }];
  runtime.appUrl = "https://team.ryco.dev";
  runtime.copy.mockClear();
});

describe("copy review position to web", () => {
  it("only copies on press and includes the precise review position without PR content", () => {
    const copy = useCopyWebReviewLink(request());
    expect(runtime.copy).not.toHaveBeenCalled();
    copy?.({ line: 12, side: "left" });
    expect(runtime.copy).toHaveBeenCalledTimes(1);
    const url = new URL(runtime.copy.mock.calls[0]![0]);
    expect(url.origin).toBe(runtime.appUrl);
    expect(url.pathname).toBe("/pull-requests");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      env: "machine",
      project: "project",
      pr: "12",
      tab: "files",
      commit: "abc1234",
      file: "src/sub/file.ts",
      reviewHead: "abcdefabc",
      reviewBase: "fedcbafed",
      reviewTarget: "main",
      line: "12",
      side: "left",
    });
  });
  it("does not offer links for direct connections, offline copies, insecure or device-local URLs", () => {
    const input = request();
    expect(
      useCopyWebReviewLink({ ...input, detail: { ...input.detail, isCurrent: false } }),
    ).toBeNull();
    for (const url of [
      "https://localhost",
      "http://team.ryco.dev",
      "https://user:pass@team.ryco.dev",
      "",
    ]) {
      runtime.appUrl = url;
      expect(useCopyWebReviewLink(input)).toBeNull();
    }
    runtime.appUrl = "https://team.ryco.dev";
    runtime.selectedNodes = [];
    expect(useCopyWebReviewLink(input)).toBeNull();
  });
  it("drops delayed presses after a socket, profile, or hosted generation is replaced", () => {
    const old = useCopyWebReviewLink(request());
    runtime.session = {};
    old?.();
    const profile = useCopyWebReviewLink(request());
    runtime.appUrl = "https://other.ryco.dev";
    profile?.();
    const generation = useCopyWebReviewLink(request());
    runtime.selectedNodes = [{ environmentId, generation: 2, sessionEstablished: true }];
    generation?.();
    expect(runtime.copy).not.toHaveBeenCalled();
  });
});
