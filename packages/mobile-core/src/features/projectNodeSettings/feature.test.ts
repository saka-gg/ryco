import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { AtlassianConnectionSummary, ServerSettingsPatch } from "@ryco/contracts";
import { AtlassianConnectionId, ProjectId } from "@ryco/contracts/base-schemas";
import * as DateTime from "effect/DateTime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { project, startMachinesHost, STUDIO } from "../../../test/support/chatsHost.ts";
import { eventually } from "../../../test/support/eventually.ts";
import { testNode, testNodeConfig } from "../settings/model/newTaskDefaults.testSupport.ts";
import { projectLinkForm } from "./atlassian.ts";
import { projectNodeSettingsContract } from "./contract.ts";
import { projectNodeSettingsFeature } from "./feature.ts";

const ref = { environmentId: STUDIO, projectId: "ryco", attempt: 0 };
const saved = {
  projectId: ref.projectId,
  jiraConnectionId: "jira",
  jiraCloudId: "cloud",
  jiraSiteUrl: null,
  jiraProjectKeys: ["APP"],
  bitbucketConnectionId: "bb",
  bitbucketWorkspace: "studio",
  bitbucketRepoSlug: "app",
  defaultIssueTypeName: null,
  branchNameTemplate: "{issueKey}",
  commitMessageTemplate: "{summary}",
  pullRequestTitleTemplate: "{titleSlug}",
  smartLinkingEnabled: false,
  autoAttachWorkItems: true,
};
async function start() {
  const node = testNode();
  type SavedLink = Omit<typeof saved, "jiraConnectionId" | "bitbucketConnectionId"> & {
    readonly jiraConnectionId: string | null;
    readonly bitbucketConnectionId: string | null;
  };
  const getProjectLink = vi.fn(async (): Promise<SavedLink | null> => saved);
  const saveProjectLink = vi.fn(async () => saved);
  const listConnections = vi.fn(async () => [
    { connectionId: "jira", products: ["jira"], status: "connected", label: "Jira Cloud" },
    { connectionId: "bb", products: ["bitbucket"], status: "connected", label: "Source" },
    { connectionId: "old", products: ["jira"], status: "expired", label: "Old" },
  ]);
  const host = await startMachinesHost(projectNodeSettingsContract, projectNodeSettingsFeature, {
    api: {
      server: {
        getProjectPreferences: node.api.server?.getProjectPreferences,
        updateSettings: async (patch: ServerSettingsPatch) => {
          await node.write(patch);
          return node.settings;
        },
      },
      atlassian: { getProjectLink, listConnections, saveProjectLink },
    },
  });
  const config = testNodeConfig();
  host.addMachine(STUDIO, "Desk", "owner", (base) => ({
    ...base,
    providers: config.providers,
    environment: { ...base.environment, capabilities: config.environment.capabilities },
  }));
  host.sync([]);
  return { ...host, node, getProjectLink, listConnections, saveProjectLink };
}

let host: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  host = await start();
});
afterEach(async () => {
  host.dispose();
  await i18n.select(resolveLocaleSelection("en", []));
  expect(host.logged).toEqual([]);
});

