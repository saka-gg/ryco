/**
 * Runs the app's UI tests against a scratch node: what `e2e.ts` and `e2e-hub.ts` share.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as path from "node:path";

import { startBusyDay, type Scene } from "./busyDay.ts";
import { onlyTestingArguments } from "./onlyTests.ts";
import { AGENT_REPLY, AGENT_REPLY_END } from "./scratchAgent.ts";
import type { ForgeTrouble } from "./scratchForge.ts";
import { startForgeChat, type ForgeChat } from "./scratchForgeChat.ts";
import type { ScratchNode, ScratchNodeOptions } from "./scratchNode.ts";
import { takeSimulator } from "./simulator.ts";

const ios = path.resolve(import.meta.dirname, "..");
const derivedData = execFileSync(
  "bash",
  ["-c", 'source "$1" && printf %s "$derived_data"', "bash", path.join(ios, "scripts/env.sh")],
  { encoding: "utf8" },
);
/** The Development variant, which is what is tested. */
const APP = "dev.ryco.app.native";
const results = path.join(derivedData, "e2e");

const SHARED_PAGE = `<!doctype html><meta name="viewport" content="width=device-width">
<title>A page to share</title><h1>A page to share</h1>`;
/** For the Files app; the video is as large as a few minutes from the camera, and empty. */
const SHARED_FOLDER = "Ryco tests";
const SHARED_VIDEO_BYTES = 600 * 1024 * 1024;
const SHARED_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;

/** Requests of one run's own, by path. */
export type ControlRequests = Readonly<Record<string, (body: string) => Promise<string>>>;

/**
 * What a running test asks of the node: `POST /pairing-link` for a link, with `{role: "client"}`
 * for one of somebody who may not change the machine,
 * `POST /start` with `{title, text, asksFirst?, detached?, project?}` for a chat of its own,
 * `POST /repository` with `{title, empty?}` for a project with a history or with no commit at all,
 * as `{id, folder}`,
 * `POST /send` with `{threadId, text}` to have a message arrive from elsewhere,
 * `POST /files-project` for a project with files of every kind and a chat in it,
 * `POST /change-file` with `{file, text}` to write or, with null, delete one of them,
 * `POST /second-node` for a link to another node with a checkout of the same repository,
 * `POST /forge-node` for a link to one whose project has pull requests (`scratchForge.ts`),
 * `POST /forge-chat` for the id of a chat there whose workspace has a pull request,
 * `POST /forge-trouble` with `{what, trouble}` to have that forge refuse something or be slow,
 * `POST /scene` with `{scene}` for a link to each machine of `busyDay.ts`, and `POST /scene-offline`
 * and `POST /scene-online` with `{machine}` to stop one of them and start it again,
 * `POST /empty-node` for a link to one without a project,
 * `POST /push` with an APNs payload to have the simulator get a notification,
 * `POST /pending-approval` with `{threadId}` for the id of what a chat waits for,
 * `POST /record` with `{of}` for what its simulators or its agents' page were asked to do,
 * `POST /offline` and `POST /online` to stop the node and start it again, with `{node: "forge"}` the
 * one with the forge,
 * `POST /stall` to have the node answer nothing, and lose what it is told, until that, and
 * `POST /freeze` and `POST /thaw` for what iOS does to an app in the background.
 * `POST /files` puts a document and a large video into the Files app, gone again after the run,
 * `POST /share-memory` answers with the most memory the share extension used so far, in bytes.
 * `POST /text-size` sets the text size of the whole simulator to the body, such as `large`; the
 * run ends with `large`, the size a phone comes with.
 * `GET /page` is a web page to share, and
 * `GET /ryco-core.js` is the core of the build under test, as a script server
 * would serve it.
 */
