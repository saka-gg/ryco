import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { OriginalCua, originalPreview } from "./originalCua.ts";

// Exercise the stdio boundary with a real child and no desktop permissions.
function fixture(version = "0.85.0") {
  const controller = new AbortController();
  const program = `
    const input=require("node:readline").createInterface({input:process.stdin});
    input.on("line",line=>{
      const {id,method,params}=JSON.parse(line);
      if(!id)return;
      const result=method==="initialize"?{serverInfo:{name:"cua-driver",version:${JSON.stringify(version)}}}:
      method==="tools/list"?{tools:["click","scroll"].map(name=>({name,description:name,inputSchema:{type:"object"}}))}:
      {content:[{type:"text",text:JSON.stringify(params)}]};
      if(params.name==="scroll")return;
      process.stdout.write(JSON.stringify({jsonrpc:"2.0",id,result})+"\\n");
    });
  `;
  const child = spawn(process.execPath, ["-e", program], { stdio: "pipe" });
  const exit = once(child, "close");
  const driver = new OriginalCua("test", controller.signal, (command, args, options) => {
    expect(command).toBe("test");
    expect(args).toEqual(["mcp", "--direct", "--legacy-mcp"]);
    expect(options.env).not.toHaveProperty("CUA_DRIVER_PERMISSION_MODE");
    return child;
  });
  return { controller, driver, exit };
}

it("preserves upstream action arguments and rejects unlisted names", async () => {
  const { controller, driver, exit } = fixture();
  try {
    expect((await driver.catalog).map((tool) => tool.name)).toEqual(["click", "scroll"]);
    await expect(driver.call("other", {})).rejects.toThrow("Unknown");
    const args = { pid: 42, window_id: 3, x: 7, y: 21 };
    expect(await driver.call("click", args)).toEqual({
      content: [{ type: "text", text: JSON.stringify({ name: "click", arguments: args }) }],
    });
  } finally {
    controller.abort();
    await exit;
  }
});
it("closes a pending tool on Stop and never replays input", async () => {
  const { controller, driver, exit } = fixture();
  await driver.catalog;
  const pending = driver.call("scroll", { direction: "down" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  controller.abort();
  await expect(pending).rejects.toThrow("ended");
  await exit;
  await expect(driver.call("click", {})).rejects.toThrow("closed");
});
it("refuses a different binary version", async () => {
  const { driver, exit } = fixture("0.84.0");
  await expect(driver.catalog).rejects.toThrow("identity");
  await exit;
});

it("only follows exact native windows reported by successful window state calls", () => {
  const result = {
    structuredContent: { pid: 123, window_id: 456 },
    content: [{ type: "image", mimeType: "image/png", data: "YQ==" }],
  };
  expect(originalPreview("get_window_state", result)).toMatchObject({
    window: { pid: 123, windowId: 456 },
    targetId: "cua:123:456",
    frame: { mimeType: "image/png", data: "YQ==" },
  });
  expect(originalPreview("get_browser_state", result)).toMatchObject({
    window: undefined,
    label: "Browser",
  });
  expect(originalPreview("click", result)).toBeNull();
  expect(originalPreview("get_window_state", { ...result, isError: true })).toBeNull();
  for (const window_id of [0, -1, 1.2, 2 ** 32, "456", null]) {
    expect(
      originalPreview("get_window_state", { structuredContent: { pid: 123, window_id } })?.window,
    ).toBeUndefined();
  }
  expect(
    originalPreview("page", {
      content: [{ type: "image", mimeType: "image/svg+xml", data: "YQ==" }],
    }),
  ).toBeNull();
});
