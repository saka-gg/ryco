/**
 * `ryco remote`, `ryco thread` and `ryco update`: other nodes and threads, here or on a remote.
 */
import { AgentControlExternalClientKind, RuntimeMode as ThreadRuntimeMode } from "@ryco/contracts";
import {
  Console,
  Data,
  Duration,
  Effect,
  FileSystem,
  Layer,
  LogLevel,
  Option,
  References,
} from "effect";
// oxlint-disable-next-line no-unused-vars -- TS needs the symbol in scope to name exported CLI types.
import type { NodeInspectSymbol } from "effect/Inspectable";
import { Argument, Command, Flag, GlobalFlag, Prompt } from "effect/cli";
import { ServerConfig } from "../config.ts";
import { isInteractiveTerminal } from "../cliSetup/ui.ts";
import type { CliRemoteError } from "../cliRemote/remotes.ts";
import type { ThreadCliCommand } from "../cliThread/threadCommands.ts";
import { AuthControlPlaneRuntimeLive } from "../auth/Layers/AuthControlPlane.ts";
import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { DurationFromString, baseDirFlag, jsonFlag } from "./flags.ts";
import { quietly } from "./runtime.ts";
import { adminCommandLogLevel, resolveCliAuthConfig } from "./serverConfig.ts";

// ─── ryco remote ──────────────────────────────────────────────────────────────

const remoteLocationFlags = { baseDir: baseDirFlag } as const;

// The remote client (client-runtime connection, RPC client and its stores)
// loads only for `ryco remote`, never on the `serve` path.
const loadCliRemote = Effect.promise(async () => {
  const [remotes, threads] = await Promise.all([
    import("../cliRemote/remotes.ts"),
    import("../cliRemote/threads.ts"),
  ]);
  return { ...remotes, ...threads };
});

const remotesFilePath = (baseDir: Option.Option<string>) =>
  Effect.gen(function* () {
    const logLevel = yield* GlobalFlag.LogLevel;
    const config = yield* resolveCliAuthConfig({ baseDir }, logLevel);
    const { cliRemotesPath } = yield* loadCliRemote;
    return cliRemotesPath(config.stateDir);
  });

const remoteStep = <A>(run: () => Promise<A>): Effect.Effect<A, CliRemoteError> =>
  Effect.flatMap(loadCliRemote, (remoteModule) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        cause instanceof remoteModule.CliRemoteError
          ? cause
          : new remoteModule.CliRemoteError({
              message:
                cause instanceof Error && cause.message.length > 0
                  ? cause.message
                  : "The remote could not be reached.",
              cause,
            }),
    }),
  );

const remoteNameArgument = Argument.String("name").pipe(
  Argument.withDescription("The name you gave the remote with `ryco remote add`."),
);

const remoteAddCommand = Command.make("add", {
  ...remoteLocationFlags,
  name: Argument.String("name").pipe(
    Argument.withDescription("A short name for the remote, for example `mac-mini`."),
  ),
  pairingUrl: Argument.String("pairing-url").pipe(
    Argument.withDescription(
      "A pairing link from the remote (`ryco auth pairing create --base-url …` there), or `-` to read it from stdin.",
    ),
  ),
}).pipe(
  Command.withDescription("Pair with another Ryco node so this CLI can reach it."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const filePath = yield* remotesFilePath(flags.baseDir);
      const pairingUrl =
        flags.pairingUrl === "-"
          ? (yield* remoteStep(async () => {
              const chunks: Buffer[] = [];
              for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
              return Buffer.concat(chunks).toString("utf8");
            })).trim()
          : flags.pairingUrl;
      const { pairCliRemote, readCliRemotes, writeCliRemotes } = yield* loadCliRemote;
      const remote = yield* remoteStep(() => pairCliRemote({ name: flags.name, pairingUrl }));
      const existing = yield* remoteStep(() => readCliRemotes(filePath));
      yield* remoteStep(() =>
        writeCliRemotes(filePath, [
          ...existing.filter((entry) => entry.name !== remote.name),
          remote,
        ]),
      );
      yield* Console.log(
        `Added "${remote.name}": ${remote.label} at ${remote.httpBaseUrl} (${remote.role} access).\nTry \`ryco remote threads ${remote.name}\`.\n`,
      );
    }),
  ),
);

