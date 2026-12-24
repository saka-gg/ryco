import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { cuaRequest, type CuaReply } from "@ryco/shared/cuaDriverProtocol";
import release from "./cuaObserverRelease.json" with { type: "json" };

// Only stateless reads can cross engines. AX references, browser sessions,
// keyboard focus diagnostics and input epochs belong to the guarded driver.
const reads = new Set([
  "list_apps",
  "list_windows",
  "get_screen_size",
  "get_desktop_state",
  "get_cursor_position",
]);
export function observerSupports(name: string, args: object): boolean {
  return reads.has(name) && Object.keys(args).length === 0;
}

type Launch = (args: string[], home: string) => ChildProcess;
export class CuaObserver {
  private child?: ChildProcess;
  private closed = false;
  private readonly socket: string;
  readonly ready: Promise<boolean>;

  constructor(directory: string, launch: Launch) {
    const id = randomUUID().slice(0, 8);
    this.socket = join(directory, "o-" + id + ".sock");
    this.ready = this.start(directory, id, launch).catch(() => {
      this.close();
      return false;
    });
  }

  private async start(directory: string, id: string, launch: Launch): Promise<boolean> {
    const policy = join(directory, "reads-" + id + ".yaml");
    await writeFile(
      policy,
      "version: 3\nallow:\n  tools: [" +
        [...reads].join(", ") +
        "]\nresources:\n  desktop:\n    display: true\n",
      {
        mode: 0o600,
        flag: "wx",
      },
    );
    if (this.closed) return false;
    const child = launch(
      [
        "serve",
        "--embedded",
        "--socket",
        this.socket,
        "--no-overlay",
        "--no-automation-prompts",
        "--permission-mode",
        "standard",
        "--capability-manifest",
        policy,
        "--approve-capability-manifest",
      ],
      join(directory, "observer-" + id),
    );
    this.child = child;
    child.stderr?.resume();
    child.stdin?.on("error", () => this.close());
    child.once("error", () => this.close());
    child.once("exit", () => this.close());
    for (let attempt = 0; attempt < 40 && !this.closed; attempt++) {
      const metadata = await cuaRequest<CuaReply>(
        this.socket,
        { method: "metadata" },
        { timeoutMs: 150 },
      ).catch(() => undefined);
      if (metadata) {
        if (
          !metadata.ok ||
          !child.pid ||
          metadata.result?.pid !== child.pid ||
          metadata.result?.embedded !== true ||
          metadata.result.driver_version !== release.version
        )
          throw new Error("Unexpected Cua observer identity");
        return !this.closed;
      }
      await delay(50);
    }
    this.close();
    return false;
  }

  async endpoint(): Promise<string | undefined> {
    return (await this.ready) && !this.closed ? this.socket : undefined;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    if (!child) return;
    child.stdin?.end();
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
      timer.unref();
      child.once("exit", () => clearTimeout(timer));
    }
  }
}
