import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { ServerConfig } from "@ryco/contracts";
import { ProjectId, ThreadId } from "@ryco/contracts/base-schemas";
import { ProviderDriverKind, ProviderInstanceId } from "@ryco/contracts/provider-instance";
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

const CHAT = { environmentId: STUDIO, threadId: "chat" };
const PROJECT = {
  repositoryIdentity: {
    canonicalKey: "github.com/ada/app",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:ada/app.git",
    },
    rootPath: "/work/ryco",
    remotes: [],
  },
};

const exportInspect = vi.fn();
let host: Awaited<ReturnType<typeof start>>;

/** A machine that can send and take a chat with its work. */
const able = (config: ServerConfig): ServerConfig => ({
  ...config,
  environment: {
    ...config.environment,
    capabilities: {
      ...config.environment.capabilities,
      projectCopy: true,
      threadForkCarried: true,
      threadForkCarriedWorkspace: true,
    },
  },
  providers: [
    {
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    },
  ],
});

async function start() {
  const started = await startMachinesHost(continueElsewhereContract, continueElsewhereFeature, {
    api: { projects: { readIcon: vi.fn(), exportInspect } },
  });
  started.addMachine(STUDIO, "Studio", "owner", able);
  started.addMachine(LAPTOP, "Laptop", "owner", able);
  started.sync([thread("chat")], { projects: [project("ryco", "ryco", PROJECT)] });
  started.sync([], {
    environmentId: LAPTOP,
    projects: [project("there", "ryco", PROJECT)],
  });
  return started;
}

beforeEach(async () => {
  exportInspect.mockReset().mockResolvedValue({ estimates: [] });
  host = await start();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
});

describe("moving a chat to another machine", () => {
  it("offers the machine that can take it and says what stays", async () => {
    const page = host.open("page", CHAT);
    expect(page.read().state).toMatchObject({
      missing: null,
      blocked: null,
      canStart: true,
      start: "Move to Laptop",
      progress: null,
    });
    expect(page.read().lists.targets).toMatchObject([
      {
        label: "Laptop",
        detail: "Continues with gpt-5 on Codex",
        enabled: true,
        selected: true,
        copyProject: null,
      },
    ]);
    expect(page.read().state.facts.map(({ title }) => title)).toEqual([
      "Goes along",
      "Stays on Studio",
      "Does not go along",
    ]);
  });

  it("names what a machine lacks, and offers to copy the project to it", async () => {
    const page = host.open("page", CHAT);
    host.sync([], { environmentId: LAPTOP, projects: [project("other", "other")] });
    await eventually(() =>
      expect(page.read()).toMatchObject({
        state: { canStart: false, start: "Move chat" },
        lists: {
          targets: [
            {
              enabled: false,
              detail: "Laptop doesn't have this project yet",
              copyProject: "Copy project there",
            },
          ],
        },
      }),
    );
    host.goOffline(LAPTOP);
    await eventually(() =>
      expect(page.read().lists.targets).toMatchObject([
        { detail: "Not connected", copyProject: null },
      ]),
    );
  });

  it("translates the approval blocker and a cached checkout warning without re-reading files", async () => {
    exportInspect.mockResolvedValue({
      estimates: [],
      lfsChanges: {
        uncommittedCount: 3,
        uncommittedPaths: ["film.mov"],
        unpushedCount: 0,
        unpushedPaths: [],
      },
    });
    const page = host.open("page", CHAT);
    await eventually(() => expect(page.read().state.warning).toContain("film.mov and 2 more"));
    const reads = exportInspect.mock.calls.length;
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      await eventually(() => expect(page.read().state.warning).toContain("film.mov und 2 weitere"));
      expect(exportInspect).toHaveBeenCalledTimes(reads);
      host.sync([thread("chat", { hasPendingApprovals: true })], {
        projects: [project("ryco", "ryco", PROJECT)],
      });
      await eventually(() =>
        expect(page.read().state.blocked).toBe("Entscheide zuerst über die offene Freigabe."),
      );
      expect(page.read().state.canStart).toBe(false);
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
    }
  });

  it("holds a checkout whose files cannot travel", async () => {
    exportInspect.mockResolvedValue({
      estimates: [],
      lfsChanges: {
        uncommittedCount: 1,
        uncommittedPaths: ["film.mov"],
        unpushedCount: 0,
        unpushedPaths: [],
      },
    });
    const page = host.open("page", CHAT);
    await eventually(() => expect(page.read().state.warning).toContain("film.mov"));
    expect(page.read().state.canStart).toBe(false);
    // Expo reads the same warning as a string, without subscribing to language changes.
    const warning = await host.core.moves.preflight({
      sourceEnvironmentId: STUDIO,
      targetEnvironmentId: LAPTOP,
      projectId: ProjectId.make("ryco"),
      checkoutPath: null,
      attachmentBytes: 0,
    });
    expect(warning).toBe(page.read().state.warning);
  });

  it("does not move a chat that works", async () => {
    const page = host.open("page", CHAT);
    host.sync([thread("chat", { hasPendingApprovals: true })], {
      projects: [project("ryco", "ryco", PROJECT)],
    });
    await eventually(() => expect(page.read().state.blocked).not.toBeNull());
    expect(page.read().state.canStart).toBe(false);
  });

  it("keeps a failed move on its page until another machine is picked", async () => {
    const page = host.open("page", CHAT);
    // The machine answers nothing about the conversation, so the move ends before anything went.
    await host.run("start", CHAT);
    await eventually(() => expect(page.read().state.failure).not.toBeNull());
    expect(page.read().state.failure?.title).toBe("The chat did not move");
    expect(page.read().state.failure?.message).toContain("Nothing changed on this machine");
    expect(host.core.composer.questions.read()).toEqual([]);
    await host.run("pick", { ...CHAT, targetId: LAPTOP });
    await eventually(() => expect(page.read().state.failure).toBeNull());
  });

  it("forgets a machine that was removed here", async () => {
    host.open("page", CHAT);
    await host.run("start", CHAT);
    const ref = scopeThreadRef(STUDIO, ThreadId.make("chat"));
    await eventually(() => expect(host.core.moves.read(ref).phase).toBe("failed"));
    host.core.moves.forgetEnvironment(LAPTOP);
    expect(host.core.moves.read(ref)).toMatchObject({ phase: "idle", retry: null });
  });

  it("takes the draft along, once", () => {
    const { composer } = host.core;
    const [from, to] = [
      scopeThreadRef(STUDIO, ThreadId.make("chat")),
      scopeThreadRef(LAPTOP, ThreadId.make("moved")),
    ];
    const { drafts } = composer.services;
    drafts.push(scopedThreadKey(from), "And then the tests", 0);
    composer.moveDraft(from, to);
    composer.moveDraft(from, to);
    expect(drafts.read(scopedThreadKey(to)).text).toBe("And then the tests");
    expect(drafts.read(scopedThreadKey(from)).text).toBe("");
    // The field hands over the last moment's typing on the text it still had.
    drafts.push(scopedThreadKey(from), "And then the tests, please", 0);
    expect(drafts.read(scopedThreadKey(from)).text).toBe(", please");
  });
});