const remoteListCommand = Command.make("list", { ...remoteLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("List the remotes this CLI is paired with."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const filePath = yield* remotesFilePath(flags.baseDir);
      const { readCliRemotes } = yield* loadCliRemote;
      const remotes = yield* remoteStep(() => readCliRemotes(filePath));
      if (flags.json) {
        yield* Console.log(JSON.stringify(remotes.map(({ token: _token, ...remote }) => remote)));
        return;
      }
      yield* Console.log(
        remotes.length === 0
          ? "No remotes. Add one with `ryco remote add <name> <pairing-url>`.\n"
          : `${remotes
              .map(
                (remote) =>
                  `${remote.name}  ${remote.label}  ${remote.httpBaseUrl}  (${remote.role})`,
              )
              .join("\n")}\n`,
      );
    }),
  ),
);

const remoteRemoveCommand = Command.make("remove", {
  ...remoteLocationFlags,
  name: remoteNameArgument,
}).pipe(
  Command.withDescription(
    "Forget a remote. Revoke its session on the remote from Settings → this computer → Access.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const filePath = yield* remotesFilePath(flags.baseDir);
      const { findCliRemote, readCliRemotes, writeCliRemotes } = yield* loadCliRemote;
      const remotes = yield* remoteStep(() => readCliRemotes(filePath));
      yield* Effect.try({
        try: () => findCliRemote(remotes, flags.name),
        catch: (cause) => cause as CliRemoteError,
      });
      yield* remoteStep(() =>
        writeCliRemotes(
          filePath,
          remotes.filter((entry) => entry.name !== flags.name),
        ),
      );
      yield* Console.log(`Removed "${flags.name}".\n`);
    }),
  ),
);

const loadRemote = (baseDir: Option.Option<string>, name: string) =>
  Effect.gen(function* () {
    const filePath = yield* remotesFilePath(baseDir);
    const { findCliRemote, readCliRemotes } = yield* loadCliRemote;
    const remotes = yield* remoteStep(() => readCliRemotes(filePath));
    return yield* Effect.try({
      try: () => findCliRemote(remotes, name),
      catch: (cause) => cause as CliRemoteError,
    });
  });

const remoteThreadsCommand = Command.make("threads", {
  ...remoteLocationFlags,
  name: remoteNameArgument,
  all: Flag.Boolean("all").pipe(Flag.withDescription("Include archived threads."), Flag.optional),
  json: jsonFlag,
}).pipe(
  Command.withDescription("List a remote's threads, most recently updated first."),
  Command.withHandler((flags) =>
    Effect.scoped(
      Effect.gen(function* () {
        const remote = yield* loadRemote(flags.baseDir, flags.name);
        const { connectCliRemote, formatRemoteThreads, loadRemoteShell } = yield* loadCliRemote;
        const client = yield* connectCliRemote(remote);
        const snapshot = yield* loadRemoteShell(client);
        if (flags.json) {
          yield* Console.log(JSON.stringify(snapshot.threads));
          return;
        }
        yield* Console.log(
          `${formatRemoteThreads(snapshot, { includeArchived: Option.getOrElse(flags.all, () => false) })}\n`,
        );
      }),
    ),
  ),
);

// ─── ryco thread ──────────────────────────────────────────────────────────────

// Loads only for `ryco thread` and `ryco remote send`, never on the `serve` path.
const loadThreadCli = Effect.promise(() => import("../cliThread/threadCommands.ts"));

/**
 * What reaching this machine's node takes (`ThreadCliLocal`): its address from the runtime file
 * and its auth control plane, which issues the short-lived owner session.
 */
