import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import { findThreadWorktree, resolveThreadWorkspaceRoot } from "@ryco/client-runtime/state/files";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { every, subscribeAll } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import { nodeRoleAllows } from "../../connection/nodeRoleAccess.ts";
import type { PhoneCore } from "../../runtime.ts";
import { workspaceSource } from "../chats/sources.ts";
import { scriptsContract } from "./contract.ts";
import { scriptRows, scriptRunRequest } from "./model/projectScriptsModel.ts";
import {
  isMachineOnline,
  MAX_SCRIPT_RUNS,
  scriptRuns,
  takesTerminals,
  type ScriptRun,
} from "./runs.ts";

const runFailure = failureOf(scriptsContract.commands.run);
const stopFailure = failureOf(scriptsContract.commands.stop);
const closeFailure = failureOf(scriptsContract.commands.close);

/** A run says how long it takes. */
const CLOCK_MS = 1_000;

interface ChatParams {
  readonly environmentId: string;
  readonly threadId: string;
}

export function scriptsFeature(core: PhoneCore): Feature {
  const workspace = workspaceSource(core);
  const runs = scriptRuns(core);
  const { apis } = core.composer.services;
  const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);

  /** The chat's folder and whether a terminal may be opened in it now. */
  function placeOf(params: ChatParams) {
    const environmentId = EnvironmentId.make(params.environmentId);
    const { environments, projects, threads, worktrees } = workspace.read();
    const here = (entry: { readonly environmentId: string }) =>
      entry.environmentId === params.environmentId;
    const machine = environments.find(here) ?? null;
    const thread = threads.find((entry) => here(entry) && entry.id === params.threadId) ?? null;
    const project = projects.find((entry) => here(entry) && entry.id === thread?.projectId) ?? null;
    const worktree = thread === null ? null : findThreadWorktree(thread, worktrees);
    const capability = readNodeMethodCapability(
      apis.readConnection(environmentId),
      environmentId,
      WS_METHODS.terminalOpen,
    );
    return {
      environmentId,
      threadId: ThreadId.make(params.threadId),
      machine,
      thread,
      project,
      cwd: resolveThreadWorkspaceRoot({ thread, worktree, project }),
      worktreePath: worktree?.worktreePath ?? thread?.worktreePath ?? null,
      isOnline: isMachineOnline(machine?.connectionState),
      roleAllows:
        machine?.role !== undefined &&
        nodeRoleAllows(machine.role, WS_METHODS.terminalWrite) &&
        (capability.allowed || capability.kind !== "role"),
      isReady: machine !== null && takesTerminals(core, machine),
    };
  }
  type Place = ReturnType<typeof placeOf>;

  function blockedReason(place: Place): string | null {
    const t = translator();
    const machine = place.machine?.label ?? "Ryco";
    if (!place.isOnline) return t("scripts.offline", { machine });
    if (!place.roleAllows) return t("scripts.role", { machine });
    if (!place.isReady) return t("scripts.notReady", { machine });
    if (runs.of(place.environmentId, place.threadId).length >= MAX_SCRIPT_RUNS) {
      return t("scripts.tooMany");
    }
    return null;
  }

  function duration(fromMs: number, toMs: number): string {
    const t = translator();
    const seconds = Math.max(0, Math.floor((toMs - fromMs) / 1_000));
    if (seconds < 60) return t("scripts.seconds", { count: seconds });
    const minutes = Math.floor(seconds / 60);
    return minutes < 60
      ? t("scripts.minutes", { count: minutes, seconds: seconds % 60 })
      : t("scripts.hours", { count: Math.floor(minutes / 60), minutes: minutes % 60 });
  }

  function statusOf(run: ScriptRun): string {
    const t = translator();
    const time = duration(run.startedAtMs, run.endedAtMs ?? Date.now());
    switch (run.phase) {
      case "starting":
        return t("scripts.starting");
      case "running":
        return run.stopping ? t("scripts.stopping") : t("scripts.running", { time });
      case "finished":
        return run.exitCode === null
          ? t("scripts.finished", { time })
          : t("scripts.exited", { code: run.exitCode, time });
      case "failed":
        return t("scripts.failed");
      case "lost":
        return t("scripts.lost");
    }
  }
  const toneOf = ({ phase, exitCode }: ScriptRun) =>
    phase === "starting" || phase === "running"
      ? ("working" as const)
      : phase === "finished" && (exitCode ?? 0) === 0
        ? ("ended" as const)
        : ("failed" as const);

  const find = (params: ChatParams & { readonly runId: string }) => {
    const { thread } = placeOf(params);
    const run = runs.find(params.runId);
    const value = run?.read();
    return thread !== null &&
      value?.environmentId === params.environmentId &&
      value.threadId === params.threadId
      ? run!
      : null;
  };

  return implementFeature(scriptsContract, {
    topics: {
      page: (params) => ({
        read: () => {
          const t = translator();
          const place = placeOf(params);
          const { thread, project, cwd } = place;
          const isMissing = thread === null || project === null || cwd === null;
          const blocked = isMissing ? null : blockedReason(place);
          const scripts = isMissing ? [] : scriptRows(project.scripts);
          return {
            state: {
              missing: isMissing
                ? { title: t("scripts.missing"), detail: t("scripts.missingDetail") }
                : null,
              project: project?.name ?? "",
              blocked,
              canRun: !isMissing && blocked === null,
              place: place.worktreePath === null ? t("scripts.inFolder") : t("scripts.inWorktree"),
              noScripts: scripts.length === 0 ? t("scripts.none") : null,
              texts: {
                title: t("scripts.title"),
                runs: t("scripts.runs"),
                command: t("scripts.command"),
                commandLabel: t("scripts.commandLabel"),
                placeholder: t("scripts.placeholder"),
                run: t("scripts.run"),
              },
            },
            lists: {
              scripts: scripts.map(({ id, name, command, symbol, setup }) => ({
                id,
                name,
                detail: setup ? `${command} · ${t("scripts.setup")}` : command,
                symbol,
                accessibilityLabel: t("scripts.runNamed", { name }),
              })),
              runs: isMissing
                ? []
                : runs.of(place.environmentId, place.threadId).map((run) => ({
                    id: run.id,
                    name: run.name,
                    status: statusOf(run),
                    tone: toneOf(run),
                  })),
            },
          };
        },
        subscribe: (onChange) =>
          subscribeAll(
            [workspace.subscribe, runs.subscribe, i18n.subscribe, every(CLOCK_MS)],
            onChange,
          ),
      }),
      output: (params) => ({
        read: () => {
          const t = translator();
          const run = find(params)?.read() ?? null;
          const { isReady } = placeOf(params);
          const isAlive = run?.phase === "running" || run?.phase === "starting";
          return {
            state: {
              missing:
                run === null
                  ? { title: t("scripts.runMissing"), detail: t("scripts.runMissingDetail") }
                  : null,
              title: run?.name ?? "",
              command: run?.command ?? "",
              status: run === null ? "" : statusOf(run),
              tone: run === null ? "ended" : toneOf(run),
              notice:
                run === null
                  ? null
                  : run.phase === "failed"
                    ? (run.error ?? t("scripts.failedDetail"))
                    : run.phase === "lost"
                      ? t("scripts.lostDetail")
                      : isAlive && !isReady
                        ? t("scripts.disconnected")
                        : null,
              cut: run?.isCut === true ? t("scripts.cut") : null,
              empty:
                run !== null && run.lines.length === 0
                  ? isAlive
                    ? t("scripts.noOutputYet")
                    : t("scripts.noOutput")
                  : null,
              canStop: run?.phase === "running" && !run.stopping && isReady,
              canForce: run?.phase === "running" && run.stopping && isReady,
              canClose: run !== null && !isAlive,
              terminalId: run?.phase === "running" || run?.phase === "finished" ? run.id : null,
              texts: {
                stop: t("scripts.stop"),
                force: t("scripts.force"),
                close: t("scripts.close"),
                copy: t("scripts.copy"),
                copied: t("scripts.copied"),
                more: t("scripts.more"),
                newest: t("scripts.newest"),
                openTerminal: t("scripts.openTerminal"),
                done: t("scripts.done"),
              },
            },
            lists: { lines: run?.lines ?? [] },
          };
        },
        subscribe: (onChange) =>
          subscribeAll(
            [workspace.subscribe, runs.subscribe, i18n.subscribe, every(CLOCK_MS)],
            onChange,
          ),
      }),
    },
    commands: {
      run: async ({ scriptId, command, ...params }) => {
        const t = translator();
        const place = placeOf(params);
        const { project, cwd } = place;
        if (project === null || cwd === null) throw runFailure("failed", t("scripts.missing"));
        const blocked = blockedReason(place);
        if (blocked !== null) throw runFailure("failed", blocked);
        const script = project.scripts.find(({ id }) => id === scriptId);
        if (scriptId !== null && script === undefined) {
          throw runFailure("failed", t("scripts.gone"));
        }
        const text = script?.command ?? command ?? "";
        const request = scriptRunRequest({
          command: text,
          projectCwd: project.cwd,
          workspaceCwd: cwd,
          worktreePath: place.worktreePath,
        });
        if (request === null) throw runFailure("failed", t("scripts.blank"));
        return {
          runId: runs.start({
            environmentId: place.environmentId,
            threadId: place.threadId,
            name: script?.name ?? text.trim().split("\n")[0]!,
            command: text.trim(),
            request,
          }),
        };
      },
      stop: async (params) => {
        const run = find(params);
        try {
          await run?.stop();
        } catch (error) {
          throw stopFailure("failed", translator()("scripts.stopFailed"), error);
        }
        return {};
      },
      close: async (params) => {
        const run = find(params);
        try {
          await run?.close();
        } catch (error) {
          throw closeFailure("failed", translator()("scripts.stopFailed"), error);
        }
        return {};
      },
    },
  });
}