describe("project defaults on this machine", () => {
  it("uses the machine's choices, compares only the override being changed and resets it", async () => {
    const page = host.open("defaults", ref);
    await eventually(() => expect(page.read().state.revision).toBeTruthy());
    const mode = () => page.read().lists.rows.find((row) => row.id === "defaultThreadEnvMode");
    expect(mode()?.choices).toHaveLength(2);
    expect(mode()?.reset).toBeNull();
    expect(page.read().state.submodules?.label).toBe("Worktree submodules");
    const selected = mode()?.choices.find((choice) => !choice.selected)?.id;
    const revision = page.read().state.revision;
    const input = {
      ...ref,
      revision,
      kind: "select",
      row: "defaultThreadEnvMode",
      value: selected,
    };
    expect((await host.run("saveDefault", input)).error).toBeUndefined();
    expect(host.node.writes[0]).toEqual({
      projectPreferences: { ryco: { defaultThreadEnvMode: selected } },
      expectedProjectPreferences: { ryco: { defaultThreadEnvMode: null } },
    });
    await eventually(() => expect(mode()?.reset).toBeTruthy());
    expect((await host.run("saveDefault", input)).error?.code).toBe("failed");
    expect(
      (
        await host.run("saveDefault", {
          ...input,
          kind: "reset",
          value: "",
          revision: page.read().state.revision,
        })
      ).error,
    ).toBeUndefined();
    expect(host.node.writes[1]).toMatchObject({
      projectPreferences: { ryco: { defaultThreadEnvMode: null } },
    });
    expect(host.node.reads.every((id) => id === "ryco")).toBe(true);
  });

  it("filters the model picker without more reads and accepts only preset options", async () => {
    const page = host.open("defaults", ref);
    await eventually(() => expect(page.read().state.revision).toBeTruthy());
    const edit = { ...ref, revision: page.read().state.revision };
    const models = host.open("models", { ...ref, revision: edit.revision ?? "", query: "fast" });
    expect(models.read().state.options.map((row) => row.id)).toEqual(["reasoningEffort"]);
    const entries = models.read().lists.groups.flatMap((group) => group.models);
    expect(entries.map((row) => row.label)).toEqual(["GPT Fast"]);
    expect(host.node.reads).toHaveLength(1);
    expect(
      (await host.run("saveDefault", { ...edit, kind: "option", row: "agent", value: "build" }))
        .error?.code,
    ).toBe("failed");
    expect(
      (
        await host.run("saveDefault", {
          ...edit,
          kind: "model",
          row: "initialModelSelection",
          value: entries[0]?.id,
        })
      ).error,
    ).toBeUndefined();
    expect(host.node.writes).toMatchObject([
      { projectPreferences: { ryco: { initialModelSelection: { model: "gpt-fast" } } } },
    ]);
  });

  it("accepts an unchanged prefix on blur without writing an override", async () => {
    const page = host.open("defaults", ref);
    await eventually(() => expect(page.read().state.revision).toBeTruthy());
    const prefix = page.read().lists.rows.find((row) => row.id === "worktreeBranchPrefix");
    const answer = await host.run("saveDefault", {
      ...ref,
      revision: page.read().state.revision,
      kind: "text",
      row: "worktreeBranchPrefix",
      value: prefix?.text,
    });
    expect(answer.error).toBeUndefined();
    expect(host.node.writes).toHaveLength(0);
  });

  it("validates a branch prefix and switches language without another machine read", async () => {
    const page = host.open("defaults", ref);
    await eventually(() => expect(page.read().state.revision).toBeTruthy());
    const edit = {
      ...ref,
      revision: page.read().state.revision,
      kind: "text",
      row: "worktreeBranchPrefix",
    };
    await i18n.select(resolveLocaleSelection("de", []));
    await eventually(() => expect(page.read().state.title).toBe("Neue Aufgaben"));
    expect(page.read().state.revision).toBe(edit.revision);
    expect((await host.run("saveDefault", { ...edit, value: "bad/" })).error?.code).toBe("failed");
    expect((await host.run("saveDefault", { ...edit, value: "  team  " })).error).toBeUndefined();
    expect(host.node.writes).toMatchObject([
      { projectPreferences: { ryco: { worktreeBranchPrefix: "team" } } },
    ]);
  });
});

