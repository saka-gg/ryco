import { refreshLocalTasks, useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import {
  WS_METHODS,
  type KanbanSaveInput,
  type KanbanSnapshot,
  type LocalTask,
  type ServerConfig,
} from "@ryco/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { requireEnvironmentConnection } from "~/environments/runtime";
import { useEnvironmentServerConfigSelector } from "~/hooks/useChatsAvailability";
import { readHostedRpcCapability, useHostedRpcCapability } from "~/hostedHub/capabilities";
import { errorMessage } from "~/lib/errorMessage";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { boardCoverage } from "../../tasks/taskBoard.logic";
import { canWriteTask, useTaskBoard } from "../../tasks/useTaskBoard";
import { layoutOf, projectBoards } from "./taskLayouts";

const supportsBoards = (config: ServerConfig | null) =>
  config ? config.environment.capabilities.kanban === true : null;
type Loaded = { session: object; snapshot: KanbanSnapshot };

function checkSaveSize(change: KanbanSaveInput) {
  if (new TextEncoder().encode(JSON.stringify(change)).byteLength > 3.5 * 1024 * 1024)
    throw new Error("Board changes are too large. Import a smaller view.");
}

function ensureCurrent(valid: boolean) {
  if (!valid) throw new Error("The connection changed. Reopen Kanban to confirm your changes.");
}

/** Task fields follow the existing task change stream. Recheck the layout on
 * focus and while visible, including pure reorders without a task edit. */
export function useKanbanNode(checkout: ProjectCheckoutOption) {
  const { environmentId, projectId } = checkout;
  const supported = useEnvironmentServerConfigSelector(environmentId, supportsBoards);
  const read = useHostedRpcCapability(WS_METHODS.serverGetKanban, environmentId);
  const write = useHostedRpcCapability(WS_METHODS.serverSaveKanban, environmentId);
  const scope = useMemo(() => ({ environmentId, projectId }), [environmentId, projectId]);
  const { sources, cards } = useTaskBoard(scope);
  const source = sources[0];
  const machine = source?.machine;
  const session = supported && read.allowed ? machine?.session : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState("");
  const [attempt, retry] = useState(0);
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const snapshot = session && loaded?.session === session ? loaded.snapshot : null;
  // A layout response can arrive before the corresponding task stream change.
  // Never save a projection that silently drops a different client's placements.
  const coverage = source && boardCoverage(source);
  const incomplete = useMemo(() => {
    if (!snapshot || coverage !== "live") return false;
    const ids = new Set(cards.map(({ task }) => task.taskId));
    return snapshot.boards.some((b) => b.columns.some((c) => c.taskIds.some((id) => !ids.has(id))));
  }, [snapshot, cards, coverage]);

  useEffect(() => {
    if (!session) {
      setLoaded(null);
      setFailure("");
      return;
    }
    let disposed = false;
    let fetching = false;
    async function refresh() {
      if (disposed || fetching || pending.current || !session || document.hidden) return;
      if (!readHostedRpcCapability(WS_METHODS.serverGetKanban, environmentId).allowed) return;
      fetching = true;
      try {
        const result = await requireEnvironmentConnection(environmentId).client.server.getKanban({
          projectId,
        });
        fetching = false;
        if (disposed || pending.current) return;
        setLoaded((prev) =>
          prev?.session === session &&
          (prev.snapshot.revision > result.revision ||
            (!incomplete && prev.snapshot.revision === result.revision))
            ? prev
            : { session, snapshot: result },
        );
        setFailure("");
      } catch (cause) {
        if (!disposed) setFailure(errorMessage(cause, "Could not load the board from this node."));
      }
      fetching = false;
    }
    if (incomplete) void refreshLocalTasks(environmentId);
    void refresh();
    const timer = window.setInterval(refresh, 12_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [environmentId, projectId, session, attempt, incomplete]);

  const reload = useCallback(() => {
    retry((n) => n + 1);
    void refreshLocalTasks(environmentId);
  }, [environmentId]);
  const ready = coverage === "live" && !!snapshot;
  const writable = !!(ready && !incomplete && write.allowed && machine?.writable);
  const boards = useMemo(() => projectBoards(snapshot?.boards ?? [], cards), [cards, snapshot]);

  const layouts = useMemo(() => boards.map(layoutOf), [boards]);

  async function commit(change: KanbanSaveInput | LocalTask) {
    const method =
      "taskId" in change ? WS_METHODS.serverDeleteLocalTask : WS_METHODS.serverSaveKanban;
    const valid = () =>
      !!machine &&
      canWriteTask(machine, {}) &&
      readHostedRpcCapability(method, environmentId).allowed;
    if (!session || !writable || !valid())
      throw new Error("Reconnect to this node before editing tasks.");
    if (pending.current) throw new Error("Wait for the current change to save.");
    pending.current = true;
    setSaving(true);
    try {
      const server = requireEnvironmentConnection(environmentId).client.server;
      if ("taskId" in change) {
        await server.deleteLocalTask({ taskId: change.taskId, expectedRevision: change.revision });
        ensureCurrent(valid());
        useLocalTasksStore.getState().removeTask(environmentId, change.taskId);
      } else {
        checkSaveSize(change);
        const result = await server.saveKanban(change);
        ensureCurrent(valid());
        setLoaded({ session, snapshot: { revision: result.revision, boards: result.boards } });
        if (result.changedTasks.length > 32) await refreshLocalTasks(environmentId);
        else
          for (const task of result.changedTasks)
            useLocalTasksStore.getState().applyTask(environmentId, task);
      }
      setFailure("");
    } catch (cause) {
      pending.current = false;
      setSaving(false);
      reload();
      throw cause;
    }
    pending.current = false;
    setSaving(false);
  }
  return {
    machine,
    supported,
    ready,
    writable,
    saving,
    boards,
    layouts,
    revision: snapshot?.revision ?? 0,
    failure: !read.allowed
      ? (read.reason ?? "Connect to the node to open Kanban.")
      : supported && !machine
        ? "Kanban requires owner access to this node’s tasks."
        : coverage === "failed" || coverage === "partial"
          ? "Could not read the complete task list."
          : coverage === "offline" || coverage === "saved"
            ? "Reconnect to the node to open Kanban."
            : failure || (incomplete ? "Syncing tasks with this node…" : ""),
    reload,
    commit,
  };
}
