import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import type { Project, SidebarThreadOrStub } from "@ryco/client-runtime/state/threads";
import { excludeChatProjects } from "@ryco/shared/projectKind";
import { FolderIcon, FolderPlusIcon, Loader2Icon, SettingsIcon, XIcon } from "lucide-react";
import { useEffect, useMemo } from "react";

import { useCommandPaletteStore } from "../../../commandPaletteStore";
import { retainHubNode } from "../../../hostedHub/hubDirectory";
import type { HostedHubNode } from "../../../hostedHub/types";
import { useNewThreadHandler } from "../../../hooks/useHandleNewThread";
import { useSettingsDialogStore } from "../../../settingsDialogStore";
import { selectEnvironmentState, useStore } from "../../../store";
import { Button } from "../../ui/button";
import { HubSectionHeading } from "../shell/HubSection";
import { HubHomeThreadList } from "./HubHomeThreadList";
import { homeThreadRows } from "./hubHome.logic";

const DEVICE_THREAD_ROWS = 8;
const DEVICE_PROJECT_CHIPS = 12;

/**
 * The device the person opened: start a thread in one of its projects, or go on
 * with one of its threads. While it is open it holds the device's connection,
 * as the other pages about one device do, so its lists load and stay current.
 */
export function HubHomeOpenDevice({
  node,
  threads,
  projects,
  nodes,
  nowMs,
  onClose,
}: {
  readonly node: HostedHubNode;
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly projects: ReadonlyArray<Project>;
  readonly nodes: ReadonlyArray<HostedHubNode>;
  readonly nowMs: number;
  readonly onClose: () => void;
}) {
  const { environmentId } = node;
  const online = node.presence.online;
  useEffect(() => retainHubNode(environmentId), [environmentId]);
  const openSettings = useSettingsDialogStore((state) => state.openSettings);
  const openAddProject = useCommandPaletteStore((store) => store.openAddProject);
  const { handleNewThread } = useNewThreadHandler();
  const loaded = useStore((state) => {
    const environment = selectEnvironmentState(state, environmentId);
    return environment.bootstrapComplete || environment.hydratedFromCacheAt !== undefined;
  });
  const deviceProjects = useMemo(
    () =>
      excludeChatProjects(projects)
        .filter((project) => project.environmentId === environmentId && project.archivedAt == null)
        .toSorted((left, right) => left.name.localeCompare(right.name)),
    [environmentId, projects],
  );
  const rows = useMemo(
    () =>
      homeThreadRows({ threads, projects, nodes, environmentId, limit: DEVICE_THREAD_ROWS, nowMs }),
    [environmentId, nodes, nowMs, projects, threads],
  );

  return (
    <section className="settings-subsections-enter mt-10" aria-label={`On ${node.label}`}>
      <HubSectionHeading
        title={<span className="truncate">On {node.label}</span>}
        actions={
          <>
            <Button size="xs" variant="ghost" onClick={() => openSettings("device", environmentId)}>
              <SettingsIcon aria-hidden /> Settings
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Show all devices instead of ${node.label}`}
              title="Show all devices"
              onClick={onClose}
            >
              <XIcon aria-hidden />
            </Button>
          </>
        }
      />
      {!loaded ? (
        <p role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
          {online ? (
            <>
              <Loader2Icon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
              Loading projects and threads from {node.label}…
            </>
          ) : (
            <>{node.label} is offline. Its projects and threads show once it is back.</>
          )}
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {deviceProjects.slice(0, DEVICE_PROJECT_CHIPS).map((project) => (
              <Button
                key={project.id}
                size="sm"
                variant="secondary"
                className="max-w-56"
                disabled={!online}
                aria-label={`New thread in ${project.name}`}
                title={`New thread in ${project.name}`}
                onClick={() =>
                  void handleNewThread(scopeProjectRef(project.environmentId, project.id))
                }
              >
                <FolderIcon aria-hidden />
                <span className="truncate">{project.name}</span>
              </Button>
            ))}
            {online ? (
              <Button
                size="sm"
                variant="ghost"
                className="text-muted-foreground"
                onClick={() => openAddProject({ environmentId })}
              >
                <FolderPlusIcon aria-hidden /> Add project
              </Button>
            ) : null}
          </div>
          {rows.length > 0 ? (
            <HubHomeThreadList rows={rows} nowMs={nowMs} showDevice={false} />
          ) : (
            <p className="text-muted-foreground text-sm">
              {deviceProjects.length === 0
                ? "No projects here yet. Add one to start a thread."
                : "No threads here yet. Pick a project to start one."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
