import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import {
  startContinueElsewhere,
  type ContinueElsewhereOutcome,
  type StartContinueElsewhereInput,
} from "@ryco/client-runtime/state/threads/continueElsewhere";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { ThreadForkResult } from "@ryco/contracts";
import { ProjectId, ThreadId } from "@ryco/contracts/base-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  LAPTOP,
  project,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { eventually } from "../../../test/support/eventually.ts";
import { continueElsewhereContract } from "./contract.ts";
import { continueElsewhereFeature } from "./feature.ts";

vi.mock("@ryco/client-runtime/state/threads/continueElsewhere", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@ryco/client-runtime/state/threads/continueElsewhere")
  >()),
  startContinueElsewhere: vi.fn(),
}));

const CHAT = { environmentId: STUDIO, threadId: "chat" };
const REF = scopeThreadRef(STUDIO, ThreadId.make("chat"));
const FAILED: ContinueElsewhereOutcome = {
  status: "failed",
  message: "The answer never came.",
  detail: null,
  retry: { forkKey: "move-1", sent: null },
};

let host: Awaited<ReturnType<typeof startMachinesHost<typeof continueElsewhereContract>>>;
/** The move the other machine is asked for, which the test drives. */
let asked: StartContinueElsewhereInput;
let finish: (outcome: ContinueElsewhereOutcome) => void;
const cancel = vi.fn();

beforeEach(async () => {
  cancel.mockReset();
  vi.mocked(startContinueElsewhere).mockImplementation((input) => {
    asked = input;
    return { cancel, done: new Promise((resolve) => (finish = resolve)) };
  });
  host = await startMachinesHost(continueElsewhereContract, continueElsewhereFeature, {});
  host.addMachine(STUDIO, "Studio", "owner");
  host.addMachine(LAPTOP, "Laptop", "owner");
  host.sync([thread("chat")], { projects: [project("ryco", "ryco")] });
});
afterEach(() => host.dispose());

const begin = async () => {
  vi.mocked(startContinueElsewhere).mockClear();
  host.core.moves.start({
    threadRef: REF,
    projectId: ProjectId.make("ryco"),
    checkoutPath: null,
    picked: {
      environmentId: LAPTOP,
      label: "Laptop",
      enabled: true,
      projectId: ProjectId.make("there"),
      instance: { instanceId: "codex", label: "Codex" },
    },
  });
  await eventually(() => expect(startContinueElsewhere).toHaveBeenCalled());
};
const progress = (phase: "uploading" | "creating" | "packing") =>
  asked.onProgress?.({ phase, uploadedBytes: 0, totalBytes: 0 });

describe("a running move", () => {
  it("offers Stop only until the other machine began, also while files follow", async () => {
    const page = host.open("page", CHAT);
    await begin();
    progress("uploading");
    await eventually(() => expect(page.read().state.stop).toBe("Stop"));
    progress("creating");
    progress("packing");
    await eventually(() => expect(page.read().state.progress).not.toBeNull());
    expect(host.core.moves.read(REF)).toMatchObject({ phase: "packing", begun: true });
    await eventually(() => expect(page.read().state.stop).toBeNull());
  });

  it("says nothing more once its machine was removed here", async () => {
    await begin();
    progress("creating");
    host.core.moves.forgetEnvironment(LAPTOP);
    progress("packing");
    finish(FAILED);
    expect(host.core.moves.read(REF)).toMatchObject({ phase: "idle", retry: null });
    // The next move is its own, and the only one that is told.
    await begin();
    finish(FAILED);
    await eventually(() => expect(host.core.moves.read(REF).phase).toBe("failed"));
    expect(host.core.composer.questions.read()).toHaveLength(1);
  });

  it("asks before it opens a chat whose move nobody watched, whatever a move before did", async () => {
    const moved: ThreadForkResult = {
      threadId: ThreadId.make("moved"),
      projectId: ProjectId.make("there"),
      replayed: false,
      providerContext: "handoff",
      checkout: { kind: "current-checkout", worktreePath: null, branch: null },
      notices: [],
    };
    // The chat is on the other machine already, so the switch is immediate.
    host.sync([thread("moved")], { environmentId: LAPTOP, projects: [project("there", "ryco")] });
    const page = host.open("page", CHAT);
    await begin();
    asked.onCreated?.(moved);
    await eventually(() => expect(host.core.moves.arrival.read().chat?.threadId).toBe("moved"));
    host.core.moves.forgetEnvironment(LAPTOP);
    page.close();
    await begin();
    asked.onCreated?.(moved);
    finish({ status: "moved", result: moved, notMarkedReason: null, warnings: [] });
    await eventually(() =>
      expect(host.core.composer.questions.read()).toMatchObject([{ title: "Moved to Laptop" }]),
    );
    expect(host.core.moves.arrival.read().count).toBe(1);
  });

  it("does not claim the incomplete chat was discarded when cleanup failed", async () => {
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      await begin();
      finish({
        ...FAILED,
        afterSwitch: { threadId: ThreadId.make("incomplete"), discarded: false },
      });
      await eventually(() =>
        expect(host.core.composer.questions.read()).toMatchObject([
          { message: expect.stringContaining("Lösche den unvollständigen Chat dort.") },
        ]),
      );
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
    }
  });

  it("tells a failure to whoever left its page", async () => {
    await begin();
    finish(FAILED);
    await eventually(() =>
      expect(host.core.composer.questions.read()).toMatchObject([
        { title: "The chat did not move" },
      ]),
    );
  });
});
