import { i18n } from "@ryco/client-runtime/i18n";
import { settingsPluginsMessages } from "@ryco/client-runtime/i18n/messages/settingsPlugins";
import {
  createEmptyMcpServerForm,
  formFromMcpServer,
  mcpServerFormProblem,
  setMcpFormSecretValue,
  type McpSecretKind,
  type McpServerFormState,
} from "@ryco/client-runtime/state/settings/mcpServers";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import { mustWork, type MachineAgents } from "../machineAgents.ts";
import { machineText } from "../machineSettings.ts";
import { buildMcpSectionView } from "../model/agentsModel.ts";
import {
  applyMcpSecretAction,
  mcpSecretEntryProblem,
  mcpSecretRows,
  SECRET_ACTION,
  type McpSecretRowView,
} from "../model/mcpServerEditorModel.ts";
import {
  buttonRow,
  leaveForm,
  menuRow,
  noteRow,
  plainRow,
  promptField,
  promptRow,
  switchRow,
  textRow,
  type PageReference,
  type PageRow,
  type SettingsPage,
} from "../page.ts";

const TRANSPORTS = { stdio: "Stdio", http: "HTTP" } as const;

type TextKey = {
  [Key in keyof McpServerFormState]: McpServerFormState[Key] extends string ? Key : never;
}[keyof McpServerFormState];

/**
 * Adds an MCP server to an agent's own configuration (`instanceId` names it), or changes the one
 * called `itemId`. What is entered stays here until Save. Secrets are write-only: the machine says
 * only which names hold a value, and one that was typed shows as "New value" and nowhere else.
 */
