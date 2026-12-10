import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import { threadProjectMoveBlockerMessage } from "@ryco/shared/threadMove";
import { describe, expect, it } from "vite-plus/test";

import type { NodeTransport } from "../nodes/types.ts";
import {
  CONTINUE_ELSEWHERE_COPY,
  type ContinueElsewherePhase,
  type ContinueElsewhereTarget,
} from "./continueElsewhere.ts";
import {
  continueElsewhereBlockedReason,
  continueElsewhereBusy,
  continueElsewhereCancellable,
  continueElsewhereFailureNotice,
  continueElsewhereOffersProjectCopy,
  continueElsewherePhaseLabel,
  continueElsewhereProgressFraction,
  continueElsewhereRelayed,
  continueElsewhereSourceSupported,
  continueElsewhereTargetTakes,
  type ContinueElsewhereServerFacts,
  readContinueElsewhereInspection,
} from "./continueElsewhereView.ts";

const LAPTOP = "env-laptop" as EnvironmentId;
const STUDIO = "env-studio" as EnvironmentId;
const PROJECT = "p-1" as ProjectId;

function config(
  capabilities: ContinueElsewhereServerFacts["environment"]["capabilities"],
): ContinueElsewhereServerFacts {
  return { environment: { capabilities } };
}

const SENDS_MOVES = config({ projectCopy: true, threadForkCarriedWorkspace: true });

const AT_REST = {
  archivedAt: null,
  session: null,
  latestTurn: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  backgroundLiveness: "idle",
};

describe("continueElsewhereBlockedReason", () => {
  const project = { kind: "project" as const };

  it("lets a project's thread at rest on a machine that sends moves go", () => {
    expect(
      continueElsewhereBlockedReason({ project, sourceConfig: SENDS_MOVES, summary: AT_REST }),
    ).toBeNull();
    expect(continueElsewhereSourceSupported(SENDS_MOVES)).toBe(true);
  });

  it("keeps a chat without a project, and an older source, where they are", () => {
    expect(
      continueElsewhereBlockedReason({
        project: { kind: "chat" },
        sourceConfig: SENDS_MOVES,
        summary: AT_REST,
      }),
    ).toBe(CONTINUE_ELSEWHERE_COPY.blocked.chat);
    expect(
      continueElsewhereBlockedReason({
        project: null,
        sourceConfig: SENDS_MOVES,
        summary: AT_REST,
      }),
    ).toBe(CONTINUE_ELSEWHERE_COPY.blocked.chat);
    expect(
      continueElsewhereBlockedReason({
        project,
        sourceConfig: config({ projectCopy: true }),
        summary: AT_REST,
      }),
    ).toBe(CONTINUE_ELSEWHERE_COPY.blocked.sourceOutdated);
  });

  it("says why a thread that is archived or not at rest can't move", () => {
    expect(
      continueElsewhereBlockedReason({ project, sourceConfig: SENDS_MOVES, summary: undefined }),
    ).toBe(threadProjectMoveBlockerMessage("thread-archived"));
    expect(
      continueElsewhereBlockedReason({
        project,
        sourceConfig: SENDS_MOVES,
        summary: { ...AT_REST, hasPendingApprovals: true },
      }),
    ).toBe(threadProjectMoveBlockerMessage("pending-approval"));
    expect(
      continueElsewhereBlockedReason({
        project,
        sourceConfig: SENDS_MOVES,
        summary: { ...AT_REST, latestTurn: { state: "running" } },
      }),
    ).toBe(threadProjectMoveBlockerMessage("session-running"));
  });
});

describe("continueElsewhereTargetTakes", () => {
  it("reads the two-step move and linked Tasks from the target's capabilities", () => {
    expect(continueElsewhereTargetTakes(null)).toEqual({ arriving: false, tasks: false });
    expect(
      continueElsewhereTargetTakes(
        config({ threadForkCarriedArriving: true, threadForkCarriedTasks: true }),
      ),
    ).toEqual({ arriving: true, tasks: true });
  });
});

describe("continueElsewhereRelayed", () => {
  it("goes through the Hub when either machine is reached by relay or would be", () => {
    const transports = new Map<EnvironmentId, NodeTransport | null>([
      [LAPTOP, "direct"],
      [STUDIO, null],
    ]);
    const relayed = (unknownIsRelay: boolean) =>
      continueElsewhereRelayed({
        environmentIds: [LAPTOP, STUDIO],
        transportOf: (id) => transports.get(id),
        unknownIsRelay: () => unknownIsRelay,
      });
    expect(relayed(false)).toBe(false);
    expect(relayed(true)).toBe(true);
    transports.set(STUDIO, "relay");
    expect(relayed(false)).toBe(true);
  });
});

