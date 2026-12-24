/**
 * Runs the app's UI tests against a real node on this Mac.
 *
 *   node apps/ios/scripts/e2e.ts [--simulator <udid>] [--only <Target/Class/test>]
 *
 * Starts a scratch node, puts chats on it, runs `xcodebuild test` and stops the
 * node again. Without `--simulator` it takes a free one of the shared simulators
 * (`simulator.ts`). Several checkouts can run it at once. Results, with the tests'
 * screenshots, are written next to the derived data; the path is printed.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as path from "node:path";
import { parseArgs } from "node:util";

import { AGENT_REPLY, AGENT_REPLY_END } from "./scratchAgent.ts";
import { startScratchNode, type ScratchNode } from "./scratchNode.ts";
import { takeSimulator } from "./simulator.ts";

const ios = path.resolve(import.meta.dirname, "..");
const { values } = parseArgs({
  options: {
    simulator: { type: "string" },
    only: { type: "string" },
  },
});

const derivedData = execFileSync(
  "bash",
  ["-c", 'source "$1" && printf %s "$derived_data"', "bash", path.join(ios, "scripts/env.sh")],
  { encoding: "utf8" },
);
const results = path.join(derivedData, "e2e");

/**
 * What a running test asks of the node: `POST /pairing-link` for a link,
 * `POST /start` with `{title, text, asksFirst?, detached?}` for a chat of its own,
 * `POST /send` with `{threadId, text}` to have a message arrive from elsewhere,
 * and `POST /offline` and `POST /online` to stop the node and start it again.
 * `GET /ryco-core.js` is the core of the build under test, as a script server
 * would serve it.
 */
async function startControl(node: ScratchNode) {
  const answer = async (request: http.IncomingMessage): Promise<string> => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    if (request.url === "/pairing-link") return node.pairingUrl();
    if (request.url === "/send") {
      const { threadId, text } = JSON.parse(body) as { threadId: string; text: string };
      await node.sendMessage(threadId, text);
      return "";
    }
    if (request.url === "/start") {
      const { title, text, ...options } = JSON.parse(body) as { title: string; text: string };
      return node.startThread(title, text, options);
    }
    if (request.url === "/offline" || request.url === "/online") {
      await (request.url === "/online" ? node.resume() : node.pause());
      return "";
    }
    if (request.url === "/ryco-core.js") {
      return fs.promises.readFile(
        path.join(derivedData, "Build/Products/Development-iphonesimulator/Ryco.app/ryco-core.js"),
        "utf8",
      );
    }
    throw new Error(`No such request: ${request.url}`);
  };
  const server = http.createServer((request, response) => {
    answer(request).then(
      (body) => response.end(body),
      (error: unknown) => response.writeHead(500).end(String(error)),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

let running: ChildProcess | undefined;

async function xcodebuild(simulator: string, environment: Record<string, string>): Promise<number> {
  const bundle = path.join(results, "Result.xcresult");
  fs.rmSync(results, { recursive: true, force: true });
  fs.mkdirSync(results, { recursive: true });
  const child = (running = spawn(
    "xcodebuild",
    [
      "test",
      ...["-project", path.join(ios, "Ryco.xcodeproj"), "-scheme", "Ryco Development"],
      ...["-destination", `platform=iOS Simulator,id=${simulator}`],
      ...["-derivedDataPath", derivedData, "-resultBundlePath", bundle],
      // Clones of the simulator would be other devices than the one asked for.
      ...["-parallel-testing-enabled", "NO"],
      ...(values.only === undefined ? [] : [`-only-testing:${values.only}`]),
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        // xcodebuild hands variables with this prefix to the test process, without it.
        ...Object.fromEntries(
          Object.entries(environment).map(([name, value]) => [`TEST_RUNNER_${name}`, value]),
        ),
      },
    },
  ));
  const code = await new Promise<number>((resolve) =>
    child.once("exit", (exit) => resolve(exit ?? 1)),
  );
  const screenshots = path.join(results, "screenshots");
  execFileSync(
    "xcrun",
    ["xcresulttool", "export", "attachments", "--path", bundle, "--output-path", screenshots],
    { stdio: "ignore" },
  );
  console.log(`\nResults: ${bundle}\nScreenshots: ${screenshots}`);
  return code;
}

execFileSync(path.join(ios, "scripts/generate.sh"), { stdio: "inherit" });
let starting: Promise<ScratchNode> | undefined;
const stopOnSignal = () => {
  // The simulator is only free once xcodebuild has let go of it.
  const ended =
    running === undefined || running.exitCode !== null || running.signalCode !== null
      ? Promise.resolve()
      : new Promise((resolve) => running?.once("exit", resolve));
  running?.kill("SIGTERM");
  // A node that is still starting can only be stopped once it has.
  const stopped = starting?.then((node) => node.stop());
  void Promise.allSettled([ended, stopped]).then(() => process.exit(130));
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, stopOnSignal);
const simulator = await takeSimulator(values.simulator);
const node = await (starting = startScratchNode());
try {
  const threadId = await node.startThread("First chat", "Say hello");
  await node.startThread("Second chat", "Say hello again");
  const control = await startControl(node);
  try {
    process.exitCode = await xcodebuild(simulator.udid, {
      RYCO_E2E_CONTROL_URL: control.url,
      RYCO_E2E_THREAD_ID: threadId,
      RYCO_E2E_ENVIRONMENT_ID: node.environmentId,
      RYCO_E2E_REPLY: AGENT_REPLY,
      RYCO_E2E_REPLY_END: AGENT_REPLY_END,
    });
  } finally {
    control.close();
  }
} finally {
  await node.stop();
  simulator.release();
}