export function machineMcpServerPage(
  agents: MachineAgents,
  { instanceId: workspaceId, itemId: serverName }: PageReference,
): SettingsPage {
  const { machine } = agents;
  const isNew = serverName === undefined;
  const draft = createCell<McpServerFormState | null>(isNew ? createEmptyMcpServerForm() : null);
  const isSaving = createCell(false);
  let opened = draft.read();

  const texts = () => i18n.translator(i18n.getSnapshot(), settingsPluginsMessages);
  const edit = (change: (form: McpServerFormState) => McpServerFormState) => {
    const form = draft.read();
    if (form !== null) draft.write(change(form));
  };

  /** The agent this was opened for, also after a new connection began with the first one. */
  const mcp = () => agents.controller().getSnapshot().mcp;
  const workspace = () => mcp().workspaces.find(({ id }) => id === workspaceId) ?? null;
  const servers = () => (mcp().selectedWorkspaceId === workspaceId ? mcp().servers : null);
  const select = async () => {
    const chosen = workspace();
    if (chosen === null) throw new Error(machineText()("agents.editor.workspaceGone"));
    await agents.controller().selectWorkspace(chosen.id);
  };
  /** A new connection starts with the machine's first agent: nothing is written to that one. */
  const checkSelected = () => {
    if (mcp().selectedWorkspaceId !== workspaceId)
      throw new Error(machineText()("agents.editor.workspaceGone"));
  };
  const view = () =>
    buildMcpSectionView(
      {
        state: { ...mcp(), selectedWorkspaceId: workspace()?.id ?? null },
        editable: machine.read().editable,
      },
      machineText(),
    );

  /** Takes the server as the machine has it, once; what is entered afterwards is the person's. */
  const follow = () => {
    if (draft.read() !== null) return;
    const chosen = workspace();
    if (chosen !== null && mcp().selectedWorkspaceId !== chosen.id) {
      void agents.controller().selectWorkspace(chosen.id);
      return;
    }
    const server = servers()?.servers.find(({ name }) => name === serverName);
    if (server === undefined) return;
    opened = formFromMcpServer(server);
    draft.write(opened);
  };

  /** Nothing is left to ask about, and what was typed as a secret does not outlive the change. */
  const finish = () => {
    const form = draft.read();
    if (form === null) return;
    opened = { ...form, envText: "", httpHeadersText: "" };
    draft.write(opened);
  };

  const save = async () => {
    const form = draft.read();
    const t = machineText();
    if (form === null || isSaving.read()) return;
    const problem = mcpServerFormProblem(form);
    if (problem !== null) throw new Error(t(`agents.editor.problem.${problem}`));
    isSaving.write(true);
    try {
      await select();
      if (isNew) {
        // Saving over a server of that name would replace it and keep its secrets, so the names
        // have to be known as they are now.
        await mustWork(agents.controller().refreshServers());
        const known = servers();
        if (known === null) throw new Error(t("agents.editor.workspaceGone"));
        if (known.servers.some(({ name }) => name === form.name.trim())) {
          throw new Error(t("agents.editor.problem.taken", { provider: view().providerName }));
        }
      }
      checkSelected();
      await mustWork(agents.controller().saveServer(form));
    } finally {
      isSaving.write(false);
    }
    finish();
    return "done" as const;
  };

  const enterSecret = (kind: McpSecretKind, key: string, value: string) => {
    const problem = mcpSecretEntryProblem(key, value, machineText());
    if (problem !== null) throw new Error(problem);
    edit((form) => setMcpFormSecretValue(form, kind, key, value));
  };

  const secretRow = (row: McpSecretRowView): PageRow => {
    const t = machineText();
    const other = row.actions.find(({ id }) => id !== SECRET_ACTION.replace);
    return promptRow({
      id: `secret.${row.id}`,
      label: row.key,
      detail: row.kindLabel,
      value: row.value,
      title: row.key,
      message: t("agents.secret.replaceMessage"),
      fields: [promptField({ id: "value", label: t("agents.secret.value"), isSecret: true })],
      confirmLabel: t("provider.secret.replace"),
      submit: ([value = ""]) => enterSecret(row.kind, row.key, value),
      remove:
        other === undefined
          ? null
          : {
              label: other.title,
              isDestructive: other.destructive ?? false,
              act: () => edit((form) => applyMcpSecretAction(form, row, other.id)),
            },
    });
  };

  const addSecretRow = (kind: McpSecretKind): PageRow => {
    const t = machineText();
    const title = kind === "env" ? t("agents.secret.addEnv") : t("agents.secret.addHeader");
    return promptRow({
      id: `add-secret.${kind}`,
      symbol: "plus",
      label: title,
      title,
      message:
        kind === "env" ? t("agents.secret.addEnvMessage") : t("agents.secret.addHeaderMessage"),
      fields: [
        promptField({ id: "name", label: t("agents.editor.name") }),
        promptField({ id: "value", label: t("agents.secret.value"), isSecret: true }),
      ],
      confirmLabel: t("machine.add"),
      submit: ([key = "", value = ""]) => enterSecret(kind, key, value),
    });
  };

  const field = (
    form: McpServerFormState,
    key: TextKey,
    label: string,
    options: {
      readonly placeholder?: string;
      readonly hint?: string;
      readonly isMultiline?: boolean;
      readonly keyboard?: "url" | "decimal";
    } = {},
  ): PageRow =>
    textRow({
      id: key,
      label,
      detail: options.hint,
      text: form[key],
      placeholder: options.placeholder ?? "",
      accessibilityLabel: label,
      isLive: true,
      isCode: true,
      isMultiline: options.isMultiline ?? false,
      keyboard: options.keyboard ?? "text",
      submit: (text) => edit((current) => ({ ...current, [key]: text })),
    });

  return {
    read: () => {
      const t = machineText();
      const words = texts();
      const { editable, readOnlyReason, connected, label } = machine.read();
      const title = isNew ? t("agents.mcp.add") : t("agents.editor.editTitle");
      const form = draft.read();
      const { providerName, notice, servers: rows, empty } = view();
      if (form === null) {
        const waits =
          connected &&
          servers() === null &&
          mcp().serversError === null &&
          mcp().phase !== "error" &&
          mcp().phase !== "unavailable";
        return waits
          ? { title, loading: t("agents.mcp.loadingServers"), sections: [] }
          : {
              title,
              sections: [
                {
                  id: "gone",
                  rows: [
                    noteRow(
                      "gone",
                      connected
                        ? (notice ?? (servers() === null ? empty : null) ?? t("agents.editor.gone"))
                        : t("machine.notConnectedDetail"),
                    ),
                  ],
                },
              ],
            };
      }
      const http = form.transport === "http";
      const { onePerLine, oneName } = {
        onePerLine: t("agents.editor.onePerLine"),
        oneName: t("agents.editor.oneNamePerLine"),
      };
      const isDirty = form !== opened && JSON.stringify(form) !== JSON.stringify(opened);
      const removes = rows
        .find(({ server }) => server.name === serverName)
        ?.actions.some(({ id }) => id === "remove");
      const why = connected ? readOnlyReason : t("agents.editor.away");
      return {
        title,
        intro: t("agents.editor.description", { provider: providerName }),
        action: {
          label: words("dialog.save"),
          isBusy: isSaving.read(),
          isEnabled: editable && workspace() !== null && (isNew || isDirty),
          act: save,
        },
        leaving: isDirty ? leaveForm(isNew) : null,
        sections: [
          ...(why === null ? [] : [{ id: "why", rows: [noteRow("why", why, { tone: "plain" })] }]),
          {
            id: "server",
            title: t("agents.editor.server"),
            rows: [
              isNew
                ? // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                  field(form, "name", t("agents.editor.name"), { placeholder: "github" })
                : plainRow({ id: "name", label: t("agents.editor.name"), value: form.name }),
              menuRow({
                id: "transport",
                label: words("field.transport"),
                value: TRANSPORTS[form.transport],
                choices: (["stdio", "http"] as const).map((id) => ({
                  id,
                  label: TRANSPORTS[id],
                  isSelected: form.transport === id,
                })),
                choose: (id) =>
                  edit((current) => ({ ...current, transport: id === "http" ? "http" : "stdio" })),
              }),
            ],
          },
          http
            ? {
                id: "http",
                title: TRANSPORTS.http,
                rows: [
                  field(form, "url", words("field.url"), {
                    // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                    placeholder: "https://mcp.example.com/mcp",
                    keyboard: "url",
                  }),
                  field(form, "bearerTokenEnvVar", words("field.bearerTokenEnvVar"), {
                    // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                    placeholder: "MCP_TOKEN",
                  }),
                  field(form, "envHttpHeadersText", t("agents.editor.envHeaders"), {
                    hint: t("agents.editor.envHeadersHint"),
                    // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                    placeholder: "Authorization=GITHUB_TOKEN",
                    isMultiline: true,
                  }),
                ],
              }
            : {
                id: "command",
                title: words("field.command"),
                rows: [
                  // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                  field(form, "command", words("field.command"), { placeholder: "npx" }),
                  field(form, "argsText", words("field.args"), {
                    hint: onePerLine,
                    // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                    placeholder: "-y\n@modelcontextprotocol/server-filesystem",
                    isMultiline: true,
                  }),
                  field(form, "cwd", words("field.cwd"), {
                    placeholder: words("field.cwdPlaceholder"),
                  }),
                ],
              },
          {
            id: "secrets",
            title: t("agents.secret.title"),
            footer: t("agents.secret.footer"),
            rows: [
              ...mcpSecretRows(form, t).map(secretRow),
              addSecretRow("env"),
              ...(http ? [addSecretRow("header")] : []),
            ],
          },
          {
            id: "variables",
            title: words("field.envVars"),
            rows: [
              field(form, "envVarsText", t("agents.editor.passedThrough"), {
                hint: oneName,
                // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                placeholder: "GITHUB_TOKEN\nSENTRY_AUTH_TOKEN",
                isMultiline: true,
              }),
            ],
          },
          {
            id: "state",
            rows: [
              switchRow({
                id: "enabled",
                label: words("field.enabled"),
                isOn: form.enabled,
                set: (enabled) => edit((current) => ({ ...current, enabled })),
              }),
              switchRow({
                id: "required",
                label: words("field.required"),
                detail: t("agents.editor.requiredDetail"),
                isOn: form.required,
                set: (required) => edit((current) => ({ ...current, required })),
              }),
            ],
          },
          {
            id: "advanced",
            title: t("provider.advanced"),
            rows: [
              field(form, "startupTimeoutSec", t("agents.editor.startupTimeout"), {
                placeholder: "10",
                keyboard: "decimal",
              }),
              field(form, "toolTimeoutSec", t("agents.editor.toolTimeout"), {
                placeholder: "60",
                keyboard: "decimal",
              }),
              field(form, "enabledToolsText", words("field.enabledTools"), {
                hint: t("agents.editor.enabledToolsHint"),
                isMultiline: true,
              }),
              field(form, "disabledToolsText", words("field.disabledTools"), {
                hint: onePerLine,
                isMultiline: true,
              }),
              field(form, "oauthScopesText", words("field.oauthScopes"), {
                hint: onePerLine,
                isMultiline: true,
              }),
            ],
          },
          ...(removes !== true || serverName === undefined
            ? []
            : [
                {
                  id: "remove",
                  rows: [
                    buttonRow({
                      id: "remove",
                      label: t("agents.editor.remove"),
                      isDestructive: true,
                      isEnabled: !isSaving.read(),
                      confirm: {
                        title: t("agents.mcp.removeTitle", { name: serverName }),
                        message: t("agents.mcp.removeMessage", {
                          provider: providerName,
                          machine: label,
                        }),
                        confirmLabel: t("machine.remove"),
                      },
                      act: async () => {
                        await select();
                        const server = servers()?.servers.find(({ name }) => name === serverName);
                        if (server === undefined) throw new Error(t("agents.editor.gone"));
                        await mustWork(agents.controller().removeServer(server.name));
                        finish();
                        return "done" as const;
                      },
                    }),
                  ],
                },
              ]),
        ],
      };
    },
    subscribe: (changed) => {
      const stop = subscribeAll(
        [agents.subscribe, () => agents.subscribe(follow), draft.subscribe, isSaving.subscribe],
        changed,
      );
      follow();
      return stop;
    },
  };
}