async function startControl(
  node: ScratchNode,
  secondNode: () => Promise<ScratchNode>,
  forgeNode: () => Promise<ScratchNode>,
  startScene: (scene: Scene) => Promise<ReadonlyArray<ScratchNode>>,
  emptyNode: () => Promise<ScratchNode>,
  simulator: string,
  app: SimulatorApp,
  requests: ControlRequests,
) {
  let scene: ReadonlyArray<ScratchNode> = [];
  const filesFolders: string[] = [];
  const answer = async (request: http.IncomingMessage): Promise<string> => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    if (request.url === "/pairing-link") {
      return node.pairingUrl((JSON.parse(body) as { role?: "client" }).role);
    }
    if (request.url === "/send") {
      const { threadId, text } = JSON.parse(body) as { threadId: string; text: string };
      await node.sendMessage(threadId, text);
      return "";
    }
    if (request.url === "/start") {
      const { title, text, ...options } = JSON.parse(body) as { title: string; text: string };
      return node.startThread(title, text, options);
    }
    if (request.url === "/repository") {
      const { title, empty } = JSON.parse(body) as { title: string; empty?: boolean };
      return JSON.stringify(await node.addRepository(title, { empty }));
    }
    if (request.url === "/files-project") {
      const files = await node.startFilesProject();
      filesFolders.push(files.folder);
      return JSON.stringify(files);
    }
    if (request.url === "/change-file") {
      const { file, text } = JSON.parse(body) as { file: string; text: string | null };
      if (!filesFolders.some((folder) => file.startsWith(`${folder}/`))) {
        throw new Error("Not a file of this run.");
      }
      if (text === null) fs.rmSync(file);
      else fs.writeFileSync(file, text);
      return "";
    }
    if (request.url === "/second-node") return (await secondNode()).pairingUrl();
    if (request.url === "/forge-node") return (await forgeNode()).pairingUrl();
    if (request.url === "/forge-chat") {
      return startForgeChat(await forgeNode(), JSON.parse(body) as ForgeChat);
    }
    if (request.url === "/forge-trouble") {
      const { what, trouble } = JSON.parse(body) as {
        what: string;
        trouble?: ForgeTrouble;
      };
      (await forgeNode()).trouble(what, trouble ?? null);
      return "";
    }
    if (request.url === "/scene") {
      scene = await startScene((JSON.parse(body) as { scene: Scene }).scene);
      return (await Promise.all(scene.map((machine) => machine.pairingUrl()))).join("\n");
    }
    if (request.url === "/scene-offline" || request.url === "/scene-online") {
      const machine = scene[(JSON.parse(body) as { machine: number }).machine];
      if (machine === undefined) throw new Error("The scene has no such machine.");
      await (request.url === "/scene-online" ? machine.resume() : machine.pause());
      return "";
    }
    if (request.url === "/empty-node") return (await emptyNode()).pairingUrl();
    if (request.url === "/push") {
      execFileSync("xcrun", ["simctl", "push", simulator, APP, "-"], { input: body });
      return "";
    }
    // What `XCUIDevice` sets does not always reach the app: `AppLook.swift` listens for the second.
    if (request.url === "/appearance") {
      if (body !== "dark" && body !== "light") throw new Error(`No such appearance: ${body}`);
      execFileSync("xcrun", ["simctl", "ui", simulator, "appearance", body]);
      const signal = ["notifyutil", "-p", `dev.ryco.look.${body}`];
      execFileSync("xcrun", ["simctl", "spawn", simulator, ...signal], { stdio: "ignore" });
      return "";
    }
    if (request.url === "/pending-approval") {
      return node.pendingApproval((JSON.parse(body) as { threadId: string }).threadId);
    }
    if (request.url === "/record") {
      return node.record((JSON.parse(body) as { of: "devices" | "page" }).of);
    }
    if (request.url === "/offline" || request.url === "/online") {
      const { node: which } = JSON.parse(body || "{}") as { node?: string };
      const target = which === "forge" ? await forgeNode() : node;
      await (request.url === "/online" ? target.resume() : target.pause());
      return "";
    }
    if (request.url === "/stall") {
      node.stall();
      return "";
    }
    if (request.url === "/freeze" || request.url === "/thaw") {
      app.signal(request.url === "/freeze" ? "SIGSTOP" : "SIGCONT");
      return "";
    }
    if (request.url === "/connection-log") return app.connectionLog();
    if (request.url === "/files") {
      app.putFiles();
      return "";
    }
    if (request.url === "/share-memory") return app.shareMemory();
    if (request.url === "/text-size") {
      app.setTextSize(JSON.parse(body) as string);
      return "";
    }
    if (request.url === "/page") return SHARED_PAGE;
    if (request.url === "/ryco-core.js") {
      return fs.promises.readFile(
        path.join(derivedData, "Build/Products/Development-iphonesimulator/Ryco.app/ryco-core.js"),
        "utf8",
      );
    }
    const own = requests[request.url ?? ""];
    if (own !== undefined) return own(body);
    throw new Error(`No such request: ${request.url}`);
  };
  const server = http.createServer((request, response) => {
    answer(request).then(
      (body) => {
        if (body === SHARED_PAGE) response.setHeader("content-type", "text/html");
        response.end(body);
      },
      (error: unknown) => response.writeHead(500).end(String(error)),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/**
 * The app in the simulator, for what only the system does on a phone: a simulator never suspends
 * an app in the background, so its process is stopped and continued from outside. Its sockets die
 * meanwhile as on a phone, because the other sides give up on them.
 */
function simulatorApp(simulator: string) {
  let frozen: number | undefined;
  const signal = (name: "SIGSTOP" | "SIGCONT") => {
    if (name === "SIGCONT") {
      if (frozen !== undefined) process.kill(frozen, name);
      frozen = undefined;
      return;
    }
    const processes = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
    const found = processes
      .split("\n")
      .filter((line) => line.includes(`/${simulator}/`) && line.includes("/Ryco.app/Ryco"));
    if (found.length !== 1) throw new Error(`The app runs ${found.length} times.`);
    frozen = Number.parseInt(found[0]!, 10);
    process.kill(frozen, name);
  };
  /** The folder of "On My iPhone" in the Files app. */
  const files = () => {
    const info = ["simctl", "get_app_container", simulator, "com.apple.DocumentsApp", "groups"];
    const groups = execFileSync("xcrun", info, { encoding: "utf8" });
    const storage = /group\.com\.apple\.FileProvider\.LocalStorage\t(.+)/.exec(groups)?.[1];
    if (storage === undefined) throw new Error("The simulator has no Files app.");
    return path.join(storage, "File Provider Storage", SHARED_FOLDER);
  };
  let hasFiles = false;
  let hasTextSize = false;
  const setTextSize = (size: string) => {
    hasTextSize = true;
    execFileSync("xcrun", ["simctl", "ui", simulator, "content_size", size]);
  };
  return {
    setTextSize,
    signal,
    putFiles: () => {
      hasFiles = true;
      fs.mkdirSync(files(), { recursive: true });
      fs.writeFileSync(path.join(files(), "Report.pdf"), SHARED_PDF);
      const video = path.join(files(), "Holiday.mov");
      fs.writeFileSync(video, "");
      fs.truncateSync(video, SHARED_VIDEO_BYTES);
    },
    /** What the tests changed in the simulator. */
    restore: () => {
      if (hasFiles) fs.rmSync(files(), { recursive: true, force: true });
      if (hasTextSize) setTextSize("large");
    },
    shareMemory: () => {
      const processes = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
      const found = processes
        .split("\n")
        .find((line) => line.includes(`/${simulator}/`) && line.includes("/RycoShare.appex/"));
      if (found === undefined) throw new Error("The share sheet is not open.");
      const report = execFileSync(
        "footprint",
        ["-f", "bytes", String(Number.parseInt(found, 10))],
        {
          encoding: "utf8",
        },
      );
      const peak = /phys_footprint_peak: (\d+)/.exec(report)?.[1];
      if (peak === undefined) throw new Error(`No peak in:\n${report}`);
      return peak;
    },
    /** What the app wrote for `ryco-native://debug/connection-log`. */
    connectionLog: () => {
      const container = ["simctl", "get_app_container", simulator, APP, "data"];
      const data = execFileSync("xcrun", container, { encoding: "utf8" }).trim();
      return fs.promises.readFile(path.join(data, "Library/Caches/connection-log.txt"), "utf8");
    },
  };
}
type SimulatorApp = ReturnType<typeof simulatorApp>;

let running: ChildProcess | undefined;

async function xcodebuild(
  simulator: string,
  onlyTesting: ReadonlyArray<string>,
  environment: Record<string, string>,
): Promise<number> {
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
      ...onlyTesting,
      // No test may reach the public Hub. One that wants a Hub names it when it starts the app.
      ...["RYCO_HUB_URL=", "RYCO_HUB_RELYING_PARTY="],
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

export interface UITestRun {
  /** The one to use; without it, whichever shared one is free. */
  readonly simulator?: string | undefined;
  /** What `--only` was given: `<Target/Class/test>`, or several; everything without it. */
  readonly only?: ReadonlyArray<string> | undefined;
  readonly startNode: (options?: ScratchNodeOptions) => Promise<ScratchNode>;
  /** Runs once the node has its chats, before the tests; `cleanUp` undoes what it did. */
  readonly prepare?: (
    node: ScratchNode,
    simulator: string,
  ) => Promise<{
    /** For the test process. */
    readonly environment: Readonly<Record<string, string>>;
    readonly requests: ControlRequests;
  }>;
  /** Also after a failure, while the simulator is still held. */
  readonly cleanUp?: (simulator: string) => void;
}

/** Sets this process's exit code to that of the tests. */
export async function runUITests(run: UITestRun): Promise<void> {
  // First, so that a wrong name ends the run before it takes anything.
  const onlyTesting = onlyTestingArguments(run.only);
  execFileSync(path.join(ios, "scripts/generate.sh"), { stdio: "inherit" });
  const nodes: Array<Promise<ScratchNode>> = [];
  const scenes: Array<ReturnType<typeof startBusyDay>> = [];
  const stopScene = (scene: ReturnType<typeof startBusyDay>) =>
    scene.then((machines) => Promise.all(machines.map((machine) => machine.stop())));
  /** One at a time: a scene is up to seven nodes. */
  const startScene = async (scene: Scene) => {
    await Promise.allSettled(scenes.splice(0).map(stopScene));
    const starting = startBusyDay(scene);
    scenes.push(starting);
    return starting;
  };
  const startNode = (options?: ScratchNodeOptions) => {
    const starting = run.startNode(options);
    nodes.push(starting);
    return starting;
  };
  /** After a failure as well: a node that is still starting can only be stopped once it has. */
  const stopNodes = () =>
    Promise.allSettled([
      ...nodes.map((starting) => starting.then((node) => node.stop())),
      ...scenes.map(stopScene),
    ]);
  let held: string | undefined;
  let stopping = false;
  const stopOnSignal = () => {
    // A second one would otherwise end this process before it has cleaned up.
    if (stopping) return;
    stopping = true;
    // The simulator is only free once xcodebuild has let go of it.
    const ended =
      running === undefined || running.exitCode !== null || running.signalCode !== null
        ? Promise.resolve()
        : new Promise((resolve) => running?.once("exit", resolve));
    running?.kill("SIGTERM");
    void Promise.allSettled([ended, stopNodes()]).then(() => {
      try {
        if (held !== undefined) run.cleanUp?.(held);
      } catch (error) {
        console.error(error);
      }
      process.exit(130);
    });
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stopOnSignal);
  const simulator = await takeSimulator(run.simulator);
  held = simulator.udid;
  const node = await startNode();
  let second: Promise<ScratchNode> | undefined;
  let forge: Promise<ScratchNode> | undefined;
  let empty: Promise<ScratchNode> | undefined;
  try {
    const threadId = await node.startThread("First chat", "Say hello");
    await node.startThread("Second chat", "Say hello again");
    const prepared = await run.prepare?.(node, simulator.udid);
    // What a person allowed the app goes with it, and iOS asks a test again.
    execFileSync("xcrun", ["simctl", "bootstatus", simulator.udid, "-b"], { stdio: "ignore" });
    execFileSync("xcrun", ["simctl", "uninstall", simulator.udid, APP], { stdio: "ignore" });
    const app = simulatorApp(simulator.udid);
    const control = await startControl(
      node,
      // With a chat, or its project would not be listed.
      () =>
        (second ??= startNode().then(async (machine) => {
          await machine.startThread("Chat on the second machine", "Say hello");
          return machine;
        })),
      () => (forge ??= startNode({ forge: true })),
      startScene,
      () => (empty ??= startNode({ isEmpty: true })),
      simulator.udid,
      app,
      prepared?.requests ?? {},
    );
    try {
      process.exitCode = await xcodebuild(simulator.udid, onlyTesting, {
        RYCO_E2E_CONTROL_URL: control.url,
        RYCO_E2E_THREAD_ID: threadId,
        RYCO_E2E_ENVIRONMENT_ID: node.environmentId,
        RYCO_E2E_REPLY: AGENT_REPLY,
        RYCO_E2E_REPLY_END: AGENT_REPLY_END,
        ...prepared?.environment,
      });
    } finally {
      control.close();
      app.restore();
      // A test that failed may have left it stopped, and nothing could end it then.
      app.signal("SIGCONT");
    }
  } finally {
    try {
      await stopNodes();
    } finally {
      try {
        run.cleanUp?.(simulator.udid);
      } finally {
        simulator.release();
      }
    }
  }
}
