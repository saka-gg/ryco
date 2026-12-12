import {
  ProjectId,
  ReviewDraftTransferInput,
  type ReviewDraftCopy,
  type ReviewDraftTarget,
} from "@ryco/contracts";
import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { makeReviewDraftTransfers } from "./reviewDraftTransfer.ts";

const target: ReviewDraftTarget = {
  projectId: ProjectId.make("app"),
  cwd: "/app",
  number: 7,
  url: "https://example.invalid/team/app/pull/7",
  viewer: "reviewer",
  provider: "github",
  baseRefName: "main",
  headSha: "abc1234",
  baseSha: "bcd2345",
};
const draft: ReviewDraftCopy = {
  summary: "Check the empty page",
  event: "request_changes",
  comments: [
    {
      path: "README.md",
      subjectType: "line",
      line: 42,
      side: "right",
      body: "please clarify",
      headSha: target.headSha,
    },
  ],
};
const save = (expectedVersion: string | null, value = draft) => ({
  target,
  action: { kind: "save" as const, expectedVersion, draft: value },
});
const inspect = { kind: "inspect" } as const;
const lifetime = 86_400_000;

describe("owner review draft handoff", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("discloses no review text until an explicit load of the inspected version", () => {
    const transfer = makeReviewDraftTransfers();
    const saved = transfer(save(null));
    const expectedVersion = saved.copy!.version;
    expect(saved.draft).toBeUndefined();
    expect(transfer({ target, action: inspect })).toEqual(saved);
    expect(saved.copy).toMatchObject({ comments: 1, current: true });
    expect(transfer({ target, action: { kind: "load", expectedVersion } })).toEqual({
      ...saved,
      draft,
    });
    expect(transfer({ target, action: { kind: "remove", expectedVersion } })).toEqual({
      status: "ok",
      copy: null,
    });
    expect(transfer({ target, action: inspect }).copy).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects competing creates and stale saves, reads and deletes, even after recreation", () => {
    const transfer = makeReviewDraftTransfers();
    const first = transfer(save(null)).copy!.version;
    expect(transfer(save(null)).status).toBe("conflict");
    const second = transfer(save(first, { ...draft, summary: "second" })).copy!.version;
    expect(second).not.toBe(first);
    expect(transfer(save(first)).status).toBe("conflict");
    for (const kind of ["load", "remove"] as const) {
      expect(transfer({ target, action: { kind, expectedVersion: first } })).toEqual({
        status: "conflict",
        copy: null,
      });
    }
    expect(transfer({ target, action: { kind: "remove", expectedVersion: second } }).status).toBe(
      "ok",
    );
    expect(transfer(save(null)).copy!.version).not.toBe(first);
    expect(transfer(save(second)).status).toBe("conflict");
  });

  it("isolates node, project, checkout, host, review number, repository and viewer", () => {
    const transfer = makeReviewDraftTransfers();
    transfer(save(null));
    for (const change of [
      { projectId: ProjectId.make("other") },
      { cwd: "/other" },
      { provider: "gitlab" as const },
      { url: "https://example.invalid/other/app/pull/7" },
      { number: 8 },
      { viewer: "other" },
      { viewerId: "different-account" },
    ]) {
      expect(transfer({ target: { ...target, ...change }, action: inspect }).copy).toBeNull();
    }
    expect(makeReviewDraftTransfers()({ target, action: inspect }).copy).toBeNull();
  });

  it.each([
    { headSha: "def1234" },
    { baseRefName: "stable" },
    { baseSha: "cde3456" },
    { baseSha: null },
  ])("keeps obsolete copies removable but never readable across a revision change %o", (change) => {
    const transfer = makeReviewDraftTransfers();
    const expectedVersion = transfer(save(null)).copy!.version;
    const next = { ...target, ...change };
    expect(transfer({ target: next, action: inspect }).copy).toMatchObject({
      current: false,
      version: expectedVersion,
    });
    const load = transfer({ target: next, action: { kind: "load", expectedVersion } });
    expect(load.status).toBe("stale");
    expect(load.draft).toBeUndefined();
    expect(transfer({ target: next, action: { kind: "remove", expectedVersion } }).status).toBe(
      "ok",
    );
  });

  it("refuses bad anchors, old comments and oversized UTF-8 data without losing a saved copy", () => {
    const transfer = makeReviewDraftTransfers();
    const expectedVersion = transfer(save(null)).copy!.version;
    const line = draft.comments[0]!;
    expect(transfer(save(expectedVersion, { ...draft, summary: "界".repeat(45000) })).status).toBe(
      "too-large",
    );
    expect(
      transfer(save(expectedVersion, { ...draft, comments: [{ ...line, headSha: "other" }] }))
        .status,
    ).toBe("stale");
    for (const comment of [
      { ...line, subjectType: "file" as const },
      { ...line, startLine: 55, startSide: "right" as const },
      { ...line, body: " " },
      { ...line, path: " " },
    ])
      expect(transfer(save(expectedVersion, { ...draft, comments: [comment] })).status).toBe(
        "invalid",
      );
    expect(transfer({ target, action: inspect }).copy?.version).toBe(expectedVersion);
  });

  it("bounds storage, expires untouched copies and cancels superseded timers", () => {
    const transfer = makeReviewDraftTransfers();
    const expectedVersion = transfer(save(null)).copy!.version;
    for (let index = 0; index < 49; index++) {
      transfer({ ...save(null), target: { ...target, number: index + 10 } });
    }
    expect(transfer({ ...save(null), target: { ...target, number: 200 } }).status).toBe("full");
    vi.advanceTimersByTime(1000);
    const replacement = transfer(save(expectedVersion));
    expect(vi.getTimerCount()).toBe(50);
    vi.advanceTimersByTime(lifetime - 1000);
    expect(vi.getTimerCount()).toBe(1);
    expect(transfer({ target, action: inspect })).toEqual(replacement);
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);
    expect(transfer({ target, action: inspect }).copy).toBeNull();
  });

  it("requires versions on the wire and limits comment counts and text", () => {
    const decode = Schema.decodeUnknownOption(ReviewDraftTransferInput);
    expect(decode(save(null))._tag).toBe("Some");
    expect(decode({ target, action: { kind: "remove" } })._tag).toBe("None");
    expect(decode({ target, action: { kind: "load", expectedVersion: null } })._tag).toBe("None");
    expect(
      decode(
        save(null, { ...draft, comments: Array.from({ length: 101 }, () => draft.comments[0]!) }),
      )._tag,
    ).toBe("None");
    expect(decode(save(null, { ...draft, summary: "a".repeat(65537) }))._tag).toBe("None");
  });
});
