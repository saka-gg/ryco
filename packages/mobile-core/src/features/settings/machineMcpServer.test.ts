import type { McpServerName, McpWorkspace, McpWorkspaceId } from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  pageOf,
  startSettingsHost,
  STUDIO,
  type SettingsHost,
} from "../../../test/support/settingsHost.ts";
import {
  providerFixture,
  serverFixture,
  serversFixture,
  workspaceFixture,
} from "./model/agents.testSupport.ts";

let host: SettingsHost;
/** What the machine has; a test takes one away. */
let workspaces: McpWorkspace[];
afterEach(() => host.dispose());

const first = workspaceFixture();
const second = workspaceFixture({ id: "codex:work" as McpWorkspaceId });
const stored = serverFixture({
  config: {
    ...serverFixture().config,
    env: {},
    secretFields: { "env.GITHUB_TOKEN": "present" },
  },
});

async function start() {
  workspaces = [first, second];
  const upsertServer = vi.fn(async ({ workspaceId }: { readonly workspaceId: string }) =>
    serversFixture(workspaceId === second.id ? second : first, [stored]),
  );
  const removeServer = vi.fn(async () => serversFixture(first, []));
  const listServers = vi.fn(async ({ workspaceId }: { readonly workspaceId: string }) =>
    serversFixture(workspaceId === second.id ? second : first, [stored]),
  );
  host = await startSettingsHost({
    api: {
      mcp: {
        listWorkspaces: async () => ({
          workspaces: [...workspaces],
          providers: [providerFixture()],
          issues: [],
        }),
        listServers,
        upsertServer,
        removeServer,
      },
    },
  });
  host.addMachine(STUDIO, "Studio", "owner");
  const agents = host.openPage(pageOf("machine-agents", { environmentId: STUDIO }));
  await vi.waitFor(() => expect(agents.ids()).toContain("mcp.server.codex:home.github"));
  return { agents, upsertServer, removeServer, listServers };
}

const editorOf = (itemId?: string, workspaceId: string = first.id) =>
  pageOf("machine-mcp-server", {
    environmentId: STUDIO,
    instanceId: workspaceId,
    ...(itemId === undefined ? {} : { itemId }),
  });
const typed = (text: string) => ({ kind: "text" as const, text });
const entered = (...texts: ReadonlyArray<string>) => ({
  kind: "prompt" as const,
  texts,
  isOn: false,
});

