/**
 * Automations of every kind on a scratch node. Nothing on its command line makes one, and each
 * would first have to be approved, so they are written into its database while it is stopped.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { ScratchNode } from "./scratchNode.ts";
import type { ControlRequests } from "./uiTests.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

interface Seed {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: Readonly<Record<string, unknown>>;
  /** Hours from now; null: it never runs again by itself. */
  readonly next: number | null;
  readonly isOff?: boolean;
  /** The newest first, in hours from now. */
  readonly runs?: ReadonlyArray<{
    readonly at: number;
    readonly status: "completed" | "failed" | "rejected";
    readonly detail?: string;
  }>;
}

const every = (hours: number, from = -48) => ({
  kind: "fixed-interval",
  startsAt: inHours(from),
  intervalMs: hours * HOUR,
  endsAt: inHours(60 * 24),
});

/** Nine in Tokyo is midnight UTC; the days are Monday to Friday there and here. */
function hoursToNightly(): number {
  const next = new Date();
  do next.setUTCHours(24, 0, 0, 0);
  while ([0, 6].includes(next.getUTCDay()));
  return (next.getTime() - Date.now()) / HOUR;
}

/** The one whose run waits comes last: a machine asks for it as soon as it starts. */
const seeds = (): ReadonlyArray<Seed> => [
  {
    id: "nightly",
    title: "Nightly tests",
    prompt: "Run every test and open a chat with what failed.",
    schedule: {
      kind: "calendar",
      timeZone: "Asia/Tokyo",
      localTime: "09:00",
      weekdays: [1, 2, 3, 4, 5],
      startsAt: inHours(-72),
      endsAt: inHours(60 * 24),
    },
    next: hoursToNightly(),
    runs: [
      { at: -4, status: "failed", detail: "The agent did not start: its command was not found." },
      { at: -28, status: "completed" },
      { at: -52, status: "rejected" },
    ],
  },
  {
    id: "packages",
    title: "Update packages",
    prompt: "Bring the dependencies up to date.",
    schedule: every(6, 2),
    next: 2,
  },
  {
    id: "paused",
    title: "Weekly summary",
    prompt: "Sum up what changed this week.",
    schedule: every(7 * 24),
    next: null,
    isOff: true,
    runs: [{ at: -30, status: "completed" }],
  },
  {
    id: "webhook",
    title: "Answer new issues",
    prompt: "Read the new issue and suggest an answer.",
    schedule: { kind: "webhook" },
    next: null,
    runs: [{ at: -2, status: "completed" }],
  },
  {
    id: "past",
    title: "Release reminder",
    prompt: "Write the release notes.",
    schedule: { kind: "once", runAt: inHours(-26) },
    next: null,
    runs: [{ at: -26, status: "completed" }],
  },
  {
    id: "due",
    title: "Morning review",
    prompt: "Say hello",
    schedule: every(24, -24.1),
    next: -0.1,
  },
];

function write(file: string, work: (database: DatabaseSync) => void): void {
  const database = new DatabaseSync(file);
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    work(database);
  } finally {
    database.close();
  }
}

function seed(database: DatabaseSync, only: ReadonlySet<string>): void {
  // The first one is the demo project; a chat without a project makes one of its own later.
  const project = database
    .prepare("SELECT project_id FROM projection_projects ORDER BY created_at LIMIT 1")
    .get();
  if (project === undefined) throw new Error("The node has no project.");
  const projectId = String(project["project_id"]);
  const place = { runtimeMode: "full-access", envMode: "local" } as const;
  for (const table of ["automations", "automation_runs", "automation_read_state", "proposals"]) {
    database.exec(`DELETE FROM agent_control_${table}`);
  }
  for (const each of seeds().filter(({ id }) => only.size === 0 || only.has(id))) {
    const enabled = each.isOff !== true;
    const definition = {
      enabled,
      schedule: each.schedule,
      execution: {
        projectId,
        title: each.title,
        prompt: each.prompt,
        modelSelection: { instanceId: "cursor", model: "default" },
        ...place,
      },
    };
    database
      .prepare(
        `INSERT INTO agent_control_automations (automation_id, principal_json, project_id,
          provider_instance_id, definition_json, revision, enabled, cancelled, cancelled_at,
          next_run_at, created_at, updated_at) VALUES (?, ?, ?, 'cursor', ?, 1, ?, 0, NULL, ?, ?, ?)`,
      )
      .run(
        each.id,
        JSON.stringify({ kind: "automation-owner", projectId, ...place }),
        projectId,
        JSON.stringify(definition),
        enabled ? 1 : 0,
        each.next === null ? null : inHours(each.next),
        new Date(Date.now() - 4 * DAY).toISOString(),
        new Date(Date.now() - 3 * DAY).toISOString(),
      );
    for (const [index, run] of (each.runs ?? []).entries()) {
      database
        .prepare(
          `INSERT INTO agent_control_automation_runs (run_id, automation_id, automation_revision,
            project_id, provider_instance_id, scheduled_for, coalesced_occurrences, status,
            safe_failure_detail, created_at, updated_at, completed_at)
          VALUES (?, ?, 1, ?, 'cursor', ?, 0, ?, ?, ?, ?, ?)`,
        )
        .run(
          `${each.id}-${index}`,
          each.id,
          projectId,
          inHours(run.at),
          run.status,
          run.detail ?? null,
          ...[inHours(run.at), inHours(run.at), inHours(run.at)],
        );
    }
  }
}

/**
 * `POST /automations` puts them all back as they were, or only those its body names in a list, and
 * `POST /automation-moved` with `{id}` changes one behind the phone's back, so that the machine
 * refuses the next change of it. `POST /token-saving` with `{isOn}` turns the machine's token saving
 * on or off; it starts again for it.
 * `POST /automation-called` calls its webhook with a wrong signature.
 */
export function automationRequests(node: ScratchNode): ControlRequests {
  return {
    "/automations": async (body) => {
      const { only = [] } = JSON.parse(body) as { only?: ReadonlyArray<string> };
      await node.pause();
      try {
        write(node.database, (database) => seed(database, new Set(only)));
      } finally {
        await node.resume();
      }
      return "";
    },
    "/token-saving": async (body) => {
      const { isOn } = JSON.parse(body) as { isOn: boolean };
      const file = path.join(path.dirname(node.database), "settings.json");
      await node.pause();
      try {
        const settings = JSON.parse(fs.readFileSync(file, "utf8")) as object;
        fs.writeFileSync(file, JSON.stringify({ ...settings, tokenSaving: isOn }));
      } finally {
        await node.resume();
      }
      return "";
    },
    "/automation-moved": async (body) => {
      const { id } = JSON.parse(body) as { id: string };
      write(node.database, (database) => {
        database
          .prepare(
            "UPDATE agent_control_automations SET revision = revision + 1 WHERE automation_id = ?",
          )
          .run(id);
      });
      return "";
    },
    "/automation-called": async (body) => {
      const { id } = JSON.parse(body) as { id: string };
      let hookId = "";
      write(node.database, (database) => {
        const row = database
          .prepare("SELECT hook_id FROM automation_hooks WHERE automation_id = ?")
          .get(id);
        hookId = String(row?.["hook_id"]);
      });
      const { origin } = new URL(await node.pairingUrl());
      const answer = await fetch(new URL(`/api/automation-hooks/${hookId}`, origin), {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=00" },
        body: "{}",
      });
      if (answer.status !== 401) throw new Error(`The webhook answered with ${answer.status}.`);
      return "";
    },
  };
}
