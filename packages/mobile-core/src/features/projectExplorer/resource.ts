import {
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
  type WsRpcClient,
} from "@ryco/client-runtime/rpc";
import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import { retainIssueChanges } from "@ryco/client-runtime/state/issues";
import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import type { Project } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { CommandFailure } from "../../bridge/implement.ts";
import { createCell, subscribeAll } from "../../bridge/source.ts";
import { nodeRoleAllows } from "../../connection/nodeRoleAccess.ts";
import type { PhoneCore } from "../../runtime.ts";
import { projectContext, type ProjectRef } from "../projects/context.ts";
import { isLiveTaskOwner } from "../tasks/model/tasksMachinesModel.ts";
import { describeExplorerProblem, explorerText } from "./model.ts";

export type ExplorerRef = ProjectRef;
export interface ExplorerCheckout {
  readonly client: WsRpcClient;
  readonly project: Project;
  readonly cwd: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly allows: (method: string) => boolean;
  readonly list: <T>(key: string, load: () => Promise<T>) => Promise<T>;
}
interface Selected extends ExplorerCheckout {
  readonly shell: object;
  readonly changing: boolean;
  readonly watch: boolean;
  readonly check: () => void;
}
interface Request<Value> {
  readonly kind: string;
  readonly methods: readonly string[];
  readonly load: (target: ExplorerCheckout, isCurrent: () => boolean) => Promise<Value>;
  readonly delayMs?: number;
  readonly pollMs?: (value: Value) => number | null;
}
interface Reading {
  readonly kind: string;
  readonly params: ExplorerRef;
  readonly selected: Selected;
  readonly value: unknown;
}
const keyOf = ({ environmentId, projectId }: ExplorerRef) =>
  JSON.stringify([environmentId, projectId]);
const same = (left: Selected | null, right: Selected | null) =>
  left?.client === right?.client &&
  left?.shell === right?.shell &&
  left?.cwd === right?.cwd &&
  left?.watch === right?.watch &&
  left?.environmentId === right?.environmentId &&
  left?.projectId === right?.projectId &&
  left?.project.preferredRemoteName === right?.project.preferredRemoteName;

type Family = "issues" | "work-items" | "actions";
function problemOf(error: unknown) {
  switch (describeExplorerProblem(error, "").kind) {
    case "offline":
      return "offline";
    case "no-remote":
      return "repository";
    case "unsupported":
      return "unsupported";
    case "error":
      return "failure";
  }
}

/** Only an open topic can authorize a change. Keep the project's connection and the exact
 * detail it showed together. No revision or list survives a change of live shell. */
