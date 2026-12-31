import { readDiskUsageProgressively } from "@ryco/client-runtime/projectSettings/diskUsage";
import type { WorkspaceDirectAction } from "@ryco/client-runtime/projectSettings/workspaceActions";
import { workspaceReviewErrorMessage } from "@ryco/client-runtime/projectSettings/workspaceReview";
import {
  availableWorkspaceActions,
  workspaceInspectionSignature,
} from "@ryco/client-runtime/projectSettings/workspaces";
import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import type { WorkspaceActionId } from "@ryco/client-runtime/state/lifecycle";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { projectContext, type ProjectRef } from "../projects/context.ts";
import { applyReviewedDelete, changeWorkspace, previewWorkspaceDelete } from "./actions.ts";
import { projectWorkspacesContract } from "./contract.ts";
import {
  currentDisk,
  currentInspection,
  type SettledInspection,
  type SettledDisk,
} from "./data.ts";
import { type DeleteReview, resolved, sectionView, translator } from "./view.ts";

const key = (ref: ProjectRef) => JSON.stringify([ref.environmentId, ref.projectId]);

export function projectWorkspacesFeature(core: PhoneCore): Feature {
  const ctx = projectContext(core);
  const { apis, newId } = core.composer.services;
  const sections = new Map<string, ReturnType<typeof createSection>>();

  function createSection(ref: ProjectRef) {
    const environmentId = EnvironmentId.make(ref.environmentId);
    const projectId = ProjectId.make(ref.projectId);
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const listener of listeners) listener();
    };
    const allowed = (method: string) => ctx.allows(environmentId, method);
    const readConnection = () => apis.readConnection(environmentId);
    const guard = () =>
      captureReviewedSendReadiness(environmentId, readConnection, translator()("review.changed"));

    function access() {
      const context = ctx.read(ref);
      const lifecycle =
        context.project &&
        context.access.canInspectWorkspaces &&
        allowed(WS_METHODS.lifecycleListWorkspaces)
          ? apis.read(environmentId)?.lifecycle
          : undefined;
      const inspect = lifecycle?.listWorkspaces;
      const measure = allowed(WS_METHODS.lifecycleDiskUsage) ? lifecycle?.diskUsage : undefined;
      const writable =
        context.canEdit &&
        context.access.canChangeWorkspaces &&
        typeof lifecycle?.previewWorkspace === "function" &&
        typeof lifecycle.applyWorkspace === "function" &&
        allowed(WS_METHODS.lifecyclePreviewWorkspace) &&
        allowed(WS_METHODS.lifecycleApplyWorkspace);
      return {
        lifecycle: writable ? lifecycle : undefined,
        inspect,
        measure,
        unavailable: context.unavailable ?? (writable ? null : translator()("access")),
        signature: workspaceInspectionSignature(context.worktrees),
        connection: readConnection(),
      };
    }

    let last: ReturnType<typeof access> | null = null;
    let inspected: { requestKey: string; value: SettledInspection } | null = null;
    let measured: { requestKey: string; value: SettledDisk } | null = null;
    let inspectionKey = "";
    let diskKey = "";
    let stopMeasure = () => {};
    let busy: string | null = null;
    let error: { action: WorkspaceDirectAction; detail: string } | null = null;
    let review: DeleteReview | null = null;

    function measure(refresh: boolean) {
      stopMeasure();
      const read = last?.measure;
      if (!read) return;
      diskKey = newId();
      stopMeasure = readDiskUsageProgressively({
        read,
        projectId,
        refresh,
        onResult: (result, final) => {
          measured = {
            requestKey: diskKey,
            value: { status: "ready", workspaces: result.workspaces, refreshing: !final },
          };
          notify();
        },
        onError: () => {
          measured = { requestKey: diskKey, value: { status: "unavailable" } };
          notify();
        },
      });
      notify();
    }

    /** A chat update or a language change must not rerun Git or restart the disk poll. */
    function sync(force = false) {
      if (!listeners.size) return;
      const next = access();
      const replaced = last?.connection !== next.connection || last.inspect !== next.inspect;
      const changed = replaced || last?.signature !== next.signature;
      if (replaced) {
        inspected = null;
        measured = null;
        error = null;
      }
      if (!next.lifecycle || (changed && !review?.applying)) review = null;
      const readDisk = changed || force || next.measure !== last?.measure;
      last = next;
      if (changed || force) {
        const requestKey = newId();
        inspectionKey = requestKey;
        const finish = (value: SettledInspection) => {
          if (!listeners.size || requestKey !== inspectionKey) return;
          inspected = { requestKey, value };
          notify();
        };
        void next.inspect?.({ projectId }).then(
          (summaries) =>
            finish({
              status: "ready",
              summaries: summaries.filter((row) => row.projectId === projectId),
              refreshing: false,
            }),
          (reason: unknown) =>
            finish({ status: "error", message: workspaceReviewErrorMessage(reason, "") }),
        );
      }
      if (readDisk) measure(false);
      notify();
    }
    const inspection = () => currentInspection(inspected, inspectionKey);
    function rowOf(id: string, action: WorkspaceActionId) {
      const result = inspection();
      if (result.status !== "ready" || result.refreshing || busy !== null) return;
      return result.summaries.find(
        (row) => row.worktreeId === id && availableWorkspaceActions(row).includes(action),
      );
    }

    async function change(id: string, action: WorkspaceDirectAction) {
      const { lifecycle } = access();
      const row = rowOf(id, action);
      if (!row || !lifecycle || review) return;
      const check = guard();
      busy = id;
      error = null;
      notify();
      try {
        await changeWorkspace(lifecycle, { worktreeId: row.worktreeId, action }, (result) => {
          check();
          if (
            !listeners.size ||
            access().lifecycle !== lifecycle ||
            result.workspace.main ||
            result.workspace.projectId !== projectId ||
            result.workspace.worktreeId !== row.worktreeId ||
            result.request.worktreeId !== row.worktreeId ||
            result.request.action !== action ||
            result.request.discard ||
            result.request.deleteBranch ||
            result.request.deleteConversations
          )
            throw new Error(translator()("review.changed"));
        });
      } catch (reason) {
        error = { action, detail: workspaceReviewErrorMessage(reason, "") };
      } finally {
        busy = null;
        sync(true);
      }
    }

    /** A new attempt invalidates the old confirmation immediately, even when options change back. */
    async function preview(id: string, deleting: boolean) {
      const { lifecycle } = access();
      const row = rowOf(id, "delete-workspace");
      if (!row || !lifecycle || review?.applying) return;
      const { worktreeId } = row;
      const next: DeleteReview = {
        worktreeId,
        name: row.title.trim() || row.branch,
        deleting,
        token: newId(),
        check: guard(),
        last: review?.current ?? review?.last ?? null,
        current: null,
        applying: false,
        failure: null,
        summary: null,
      };
      review = next;
      notify();
      try {
        const result = await previewWorkspaceDelete(lifecycle, worktreeId, deleting);
        if (review !== next) return;
        const request = result.request;
        if (
          result.workspace.main ||
          result.workspace.projectId !== projectId ||
          result.workspace.worktreeId !== worktreeId ||
          request.worktreeId !== worktreeId ||
          request.action !== "remove-checkout" ||
          (result.effects.discard &&
            (request.discard !== true ||
              request.deleteBranch !== true ||
              (request.deleteConversations === true) !== deleting))
        ) {
          throw new Error(translator()("review.changed"));
        }
        next.current = { status: "ready", preview: result };
        const summary = lifecycle.summarizeChanges;
        if (resolved(next).losesWork && summary && allowed(WS_METHODS.lifecycleSummarizeChanges)) {
          next.summary = undefined;
          void summary({ worktreeId })
            .then(
              (value) => value.summary?.trim() || null,
              () => null,
            )
            .then((text) => {
              if (review === next) {
                next.summary = text;
                notify();
              }
            });
        }
      } catch (reason) {
        if (review !== next) return;
        next.current = { status: "error", message: workspaceReviewErrorMessage(reason, "") };
      }
      notify();
    }

    async function confirm(token: string, confirmedLoss: boolean) {
      const current = review;
      if (!current || current.token !== token || current.applying || current.failure) return;
      const { preview, blocked, losesWork } = resolved(current);
      if (
        !preview ||
        blocked ||
        (losesWork && !confirmedLoss) ||
        !rowOf(current.worktreeId, "delete-workspace")
      )
        return;
      const { lifecycle } = access();
      if (!lifecycle) return;
      try {
        current.check();
      } catch {
        current.current = { status: "error", message: translator()("review.changed") };
        notify();
        return;
      }
      current.applying = true;
      notify();
      const failure = await applyReviewedDelete(lifecycle, preview, translator()("review.check"));
      if (review === current) {
        current.applying = false;
        current.failure = failure;
        if (!failure) review = null;
      }
      sync(true);
    }

    let stop = () => {};
    const source = {
      read: () => {
        const t = translator();
        return sectionView({
          inspection: last?.inspect ? inspection() : { status: "unavailable" },
          disk: last?.measure ? currentDisk(measured, diskKey) : { status: "unavailable" },
          measure: !!last?.measure,
          unavailable: last?.unavailable ?? null,
          busy,
          review,
          error: error
            ? [t(error.action === "archive" ? "archiveFailed" : "restoreFailed"), error.detail]
                .filter(Boolean)
                .join("\n")
            : null,
        });
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        if (listeners.size === 1) {
          stop = ctx.subscribe(() => sync());
          sync();
        }
        return () => {
          listeners.delete(listener);
          if (listeners.size) return;
          stop();
          stopMeasure();
          review = null;
          sections.delete(key(ref));
        };
      },
    };
    return {
      source,
      change,
      confirm,
      refresh: () => {
        if (!busy && !review) {
          error = null;
          sync(true);
        }
      },
      measure: () => {
        if (access().measure) measure(true);
      },
      open: (id: string) => (!review ? preview(id, false) : undefined),
      toggle: (deleting: boolean) =>
        review && resolved(review).conversationCount > 0 && !review.failure
          ? preview(review.worktreeId, deleting)
          : undefined,
      retry: () => (review ? preview(review.worktreeId, review.deleting) : undefined),
      close: () => {
        if (!review?.applying) {
          review = null;
          notify();
        }
      },
    };
  }

  const active = (ref: ProjectRef) => sections.get(key(ref));
  return implementFeature(projectWorkspacesContract, {
    topics: {
      section: (ref) => {
        const section = active(ref) ?? createSection(ref);
        sections.set(key(ref), section);
        return section.source;
      },
    },
    commands: {
      refresh: (p) => {
        active(p)?.refresh();
        return {};
      },
      measure: (p) => {
        active(p)?.measure();
        return {};
      },
      archive: async (p) => {
        await active(p)?.change(p.worktreeId, "archive");
        return {};
      },
      restore: async (p) => {
        await active(p)?.change(p.worktreeId, "restore");
        return {};
      },
      reviewDelete: async (p) => {
        await active(p)?.open(p.worktreeId);
        return {};
      },
      deleteConversations: async (p) => {
        await active(p)?.toggle(p.deleting);
        return {};
      },
      retryReview: async (p) => {
        await active(p)?.retry();
        return {};
      },
      closeReview: (p) => {
        active(p)?.close();
        return {};
      },
      confirmDelete: async (p) => {
        await active(p)?.confirm(p.token, p.confirmedLoss);
        return {};
      },
    },
  });
}