describe("the progress", () => {
  it("names each phase with the shared copy", () => {
    const label = (phase: Parameters<typeof continueElsewherePhaseLabel>[0]["phase"]) =>
      continueElsewherePhaseLabel({
        phase,
        progress: { uploadedBytes: 3 * 1024 * 1024, totalBytes: 10 * 1024 * 1024 },
        sourceLabel: "Laptop",
        targetLabel: "Studio",
      });
    expect(label("idle")).toBe("");
    expect(label("reading")).toBe(CONTINUE_ELSEWHERE_COPY.phases.reading);
    expect(label("packing")).toBe(CONTINUE_ELSEWHERE_COPY.phases.packing("Laptop"));
    expect(label("uploading")).toBe(CONTINUE_ELSEWHERE_COPY.phases.uploading("3 MB", "10 MB"));
    expect(label("creating")).toBe(CONTINUE_ELSEWHERE_COPY.phases.creating("Studio"));
    expect(label("arriving")).toBe(CONTINUE_ELSEWHERE_COPY.phases.arriving("Studio"));
    expect(label("done")).toBe(CONTINUE_ELSEWHERE_COPY.phases.marking("Studio"));
  });

  it("is cancellable only until the request goes, and busy until it is answered", () => {
    const early: ReadonlyArray<ContinueElsewherePhase> = ["reading", "packing", "uploading"];
    expect(early.every((phase) => continueElsewhereCancellable(phase))).toBe(true);
    expect(continueElsewhereCancellable("creating")).toBe(false);
    expect(continueElsewhereBusy("creating")).toBe(true);
    expect(continueElsewhereBusy("failed")).toBe(false);
    expect(continueElsewhereBusy("idle")).toBe(false);
  });

  it("measures only the upload", () => {
    const progress = { uploadedBytes: 5, totalBytes: 20 };
    expect(continueElsewhereProgressFraction("uploading", progress)).toBe(0.25);
    expect(continueElsewhereProgressFraction("packing", progress)).toBeNull();
    expect(
      continueElsewhereProgressFraction("uploading", { uploadedBytes: 0, totalBytes: 0 }),
    ).toBeNull();
  });
});

describe("continueElsewhereFailureNotice", () => {
  it("says the original stays usable", () => {
    expect(
      continueElsewhereFailureNotice({
        status: "failed",
        message: "Studio refused it.",
        detail: "busy",
        retry: null,
      }),
    ).toEqual({
      message: `Studio refused it. ${CONTINUE_ELSEWHERE_COPY.failedNothingChanged}`,
      detail: "busy",
    });
  });
});

describe("continueElsewhereOffersProjectCopy", () => {
  const target = (disabledReason: string | null): ContinueElsewhereTarget => ({
    environmentId: STUDIO,
    label: "Studio",
    projectId: null,
    instance: null,
    enabled: disabledReason === null,
    ...(disabledReason === null ? {} : { disabledReason }),
  });

  it("offers a copy only to a machine that lacks the project", () => {
    expect(
      continueElsewhereOffersProjectCopy(
        target(CONTINUE_ELSEWHERE_COPY.target.noProject("Studio")),
      ),
    ).toBe(true);
    expect(continueElsewhereOffersProjectCopy(target(CONTINUE_ELSEWHERE_COPY.target.offline))).toBe(
      false,
    );
  });
});

describe("readContinueElsewhereInspection", () => {
  it("asks the source about the thread's checkout, and is null when it can't say", async () => {
    const inspection = { estimates: [] };
    const asked: unknown[] = [];
    await expect(
      readContinueElsewhereInspection({
        exportInspect: async (request) => {
          asked.push(request);
          return inspection;
        },
        projectId: PROJECT,
        checkoutPath: "/repo/.worktrees/a",
      }),
    ).resolves.toBe(inspection);
    expect(asked).toEqual([{ projectId: PROJECT, checkoutPath: "/repo/.worktrees/a" }]);
    await expect(
      readContinueElsewhereInspection({
        exportInspect: async () => {
          throw new Error("offline");
        },
        projectId: PROJECT,
        checkoutPath: null,
      }),
    ).resolves.toBeNull();
    await expect(
      readContinueElsewhereInspection({
        exportInspect: undefined,
        projectId: PROJECT,
        checkoutPath: null,
      }),
    ).resolves.toBeNull();
  });
});
