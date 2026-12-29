import { HTML_RENDER_AGENT_INSTRUCTIONS, HTML_RENDER_TOOL_NAME } from "@ryco/shared/htmlRender";

/**
 * When to reach for an HTML render. The tools are granted per session, so the note is
 * conditional; the long theme and layout guides stay in the tool descriptions.
 *
 * It is said once, in the host context (`agentControlHostContext`), and not again in the MCP
 * `initialize` instructions. Ryco writes the host context into the session itself for every
 * driver that gets these tools (Claude and ACP agents as the first prompt's
 * `<ryco_host_context>`, Codex as developer instructions, Copilot and Pi in the system prompt),
 * so the agent is sure to read it. Whether an agent ever sees a server's `initialize`
 * instructions is up to its MCP client, and one that shows both read this paragraph twice.
 */
export const AGENT_CONTROL_HTML_RENDER_INSTRUCTIONS = `Visual replies (when ${HTML_RENDER_TOOL_NAME} is available): ${HTML_RENDER_AGENT_INSTRUCTIONS}`;
