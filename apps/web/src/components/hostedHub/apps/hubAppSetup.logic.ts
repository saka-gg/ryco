// How each assistant adds this Hub: links, commands and steps, as functions of the address. Kept
// apart from the panel so the exact strings a person copies are pinned by a test.

import type { HubAppsTranslator } from "../../../hostedHub/hubApps";

export type HubAppAssistant =
  | "claude"
  | "chatgpt"
  | "claude-code"
  | "codex"
  | "cursor"
  | "vscode"
  | "other"
  | "token";

export interface HubAppSetupStep {
  readonly text: string;
  /** Shown under the step to copy: a command, or the address itself. `label` is the button's. */
  readonly copy?: { readonly label: string; readonly value: string };
}

export interface HubAppSetup {
  readonly id: HubAppAssistant;
  readonly name: string;
  readonly brand: "claude" | "chatgpt" | "cursor" | "vscode" | null;
  readonly icon: "app" | "terminal" | "token";
  /** Opens the assistant with the address already filled in, where it has such a link. */
  readonly link: { readonly label: string; readonly href: string; readonly newTab: boolean } | null;
  readonly steps: ReadonlyArray<HubAppSetupStep>;
  readonly note?: string;
}

export const HUB_APP_SERVER_NAME = "ryco";

/** Claude on the web opens its connector dialog with the name and address filled in. */
export function claudeConnectorLink(mcpUrl: string): string {
  const url = new URL("https://claude.ai/customize/connectors");
  url.searchParams.set("modal", "add-custom-connector");
  url.searchParams.set("connectorName", "Ryco");
  url.searchParams.set("connectorUrl", mcpUrl);
  return url.toString();
}

export function cursorInstallLink(mcpUrl: string): string {
  const config = btoa(JSON.stringify({ url: mcpUrl }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${HUB_APP_SERVER_NAME}&config=${encodeURIComponent(config)}`;
}

export function vscodeInstallLink(mcpUrl: string): string {
  const server = { name: HUB_APP_SERVER_NAME, type: "http", url: mcpUrl };
  return `vscode:mcp/install?${encodeURIComponent(JSON.stringify(server))}`;
}

/** What an app without OAuth is configured with. The token travels in a header, never in the URL. */
export function hubAppTokenConfig(mcpUrl: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [HUB_APP_SERVER_NAME]: {
          type: "http",
          url: mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}

export function hubAppSetups(t: HubAppsTranslator, mcpUrl: string): ReadonlyArray<HubAppSetup> {
  const address = { label: t("copy.address"), value: mcpUrl };
  const command = (value: string) => ({ label: t("copy.command"), value });
  const editorSteps = (app: string) => [
    { text: t("setup.editor.open", { app }) },
    { text: t("setup.editor.signIn", { app }) },
  ];
  return [
    {
      id: "claude",
      name: "Claude",
      brand: "claude",
      icon: "app",
      link: {
        label: t("setup.addTo", { app: "Claude" }),
        href: claudeConnectorLink(mcpUrl),
        newTab: true,
      },
      steps: [{ text: t("setup.claude.open") }, { text: t("setup.claude.connect") }],
      note: t("setup.claude.note"),
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      brand: "chatgpt",
      icon: "app",
      link: null,
      steps: [
        { text: t("setup.chatgpt.open") },
        { text: t("setup.chatgpt.paste"), copy: address },
        { text: t("setup.chatgpt.signIn") },
      ],
      note: t("setup.chatgpt.note"),
    },
    {
      id: "claude-code",
      name: "Claude Code",
      brand: "claude",
      icon: "terminal",
      link: null,
      steps: [
        {
          text: t("setup.claudeCode.run"),
          copy: command(`claude mcp add --transport http ${HUB_APP_SERVER_NAME} ${mcpUrl}`),
        },
        { text: t("setup.claudeCode.signIn") },
      ],
    },
    {
      id: "codex",
      name: "Codex",
      brand: "chatgpt",
      icon: "terminal",
      link: null,
      steps: [
        {
          text: t("setup.codex.add"),
          copy: command(`codex mcp add ${HUB_APP_SERVER_NAME} --url ${mcpUrl}`),
        },
        {
          text: t("setup.codex.signIn"),
          copy: command(`codex mcp login ${HUB_APP_SERVER_NAME}`),
        },
      ],
    },
    {
      id: "cursor",
      name: "Cursor",
      brand: "cursor",
      icon: "app",
      link: {
        label: t("setup.addTo", { app: "Cursor" }),
        href: cursorInstallLink(mcpUrl),
        newTab: false,
      },
      steps: editorSteps("Cursor"),
    },
    {
      id: "vscode",
      name: "VS Code",
      brand: "vscode",
      icon: "app",
      link: {
        label: t("setup.addTo", { app: "VS Code" }),
        href: vscodeInstallLink(mcpUrl),
        newTab: false,
      },
      steps: editorSteps("VS Code"),
    },
    {
      id: "other",
      name: t("setup.other"),
      brand: null,
      icon: "app",
      link: null,
      steps: [
        { text: t("setup.other.add"), copy: address },
        { text: t("setup.other.oauth") },
        { text: t("setup.other.signIn") },
      ],
    },
    {
      id: "token",
      name: t("common.accessToken"),
      brand: null,
      icon: "token",
      link: null,
      steps: [{ text: t("setup.token.create") }, { text: t("setup.token.send"), copy: address }],
    },
  ];
}
