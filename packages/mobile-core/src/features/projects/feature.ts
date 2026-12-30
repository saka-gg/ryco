import { i18n } from "@ryco/client-runtime/i18n";
import { mobileFilesMessages } from "@ryco/client-runtime/i18n/messages/mobileFiles";
import {
  buildProjectDeleteCommand,
  buildProjectAvatarSetCommand,
  type ProjectMetaPatch,
} from "@ryco/client-runtime/projectSettings/commands";
import {
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import {
  selectSidebarThreadsAcrossEnvironments,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { CommandId, EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { isChatProject } from "@ryco/shared/projectKind";
import {
  displayProjectPath,
  ensureBrowseDirectoryPath,
  findProjectByPath,
  getBrowseParentPath,
  inferProjectTitleFromPath,
  normalizeProjectPathForDispatch,
  resolveInitialProjectBrowsePath,
} from "@ryco/shared/projectPaths";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { createCell, derived, every, subscribeAll } from "../../bridge/source.ts";
import { projectToolsText } from "../../i18n/projectTools.ts";
import { relativeTime } from "../../model/relativeTime.ts";
import type { PhoneCore } from "../../runtime.ts";
import { inboxThreadStatus, type InboxEnvironment } from "../chats/model/inboxModel.ts";
import { buildMachinePickerModel } from "../chats/model/machinePickerModel.ts";
import { buildProjectDetail } from "../chats/model/projectsModel.ts";
import { machineFactsSource, type Workspace } from "../chats/sources.ts";
import {
  buildProjectCreateCommand,
  buildProjectRenameCommand,
  validateNodeWorkspacePath,
} from "../newTask/model/projectActions.ts";
import { projectContext, type ProjectCommand } from "./context.ts";
import {
  projectCheckouts,
  projectSectionLabel,
  projectSettingsGroups,
  copyProjectRouteParams,
} from "./sections.ts";
import { projectsContract } from "./contract.ts";
import { chatTone, sortProjectChats } from "./model.ts";
import { checkProjectRoot, instructionsDraftView } from "./settingsModel.ts";

type SettingsParams = (typeof projectsContract)["topics"]["settings"]["params"]["Type"];
type PageParams = (typeof projectsContract)["topics"]["page"]["params"]["Type"];

/** The rows say how long ago; nothing else changes with time alone. */
const CLOCK_MS = 60_000;

const folderFailure = failureOf(projectsContract.commands.changeRoot);
const instructionsFailure = failureOf(projectsContract.commands.saveInstructions);
const imageFailure = failureOf(projectsContract.commands.clearImage);
const renameFailure = failureOf(projectsContract.commands.rename);
const removeFailure = failureOf(projectsContract.commands.remove);
const browseFailure = failureOf(projectsContract.commands.browse);
const addFailure = failureOf(projectsContract.commands.addFolder);

export function projectsFeature(core: PhoneCore): Feature {
  const context = projectContext(core);
  const { workspace, allows, machineOf, takesChanges } = context;
  const machineFacts = machineFactsSource(core);
  const { apis, newId } = core.composer.services;
  const translator = () => i18n.translator(i18n.getSnapshot(), mobileFilesMessages);

  // Tie each question to the exact project and chat set, including archived chats.
  // Never send the IDs of hidden chats to the view. Drop the scope with its project.
  const scopes = new WeakMap<
    Workspace["projects"][number],
    { ids: readonly string[]; revision: string }
  >();
  const removalScope = (ref: PageParams) => {
    const { project } = context.read(ref);
    const ids = selectSidebarThreadsAcrossEnvironments(useStore.getState())
      .filter(
        (thread) =>
          thread.environmentId === ref.environmentId && thread.projectId === ref.projectId,
      )
      .map((thread) => thread.id)
      .sort();
    if (!project) return { ids, revision: "" };
    const scope = scopes.get(project);
    if (
      scope &&
      scope.ids.length === ids.length &&
      ids.every((id, index) => scope.ids[index] === id)
    )
      return { ids, revision: scope.revision };
    const next = { ids, revision: newId() };
    scopes.set(project, next);
    return next;
  };

  const removalOf = (ref: PageParams, name: string, machine: string) => {
    const t = translator();
    const { ids, revision } = removalScope(ref);
    const chats = ids.length;
    return {
      chats: { count: chats, revision },
      title: t("projects.removeTitle", { name }),
      detail:
        chats === 0
          ? t("projects.removeDetail", { machine })
          : t("projects.removeDetailChats", { machine, count: chats }),
    };
  };

  /** Sends one change; `fail` turns what went wrong into the command's own failure. */
  async function change(
    id: string,
    command: ProjectCommand,
    fail: (message: string, cause?: unknown) => Error,
  ): Promise<void> {
    try {
      await context.dispatch(id, command);
    } catch (error) {
      throw fail(error instanceof Error ? error.message : translator()("projects.failed"), error);
    }
  }

  // Compute availability and the proposed writes together. Re-read both at dispatch so a
  // stale view, another checkout or a concurrent change cannot authorize the write.
  function settings({ environmentId, projectId, folder, instructions }: SettingsParams) {
    const t = translator();
    const ref = { environmentId, projectId };
    const { snapshot, project, machine, access, canEdit, unavailable } = context.read(ref);
    const groups = projectSettingsGroups({ canManageNode: canEdit && access.canManageNode }, t).map(
      (group) => ({
        label: group.label,
        sections: group.sections.map((id) => ({ id, label: projectSectionLabel(id, t) })),
      }),
    );
    const { checkouts, missing } = project
      ? projectCheckouts(
          { project, projects: snapshot.projects, environments: snapshot.environments },
          t,
        )
      : { checkouts: [], missing: [] };
    const copyTargets =
      project && canEdit
        ? missing
            .filter((target) => takesChanges(machineOf(snapshot, target.environmentId)))
            .map((target) => ({
              ...copyProjectRouteParams(
                { environmentId: project.environmentId, projectId: project.id },
                target,
              ),
              label: t("checkout.missing", { machine: target.label }),
            }))
        : [];
    const revision = project?.customAvatarContentHash;
    const currentFolder = project?.cwd ?? "";
    const savedInstructions = project?.customSystemPrompt ?? null;
    const move = checkProjectRoot(currentFolder, folder?.draft ?? "");
    const folderError =
      folder !== null && folder.previous !== currentFolder
        ? t("projects.changed")
        : move.kind === "invalid"
          ? t("projects.addInvalidPath")
          : null;
    const proposedFolder =
      move.kind === "move" && folderError === null && unavailable === null ? move.next : null;
    const view = instructionsDraftView(savedInstructions, instructions?.draft ?? null, t);
    const instructionsError =
      instructions !== null && instructions.previous !== savedInstructions
        ? t("projects.changed")
        : view.value.length > view.max
          ? t("projects.tooLong", { max: view.max })
          : null;
    return {
      proposedFolder,
      nextInstructions: view.next,
      state: {
        name: project?.name ?? "",
        machine: machine?.label ?? "",
        unavailable,
        canEdit,
        nodeReason: canEdit ? access.nodeReason : null,
        groups: project ? groups : [],
        checkouts,
        copyTargets,
        customImage: revision
          ? { revision, title: t("checkout.imageTitle"), detail: t("checkout.imageDetail") }
          : null,
        removal: removalOf(ref, project?.name ?? "", machine?.label ?? ""),
        currentFolder,
        savedInstructions,
        folderError,
        confirmFolder:
          proposedFolder === null
            ? null
            : t("projects.confirmFolder", { current: currentFolder, next: proposedFolder }),
        canChangeFolder: proposedFolder !== null,
        instructionsError,
        canSaveInstructions: unavailable === null && instructionsError === null && view.dirty,
        counter: view.counter,
        counterTone: view.counterTone,
        maxCharacters: view.max,
        texts: {
          title: t("projects.settings"),
          rename: t("projects.rename"),
          removeImage: t("checkout.image"),
          remove: t("projects.remove"),
          current: t("checkout.current"),
          checkoutsHint: checkouts.length > 1 ? t("checkout.choose") : t("checkout.where"),
          copyHere: t("checkout.copy"),
          root: t("projects.root"),
          changeRoot: t("projects.changeRoot"),
          instructions: t("projects.instructions"),
          instructionsHint: t("projects.instructionsHint"),
          save: t("projects.renameSave"),
          revert: t("projects.revert"),
          cancel: t("projects.cancel"),
        },
      },
    };
  }

  async function saveSetting(
    { environmentId, projectId }: PageParams,
    patch: ProjectMetaPatch,
    fail: (message: string, cause?: unknown) => Error,
  ) {
    try {
      await context.update({ environmentId, projectId }, patch);
    } catch (error) {
      throw fail(error instanceof Error ? error.message : translator()("projects.failed"), error);
    }
    return {};
  }

  const page = ({ environmentId, projectId }: PageParams) => {
    const id = EnvironmentId.make(environmentId);
    const branch = createCell<string | null>(null);
    const chatsOf = derived(
      (input: {
        readonly threads: NonNullable<ReturnType<typeof buildProjectDetail>>["projectThreads"];
        readonly machine: InboxEnvironment | undefined;
        readonly names: ReadonlyMap<string, string>;
        readonly minute: number;
      }) =>
        sortProjectChats(
          input.threads.map((thread) => {
            const { state, label } = inboxThreadStatus(thread, input.machine);
            const tone = chatTone(state);
            const updatedAt = thread.updatedAt ?? thread.createdAt;
            const status = tone === "quiet" ? null : label;
            const workspaceName =
              thread.worktreeId == null ? null : (input.names.get(thread.worktreeId) ?? null);
            const time = relativeTime(updatedAt);
            return {
              id: thread.id,
              threadId: thread.id,
              title: thread.title,
              status,
              tone,
              workspace: workspaceName,
              time,
              updatedAt,
              accessibilityLabel: [thread.title, status, workspaceName, time]
                .filter((part) => part !== null)
                .join(", "),
            };
          }),
        ).map(({ updatedAt: _updatedAt, ...row }) => row),
    );

    const detailOf = derived((input: Workspace) =>
      buildProjectDetail({
        ...input,
        environmentId: id,
        projectId: ProjectId.make(projectId),
      }),
    );
    const threadsOf = derived(
      ({ detail }: { readonly detail: ReturnType<typeof buildProjectDetail> }) => ({
        threads: detail
          ? [
              ...detail.projectThreads,
              ...detail.activeWorktrees.flatMap((group) => group.threads),
              ...detail.archivedWorktrees.flatMap((group) => group.threads),
            ]
          : [],
        names: new Map<string, string>(
          (detail ? [...detail.activeWorktrees, ...detail.archivedWorktrees] : []).map(
            ({ worktree }) => [worktree.id, worktree.title?.trim() || worktree.branch],
          ),
        ),
      }),
    );

    /** Which branch the project's folder is on, asked once per connection. */
    let askedOver: unknown = null;
    const askBranch = () => {
      const api = apis.read(id);
      const cwd = detailOf(workspace.read())?.project.cwd;
      if (api === undefined || cwd === undefined || api === askedOver) return;
      if (!allows(id, WS_METHODS.vcsRefreshStatus)) return;
      askedOver = api;
      api.vcs.refreshStatus({ cwd }).then(
        ({ refName }) => branch.write(refName),
        // A folder without git has no branch, and the page does without the line.
        () => {},
      );
    };

    return {
      read: () => {
        const t = translator();
        const tools = projectToolsText();
        const current = workspace.read();
        const machine = machineOf(current, environmentId);
        const detail = detailOf(current);
        const { threads, names } = threadsOf({ detail });
        const minute = Math.floor(Date.now() / CLOCK_MS);
        const chats = chatsOf({ threads, machine, names, minute });
        const working = chats.filter(({ tone }) => tone === "working").length;
        const name = detail?.project.name ?? "";
        const machineLabel = machine?.label ?? "";
        const settled =
          machine === undefined || machine.shellCurrent === true || machine.stale === true;
        const reachable =
          machine !== undefined && ["connected", "read-only"].includes(machine.connectionState);
        const count = threads.length;
        return {
          state: {
            loading: detail === null && !settled && reachable,
            missing:
              detail !== null || (!settled && reachable)
                ? null
                : settled
                  ? { title: t("projects.gone"), detail: t("projects.goneDetail") }
                  : {
                      title: t("files.offline"),
                      detail: t("projects.offlineDetail", { machine: machineLabel }),
                    },
            title: name === "" ? t("projects.title") : name,
            path: detail ? displayProjectPath(detail.project.cwd) : "",
            fullPath: detail?.project.cwd ?? "",
            branch: branch.read(),
            machine: machineLabel,
            icon: {
              environmentId,
              projectId,
              revision: detail?.project.customAvatarContentHash ?? null,
              readable:
                reachable &&
                readEnvironmentServerConfig(id)?.environment.capabilities.projectIcons === true,
            },
            summary: [
              t("projects.chatCount", { count }),
              ...(working > 0 ? [t("projects.working", { count: working })] : []),
            ].join(" · "),
            notice: detail !== null && !reachable ? t("projects.offline") : null,
            canChange: detail !== null && takesChanges(machine),
            notesAvailable:
              readEnvironmentServerConfig(id)?.environment.capabilities.worktreeNotes === true,
            noChats:
              detail !== null && count === 0
                ? { title: t("projects.noChats"), detail: t("projects.noChatsDetail") }
                : null,
            removal: removalOf({ environmentId, projectId }, name, machineLabel),
            texts: {
              newChat: t("projects.newChat"),
              browseFiles: t("projects.browseFiles"),
              pullRequests: t("projects.pullRequests"),
              notes: tools("notes.title"),
              copyProject: tools("copy.menu"),
              chats: t("projects.chats"),
              copyPath: t("projects.copyPath"),
              copied: t("files.copied"),
              more: t("projects.more"),
              rename: t("projects.rename"),
              save: t("projects.renameSave"),
              name: t("projects.name"),
              remove: t("projects.remove"),
              cancel: t("projects.cancel"),
            },
          },
          lists: { chats },
        };
      },
      subscribe: (onChange: () => void) => {
        askBranch();
        return subscribeAll(
          [
            workspace.subscribe,
            subscribeEnvironmentServerConfigs,
            branch.subscribe,
            i18n.subscribe,
            every(CLOCK_MS),
          ],
          () => {
            askBranch();
            onChange();
          },
        );
      },
    };
  };

  const addMachines = () =>
    workspace
      .read()
      .environments.filter(
        (machine) =>
          takesChanges(machine) && allows(machine.environmentId, WS_METHODS.filesystemBrowse),
      );

  return implementFeature(projectsContract, {
    topics: {
      page,
      settings: (params) => ({
        read: () => ({ state: settings(params).state, lists: {} }),
        subscribe: (onChange) => subscribeAll([workspace.subscribe, i18n.subscribe], onChange),
      }),
      add: () => ({
        read: () => {
          const t = translator();
          const factsOf = machineFacts.read();
          const picker = buildMachinePickerModel({
            environments: addMachines(),
            selected: null,
            allowAll: false,
            factsOf,
            now: Date.now(),
          });
          const machines = picker.rows.map(({ environmentId, label, tone, status, detail }) => ({
            id: environmentId,
            label,
            kind: factsOf(environmentId, label).kind,
            tone,
            status,
            detail,
          }));
          return {
            state: {
              machines,
              firstMachineId: machines[0]?.id ?? null,
              noMachine: {
                title: t("projects.addNoMachine"),
                detail: t("projects.addNoMachineDetail"),
              },
              texts: {
                title: t("projects.add"),
                intro: t("projects.addIntro"),
                machine: t("projects.addMachine"),
                up: t("projects.addUp"),
                noFolders: t("projects.addNoFolders"),
                noMatches: t("projects.addNoMatches"),
                filter: t("projects.addFilter"),
                clearFilter: t("files.clearSearch"),
                typePath: t("projects.addTypePath"),
                go: t("projects.addGo"),
                cancel: t("projects.cancel"),
                retry: t("files.retry"),
              },
            },
            lists: {},
          };
        },
        subscribe: (onChange) =>
          subscribeAll([workspace.subscribe, machineFacts.subscribe, i18n.subscribe], onChange),
      }),
    },
    commands: {
      changeRoot: async (payload) => {
        const { state, proposedFolder } = settings({
          ...payload,
          folder: payload,
          instructions: null,
        });
        if (proposedFolder === null)
          throw folderFailure(
            "failed",
            state.unavailable ?? state.folderError ?? translator()("projects.unchanged"),
          );
        return saveSetting(payload, { workspaceRoot: proposedFolder }, (message, cause) =>
          folderFailure("failed", message, cause),
        );
      },
      saveInstructions: async (payload) => {
        const { state, nextInstructions } = settings({
          ...payload,
          folder: null,
          instructions: payload,
        });
        if (!state.canSaveInstructions)
          throw instructionsFailure(
            "failed",
            state.unavailable ?? state.instructionsError ?? translator()("projects.unchanged"),
          );
        return saveSetting(payload, { customSystemPrompt: nextInstructions }, (message, cause) =>
          instructionsFailure("failed", message, cause),
        );
      },
      clearImage: async ({ environmentId, projectId, revision }) => {
        const { project, unavailable } = context.read({ environmentId, projectId });
        if (unavailable || !revision || project?.customAvatarContentHash !== revision)
          throw imageFailure("failed", unavailable ?? translator()("projects.changed"));
        const command = buildProjectAvatarSetCommand({
          commandId: CommandId.make(newId()),
          projectId: project.id,
          contentHash: null,
        });
        await change(environmentId, command, (message, cause) =>
          imageFailure("failed", message, cause),
        );
        return {};
      },
      rename: async ({ environmentId, projectId, title }) => {
        if (title.trim() === "") {
          throw renameFailure("failed", translator()("projects.nameRequired"));
        }
        const command = buildProjectRenameCommand({
          commandId: CommandId.make(newId()),
          projectId: ProjectId.make(projectId),
          title,
        });
        await change(environmentId, command, (message, cause) =>
          renameFailure("failed", message, cause),
        );
        return {};
      },
      remove: async ({ environmentId, projectId, chats }) => {
        const ref = { environmentId, projectId };
        const { ids, revision } = removalScope(ref);
        const expectedUpdatedAt = context.read(ref).project?.updatedAt;
        if (!revision || revision !== chats.revision || ids.length !== chats.count)
          throw removeFailure("failed", translator()("projects.removeChanged"));
        const command = {
          ...buildProjectDeleteCommand({
            commandId: CommandId.make(newId()),
            projectId: ProjectId.make(projectId),
            force: ids.length > 0,
          }),
          ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
          expectedThreadIds: ids,
        };
        await change(environmentId, command, (message, cause) =>
          removeFailure("failed", message, cause),
        );
        return {};
      },
      browse: async ({ environmentId, path }) => {
        const t = translator();
        const id = EnvironmentId.make(environmentId);
        if (!allows(id, WS_METHODS.filesystemBrowse)) {
          const machine = machineOf(workspace.read(), environmentId)?.label ?? "Ryco";
          throw browseFailure("failed", t("projects.notReady", { machine }));
        }
        const config = readEnvironmentServerConfig(id);
        const directory =
          path === null
            ? resolveInitialProjectBrowsePath({
                workspaceAccessRoot: config?.workspaceAccessRoot,
                configuredBaseDirectory: config?.settings.addProjectBaseDirectory,
              })
            : ensureBrowseDirectoryPath(path);
        try {
          validateNodeWorkspacePath(directory);
        } catch (error) {
          throw browseFailure("failed", t("projects.addInvalidPath"), error);
        }
        const { parentPath, entries } = await apis
          .ensure(id)
          .filesystem.browse({ partialPath: directory })
          .catch((error: unknown) => {
            throw browseFailure("failed", t("projects.addBrowseFailed"), error);
          });
        // The machine's own spelling of it, so "~" never ends up in a project.
        const current = normalizeProjectPathForDispatch(parentPath);
        const name = inferProjectTitleFromPath(current);
        const separator = current.includes("\\") && !current.includes("/") ? "\\" : "/";
        return {
          path: current,
          label: displayProjectPath(current),
          name,
          parent: getBrowseParentPath(current),
          folders: entries.map((entry) => ({
            name: entry.name,
            path:
              entry.fullPath ||
              `${current.endsWith(separator) ? current : `${current}${separator}`}${entry.name}`,
          })),
          addLabel: t("projects.addAction", { name }),
        };
      },
      addFolder: async ({ environmentId, path }) => {
        const t = translator();
        const existing = findProjectByPath(
          workspace.read().projects.filter((entry) => entry.environmentId === environmentId),
          path,
        );
        if (existing !== undefined) {
          // A chat's folder becomes a project only by promotion, which also moves it.
          if (isChatProject(existing)) throw addFailure("failed", t("projects.addChatFolder"));
          return { projectId: existing.id };
        }
        const projectId = ProjectId.make(newId());
        const command = buildProjectCreateCommand({
          commandId: CommandId.make(newId()),
          projectId,
          workspaceRoot: path,
          createdAt: new Date().toISOString(),
        });
        await change(environmentId, command, (message, cause) =>
          addFailure("failed", message, cause),
        );
        return { projectId };
      },
    },
  });
}