describe("the MCP server editor", () => {
  it("adds a server, and never shows a value that was typed as a secret", async () => {
    const { agents, upsertServer } = await start();
    const target = agents.row("mcp.add").control;
    expect(target).toMatchObject({ kind: "open", target: { page: "machine-mcp-server" } });
    const reference = editorOf();
    const editor = host.openPage(reference);
    expect(editor.read().state.leaving).toBeNull();

    // The first letter counts as something to lose; what is missing is said at Save.
    await host.change(reference, "name", typed("files"));
    expect(editor.read().state.leaving).not.toBeNull();
    await expect(host.tap(reference, "action")).resolves.toMatchObject({
      error: { code: "failed", message: "Enter the command that starts the server." },
    });
    await host.change(reference, "command", typed("npx"));
    await host.change(reference, "argsText", typed("-y\nserver"));
    await expect(
      host.change(reference, "add-secret.env", entered("A=B", "x")),
    ).resolves.toMatchObject({ error: { message: "A name cannot contain = or a line break." } });
    await host.change(reference, "add-secret.env", entered("API_TOKEN", "s3cret"));
    expect(editor.row("secret.env.API_TOKEN").value).toBe("New value");
    expect(JSON.stringify(editor.read())).not.toContain("s3cret");

    await expect(host.tap(reference, "action")).resolves.toMatchObject({ value: { isDone: true } });
    expect(upsertServer).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: first.id,
        name: "files",
        config: expect.objectContaining({
          command: "npx",
          args: ["-y", "server"],
          env: { API_TOKEN: "s3cret" },
        }),
      }),
    );
    // Neither a question nor the value is left for the moment until the sheet is gone.
    expect(editor.read().state.leaving).toBeNull();
    expect(editor.ids()).not.toContain("secret.env.API_TOKEN");
  });

  it("does not put a new server over one of that name", async () => {
    const { upsertServer } = await start();
    const reference = editorOf();
    host.openPage(reference);
    await host.change(reference, "name", typed("github"));
    await host.change(reference, "command", typed("npx"));
    await expect(host.tap(reference, "action")).resolves.toMatchObject({
      error: { message: expect.stringContaining("already has a server") },
    });
    expect(upsertServer).not.toHaveBeenCalled();
  });

  it("does not add a server while the machine cannot say which names are taken", async () => {
    const { upsertServer, listServers } = await start();
    const reference = editorOf();
    host.openPage(reference);
    await host.change(reference, "name", typed("files"));
    await host.change(reference, "command", typed("npx"));
    listServers.mockRejectedValueOnce(new Error("Its file cannot be read."));
    await expect(host.tap(reference, "action")).resolves.toMatchObject({
      error: { message: "Its file cannot be read." },
    });
    expect(upsertServer).not.toHaveBeenCalled();

    // One that somebody else added since this phone last looked counts too.
    listServers.mockResolvedValueOnce(
      serversFixture(first, [stored, serverFixture({ name: "files" as McpServerName })]),
    );
    await expect(host.tap(reference, "action")).resolves.toMatchObject({
      error: { message: expect.stringContaining("already has a server") },
    });
    expect(upsertServer).not.toHaveBeenCalled();
  });

  it("keeps a stored secret unless it is replaced or cleared", async () => {
    const { upsertServer } = await start();
    const reference = editorOf("github");
    const editor = host.openPage(reference);
    await vi.waitFor(() => expect(editor.row("secret.env.GITHUB_TOKEN").value).toBe("Set"));
    expect(editor.read().state.action?.isEnabled).toBe(false);

    await host.tap(reference, "secret.env.GITHUB_TOKEN");
    expect(editor.row("secret.env.GITHUB_TOKEN").value).toBe("Clears on save");
    await host.tap(reference, "secret.env.GITHUB_TOKEN");
    expect(editor.row("secret.env.GITHUB_TOKEN").value).toBe("Set");

    await host.change(reference, "required", { kind: "switch", isOn: true });
    await host.tap(reference, "action");
    expect(upsertServer).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({ required: true, env: {} }),
        secretMutations: { "env.GITHUB_TOKEN": { action: "retain" } },
      }),
    );
  });

  it("keeps what was entered while the machine is away, and saves it for the agent it was for", async () => {
    const { agents, upsertServer } = await start();
    await host.change(pageOf("machine-agents", { environmentId: STUDIO }), "mcp.agent", {
      kind: "choose",
      choice: second.id,
    });
    await vi.waitFor(() => expect(agents.ids()).toContain("mcp.server.codex:work.github"));
    const reference = editorOf(undefined, second.id);
    const editor = host.openPage(reference);
    await host.change(reference, "name", typed("files"));
    await host.change(reference, "command", typed("npx"));

    host.setConnected(STUDIO, false);
    await vi.waitFor(() => expect(editor.ids()).toContain("why"));
    expect(editor.row("name").control).toMatchObject({ text: "files" });
    expect(editor.read().state.action?.isEnabled).toBe(false);

    host.setConnected(STUDIO, true);
    await vi.waitFor(() => expect(editor.read().state.action?.isEnabled).toBe(true));
    await host.tap(reference, "action");
    expect(upsertServer).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: second.id }));
  });

  it("writes nothing when the machine no longer has the agent it was opened for", async () => {
    const { upsertServer, listServers } = await start();
    const reference = editorOf("github", second.id);
    const editor = host.openPage(reference);
    await vi.waitFor(() => expect(editor.ids()).toContain("remove"));
    await host.change(reference, "command", typed("npx"));
    // The connection is replaced while the form is open, and only the first agent is left.
    workspaces.splice(1);
    listServers.mockClear();
    host.setConnected(STUDIO, false);
    host.setConnected(STUDIO, true);
    await vi.waitFor(() => expect(listServers).toHaveBeenCalled());
    await expect(host.tap(reference, "action")).resolves.toHaveProperty("error");
    expect(upsertServer).not.toHaveBeenCalled();
  });

  it("removes a server after a question, and says when it is gone", async () => {
    const { removeServer } = await start();
    const reference = editorOf("github");
    const editor = host.openPage(reference);
    await vi.waitFor(() => expect(editor.ids()).toContain("remove"));
    expect(editor.row("remove").confirm?.title).toBe("Remove github?");
    await expect(host.tap(reference, "remove")).resolves.toMatchObject({ value: { isDone: true } });
    expect(removeServer).toHaveBeenCalledWith({
      workspaceId: first.id,
      name: "github" as McpServerName,
    });

    const gone = host.openPage(editorOf("missing"));
    await vi.waitFor(() =>
      expect(gone.row("gone").label).toBe("This server is no longer in the configuration."),
    );
  });
});