const localNodeAccess = (
  flags: { readonly baseDir: Option.Option<string>; readonly json: boolean },
  logLevel: Option.Option<LogLevel.LogLevel>,
  fileSystem: FileSystem.FileSystem,
) =>
  Effect.map(resolveCliAuthConfig(flags, logLevel), (config) => ({
    readOrigin: readPersistedServerRuntimeState(config.serverRuntimeStatePath).pipe(
      Effect.map((state) => (Option.isSome(state) ? state.value.origin : null)),
      Effect.orElseSucceed(() => null),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    ),
    authControlPlane: AuthControlPlaneRuntimeLive.pipe(
      Layer.provide(Layer.succeed(ServerConfig, config)),
      Layer.provide(
        Layer.succeed(
          References.MinimumLogLevel,
          flags.json ? "Error" : adminCommandLogLevel(logLevel, config.logLevel),
        ),
      ),
    ),
  }));

const runThreadCli = (
  flags: {
    readonly baseDir: Option.Option<string>;
    readonly remote: Option.Option<string>;
    readonly json: boolean;
  },
  command: ThreadCliCommand,
) =>
  quietly(
    flags.json,
    Effect.gen(function* () {
      const logLevel = yield* GlobalFlag.LogLevel;
      const fileSystem = yield* FileSystem.FileSystem;
      const threadCli = yield* loadThreadCli;
      yield* threadCli.runThreadCli(command, {
        json: flags.json,
        remote: flags.remote,
        loadRemote: (name) => loadRemote(flags.baseDir, name),
        local: localNodeAccess(flags, logLevel, fileSystem),
        transcript: yield* Effect.promise(() => import("../agentControl/Mcp/threadTranscript.ts")),
      });
    }),
  );

const threadLocationFlags = {
  baseDir: baseDirFlag,
  remote: Flag.String("remote").pipe(
    Flag.withDescription("Run on a paired remote (`ryco remote add`) instead of this node."),
    Flag.optional,
  ),
  json: jsonFlag,
} as const;

const threadIdArgument = Argument.String("thread-id").pipe(
  Argument.withDescription("The thread's id."),
);

const threadPromptArgument = Argument.String("prompt").pipe(
  Argument.withDescription("The message, or - to read it from stdin."),
);

const threadWaitFlag = Flag.Boolean("wait").pipe(
  Flag.withDescription(
    "Wait for the turn to end and print its reply. Exit 1 failed or stopped, 2 needs an approval or answer (or, for send, the thread's follow-up queue is held or waits for a Retry), 3 cut off by a node restart, 5 outcome unknown.",
  ),
  Flag.withDefault(false),
);

const threadTimeoutFlag = Flag.String("timeout").pipe(
  Flag.withSchema(DurationFromString),
  Flag.withDescription("Stop waiting after this long and exit 4, for example `30m`."),
  Flag.optional,
);

const threadStartCommand = Command.make("start", {
  ...threadLocationFlags,
  project: Flag.String("project").pipe(
    Flag.withDescription("Project id, or a path inside the project such as `.`."),
  ),
  title: Flag.String("title").pipe(
    Flag.withDescription("Thread title. Defaults to the message's first line."),
    Flag.optional,
  ),
  model: Flag.String("model").pipe(
    Flag.withDescription("instance/model, for example `codex/gpt-5.5`. Defaults to the project's."),
    Flag.optional,
  ),
  runtimeMode: Flag.Literals("runtime-mode", ThreadRuntimeMode.literals).pipe(
    Flag.withDescription("Defaults to the project's, and may not be above it."),
    Flag.optional,
  ),
  wait: threadWaitFlag,
  timeout: threadTimeoutFlag,
  prompt: threadPromptArgument,
}).pipe(
  Command.withDescription("Start a thread in a project and print its id."),
  Command.withHandler((flags) => runThreadCli(flags, { kind: "start", ...flags })),
);

const threadSendCommand = Command.make("send", {
  ...threadLocationFlags,
  wait: threadWaitFlag,
  timeout: threadTimeoutFlag,
  threadId: threadIdArgument,
  prompt: threadPromptArgument,
}).pipe(
  Command.withDescription(
    "Queue a message: it starts as a later turn once the running one ends, after the follow-ups queued before it. Prints the turn's id. Exits 2 while the thread's follow-up queue is held (after a Stop, a failure, a usage limit or Pause) or waits for a Retry; the message stays queued.",
  ),
  Command.withHandler((flags) => runThreadCli(flags, { kind: "send", ...flags })),
);

