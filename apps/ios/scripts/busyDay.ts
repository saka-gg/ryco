/**
 * The machines and chats of a full working day, for the chats list: chats that wait, work, failed and
 * ended, on three machines. The agent brings about what waits and works; times, pull requests and
 * other things that take days are written into the nodes' data.
 *
 *   node apps/ios/scripts/busyDay.ts [busy | quiet | one | empty | many | groups | group-edges | crowd]
 *
 * starts one of the scenes and prints a pairing link for each machine.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { MACHINES, pr, type DayChat, type MachineId } from "./dayChat.ts";
import { CROWD, GROUP_EDGES, GROUPS } from "./groupDays.ts";
import { startScratchNode, type ScratchNode } from "./scratchNode.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * `busy` and `quiet` are three machines, `one` has one, `many` has a list of hundreds. `groups` is
 * the day the design of the work groups shows, `group-edges` its limits, and `crowd` sixty chats in
 * twelve groups on seven machines (`groupDays.ts`).
 */
export const SCENES = [
  ...(["busy", "quiet", "one", "empty", "many"] as const),
  ...(["groups", "group-edges", "crowd"] as const),
] as const;
export type Scene = (typeof SCENES)[number];

const COORDINATOR = "Coordinate the settings redesign over web, desktop and phone";
const CHATS: ReadonlyArray<DayChat> = [
  {
    ...{ title: COORDINATOR, project: "storefront", machine: "m5", asks: "[work]", ago: 95 },
    branch: "feature/settings-redesign-with-search-and-deep-links-for-every-section",
  },
  {
    ...{ title: "Settings redesign: web", project: "storefront", branch: "settings/web" },
    ...{ machine: "m5", asks: "[work]", ago: 60, parent: COORDINATOR },
  },
  {
    ...{ title: "Settings redesign: phone", project: "storefront", branch: "settings/phone" },
    ...{ machine: "m5", ago: 30, parent: COORDINATOR, pullRequest: pr(94, "open") },
  },
  {
    ...{ title: "Settings redesign: copy", project: "storefront", branch: "settings/copy" },
    ...{ machine: "m5", ago: 50, parent: COORDINATOR },
  },
  {
    ...{ title: "Compare the importer's options", project: "data-tools", branch: "main" },
    ...{ machine: "m4", ago: 25, parent: "Which database for the importer?" },
  },
  {
    ...{ title: "Fix flaky checkout test", project: "storefront", branch: "fix/checkout-flake" },
    ...{ machine: "m5", asks: "[approve: Run the checkout test 20 times]", ago: 3, quiet: 75 },
  },
  {
    ...{ title: "Which database for the importer?", project: "data-tools", branch: "main" },
    ...{ machine: "m4", ago: 12, quiet: 200 },
    asks: "[ask: SQLite in the repository, or the shared Postgres?]",
  },
  {
    ...{ title: "Plan the billing migration", project: "storefront", branch: "plan/billing" },
    ...{ machine: "m5", ago: 40, quiet: 120 },
    asks: "[plan: Copy invoices, compare for a week, then switch]",
  },
  {
    ...{ title: "Rewrite the launcher in Tauri", project: "launcher", machine: "m5" },
    ...{ branch: "feat/tauri-launcher", asks: "[work]", ago: 14, quiet: 50 },
    pullRequest: pr(662, "open"),
  },
  {
    title: "Rewrite the iPhone app in native Swift and keep the Expo app working until parity",
    ...{ project: "mobile", branch: "ios-native", machine: "m5", asks: "[work]", ago: 125 },
    ...{ pullRequest: pr(1430, "open", { draft: true }), queued: "Then the settings" },
  },
  {
    ...{ title: "Continue the dashboard from the checkpoint", project: "life-dashboard" },
    ...{ branch: "feat/widgets", machine: "m5", asks: "[work]", ago: 0.6, quiet: 25 },
  },
  {
    ...{ title: "Answer the review comments", project: "storefront", branch: "fix/review" },
    ...{ machine: "m5", goesOn: true, ago: 9, quiet: 280 },
  },
  {
    ...{ title: "Test the launcher on Windows", project: "launcher", branch: "check/win-lock" },
    ...{ machine: "pc", asks: "[work]", ago: 6, quiet: 240 },
  },
  {
    ...{ title: "Port the importer to streams", project: "data-tools", branch: "feat/streams" },
    ...{ machine: "m4", failed: true, ago: 20, quiet: 270 },
  },
  {
    ...{ title: "Validate the Windows build", project: "launcher", branch: "check/win-build" },
    ...{ machine: "pc", ago: 3, quiet: 3, pullRequest: pr(660, "merged") },
  },
  {
    ...{ title: "Tidy the release notes", project: "storefront", branch: "main" },
    ...{ machine: "m5", ago: 60, quiet: 60 },
  },
  {
    ...{ title: "Explain the cache invalidation bug", project: "storefront", branch: "main" },
    ...{ machine: "m4", ago: 180, quiet: 180 },
  },
  {
    ...{ title: "Speed up the product search", project: "storefront", branch: "perf/search" },
    ...{ machine: "m5", ago: 300, quiet: 300, pullRequest: pr(91, "open") },
  },
  {
    ...{ title: "Shrink the launcher's icon set", project: "launcher", branch: "chore/icons" },
    ...{ machine: "m5", ago: 360, quiet: 360 },
  },
  {
    ...{ title: "Upgrade to Swift 6.2", project: "mobile", branch: "chore/swift-62" },
    ...{ machine: "m5", day: [1, "18:42"], pullRequest: pr(1412, "open", { failing: true }) },
  },
  {
    ...{ title: "Write a smoke test for sign-in", project: "storefront", branch: "test/sign-in" },
    ...{ machine: "m5", day: [1, "16:05"], pullRequest: pr(88, "merged") },
  },
  {
    ...{ title: "Draw the sleep chart", project: "life-dashboard", branch: "feat/sleep" },
    ...{ machine: "m5", day: [1, "11:30"] },
  },
  {
    ...{ title: "Compare CSV parsers", project: "data-tools", branch: "main" },
    ...{ machine: "m4", day: [2, "15:00"] },
  },
  { title: "What does a Tauri sidecar do?", machine: "m5", day: [2, "14:00"] },
  {
    ...{ title: "Fix the crash on rotation", project: "mobile", branch: "fix/rotation" },
    ...{ machine: "m5", day: [3, "15:00"], pullRequest: pr(1398, "merged") },
  },
  {
    ...{ title: "Rename the settings keys", project: "launcher", branch: "chore/settings" },
    ...{ machine: "pc", day: [3, "14:00"] },
  },
  {
    ...{ title: "Import last year's steps", project: "life-dashboard", branch: "feat/steps" },
    ...{ machine: "m5", day: [4, "15:00"] },
  },
  {
    ...{ title: "Group the checkout errors", project: "storefront", branch: "feat/errors" },
    ...{ machine: "m5", day: [4, "14:00"], pullRequest: pr(84, "merged") },
  },
  {
    ...{ title: "Move the docs to the new theme", project: "storefront", branch: "docs/theme" },
    ...{ machine: "m5", day: [3, "12:00"], snoozed: true },
  },
  {
    ...{ title: "Try the new widget sizes", project: "life-dashboard", branch: "feat/sizes" },
    ...{ machine: "m5", day: [4, "12:00"], snoozed: true },
  },
];
const ARCHIVED = 38;
/** How many copies of each done chat of the first machine `many` has. */
const COPIES = 30;

