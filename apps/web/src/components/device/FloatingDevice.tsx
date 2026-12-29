import { useDeviceStateStore } from "@ryco/client-runtime/state/device";
import { threadAttachments } from "@ryco/client-runtime/state/device/threadAttachments";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { useState, type RefObject } from "react";
import { Maximize2Icon, Minimize2Icon, MinusIcon, SmartphoneIcon } from "lucide-react";
import { control } from "../../deviceWorkspace/miniPlayerStyles";

import { selectThreadDeviceTabs, useDeviceTabsStore } from "../../deviceWorkspace/deviceTabsStore";
import {
  closeFloatingDevice,
  deviceWorkspaceThreadKey,
  dockFloatingDevice,
} from "../../deviceWorkspace/deviceWorkspaceActions";
import { CloseGlyph, DockGlyph } from "../../deviceWorkspace/miniPlayerGlyphs";
import { WorkspaceMiniPlayerFrame } from "../../deviceWorkspace/WorkspaceMiniPlayerFrame";
import {
  useWorkspaceMiniPlayerStore,
  workspaceMiniPlayerSourceKey,
  type WorkspaceMiniPlayerState,
} from "../../deviceWorkspace/workspaceMiniPlayerStore";
import { Button } from "../ui/button";
import { deviceFrameMetrics } from "./deviceFrameMetrics";
import { DeviceViewer } from "./DeviceViewer";
import { useDeviceRuntime } from "./useDeviceRuntime";

const expandedWidth = 640;

/** A device floating over the chat: live and interactive, in the workspace mini-player. */
export function FloatingDevice(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly state: WorkspaceMiniPlayerState & { readonly source: { readonly kind: "device" } };
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly composerRef?: RefObject<HTMLElement | null>;
  /** Open the workspace panel on the device tabs. */
  readonly onOpenInPanel: () => void;
}) {
  const { environmentId, threadId, state } = props;
  const thread = { environmentId, threadId };
  const threadKey = deviceWorkspaceThreadKey(thread);
  const udid = state.source.udid;
  useDeviceRuntime(environmentId);
  const environmentState = useDeviceStateStore((store) => store.environmentById[environmentId]);
  const threadState = useDeviceStateStore((store) => store.threadByKey[threadKey]);
  const tabTitle = useDeviceTabsStore(
    (store) =>
      selectThreadDeviceTabs(store.byThreadKey, threadKey).tabs.find((tab) => tab.udid === udid)
        ?.title ?? null,
  );
  const device =
    (environmentState?.devices ?? threadState?.devices ?? []).find(
      (candidate) => candidate.udid === udid,
    ) ?? null;
  const attachment = threadAttachments(threadState).find((entry) => entry.udid === udid) ?? null;
  const sourceKey = workspaceMiniPlayerSourceKey(state.source);
  const title = tabTitle ?? device?.name ?? "Device";
  const [aspect, setAspect] = useState<number | null>(null);
  const expanded = state.width !== null && state.width >= expandedWidth;
  const toggleLabel = expanded ? "Compact device" : "Expand device";
  const setHidden = (hidden: boolean) =>
    useWorkspaceMiniPlayerStore.getState().setHidden(threadKey, sourceKey, hidden);
  if (state.hidden)
    return (
      <Button
        className="absolute right-3 top-[calc(var(--chat-header-clearance,0px)+0.75rem)] z-30 rounded-full shadow-md"
        variant="outline"
        size="icon-sm"
        aria-label={`Show ${title}`}
        title={`Show ${title}`}
        onClick={() => setHidden(false)}
      >
        <SmartphoneIcon className="size-4" />
      </Button>
    );

  return (
    <WorkspaceMiniPlayerFrame
      containerRef={props.containerRef}
      {...(props.composerRef ? { composerRef: props.composerRef } : {})}
      interactiveTitle={title}
      label={`${title}, floating over the chat`}
      aspect={
        device && device.state !== "shutdown"
          ? (aspect ?? deviceFrameMetrics(device).screenAspect)
          : 0.48
      }
      position={state.position}
      width={state.width}
      onPlace={(frame) => useWorkspaceMiniPlayerStore.getState().place(threadKey, sourceKey, frame)}
      actions={(sidebarButton) => (
        <>
          {sidebarButton}
          <button
            type="button"
            className={control}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={() => {
              useWorkspaceMiniPlayerStore.getState().place(threadKey, sourceKey, {
                position: state.position,
                width: expanded ? null : expandedWidth,
              });
            }}
          >
            {expanded ? (
              <Minimize2Icon className="size-3.5" />
            ) : (
              <Maximize2Icon className="size-3.5" />
            )}
          </button>
          <button
            type="button"
            className={control}
            aria-label="Hide device"
            title="Hide device"
            onClick={() => setHidden(true)}
          >
            <MinusIcon className="size-3.5" />
          </button>
          <button
            type="button"
            className={control}
            aria-label="Open in right panel"
            title="Open in right panel"
            onClick={() => {
              if (dockFloatingDevice(thread) !== null) props.onOpenInPanel();
            }}
          >
            <DockGlyph className="size-3.5" />
          </button>
          <button
            type="button"
            className={control}
            aria-label="Close floating device"
            title="Close"
            onClick={() => closeFloatingDevice(thread)}
          >
            <CloseGlyph className="size-3.5" />
          </button>
        </>
      )}
    >
      {device && device.state !== "shutdown" ? (
        <DeviceViewer
          environmentId={environmentId}
          threadKey={threadKey}
          device={device}
          attachment={attachment}
          variant="floating"
          onScreenAspectChange={setAspect}
          generation={environmentState?.generation ?? 0}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-muted-foreground">
          {device ? `${device.name} is stopped.` : "Looking for the device…"}
        </div>
      )}
    </WorkspaceMiniPlayerFrame>
  );
}