const threadWaitCommand = Command.make("wait", {
  ...threadLocationFlags,
  turn: Flag.String("turn").pipe(
    Flag.withDescription("The turn to wait for (`send` prints it). Defaults to the latest."),
    Flag.optional,
  ),
  timeout: threadTimeoutFlag,
  threadId: threadIdArgument,
}).pipe(
  Command.withDescription(
    "Wait for a turn to end and print its reply, with the exit codes of --wait.",
  ),
  Command.withHandler((flags) =>
    runThreadCli(flags, { kind: "wait", turnId: flags.turn, ...flags }),
  ),
);

const threadReadCommand = Command.make("read", {
  ...threadLocationFlags,
  limit: Flag.Int("limit").pipe(
    Flag.withDescription("How many of the latest messages to print (at most 50)."),
    Flag.optional,
  ),
  full: Flag.Boolean("full").pipe(
    Flag.withDescription(
      "With --json, print every message whole instead of cutting long ones as ryco_read_thread does. The text output always prints them whole.",
    ),
    Flag.withDefault(false),
  ),
  threadId: threadIdArgument,
}).pipe(
  Command.withDescription("Print a thread's latest messages and its queued follow-ups."),
  Command.withHandler((flags) => runThreadCli(flags, { kind: "read", ...flags })),
);

const loadNodeUpdateCli = Effect.promise(() => import("../cliNodeUpdate/updateCommand.ts"));

