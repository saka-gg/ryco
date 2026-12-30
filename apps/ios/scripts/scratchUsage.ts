/**
 * What the Usage tab of a scratch node shows: a CLIProxyAPI hub with two subscriptions, whose
 * limits the node reads as it would a real one's, and the transcripts of a few days' work.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as path from "node:path";

const MANAGEMENT_KEY = "scratch-node";
/** The accounts by what is used of their five hours and of their week, in percent. */
const ACCOUNTS = {
  nearly: { email: "nearly-out@example.test", used: [92, 40] },
  fresh: { email: "fresh@example.test", used: [10, 25] },
} as const;

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

function upstream(account: string, url: string): unknown {
  const { used } = ACCOUNTS[account as keyof typeof ACCOUNTS];
  if (url.endsWith("/api/oauth/usage")) {
    return {
      five_hour: { utilization: used[0], resets_at: inHours(3) },
      seven_day: { utilization: used[1], resets_at: inHours(80) },
    };
  }
  return { account: { has_claude_max: true } };
}

/** The settings that point a node at the hub, and what stops it. */
export async function startUsageHub() {
  const reply = (route: string, body: string): unknown => {
    if (route.endsWith("/credentials")) {
      return {
        files: Object.entries(ACCOUNTS).map(([id, { email }]) => ({
          ...{ auth_index: id, name: `${id}.json`, provider: "claude", email, status: "active" },
          ...{ success: 5, failed: 0, recent_requests: [], cooldowns: [] },
        })),
      };
    }
    if (route.endsWith("/api-call")) {
      const { auth_index, url } = JSON.parse(body) as { auth_index: string; url: string };
      return { status_code: 200, body: JSON.stringify(upstream(auth_index, url)) };
    }
    return {};
  };
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += String(chunk)));
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(reply(request.url ?? "", body)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    settings: {
      cliProxyHubs: {
        scratch: {
          ...{ label: "Scratch hub", url: `http://127.0.0.1:${port}` },
          ...{ managementKey: MANAGEMENT_KEY, enabled: true },
        },
      },
    },
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

/** Claude's transcripts of the last nine days, where its CLI keeps them under `claudeHome`. */
export function writeTranscripts(claudeHome: string): void {
  const folder = path.join(claudeHome, "projects/demo");
  fs.mkdirSync(folder, { recursive: true });
  const lines = Array.from({ length: 9 }, (_, day) => {
    const model = day % 3 === 0 ? "claude-opus-4-1-20250805" : "claude-sonnet-4-5-20250929";
    return JSON.stringify({
      type: "assistant",
      timestamp: inHours(-24 * day),
      sessionId: `scratch-${day}`,
      requestId: `request-${day}`,
      message: {
        ...{ id: `message-${day}`, role: "assistant", model, content: [{ type: "text" }] },
        usage: {
          input_tokens: 2_000 + 700 * day,
          cache_creation_input_tokens: 40_000,
          cache_read_input_tokens: 300_000 - 20_000 * day,
          output_tokens: 1_200 + 900 * ((day * 5) % 7),
        },
      },
    });
  });
  fs.writeFileSync(path.join(folder, "scratch.jsonl"), `${lines.join("\n")}\n`);
}

/** A finished conversation of Claude Code's own CLI, to be imported. */
export function writeConversation(claudeHome: string, cwd: string): void {
  const folder = path.join(claudeHome, "projects/conversations");
  fs.mkdirSync(folder, { recursive: true });
  const sessionId = "5c1a7c0e-0000-4000-8000-000000000001";
  const said = [
    { role: "user", content: "Plan the vegetable garden" },
    { role: "assistant", content: [{ type: "text", text: "Beans go by the fence." }] },
  ];
  const lines = said.map((message, index) =>
    JSON.stringify({
      type: message.role,
      uuid: `message-${index}`,
      parentUuid: index === 0 ? null : `message-${index - 1}`,
      sessionId,
      cwd,
      timestamp: inHours(-30 + index),
      message: { ...message, ...(message.role === "assistant" ? { stop_reason: "end_turn" } : {}) },
    }),
  );
  fs.writeFileSync(path.join(folder, `${sessionId}.jsonl`), `${lines.join("\n")}\n`);
}
