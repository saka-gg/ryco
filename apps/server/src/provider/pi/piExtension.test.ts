import { mkdtemp, mkdir, symlink } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { PI_APPROVAL_MARKER, PI_EXTENSION_SOURCE, PI_RUNTIME_MODE_ENV } from "./piExtension.ts";

type ToolCallHandler = (
  event: { readonly toolName: string; readonly toolCallId: string; readonly input: unknown },
  ctx: {
    readonly cwd: string;
    readonly signal?: AbortSignal;
    readonly ui: { confirm: (title: string, message: string) => Promise<boolean> };
  },
) => Promise<{ block: true; reason: string } | undefined>;

let register: (pi: unknown) => void;
let workspace: string;

beforeAll(async () => {
  const url = `data:text/javascript;base64,${Buffer.from(PI_EXTENSION_SOURCE).toString("base64")}`;
  register = ((await import(/* @vite-ignore */ url)) as { default: (pi: unknown) => void }).default;
  workspace = await mkdtemp(path.join(os.tmpdir(), "ryco-pi-ext-"));
  await mkdir(path.join(workspace, "src"));
  await symlink(os.tmpdir(), path.join(workspace, "escape"));
});

afterEach(() => {
  delete process.env[PI_RUNTIME_MODE_ENV];
});

/** Loads the extension into a fake Pi and runs one tool call through its hook. */
async function toolCall(
  mode: string | undefined,
  toolName: string,
  input: unknown,
  answer = false,
  source = "builtin",
) {
  if (mode !== undefined) process.env[PI_RUNTIME_MODE_ENV] = mode;
  let handler: ToolCallHandler | undefined;
  register({
    on: (event: string, fn: ToolCallHandler) => {
      if (event === "tool_call") handler = fn;
    },
    getAllTools: () => [{ name: toolName, sourceInfo: { source } }],
  });
  const asked: Array<{ title: string; message: string }> = [];
  const result = await handler!(
    { toolName, toolCallId: "call_1", input },
    {
      cwd: workspace,
      ui: {
        confirm: async (title, message) => {
          asked.push({ title, message });
          return answer;
        },
      },
    },
  );
  return { result, asked };
}

describe("Ryco's Pi extension", () => {
  it("asks nothing in full access, and treats a missing mode as full access", async () => {
    expect(await toolCall("full-access", "bash", { command: "rm -rf /" })).toEqual({
      result: undefined,
      asked: [],
    });
    expect((await toolCall(undefined, "bash", { command: "ls" })).asked).toEqual([]);
  });

  it("asks before bash, with the marker the adapter looks for, and blocks a refusal", async () => {
    const { result, asked } = await toolCall("approval-required", "bash", { command: "ls" });
    expect(asked[0]?.title).toBe("Allow bash?");
    expect(JSON.parse(asked[0]!.message)).toEqual({
      marker: PI_APPROVAL_MARKER,
      toolName: "bash",
      toolCallId: "call_1",
      input: '{"command":"ls"}',
    });
    expect(result).toEqual({ block: true, reason: "Declined in Ryco: bash did not run." });
    expect((await toolCall("approval-required", "bash", { command: "ls" }, true)).result).toBe(
      undefined,
    );
  });

  it("lets Pi's own read-only tools run, but not a same-named tool from elsewhere", async () => {
    expect((await toolCall("approval-required", "read", { path: "a" })).asked).toEqual([]);
    expect(
      (await toolCall("approval-required", "read", { path: "a" }, false, "extension")).asked,
    ).toHaveLength(1);
  });

  it("auto-accepts edits inside the workspace only", async () => {
    expect((await toolCall("auto-accept-edits", "write", { path: "src/a.ts" })).asked).toEqual([]);
    expect((await toolCall("auto-accept-edits", "edit", { path: "@src/new/b.ts" })).asked).toEqual(
      [],
    );
    expect(
      (await toolCall("auto-accept-edits", "write", { path: "../outside.ts" })).asked,
    ).toHaveLength(1);
    expect(
      (await toolCall("auto-accept-edits", "write", { path: "escape/through-link.ts" })).asked,
    ).toHaveLength(1);
    expect((await toolCall("auto-accept-edits", "write", { path: "~/x" })).asked).toHaveLength(1);
    expect((await toolCall("auto-accept-edits", "bash", { command: "ls" })).asked).toHaveLength(1);
    expect((await toolCall("approval-required", "write", { path: "src/a.ts" })).asked).toHaveLength(
      1,
    );
  });

  it("asks like approval-required in Ryco's auto mode", async () => {
    expect((await toolCall("auto", "edit", { path: "src/a.ts" })).asked).toHaveLength(1);
  });

  it("cuts long tool input", async () => {
    const { asked } = await toolCall("approval-required", "bash", { command: "x".repeat(10_000) });
    const input = (JSON.parse(asked[0]!.message) as { input: string }).input;
    expect(input.length).toBe(4_001);
    expect(input.endsWith("…")).toBe(true);
  });
});