export const updateCommand = Command.make("update", {
  baseDir: baseDirFlag,
  remote: Flag.String("remote").pipe(
    Flag.withDescription("Update a paired remote (`ryco remote add`) instead of this node."),
    Flag.optional,
  ),
  channel: Flag.Literals("channel", ["latest", "nightly"]).pipe(
    Flag.withDescription(
      "Move the node to this release channel. It never installs an older release than it runs.",
    ),
    Flag.optional,
  ),
  check: Flag.Boolean("check").pipe(
    Flag.withDescription("Only show the node's version, the newest release and the last update."),
    Flag.withDefault(false),
  ),
  yes: Flag.Boolean("yes").pipe(
    Flag.withAlias("y"),
    Flag.withDescription("Update without asking (needed when the output is not a terminal)."),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Update this node, or a paired remote, through its own one-click update: checked against a copy of its database, restarted, and rolled back if the new release fails to start.",
  ),
  Command.withHandler((flags) =>
    quietly(
      flags.json,
      Effect.scoped(
        Effect.gen(function* () {
          const logLevel = yield* GlobalFlag.LogLevel;
          const fileSystem = yield* FileSystem.FileSystem;
          const threadCli = yield* loadThreadCli;
          const updateCli = yield* loadNodeUpdateCli;
          const target = Option.isSome(flags.remote)
            ? threadCli.remoteThreadTarget(yield* loadRemote(flags.baseDir, flags.remote.value))
            : yield* threadCli.localThreadTarget({
                local: yield* localNodeAccess(flags, logLevel, fileSystem),
                timeout: null,
                // The follow ends within 10 minutes; a session this older CLI cannot revoke
                // after the node migrated its database expires soon after.
                sessionTtl: Duration.minutes(30),
                sessionLabel: "ryco update",
              });
          const nodeLabel = Option.isSome(flags.remote) ? `"${flags.remote.value}"` : "this node";
          if (flags.check) {
            return yield* updateCli.runUpdateCheck({
              target,
              nodeLabel,
              json: flags.json,
              channel: Option.getOrNull(flags.channel),
              fetchLatestOnChannel: updateCli.fetchLatestRycoRelease,
            });
          }
          yield* updateCli.runUpdateCli({
            target,
            nodeLabel,
            channel: Option.getOrNull(flags.channel),
            yes: flags.yes,
            json: flags.json,
            interactive: isInteractiveTerminal(),
            confirm: (message) =>
              Prompt.run(Prompt.Confirm({ message, initial: false })).pipe(
                Effect.catch(() => Effect.succeed(false)),
              ),
            fetchLatestOnChannel: updateCli.fetchLatestRycoRelease,
            requestId: `cli-${crypto.randomUUID()}`,
          });
        }),
      ),
    ),
  ),
);

export const threadCommand = Command.make("thread").pipe(
  Command.withDescription("Start, message, wait for and read threads, here or on a paired remote."),
  Command.withSubcommands([
    threadStartCommand,
    threadSendCommand,
    threadWaitCommand,
    threadReadCommand,
  ]),
);

const remoteSendCommand = Command.make("send", {
  ...remoteLocationFlags,
  name: remoteNameArgument,
  threadId: Argument.String("thread-id").pipe(
    Argument.withDescription("The thread to continue (see `ryco remote threads`)."),
  ),
  message: Argument.String("message").pipe(
    Argument.withDescription("The message to send."),
    Argument.variadic({ min: 1 }),
  ),
  wait: Flag.Boolean("wait").pipe(
    Flag.withDescription(
      "Print the reply once the turn ends (default; --no-wait returns once it starts).",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("Send a message to a thread on a remote: `ryco thread send --remote`."),
  Command.withHandler((flags) =>
    runThreadCli(
      { baseDir: flags.baseDir, remote: Option.some(flags.name), json: false },
      {
        kind: "send",
        threadId: flags.threadId,
        prompt: flags.message.join(" "),
        literalPrompt: true,
        wait: Option.getOrElse(flags.wait, () => true),
        timeout: Option.none(),
      },
    ),
  ),
);

export const remoteCommand = Command.make("remote").pipe(
  Command.withDescription(
    "Use this CLI as a client of another Ryco node: pair with it, list its threads, and send messages.",
  ),
  Command.withSubcommands([
    remoteAddCommand,
    remoteListCommand,
    remoteRemoveCommand,
    remoteThreadsCommand,
    remoteSendCommand,
  ]),
);

// ─── ryco link ────────────────────────────────────────────────────────────────

// Loads only for `ryco link`, never on the `serve` path.
const loadLinkCli = Effect.promise(() => import("../cliRemote/links.ts"));

export class LinkCliError extends Data.TaggedError("LinkCliError")<{ readonly message: string }> {}

/** One error type for `ryco link`: the commands only print a failure's message. */
const asLinkCliError = (error: unknown): LinkCliError =>
  error instanceof LinkCliError
    ? error
    : new LinkCliError({
        message:
          typeof error === "object" && error !== null && "message" in error
            ? String(error.message)
            : String(error),
      });

/** A link call: its rejection (the node's own error) is the command's failure, never a defect. */
const linkStep = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: asLinkCliError });

const linkHandler = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError(asLinkCliError), Effect.asVoid);

/** This node, as a short-lived owner session, with its own id and name. */
const connectHere = (
  flags: { readonly baseDir: Option.Option<string>; readonly json: boolean },
  sessionLabel = "ryco link",
) =>
  Effect.gen(function* () {
    const logLevel = yield* GlobalFlag.LogLevel;
    const fileSystem = yield* FileSystem.FileSystem;
    const threadCli = yield* loadThreadCli;
    const local = yield* localNodeAccess(flags, logLevel, fileSystem);
    const target = yield* threadCli.localThreadTarget({
      local,
      timeout: null,
      sessionTtl: Duration.minutes(15),
      sessionLabel,
    });
    const client = yield* target.connect;
    const origin = yield* local.readOrigin;
    if (origin === null) {
      return yield* new LinkCliError({ message: "The Ryco server is not running." });
    }
    const { createRemoteEnvironmentApi } = yield* Effect.promise(
      () => import("@ryco/client-runtime/connection"),
    );
    const descriptor = yield* remoteStep(() =>
      createRemoteEnvironmentApi(
        { fetch: (url, init) => globalThis.fetch(url, init as RequestInit) as Promise<Response> },
        origin,
      ).fetchRemoteEnvironmentDescriptor({ httpBaseUrl: origin }),
    );
    return { client, environmentId: descriptor.environmentId, label: descriptor.label };
  });

const linkRoleFlag = (name: string, description: string) =>
  Flag.Literals(name, ["operator", "viewer"]).pipe(
    Flag.withDescription(description),
    Flag.withDefault("operator" as const),
  );

const linkAddCommand = Command.make("add", {
  baseDir: baseDirFlag,
  remote: remoteNameArgument,
  role: linkRoleFlag(
    "role",
    "What this node's agents may do on the remote: `operator` (start and steer threads) or `viewer` (read).",
  ),
  roleHere: linkRoleFlag("role-here", "What the remote's agents may do on this node."),
  agentsAuto: Flag.Boolean("agents-auto").pipe(
    Flag.withDescription(
      "Agents act over the link without asking. By default every write waits for approval.",
    ),
    Flag.withDefault(false),
  ),
  oneWay: Flag.Boolean("one-way").pipe(
    Flag.withDescription("Link only this node to the remote, not the remote back to this node."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Link this node with a paired remote (`ryco remote add`, as its owner), so the agents on each can work on the other.",
  ),
  Command.withHandler((flags) =>
    linkHandler(
      Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* loadRemote(flags.baseDir, flags.remote);
          if (remote.role !== "owner") {
            return yield* new LinkCliError({
              message: `"${remote.name}" is paired as a ${remote.role}; linking needs its owner. Pair again with a link from \`ryco auth pairing create --role owner\` there.`,
            });
          }
          const here = yield* connectHere({ baseDir: flags.baseDir, json: false });
          const { connectCliRemote } = yield* loadCliRemote;
          const remoteClient = yield* connectCliRemote(remote);
          const linkCli = yield* loadLinkCli;
          const result = yield* linkStep(() =>
            linkCli.runLinkAdd({
              here,
              remote: {
                environmentId: remote.environmentId as typeof here.environmentId,
                label: remote.label,
                client: remoteClient,
                endpoint: { httpBaseUrl: remote.httpBaseUrl, wsBaseUrl: remote.wsBaseUrl },
              },
              roleOnRemote: flags.role,
              roleHere: flags.roleHere,
              agentWrites: flags.agentsAuto ? "auto" : "ask",
              twoWay: !flags.oneWay,
            }),
          );
          const formatted = linkCli.formatLinkResult(result, {
            [here.environmentId]: here.label,
            [remote.environmentId]: remote.label,
          });
          yield* Console.log(`${formatted.text}\n`);
          if (!formatted.ok) {
            return yield* new LinkCliError({ message: "Not every direction was linked." });
          }
        }),
      ),
    ),
  ),
);

