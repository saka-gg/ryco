import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import { getEnvironmentServerConfigsSnapshot } from "@ryco/client-runtime/rpc";
import type { NoteScope } from "@ryco/contracts";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { NOTE_BODY_MAX_LENGTH } from "@ryco/contracts/notes";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { isChatProject } from "@ryco/shared/projectKind";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import { nodeRoleAllows } from "../../connection/nodeRoleAccess.ts";
import type { PhoneCore } from "../../runtime.ts";
import { workspaceSource } from "../chats/sources.ts";
import { notesContract } from "./contract.ts";
import { noteAddress, type NoteReading } from "./projectNotes.ts";

type DocumentState = (typeof notesContract)["topics"]["page"]["state"]["Type"]["documents"][number];

interface PageParams {
  readonly environmentId: string;
  readonly projectId: string;
  readonly worktreeId: string | null;
}

export function notesFeature(core: PhoneCore): Feature {
  const workspace = workspaceSource(core);
  const { notes } = core;
  const { apis } = core.composer.services;
  const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);

  function placeOf(params: PageParams) {
    const environmentId = EnvironmentId.make(params.environmentId);
    const { environments, projects, worktrees } = workspace.read();
    const here = (entry: { readonly environmentId: string }) =>
      entry.environmentId === params.environmentId;
    const machine = environments.find(here) ?? null;
    const project = projects.find((entry) => here(entry) && entry.id === params.projectId) ?? null;
    const worktree =
      params.worktreeId === null
        ? null
        : (worktrees.find((entry) => here(entry) && entry.id === params.worktreeId) ?? undefined);
    return {
      environmentId,
      projectId: ProjectId.make(params.projectId),
      machine,
      project,
      worktreeId: params.worktreeId,
      worktree,
    };
  }
  type Place = ReturnType<typeof placeOf>;

  /**
   * A worktree can go while its page is open, and what was typed last arrives after that. It stays
   * that worktree's: only parameters without a worktree mean the main checkout.
   */
  const addressOf = ({ environmentId, projectId, worktree, worktreeId }: Place, scope: NoteScope) =>
    noteAddress(
      environmentId,
      projectId,
      scope,
      worktree ?? (worktreeId === null ? null : { id: worktreeId, origin: "gone" }),
    );

  function missingOf({ environmentId, machine, project, worktree }: Place) {
    const t = translator();
    if (project === null || machine === null || isChatProject(project)) {
      return { title: t("notes.missing"), detail: t("notes.missingDetail") };
    }
    // Never the main checkout's notes in place of a worktree this phone does not know yet.
    if (worktree === undefined) {
      return { title: t("notes.noWorktree"), detail: t("notes.noWorktreeDetail") };
    }
    const config = getEnvironmentServerConfigsSnapshot().get(environmentId);
    if (config !== undefined && config.environment.capabilities.worktreeNotes !== true) {
      return {
        title: t("notes.unsupported"),
        detail: t("notes.unsupportedDetail", { machine: machine.label }),
      };
    }
    return null;
  }

  function documentState(place: Place, scope: NoteScope): DocumentState {
    const t = translator();
    const { environmentId, projectId } = place;
    const machine = place.machine?.label ?? "Ryco";
    const reading = notes.read(addressOf(place, scope));
    const capability = readNodeMethodCapability(
      apis.readConnection(environmentId),
      environmentId,
      WS_METHODS.notesCommand,
    );
    const mayWrite =
      nodeRoleAllows(place.machine?.role ?? "owner", WS_METHODS.notesCommand) &&
      (capability.allowed || capability.kind !== "role");
    const state = place.machine?.connectionState;
    const isOnline = state === "connected" || state === "read-only";
    const other = reading.draft?.other ?? null;
    const words = statusOf(reading, {
      machine,
      mayWrite,
      isOnline,
      isReady: place.machine?.mutationReady === true && capability.allowed,
      readFailed: notes.readFailed(environmentId, projectId),
    });
    return {
      scope,
      label:
        scope === "project"
          ? t("notes.project")
          : place.worktree?.title?.trim() || place.worktree?.branch || t("notes.mainCheckout"),
      accessibilityLabel: t(scope === "project" ? "notes.projectLabel" : "notes.checkoutLabel"),
      placeholder: t(scope === "project" ? "notes.projectHint" : "notes.checkoutHint"),
      text: reading.text,
      textRevision: reading.textRevision,
      canEdit: reading.text !== null && mayWrite,
      ...words,
      choice:
        other === null
          ? null
          : {
              title: t("notes.conflict"),
              detail: t("notes.conflictDetail", { machine }),
              other: other.body === "" ? t("notes.conflictEmpty") : other.body,
              otherTitle: t("notes.conflictOther", { machine }),
              keep: t("notes.keepMine"),
              discard: t("notes.discardMine"),
            },
    };
  }

  function statusOf(
    { text, draft, isTooLong }: NoteReading,
    facts: {
      readonly machine: string;
      readonly mayWrite: boolean;
      readonly isOnline: boolean;
      readonly isReady: boolean;
      readonly readFailed: boolean;
    },
  ): Pick<DocumentState, "status" | "isProblem" | "retry"> {
    const t = translator();
    const { machine } = facts;
    const quiet = (status: string) => ({ status, isProblem: false, retry: null });
    const problem = (status: string, retry: string | null = null) => ({
      status,
      isProblem: true,
      retry,
    });
    if (text === null) {
      if (!facts.isOnline) return quiet(t("notes.unread", { machine }));
      return facts.readFailed
        ? problem(t("notes.readFailed", { machine }), t("notes.retry"))
        : quiet(t("notes.reading"));
    }
    if (isTooLong) {
      return problem(t("notes.tooLong", { count: NOTE_BODY_MAX_LENGTH }));
    }
    if (draft === null) {
      if (!facts.mayWrite) return quiet(t("notes.readOnly", { machine }));
      return quiet(facts.isOnline ? t("notes.saved") : t("notes.savedOffline", { machine }));
    }
    if (draft.other !== null) return problem(t("notes.undecided"));
    if (draft.saving) return quiet(t("notes.saving"));
    if (draft.problem === "refused") {
      return problem(t("notes.refused", { machine }), t("notes.retry"));
    }
    if (!facts.isReady) return quiet(t("notes.waiting", { machine }));
    return draft.problem === "lost"
      ? problem(t("notes.lost", { machine }), t("notes.retry"))
      : quiet(t("notes.unsaved"));
  }

  return implementFeature(notesContract, {
    topics: {
      page: (params) => ({
        read: () => {
          const t = translator();
          const place = placeOf(params);
          const missing = missingOf(place);
          return {
            state: {
              title: t("notes.title"),
              missing,
              place: [place.project?.name, place.machine?.label].filter(Boolean).join(" · "),
              documents:
                missing === null
                  ? [documentState(place, "worktree"), documentState(place, "project")]
                  : [],
              done: t("notes.done"),
            },
            lists: {},
          };
        },
        subscribe: (onChange) => {
          const close = notes.open(
            EnvironmentId.make(params.environmentId),
            ProjectId.make(params.projectId),
          );
          const stop = subscribeAll(
            [workspace.subscribe, notes.subscribe, i18n.subscribe],
            onChange,
          );
          return () => {
            stop();
            close();
          };
        },
      }),
    },
    commands: {
      write: async ({ scope, text, textRevision, ...params }) => {
        const address = addressOf(placeOf(params), scope);
        await notes.write(address, text, textRevision);
        const now = notes.read(address);
        return { text: now.text ?? text, textRevision: now.textRevision };
      },
      keepMine: async ({ scope, ...params }) => {
        await notes.keepMine(addressOf(placeOf(params), scope));
        return {};
      },
      discardMine: async ({ scope, ...params }) => {
        await notes.discardMine(addressOf(placeOf(params), scope));
        return {};
      },
      refresh: async (params) => {
        const { environmentId, projectId } = placeOf(params);
        await notes.refresh(environmentId, projectId);
        return {};
      },
    },
  });
}