const iso = (time: number) => new Date(time).toISOString();

/** A time of day, so many days from today. */
function at(days: number, time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.setHours(hours!, minutes!, 0, 0);
}

/** The next 18:00, unless that is about to pass. */
function limitReset(): number {
  const today = at(0, "18:00");
  return today - Date.now() > 5 * MINUTE ? today : at(1, "18:00");
}

const changedAt = (chat: DayChat, scene: Scene) => {
  const ago = scene === "quiet" ? (chat.quiet ?? chat.ago) : chat.ago;
  return chat.day === undefined ? Date.now() - ago! * MINUTE : at(-chat.day[0], chat.day[1]);
};

/** What the agent's own turn leaves out. */
function writeChat(database: DatabaseSync, threadId: string, chat: DayChat, scene: Scene): void {
  const time = iso(changedAt(chat, scene));
  const set = (table: string, values: Readonly<Record<string, string | number | null>>) => {
    const columns = Object.keys(values).map((name) => `${name} = ?`);
    database
      .prepare(`UPDATE ${table} SET ${columns.join(", ")} WHERE thread_id = ?`)
      .run(...Object.values(values), threadId);
  };
  set("projection_threads", {
    created_at: chat.created === undefined ? time : iso(Date.now() - chat.created * MINUTE),
    ...{ updated_at: time, latest_user_message_at: time },
    branch: chat.branch ?? null,
  });
  set("projection_turns", { requested_at: time, started_at: time });
  set("projection_thread_sessions", { updated_at: time });
  database
    .prepare(
      "UPDATE projection_turns SET completed_at = ? WHERE thread_id = ? AND completed_at IS NOT NULL",
    )
    .run(time, threadId);
  database
    .prepare(
      "UPDATE projection_threads SET latest_completed_turn_at = ? WHERE thread_id = ? AND latest_completed_turn_at IS NOT NULL",
    )
    .run(time, threadId);
  if (chat.goesOn === true && scene !== "quiet") {
    set("projection_thread_sessions", { status: "running" });
  }
  if (chat.asleep === true) set("projection_thread_sessions", { status: "stopped" });
  if (chat.groupTitle !== undefined) {
    set("projection_threads", {
      work_group_json: JSON.stringify({ customTitle: chat.groupTitle }),
    });
  }
  if (chat.temporary === true) {
    const rule = { afterMinutes: null, onClose: false, onSettle: false };
    set("projection_threads", { temporary_json: JSON.stringify({ rule, since: time }) });
  }
  if (chat.snoozed === true) {
    set("projection_threads", { snoozed_until: iso(at(1, "09:00")), snoozed_at: iso(Date.now()) });
  }
  if (chat.failed === true && scene !== "quiet") {
    const turn = database
      .prepare("SELECT latest_turn_id AS id FROM projection_threads WHERE thread_id = ?")
      .get(threadId) as { readonly id: string };
    const limit = {
      limitId: `usage-limit:${threadId}:${turn.id}`,
      ...{ provider: "cursor", providerInstanceId: "cursor", turnId: turn.id },
      message: "You have hit your usage limit.",
      ...{ limitedAt: time, resetAt: iso(limitReset()), autoResume: false, updatedAt: time },
    };
    set("projection_threads", { usage_limit_json: JSON.stringify(limit) });
  }
  if (chat.asks?.startsWith("[plan") === true)
    set("projection_threads", { interaction_mode: "plan" });
  if (chat.project === undefined) {
    database
      .prepare(
        "UPDATE projection_projects SET kind = 'chat' WHERE project_id = (SELECT project_id FROM projection_threads WHERE thread_id = ?)",
      )
      .run(threadId);
  }
  const { pullRequest } = chat;
  if (pullRequest === undefined) return;
  const worktreeId = randomUUID();
  database
    .prepare(
      `INSERT INTO projection_worktrees (worktree_id, project_id, branch, origin, pr_number, pr_title,
         pr_state, pr_is_draft, created_at, updated_at)
       SELECT ?, project_id, ?, 'branch', ?, ?, ?, ?, ?, ? FROM projection_threads WHERE thread_id = ?`,
    )
    .run(
      ...[worktreeId, chat.branch!, pullRequest.number, chat.title, pullRequest.state],
      ...[pullRequest.draft === true ? 1 : 0, time, time, threadId],
    );
  set("projection_threads", { worktree_id: worktreeId });
  if (pullRequest.failing !== true) return;
  const watch = {
    watchId: `demo#${pullRequest.number}`,
    number: pullRequest.number,
    url: `https://git.example.invalid/demo/pull/${pullRequest.number}`,
    ...{ worktreeId, startedAt: time, startedBy: "agent", news: true, autoFix: null },
    ...{ headSha: "0123abc", failingChecks: 2, passed: false, conflicting: false },
    ...{ delivering: false, lastChangeAt: time },
  };
  database
    .prepare(
      "INSERT INTO projection_thread_pull_request_watches (thread_id, watches_json, summary_json, active_count, updated_at) VALUES (?, ?, ?, 1, ?)",
    )
    .run(
      threadId,
      JSON.stringify({ active: [], ended: [] }),
      JSON.stringify({ active: [watch], ended: [] }),
      time,
    );
}

