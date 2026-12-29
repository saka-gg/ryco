import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { describe, expect, it } from "vite-plus/test";

import {
  claudeConnectorLink,
  cursorInstallLink,
  hubAppSetups,
  hubAppTokenConfig,
  vscodeInstallLink,
} from "./hubAppSetup.logic";

const MCP_URL = "https://hub.example.com/mcp";
const t = sourceTranslator(hubAppsMessages);

describe("connecting an assistant", () => {
  it("fills the address into each assistant that has a link", () => {
    const claude = new URL(claudeConnectorLink(MCP_URL));
    expect(claude.origin + claude.pathname).toBe("https://claude.ai/customize/connectors");
    expect(Object.fromEntries(claude.searchParams)).toEqual({
      modal: "add-custom-connector",
      connectorName: "Ryco",
      connectorUrl: MCP_URL,
    });

    const cursor = new URL(cursorInstallLink(MCP_URL));
    expect(`${cursor.protocol}//${cursor.host}${cursor.pathname}`).toBe(
      "cursor://anysphere.cursor-deeplink/mcp/install",
    );
    expect(cursor.searchParams.get("name")).toBe("ryco");
    expect(JSON.parse(atob(cursor.searchParams.get("config")!))).toEqual({ url: MCP_URL });

    const [scheme, payload] = vscodeInstallLink(MCP_URL).split("?");
    expect(scheme).toBe("vscode:mcp/install");
    expect(JSON.parse(decodeURIComponent(payload!))).toEqual({
      name: "ryco",
      type: "http",
      url: MCP_URL,
    });
  });

  it("gives the exact commands of the terminal agents", () => {
    const commands = hubAppSetups(t, MCP_URL).flatMap((setup) =>
      setup.steps.flatMap((step) => (step.copy?.label === "Copy command" ? [step.copy.value] : [])),
    );
    expect(commands).toEqual([
      "claude mcp add --transport http ryco https://hub.example.com/mcp",
      "codex mcp add ryco --url https://hub.example.com/mcp",
      "codex mcp login ryco",
    ]);
  });

  it("starts with Claude, and gives every assistant steps of its own", () => {
    const setups = hubAppSetups(t, MCP_URL);
    expect(setups[0]?.id).toBe("claude");
    expect(new Set(setups.map((setup) => setup.id)).size).toBe(setups.length);
    for (const setup of setups) expect(setup.steps.length, setup.id).toBeGreaterThan(0);
  });

  it("sends a token in a header, never in the address", () => {
    const config = JSON.parse(hubAppTokenConfig(MCP_URL, "secret-token"));
    expect(config).toEqual({
      mcpServers: {
        ryco: {
          type: "http",
          url: MCP_URL,
          headers: { Authorization: "Bearer secret-token" },
        },
      },
    });
  });
});