describe("the Jira and Bitbucket mapping", () => {
  it("keeps Expo's first-account suggestion for an existing mapping", () => {
    const date = DateTime.fromDateUnsafe(new Date(0));
    const connection: AtlassianConnectionSummary = {
      connectionId: AtlassianConnectionId.make("both"),
      kind: "oauth_3lo",
      label: "Team",
      status: "connected",
      products: ["jira", "bitbucket"],
      capabilities: [],
      accountName: null,
      accountEmail: null,
      avatarUrl: null,
      baseUrl: null,
      expiresAt: null,
      lastVerifiedAt: null,
      readonly: false,
      isDefault: true,
      createdAt: date,
      updatedAt: date,
    };
    const mapping = {
      ...saved,
      projectId: ProjectId.make(ref.projectId),
      jiraConnectionId: null,
      bitbucketConnectionId: null,
      jiraProjectKeys: [],
      createdAt: date,
      updatedAt: date,
    };
    expect(projectLinkForm([connection], mapping, null, "always").fields).toMatchObject({
      jiraConnectionValue: "both",
      bitbucketConnectionValue: "both",
    });
  });

  it("keeps a deliberately unlinked service unlinked while saving another field", async () => {
    host.getProjectLink.mockResolvedValue({
      ...saved,
      jiraConnectionId: null,
      bitbucketConnectionId: null,
      jiraProjectKeys: [],
    });
    const page = host.open("link", ref);
    await eventually(() => expect(page.read().state.fields).not.toBeNull());
    const { revision, fields, jiraLabel, bitbucketLabel } = page.read().state;
    expect(jiraLabel).toBe("Not linked");
    expect(bitbucketLabel).toBe("Not linked");
    expect(page.read().state.unlink).toBeNull();
    expect(
      (
        await host.run("saveLink", {
          ...ref,
          revision,
          fields: { ...fields, smartLinkingEnabled: true },
        })
      ).error,
    ).toBeUndefined();
    expect(host.saveProjectLink).toHaveBeenCalledWith(
      expect.objectContaining({
        jiraConnectionId: null,
        bitbucketConnectionId: null,
        smartLinkingEnabled: true,
      }),
    );
  });

  it("starts a brand new mapping with the first connected account of each product", async () => {
    host.getProjectLink.mockResolvedValue(null);
    const page = host.open("link", ref);
    await eventually(() =>
      expect(page.read().state.fields).toMatchObject({
        jiraConnectionValue: "jira",
        bitbucketConnectionValue: "bb",
      }),
    );
  });

  it("offers connected services, preserves the cloud and validates every template", async () => {
    const page = host.open("link", ref);
    await eventually(() => expect(page.read().state.fields).not.toBeNull());
    const { fields, revision, jira, texts } = page.read().state;
    expect(jira.map(({ label }) => label)).toEqual(["Not linked", "Jira Cloud"]);
    expect(texts.templatesHint).toContain("{issueKey}");
    for (const patch of [{ branchNameTemplate: " " }, { jiraConnectionValue: "old" }]) {
      expect(
        (await host.run("saveLink", { ...ref, revision, fields: { ...fields, ...patch } })).error
          ?.code,
      ).toBe("failed");
    }
    expect(
      (
        await host.run("saveLink", {
          ...ref,
          revision,
          fields: { ...fields, jiraProjectKeys: "web, api", bitbucketWorkspace: " test " },
        })
      ).error,
    ).toBeUndefined();
    expect(host.saveProjectLink).toHaveBeenCalledExactlyOnceWith({
      ...saved,
      jiraProjectKeys: ["WEB", "API"],
      bitbucketWorkspace: "test",
    });
  });

  it("unlinks Jira alone and refuses a stale confirmation", async () => {
    const page = host.open("link", ref);
    await eventually(() => expect(page.read().state.unlink).toBeTruthy());
    const edit = { ...ref, revision: page.read().state.revision };
    host.getProjectLink.mockResolvedValueOnce({ ...saved, jiraProjectKeys: ["CHANGED"] });
    expect((await host.run("unlinkJira", edit)).error?.code).toBe("failed");
    expect(host.saveProjectLink).not.toHaveBeenCalled();
    await eventually(() => {
      expect(page.read().state.revision).toBeTruthy();
      expect(page.read().state.revision).not.toBe(edit.revision);
    });
    expect((await host.run("unlinkJira", edit)).error?.code).toBe("failed");
    expect(
      (await host.run("unlinkJira", { ...edit, revision: page.read().state.revision })).error,
    ).toBeUndefined();
    expect(host.saveProjectLink).toHaveBeenCalledExactlyOnceWith({
      ...saved,
      jiraConnectionId: null,
      jiraCloudId: null,
      jiraProjectKeys: [],
    });
  });

  it("rechecks the accepted shell after the read before a save", async () => {
    const page = host.open("link", ref);
    await eventually(() => expect(page.read().state.unlink).toBeTruthy());
    const edit = { ...ref, revision: page.read().state.revision };
    host.getProjectLink.mockImplementationOnce(async () => {
      host.goOffline(STUDIO);
      return saved;
    });
    expect((await host.run("unlinkJira", edit)).error?.code).toBe("failed");
    expect(host.saveProjectLink).not.toHaveBeenCalled();
    await eventually(() => expect(page.read().state.fields).toBeNull());
  });
});