/** The chat again under another id. Only the list knows it. */
function copyChat(
  database: DatabaseSync,
  threadId: string,
  changes: Readonly<Record<string, string>>,
): void {
  for (const table of ["projection_threads", "projection_thread_sessions"]) {
    const names = (
      database.prepare(`PRAGMA table_info(${table})`).all() as unknown as ReadonlyArray<{
        readonly name: string;
      }>
    ).map(({ name }) => name);
    const own: Record<string, string> = { ...changes, thread_id: changes["thread_id"]! };
    const values = names.map((name) =>
      (table === "projection_threads" || name === "thread_id") && name in own ? "?" : name,
    );
    const given = names.filter((_, index) => values[index] === "?").map((name) => own[name]!);
    database
      .prepare(
        `INSERT INTO ${table} (${names.join(", ")}) SELECT ${values.join(", ")} FROM ${table} WHERE thread_id = ?`,
      )
      .run(...given, threadId);
  }
}

type StartedChat = readonly [threadId: string, chat: DayChat];

async function fill(
  node: ScratchNode,
  chats: ReadonlyArray<DayChat>,
  scene: Scene,
): Promise<ReadonlyArray<StartedChat>> {
  // Before the first chat, so that one that is about to work has none of it on its clock.
  for (const project of new Set(chats.map((chat) => chat.project ?? "sidecar"))) {
    await node.addProject(project);
  }
  const started: Array<StartedChat> = [];
  const start = async (chat: DayChat) => {
    const asks = scene === "quiet" ? undefined : chat.asks;
    const threadId = await node.startThread(chat.title, asks ?? "Say hello", {
      project: chat.project ?? "sidecar",
      asksFirst: asks?.startsWith("[approve") === true,
      detached: asks !== undefined,
    });
    started.push([threadId, chat]);
    if (chat.queued !== undefined && scene !== "quiet") {
      // Answers only once the message is a turn, which this one never is.
      node.sendMessage(threadId, chat.queued).catch(() => {});
    }
  };
  // Several at a time: each is a process of its own.
  const waiting = [...chats];
  const startAll = async () => {
    for (let chat = waiting.shift(); chat !== undefined; chat = waiting.shift()) await start(chat);
  };
  await Promise.all([startAll(), startAll(), startAll(), startAll()]);
  // What the agent asks for arrives a moment after its turn began.
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  await node.changeData((database) => {
    for (const [threadId, chat] of started) {
      writeChat(database, threadId, chat, scene);
      const parent = started.find(([, { title }]) => title === chat.parent)?.[0];
      if (parent === undefined) continue;
      database
        .prepare(
          "UPDATE projection_threads SET lineage_parent_thread_id = ?, lineage_root_thread_id = ?, lineage_relationship = 'delegated' WHERE thread_id = ?",
        )
        .run(parent, parent, threadId);
    }
    const done = started.filter(
      ([, chat]) => chat.asks === undefined && !chat.snoozed && !chat.goesOn,
    );
    const [first] = done;
    if (first === undefined || first[1].machine !== "m5") return;
    for (let index = 0; index < ARCHIVED; index += 1) {
      const time = iso(Date.now() - (5 * DAY + index * 60 * MINUTE));
      const changes = { thread_id: randomUUID(), title: `Archived ${index + 1}` };
      copyChat(database, first[0], { ...changes, updated_at: time, archived_at: time });
    }
    if (scene !== "many") return;
    for (const [threadId, chat] of done) {
      for (let index = 1; index <= COPIES; index += 1) {
        const time = iso(changedAt(chat, scene) - index * 7 * MINUTE);
        const changes = { thread_id: randomUUID(), title: `${chat.title} ${index}` };
        copyChat(database, threadId, { ...changes, updated_at: time });
      }
    }
  });
  return started;
}