export function explorerResource(core: PhoneCore, family: Family) {
  const ctx = projectContext(core);
  const lifecycle = core.platform.appLifecycle;
  const supervisor = core.registry.driver.supervisor;
  const active = new Map<string, Reading>();
  const pending = new Set<string>();
  const changes = createCell<{ refresh: string | null }>({ refresh: null });
  type CachedList = { readonly at: number; readonly reading: Promise<unknown> };
  const listLifetime = family === "actions" ? 10_000 : 15_000;
  const lists = new WeakMap<object, Map<string, CachedList>>();
  function select(ref: ExplorerRef) {
    const { machine, project, live } = ctx.read(ref);
    if (!machine || !project) return { target: null, why: "gone" } as const;
    const { environmentId, id: projectId, cwd } = project;
    const connection = supervisor.read(environmentId);
    const shell = connection?.shellSnapshotReadiness.read();
    if (
      !connection ||
      !shell ||
      machine.stale ||
      !machine.shellCurrent ||
      (machine.connectionState !== "connected" && machine.connectionState !== "read-only")
    )
      return { target: null, why: "offline" } as const;
    // A task can finish after the owner's access changes on the same connection.
    const allows = (method: string) => {
      const current = ctx.machineOf(ctx.workspace.read(), environmentId);
      return (
        !!current &&
        (current.role === undefined || nodeRoleAllows(current.role, method)) &&
        ctx.allows(environmentId, method) &&
        (method !== WS_METHODS.serverCreateLocalTask || isLiveTaskOwner(current))
      );
    };
    const watch =
      family !== "actions" &&
      allows(WS_METHODS.issuesSubscribeChanges) &&
      readEnvironmentServerConfig(environmentId)?.environment.capabilities.issueChanges === true;
    const target: Selected = {
      environmentId,
      projectId,
      cwd,
      project,
      client: connection.client,
      shell,
      watch,
      allows,
      changing: live,
      check: captureReviewedSendReadiness(environmentId, () => supervisor.read(environmentId)),
      // One family owns the bounded list cache. Never retain search queries or details here.
      list<T>(key: string, load: () => Promise<T>) {
        const cache = lists.get(shell) ?? new Map<string, CachedList>();
        lists.set(shell, cache);
        const id = JSON.stringify([
          environmentId,
          projectId,
          cwd,
          project.preferredRemoteName,
          key,
        ]);
        const found = cache.get(id);
        // Reuse a recent answer while the filter changes. Do not retain it indefinitely
        // on a machine that has no change stream.
        if (found && Date.now() - found.at < listLifetime) return found.reading as Promise<T>;
        if (cache.size >= 8) cache.clear();
        const reading = load();
        cache.set(id, { at: Date.now(), reading });
        void reading.catch(() => {
          if (cache.get(id)?.reading === reading) cache.delete(id);
        });
        return reading;
      },
    };
    return { target, why: null };
  }

  function open<Value>(params: ExplorerRef, request: Request<Value>) {
    const key = keyOf(params);
    let selected: Selected | null = null;
    let revision: string | null = null;
    let value: Value | null = null;
    let failure: ReturnType<typeof problemOf> | null = null;
    let loading = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unwatch = () => {};
    function current() {
      const selection = select(params);
      if (selection.target && !request.methods.every(selection.target.allows))
        return { target: null, why: "denied" } as const;
      return selection;
    }
    function forget() {
      if (revision) active.delete(revision);
      revision = null;
    }
    function stop() {
      generation++;
      if (timer !== undefined) clearTimeout(timer);
      unwatch();
      unwatch = () => {};
      forget();
      selected = null;
      value = null;
      failure = null;
      loading = false;
    }
    return {
      read: () => {
        const { target, why } = current();
        const busy = pending.has(key);
        const applicable = !!target && same(selected, target);
        const problem = why ?? (applicable ? failure : null);
        return {
          value: applicable ? value : null,
          loading: !problem && (loading || !applicable),
          problem: problem ? explorerText()(problem) : null,
          revision: applicable ? revision : null,
          busy,
          can: (method: string) =>
            !!(applicable && revision && !busy && target?.changing && target.allows(method)),
        };
      },
      subscribe(notify: () => void) {
        const follow = (refresh = false) => {
          const { target } = current();
          if (!target || !lifecycle.isForeground()) {
            if (selected) lists.delete(selected.shell);
            stop();
            notify();
            return;
          }
          if (!same(selected, target)) {
            stop();
            selected = target;
            if (target.watch) {
              const scope =
                family === "issues"
                  ? { kind: "repository" as const, cwd: target.cwd }
                  : { kind: "jira" as const, projectId: target.projectId };
              unwatch = retainIssueChanges(
                target.client.issues,
                scope,
                () => {
                  // One underlying feed is shared by the list and any open details.
                  // Its first subscriber can leave before the other readers do.
                  lists.delete(target.shell);
                  changes.write({ refresh: key });
                },
                {
                  reattaching: false,
                  isCurrent: () => same(target, select(params).target),
                },
              );
            }
          } else if (!refresh) {
            notify();
            return;
          }
          if (refresh) forget();
          if (timer !== undefined) clearTimeout(timer);
          const version = ++generation;
          const valid = () => version === generation && same(target, current().target);
          loading = true;
          failure = null;
          notify();
          const run = async () => {
            if (!valid()) return;
            try {
              const next = await request.load(target, valid);
              if (!valid()) return;
              forget();
              revision = core.platform.randomUUID();
              active.set(revision, { selected: target, params, kind: request.kind, value: next });
              value = next;
              const after = request.pollMs?.(next);
              if (after != null && after > 0) timer = setTimeout(() => follow(true), after);
            } catch (error) {
              if (!valid()) return;
              forget();
              failure = problemOf(error);
            }
            loading = false;
            notify();
          };
          if (request.delayMs && request.delayMs > 0)
            timer = setTimeout(() => void run(), request.delayMs);
          else void run();
        };
        const end = subscribeAll(
          [
            ctx.subscribe,
            core.settings.subscribeConnections,
            subscribeEnvironmentServerConfigs,
            (changed) => lifecycle.subscribe(() => changed()),
            (changed) => useLocalTasksStore.subscribe(changed),
            () => changes.subscribe(() => follow(changes.read().refresh === key)),
          ],
          () => follow(),
        );
        follow();
        return () => {
          end();
          stop();
        };
      },
    };
  }

  async function write<Params extends ExplorerRef, Result, Value = unknown>(
    edit: ExplorerRef & { readonly revision: string },
    method: string,
    perform: (target: ExplorerCheckout, params: Params, value: Value) => Promise<Result>,
    fallback: string,
    kind: string,
  ): Promise<Result> {
    const key = keyOf(edit);
    const stale = () => new CommandFailure("failed", explorerText()("stale"));
    if (pending.has(key)) throw new CommandFailure("failed", explorerText()("other"));
    const entry = active.get(edit.revision);
    const { target } = select(edit);
    if (
      !entry ||
      keyOf(entry.params) !== key ||
      entry.kind !== kind ||
      !same(entry.selected, target) ||
      !target?.changing ||
      !target.allows(method) ||
      !lifecycle.isForeground()
    )
      throw stale();
    pending.add(key);
    changes.write({ refresh: null });
    let refresh = false;
    try {
      try {
        entry.selected.check();
      } catch {
        throw stale();
      }
      if (active.get(edit.revision) !== entry) throw stale();
      // The named topic registered both values together. The bridge sends only its revision.
      const result = await perform(target, entry.params as Params, entry.value as Value);
      // Polishing draft text and opening a task do not change the issue on the host.
      refresh =
        method !== WS_METHODS.textGenerationGenerateIssueContent &&
        method !== WS_METHODS.serverCreateLocalTask;
      if (refresh) lists.delete(target.shell);
      if (!same(target, select(edit).target))
        throw new CommandFailure("failed", explorerText()("changed"));
      return result;
    } catch (cause) {
      if (cause instanceof CommandFailure) throw cause;
      throw new CommandFailure("failed", fallback);
    } finally {
      pending.delete(key);
      changes.write({ refresh: refresh ? key : null });
    }
  }
  return { open, write };
}