it("does not read either section for a viewer, a cached checkout or a removed project", async () => {
  host.setConnected(STUDIO, true, "client");
  const defaults = host.open("defaults", ref);
  const link = host.open("link", ref);
  expect(defaults.read().state.notice).toBeTruthy();
  expect(link.read().state.notice).toBeTruthy();
  host.goOffline(STUDIO);
  host.sync([], { projects: [project("other", "Other")] });
  host.setConnected(STUDIO, true);
  await Promise.resolve();
  expect(host.node.reads).toHaveLength(0);
  expect(host.listConnections).not.toHaveBeenCalled();
});

it("drops a delayed link response when a checkout disappears", async () => {
  const response = Promise.withResolvers<typeof saved>();
  host.getProjectLink.mockReturnValueOnce(response.promise);
  const page = host.open("link", ref);
  expect(page.read().state.loading).toBe(true);
  host.sync([], { projects: [] });
  response.resolve(saved);
  await eventually(() => expect(page.read().state.notice).toBeTruthy());
  expect(page.read().state.fields).toBeNull();
  expect(page.read().state.revision).toBeNull();
});

it("never redirects a stale override to another project or the machine", async () => {
  host.sync([], { projects: [project("ryco", "ryco"), project("other", "other")] });
  const page = host.open("defaults", ref);
  await eventually(() => expect(page.read().state.revision).toBeTruthy());
  const edit = {
    ...ref,
    revision: page.read().state.revision,
    kind: "text",
    row: "worktreeBranchPrefix",
    value: "team",
  };
  expect((await host.run("saveDefault", { ...edit, projectId: "other" })).error?.code).toBe(
    "failed",
  );
  page.close();
  expect((await host.run("saveDefault", edit)).error?.code).toBe("failed");
  expect(host.node.writes).toHaveLength(0);
});

it("reads again after the machine rejects a concurrent override", async () => {
  const page = host.open("defaults", ref);
  await eventually(() => expect(page.read().state.revision).toBeTruthy());
  const edit = {
    ...ref,
    revision: page.read().state.revision,
    kind: "text",
    row: "worktreeBranchPrefix",
    value: "team",
  };
  host.node.changeElsewhere({ projectPreferences: { ryco: { worktreeBranchPrefix: "other" } } });
  expect((await host.run("saveDefault", edit)).error?.code).toBe("failed");
  await eventually(() =>
    expect(page.read().lists.rows.find((row) => row.id === edit.row)?.text).toBe("other"),
  );
});

it("retries failed reads without exposing an RPC's internal message", async () => {
  host.listConnections.mockRejectedValueOnce(new Error("Internal detail"));
  const page = host.open("link", ref);
  await eventually(() => expect(page.read().state.retry).toBeTruthy());
  expect(page.read().state.notice).not.toContain("Internal detail");
  page.close();
  host.listConnections.mockResolvedValueOnce([]);
  const retry = host.open("link", { ...ref, attempt: 1 });
  await eventually(() => expect(retry.read().state.notice).toContain("No Atlassian connection"));
  expect(retry.read().state.fields).toBeNull();
});