/** What a chat records of the one on another machine that started it, as a link would. */
async function linkOverMachines(
  machines: ReadonlyArray<{ readonly node: ScratchNode; chats: ReadonlyArray<StartedChat> }>,
): Promise<void> {
  for (const { node, chats } of machines) {
    const links = chats.flatMap(([threadId, { parent }]) => {
      if (parent === undefined || chats.some(([, { title }]) => title === parent)) return [];
      for (const other of machines) {
        const found = other.chats.find(([, { title }]) => title === parent);
        if (found === undefined) continue;
        const nodeLabel = MACHINES[found[1].machine].name;
        const startedBy = {
          environmentId: other.node.environmentId,
          threadId: found[0],
          nodeLabel,
        };
        return [{ threadId, workGroup: JSON.stringify({ startedBy }) }];
      }
      return [];
    });
    if (links.length === 0) continue;
    await node.changeData((database) => {
      const link = database.prepare(
        "UPDATE projection_threads SET work_group_json = ? WHERE thread_id = ?",
      );
      for (const { threadId, workGroup } of links) link.run(workGroup, threadId);
    });
  }
}

const chatsOf = (scene: Scene): ReadonlyArray<DayChat> => {
  if (scene === "groups") return GROUPS;
  if (scene === "group-edges") return GROUP_EDGES;
  return scene === "crowd" ? CROWD : CHATS;
};

