import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import release from "../cuaObserverRelease.json" with { type: "json" };

type Message = Record<string, unknown>;
type Launch = (
  command: string,
  args: string[],
  options: { stdio: "pipe"; env: NodeJS.ProcessEnv },
) => ChildProcess;
function object(value: unknown): Message {
  if (!value || Array.isArray(value) || typeof value !== "object")
    throw new Error("Invalid Cua MCP reply.");
  return value as Message;
}

// One private stdio process per task. The driver owns its window references,
// browser, standard authorization policy and action implementations throughout.
// No provider-supplied command, environment, protocol method or launch options.
export class OriginalCua {
  private readonly child: ChildProcess;
  private readonly home = mkdtempSync(join(tmpdir(), "ryco-cua-"));
  private buffer = "";
  private id = 0;
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private pending?: {
    resolve: (value: Message) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  };
  readonly catalog: Promise<Message[]>;

  constructor(binary: string, signal: AbortSignal, spawn: Launch = nodeSpawn) {
    const env: NodeJS.ProcessEnv = {
      CUA_DRIVER_RS_HOME: this.home,
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "0",
      CUA_DRIVER_RS_UPDATE_CHECK: "0",
      DO_NOT_TRACK: "1",
    };
    for (const key of [
      "HOME",
      "USER",
      "LOGNAME",
      "LANG",
      "PATH",
      "TMPDIR",
      "DISPLAY",
      "XAUTHORITY",
      "__CF_USER_TEXT_ENCODING",
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    try {
      this.child = spawn(binary, ["mcp", "--direct", "--legacy-mcp"], { stdio: "pipe", env });
    } catch (error) {
      this.cleanup();
      throw error;
    }
    this.child.stderr?.resume();
    this.child.stdout?.setEncoding("utf8");
    this.child.stdout?.on("data", (chunk: string) => this.receive(chunk));
    const close = () => this.close();
    for (const stream of [this.child.stdin, this.child.stdout, this.child.stderr])
      stream?.on("error", close);
    this.child.once("error", close);
    this.child.once("close", () => {
      signal.removeEventListener("abort", close);
      this.close();
      this.cleanup();
    });
    signal.addEventListener("abort", close, { once: true });
    if (signal.aborted) this.close();
    this.catalog = this.initialize().catch((error: unknown) => {
      this.close();
      throw error;
    });
  }

  private cleanup() {
    try {
      rmSync(this.home, { recursive: true, force: true });
    } catch {
      /* OS temporary directory */
    }
  }

  private async initialize() {
    const init = await this.request({
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "ryco", version: "1" },
      },
    });
    const server = object(init.serverInfo);
    if (server.name !== "cua-driver" || server.version !== release.version)
      throw new Error("Unexpected Cua MCP identity.");
    this.child.stdin?.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
    );
    const result = await this.request({ method: "tools/list", params: {} });
    if (!Array.isArray(result.tools) || !result.tools.length || result.nextCursor)
      throw new Error("Incomplete Cua tool list.");
    return result.tools.map((item: unknown) => {
      const tool = object(item);
      if (
        typeof tool.name !== "string" ||
        !/^[a-z][a-z0-9_]{0,80}$/.test(tool.name) ||
        typeof tool.description !== "string"
      )
        throw new Error("Invalid Cua tool.");
      object(tool.inputSchema);
      return tool;
    });
  }

  private receive(chunk: string) {
    if (this.closed) return;
    this.buffer += chunk;
    if (this.buffer.length > 32 * 1024 * 1024) return this.close();
    let end: number;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      try {
        const response = object(JSON.parse(line));
        if (response.id === undefined && typeof response.method === "string") continue;
        if (!this.pending || response.id !== this.id || response.jsonrpc !== "2.0")
          return this.close();
        const result = object(response.result);
        clearTimeout(this.pending.timer);
        this.pending.resolve(result);
        delete this.pending;
      } catch {
        this.close();
        return;
      }
    }
  }

  private request(request: { method: string; params: Message }, timeout = 12000): Promise<Message> {
    if (this.closed || this.pending || !this.child.stdin?.writable)
      throw new Error("Cua task closed or busy.");
    const body = JSON.stringify({ jsonrpc: "2.0", id: ++this.id, ...request }) + "\n";
    return new Promise((resolve, reject) => {
      this.pending = {
        resolve,
        reject,
        timer: setTimeout(() => this.close(), timeout),
      };
      this.child.stdin?.write(body);
    });
  }

  async call(name: string, args: Message) {
    if (!(await this.catalog).some((tool) => tool.name === name))
      throw new Error("Unknown Cua MCP tool.");
    const call = this.tail.then(() =>
      this.request({ method: "tools/call", params: { name, arguments: args } }, 90000),
    );
    this.tail = call.then(
      () => undefined,
      () => undefined,
    );
    return call;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error("Cua task ended. Check the last action before retrying."));
      delete this.pending;
    }
    this.child.stdin?.end();
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill("SIGTERM");
      const timer = setTimeout(() => this.child.kill("SIGKILL"), 1500);
      timer.unref();
      this.child.once("close", () => clearTimeout(timer));
    }
  }
}

// A live tap needs the driver's exact window identity. Never infer one from
// tool arguments, a browser page, or text in an MCP response.
export function originalPreview(name: string, result: Message) {
  if (
    result.isError ||
    !["get_window_state", "get_browser_state", "page", "get_desktop_state"].includes(name)
  )
    return null;
  const state = result.structuredContent;
  let window: { pid: number; windowId: number } | undefined;
  if (name === "get_window_state" && state && typeof state === "object" && !Array.isArray(state)) {
    const { pid, window_id, screenshot_frame_valid } = object(state);
    if (screenshot_frame_valid !== false && validId(pid) && validId(window_id))
      window = { pid, windowId: window_id };
  }
  const frame = Array.isArray(result.content) ? result.content.find(isPreviewImage) : undefined;
  if (!window && !frame && name !== "get_window_state" && name !== "get_browser_state") return null;
  const browser = name === "get_browser_state" || name === "page";
  return {
    window,
    frame,
    targetId: window ? `cua:${window.pid}:${window.windowId}` : `snapshot:${name}`,
    label: browser ? "Browser" : "Computer",
  };
}
function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 0xffffffff;
}

function isPreviewImage(
  value: unknown,
): value is { type: "image"; mimeType: "image/jpeg" | "image/png"; data: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { type, mimeType, data } = object(value);
  return (
    type === "image" &&
    (mimeType === "image/png" || mimeType === "image/jpeg") &&
    typeof data === "string" &&
    data.length > 0 &&
    data.length <= 6 * 1024 * 1024
  );
}
