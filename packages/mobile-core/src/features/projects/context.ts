import { i18n } from "@ryco/client-runtime/i18n";
import { mobileFilesMessages } from "@ryco/client-runtime/i18n/messages/mobileFiles";
import {
  buildProjectMetaUpdateCommand,
  type ProjectMetaPatch,
} from "@ryco/client-runtime/projectSettings/commands";
import type { ClientOrchestrationCommand } from "@ryco/contracts";
import { CommandId, EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";
import { isChatProject } from "@ryco/shared/projectKind";

import { subscribeAll } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import { workspaceSource, type Workspace } from "../chats/sources.ts";
import { projectSettingsAccess } from "./settingsModel.ts";

export type ProjectCommand = Extract<
  ClientOrchestrationCommand,
  { type: "project.create" | "project.meta.update" | "project.avatar.set" | "project.delete" }
>;

export interface ProjectRef {
  readonly environmentId: string;
  readonly projectId: string;
}

/** One checkout, always addressed by both IDs. Never use a different copy of the repository. */
export function projectContext(core: PhoneCore) {
  const workspace = workspaceSource(core);
  const { apis, newId } = core.composer.services;
  const text = () => i18n.translator(i18n.getSnapshot(), mobileFilesMessages);
  const allows = (id: string, method: string) => {
    const environmentId = EnvironmentId.make(id);
    return (
      apis.read(environmentId) !== undefined &&
      readNodeMethodCapability(apis.readConnection(environmentId), environmentId, method).allowed
    );
  };
  const machineOf = ({ environments }: Workspace, id: string) =>
    environments.find((entry) => entry.environmentId === id);
  const isLive = (machine: InboxEnvironment | undefined) =>
    machine?.connectionState === "connected" &&
    machine.shellCurrent === true &&
    machine.mutationReady === true &&
    !machine.stale;
  const takesChanges = (machine: InboxEnvironment | undefined) =>
    machine !== undefined &&
    isLive(machine) &&
    projectSettingsAccess(machine).canEdit &&
    allows(machine.environmentId, ORCHESTRATION_WS_METHODS.dispatchCommand);
  const read = ({ environmentId, projectId }: ProjectRef) => {
    const t = text();
    const snapshot = workspace.read();
    const machine = machineOf(snapshot, environmentId);
    const project = snapshot.projects.find(
      (p) => p.environmentId === environmentId && p.id === projectId && !isChatProject(p),
    );
    const access = projectSettingsAccess(machine, t);
    const live = isLive(machine);
    const canEdit = project !== undefined && takesChanges(machine);
    const unavailable = canEdit
      ? null
      : (access.reason ??
        (machine?.shellCurrent && !project
          ? t("projects.gone")
          : t("projects.notReady", { machine: machine?.label ?? "Ryco" })));
    const worktrees = snapshot.worktrees.filter(
      (row) => row.environmentId === environmentId && row.projectId === projectId,
    );
    return { snapshot, project, machine, access, live, canEdit, unavailable, worktrees };
  };

  /** Recheck after a sheet or confirmation, immediately before dispatch. */
  async function dispatch(environmentId: string, command: ProjectCommand) {
    if (command.type === "project.create") {
      const machine = machineOf(workspace.read(), environmentId);
      if (!takesChanges(machine))
        throw new Error(text()("projects.notReady", { machine: machine?.label ?? "Ryco" }));
    } else {
      const { unavailable } = read({ environmentId, projectId: command.projectId });
      if (unavailable !== null) throw new Error(unavailable);
    }
    try {
      await apis.ensure(EnvironmentId.make(environmentId)).orchestration.dispatchCommand(command);
    } catch (cause) {
      throw new Error(text()("projects.failed"), { cause });
    }
  }

  return {
    workspace,
    allows,
    machineOf,
    takesChanges,
    read,
    dispatch,
    subscribe: (onChange: () => void) =>
      subscribeAll([workspace.subscribe, i18n.subscribe], onChange),
    update: (ref: ProjectRef, patch: ProjectMetaPatch) => {
      const expectedUpdatedAt = read(ref).project?.updatedAt;
      return dispatch(ref.environmentId, {
        ...buildProjectMetaUpdateCommand({
          commandId: CommandId.make(newId()),
          projectId: ProjectId.make(ref.projectId),
          patch,
        }),
        ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
      });
    },
  };
}