/** Starts the scene's machines, the one with the most chats first. */
export async function startBusyDay(scene: Scene): Promise<ReadonlyArray<ScratchNode>> {
  const all = Object.keys(MACHINES) as ReadonlyArray<MachineId>;
  const chats = chatsOf(scene);
  const ids =
    scene === "one" || scene === "empty" || scene === "many"
      ? all.slice(0, 1)
      : all.filter((id) => chats.some(({ machine }) => machine === id));
  const nodes: Array<ScratchNode> = [];
  const started: Array<{ node: ScratchNode; chats: ReadonlyArray<StartedChat> }> = [];
  try {
    await Promise.all(
      ids.map(async (id, index) => {
        const node = await startScratchNode({
          machine: MACHINES[id],
          codexLimitResetsAt: scene === "busy" && id === "m4" ? new Date(limitReset()) : undefined,
        });
        nodes[index] = node;
        if (scene === "empty") return;
        const own = chats.filter(({ machine }) => machine === id);
        started[index] = { node, chats: await fill(node, own, scene) };
      }),
    );
    await linkOverMachines(started.filter(Boolean));
  } catch (error) {
    await Promise.allSettled(nodes.map((node) => node?.stop()));
    throw error;
  }
  return nodes;
}

if (import.meta.main) {
  const scene = SCENES.find((name) => name === (process.argv[2] ?? "busy"));
  if (scene === undefined) throw new Error(`The scenes are ${SCENES.join(", ")}.`);
  const nodes = await startBusyDay(scene);
  for (const node of nodes) console.log(await node.pairingUrl());
  console.log("Ctrl-C stops the machines.");
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void Promise.allSettled(nodes.map((node) => node.stop())).finally(() => process.exit(0));
    });
  }
}
