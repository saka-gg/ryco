// How each assistant adds this Hub: links, commands and steps, as functions of the address. Kept
// apart from the panel so the exact strings a person copies are pinned by a test.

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
  /** Shown under the step to copy: a command, or the address itself. */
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

export function hubAppSetups(mcpUrl: string): ReadonlyArray<HubAppSetup> {
  const address = { label: "Address", value: mcpUrl };
  return [
    {
      id: "claude",
      name: "Claude",
      brand: "claude",
      icon: "app",
      link: { label: "Add to Claude", href: claudeConnectorLink(mcpUrl), newTab: true },
      steps: [
        { text: "Open Claude with this address filled in, and add the connector." },
        { text: "Press Connect there. Claude opens this Hub, where you choose what it may do." },
      ],
      note: "On a work plan, an admin may have to allow custom connectors first.",
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      brand: "chatgpt",
      icon: "app",
      link: null,
      steps: [
        { text: "In ChatGPT, open Plugins, press + and choose Add custom MCP server." },
        { text: "Paste this address and choose OAuth.", copy: address },
        { text: "Sign in when ChatGPT opens this Hub, and choose what it may do." },
      ],
      note: "If you don't see it, your plan or workspace may not allow custom MCP servers.",
    },
    {
      id: "claude-code",
      name: "Claude Code",
      brand: "claude",
      icon: "terminal",
      link: null,
      steps: [
        {
          text: "Run this in a terminal.",
          copy: {
            label: "Command",
            value: `claude mcp add --transport http ${HUB_APP_SERVER_NAME} ${mcpUrl}`,
          },
        },
        { text: "In Claude Code, run /mcp, pick ryco and sign in." },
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
          text: "Add the server in a terminal.",
          copy: { label: "Command", value: `codex mcp add ${HUB_APP_SERVER_NAME} --url ${mcpUrl}` },
        },
        {
          text: "Then sign in.",
          copy: { label: "Command", value: `codex mcp login ${HUB_APP_SERVER_NAME}` },
        },
      ],
    },
    {
      id: "cursor",
      name: "Cursor",
      brand: "cursor",
      icon: "app",
      link: { label: "Add to Cursor", href: cursorInstallLink(mcpUrl), newTab: false },
      steps: [
        { text: "Open Cursor with this server filled in, and install it." },
        { text: "Sign in when Cursor asks. It opens this Hub, where you choose what it may do." },
      ],
    },
    {
      id: "vscode",
      name: "VS Code",
      brand: "vscode",
      icon: "app",
      link: { label: "Add to VS Code", href: vscodeInstallLink(mcpUrl), newTab: false },
      steps: [
        { text: "Open VS Code with this server filled in, and install it." },
        { text: "Sign in when VS Code asks. It opens this Hub, where you choose what it may do." },
      ],
    },
    {
      id: "other",
      name: "Other app",
      brand: null,
      icon: "app",
      link: null,
      steps: [
        { text: "Add a remote MCP server with this address.", copy: address },
        {
          text: "Choose OAuth if it asks how to sign in. There is no client id or secret to fill in.",
        },
        { text: "Sign in when the app opens this Hub, and choose what it may do." },
      ],
    },
    {
      id: "token",
      name: "Access token",
      brand: null,
      icon: "token",
      link: null,
      steps: [
        { text: "For an app that cannot sign in. Create a token and choose what it may do." },
        { text: "Send it to this address as Authorization: Bearer.", copy: address },
      ],
    },
  ];
}