const linkListCommand = Command.make("list", { baseDir: baseDirFlag, json: jsonFlag }).pipe(
  Command.withDescription(
    "List this node's links: the nodes it acts on and the nodes acting on it.",
  ),
  Command.withHandler((flags) =>
    linkHandler(
      quietly(
        flags.json,
        Effect.scoped(
          Effect.gen(function* () {
            const here = yield* connectHere(flags);
            const linkCli = yield* loadLinkCli;
            const list = yield* linkStep(() => linkCli.nodeLinksApiOf(here.client).list());
            yield* Console.log(
              flags.json ? JSON.stringify(list) : `${linkCli.formatLinkList(list, here.label)}\n`,
            );
          }),
        ),
      ),
    ),
  ),
);

const linkRemoveCommand = Command.make("remove", {
  baseDir: baseDirFlag,
  node: Argument.String("node").pipe(
    Argument.withDescription("The linked node's name or environment id (see `ryco link list`)."),
  ),
  direction: Flag.Literals("direction", ["both", "outbound", "inbound"]).pipe(
    Flag.withDescription(
      "`outbound`: this node stops acting on it; `inbound`: it stops acting on this node (its session ends at once); `both` (default).",
    ),
    Flag.withDefault("both" as const),
  ),
}).pipe(
  Command.withDescription(
    "Remove this node's links with another node. The other node keeps its side until it is removed there too.",
  ),
  Command.withHandler((flags) =>
    linkHandler(
      Effect.scoped(
        Effect.gen(function* () {
          const here = yield* connectHere({ baseDir: flags.baseDir, json: false });
          const linkCli = yield* loadLinkCli;
          const api = linkCli.nodeLinksApiOf(here.client);
          const named = linkCli.linksNaming(yield* linkStep(() => api.list()), flags.node);
          const removals = [
            ...(flags.direction === "inbound" ? [] : named.outbound).map((link) => ({
              linkId: link.linkId,
              direction: "outbound" as const,
              line: `${here.label} → ${link.peerLabel}`,
            })),
            ...(flags.direction === "outbound" ? [] : named.inbound).map((link) => ({
              linkId: link.linkId,
              direction: "inbound" as const,
              line: `${link.peerLabel} → ${here.label}`,
            })),
          ];
          if (removals.length === 0) {
            return yield* new LinkCliError({
              message: `No link with "${flags.node}". See \`ryco link list\`.`,
            });
          }
          for (const removal of removals) {
            yield* linkStep(() =>
              api.remove({ linkId: removal.linkId, direction: removal.direction }),
            );
            yield* Console.log(`Removed ${removal.line}`);
          }
          yield* Console.log("");
        }),
      ),
    ),
  ),
);

export const linkCommand = Command.make("link").pipe(
  Command.withDescription(
    "Link this node with other nodes so their agents work together (`docs/linked-nodes.md`).",
  ),
  Command.withSubcommands([linkAddCommand, linkListCommand, linkRemoveCommand]),
);

// The MCP client runs the separate, scoped stdio bridge. Only setup and administration
// use the same short-lived local owner connection as 'ryco link'.
const mcpFlags = { baseDir: baseDirFlag, json: jsonFlag };

const mcpSetupCommand = Command.make("setup", {
  ...mcpFlags,
  client: Flag.Literals("client", AgentControlExternalClientKind.literals).pipe(
    Flag.withDefault("codex" as const),
  ),
  project: Flag.String("project").pipe(
    Flag.withDescription(
      "Limit access to this project ID. Omit for all current and future projects.",
    ),
    Flag.optional,
  ),
  ssh: Flag.String("ssh").pipe(
    Flag.withDescription("SSH alias or user@host for reaching this machine from the app."),
    Flag.optional,
  ),
  requestWork: Flag.Boolean("request-work").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Also allow requests for tasks and worktrees. Each requires approval in Ryco.",
    ),
  ),
}).pipe(
  Command.withDescription(
    "Pair a new external app and print its MCP configuration. Grants reads of threads, projects, workspaces and machine defaults.",
  ),
  Command.withHandler((flags) =>
    quietly(
      true,
      Effect.scoped(
        Effect.gen(function* () {
          const here = yield* connectHere(flags, "ryco mcp setup");
          const { setupMcp } = yield* Effect.promise(() => import("../cliRemote/mcp.ts"));
          yield* setupMcp(here, flags);
        }),
      ),
    ),
  ),
);

const mcpListCommand = Command.make("list", mcpFlags).pipe(
  Command.withDescription("List this machine's external app connections."),
  Command.withHandler((flags) =>
    quietly(
      true,
      Effect.scoped(
        Effect.gen(function* () {
          const here = yield* connectHere(flags, "ryco mcp list");
          const { listMcp } = yield* Effect.promise(() => import("../cliRemote/mcp.ts"));
          yield* listMcp(here, flags);
        }),
      ),
    ),
  ),
);

const mcpRevokeCommand = Command.make("revoke", { ...mcpFlags, id: Argument.String("id") }).pipe(
  Command.withDescription("Revoke an external integration by ID from ryco mcp list."),
  Command.withHandler((flags) =>
    quietly(
      true,
      Effect.scoped(
        Effect.gen(function* () {
          const here = yield* connectHere(flags, "ryco mcp revoke");
          const { revokeMcp } = yield* Effect.promise(() => import("../cliRemote/mcp.ts"));
          yield* revokeMcp(here, flags);
        }),
      ),
    ),
  ),
);

export const mcpCommand = Command.make("mcp").pipe(
  Command.withDescription("Connect other apps to this machine through MCP."),
  Command.withSubcommands([mcpSetupCommand, mcpListCommand, mcpRevokeCommand]),
);
