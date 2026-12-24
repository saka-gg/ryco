import { useEffect, useRef, useState, type RefObject } from "react";
import type { ComputerBetaState, ComputerBetaUpdate } from "@ryco/contracts";
import {
  MonitorIcon,
  Maximize2Icon,
  Minimize2Icon,
  XIcon,
  SquareIcon,
  GripIcon,
} from "lucide-react";
import { WorkspaceMiniPlayerFrame } from "~/deviceWorkspace/WorkspaceMiniPlayerFrame";
import type { WorkspaceMiniPlayerPosition } from "~/deviceWorkspace/workspaceMiniPlayerStore";
import { Button } from "../ui/button";
import { errorMessage } from "~/lib/errorMessage";

interface PreviewPresentation {
  hidden: boolean;
  width: number | null;
  position: WorkspaceMiniPlayerPosition | null;
}
const largeWidth = 640;
const reveal =
  "opacity-0 transition-opacity group-hover/player:opacity-100 group-has-[:focus-visible]/player:opacity-100 [@media(hover:none)]:opacity-100";
const control =
  "pointer-events-auto grid size-7 shrink-0 place-items-center rounded-full bg-black/55 text-white shadow-md backdrop-blur-md hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-white";
const presentations = new Map<string, PreviewPresentation>();
const presentationId = (threadId: string, turnId: string) => JSON.stringify([threadId, turnId]);

/** View-only local pixels. This component has no input forwarding or model attachment path. */
export function ComputerBetaPreview({
  threadId,
  containerRef,
  composerRef,
}: {
  threadId: string;
  containerRef: RefObject<HTMLElement | null>;
  composerRef?: RefObject<HTMLElement | null>;
}) {
  const api = window.desktopBridge?.computerBeta;
  const [state, setState] = useState<ComputerBetaState | null>(null);
  const [task, setTask] = useState<{ turnId: string; targetId?: string; label: string } | null>(
    null,
  );
  const [hidden, setHidden] = useState(false);
  const [width, setWidth] = useState<number | null>(null);
  const [position, setPosition] = useState<WorkspaceMiniPlayerPosition | null>(null);
  const [aspect, setAspect] = useState(16 / 10);
  const [frame, setFrame] = useState<string | null>(null);
  const [status, setStatus] = useState("Waiting for an exact window or browser tab…");
  const [error, setError] = useState<string | null>(null);
  const retired = useRef(new Set<string>());
  const current = useRef<{ turnId: string; targetId?: string } | null>(null);
  const url = useRef<string | null>(null);
  const preference = useRef<ComputerBetaState | null>(null);
  useEffect(() => {
    if (!api) return;
    let mounted = true;
    const restorePresentation = (
      turnId: string,
      preferences: ComputerBetaState["preferences"] | undefined,
    ) => {
      const saved = presentations.get(presentationId(threadId, turnId));
      setHidden(saved?.hidden ?? preferences?.autoPreview === false);
      setWidth(saved ? saved.width : preferences?.previewSize === "large" ? largeWidth : null);
      setPosition(saved?.position ?? null);
    };
    const clearFrame = () => {
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
      setFrame(null);
    };
    void api
      .getState()
      .then((value) => {
        if (mounted) {
          setState(value);
          preference.current = value;
          const target = value.targets?.find((item) => item.threadId === threadId);
          if (target && !current.current && !retired.current.has(target.turnId)) {
            current.current = target;
            setTask(target);
            restorePresentation(target.turnId, value.preferences);
          }
        }
      })
      .catch(() => undefined);
    const receive = (update: ComputerBetaUpdate) => {
      if (update.type === "state") {
        setState(update.state);
        preference.current = update.state;
        return;
      }
      if (update.type === "event") {
        if (
          update.event.type === "computer.thread-state" &&
          update.event.state.threadId === threadId
        ) {
          const value = update.event.state;
          setStatus(
            value.inputPause?.message ??
              value.lastError ??
              (value.sharedPreviewUnavailable
                ? "Preview paused while another task is using this computer"
                : value.agentActive
                  ? "Working · view only"
                  : "Waiting for the next action"),
          );
        }
        return;
      }
      if (update.threadId !== threadId || retired.current.has(update.turnId)) return;
      if (update.type === "ended") {
        retired.current.add(update.turnId);
        presentations.delete(presentationId(threadId, update.turnId));
        if (retired.current.size > 64)
          retired.current.delete(retired.current.values().next().value!);
        if (current.current?.turnId !== update.turnId) return;
        current.current = null;
        setTask(null);
        clearFrame();
        return;
      }
      if (update.type === "error") {
        setError(update.message);
        return;
      }
      if (current.current?.turnId !== update.turnId) {
        current.current = { turnId: update.turnId };
        clearFrame();
        setError(null);
        restorePresentation(update.turnId, preference.current?.preferences);
      }
      if (current.current.targetId !== update.targetId) {
        current.current = { turnId: update.turnId, targetId: update.targetId };
        clearFrame();
        setError(null);
        setStatus("Waiting for an exact window or browser tab…");
      }
      if (update.type === "target")
        setTask({ turnId: update.turnId, targetId: update.targetId, label: update.label });
      if (update.type === "frame") {
        setError(null);
        setStatus((previous) =>
          update.targetId.startsWith("snapshot:")
            ? "Latest snapshot"
            : previous.startsWith("Waiting for an exact")
              ? "Live · view only"
              : previous,
        );
        const next = URL.createObjectURL(
          new Blob([new Uint8Array(update.bytes)], { type: update.mimeType }),
        );
        const previous = url.current;
        url.current = next;
        setFrame(next);
        if (previous) URL.revokeObjectURL(previous);
        setTask((old) => ({
          turnId: update.turnId,
          targetId: update.targetId,
          label: old?.label ?? "Computer",
        }));
      }
    };
    const unsubscribe = api.onUpdate(receive);
    return () => {
      mounted = false;
      unsubscribe();
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
      void api.setPreview(threadId, false).catch(() => undefined);
    };
  }, [api, threadId]);
  const presentationKey = task ? presentationId(threadId, task.turnId) : null;
  useEffect(() => {
    if (!presentationKey) return;
    presentations.delete(presentationKey);
    presentations.set(presentationKey, { hidden, width, position });
    while (presentations.size > 64) presentations.delete(presentations.keys().next().value!);
  }, [presentationKey, hidden, width, position]);
  const previewActive = task !== null;
  useEffect(() => {
    if (!api) return;
    const container = containerRef.current;
    let inView = false;
    const update = () =>
      void api
        .setPreview(
          threadId,
          previewActive && !hidden && inView && document.visibilityState === "visible",
        )
        .catch(() => undefined);
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry?.isIntersecting ?? false;
      update();
    });
    if (container && previewActive && !hidden) observer.observe(container);
    else update();
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      void api.setPreview(threadId, false).catch(() => undefined);
    };
  }, [api, threadId, previewActive, hidden, containerRef]);
  if (!api || !task || state?.supported === false) return null;
  if (hidden)
    return (
      <Button
        className="absolute right-3 top-[calc(var(--chat-header-clearance,0px)+0.75rem)] z-30 rounded-full shadow-md"
        variant="outline"
        size="icon-sm"
        aria-label="Show Computer"
        title="Show Computer"
        onClick={() => setHidden(false)}
      >
        <MonitorIcon className="size-4" />
      </Button>
    );
  const large = width !== null && width >= largeWidth;
  const toggleLabel = large ? "Compact preview" : "Expand preview";
  return (
    <WorkspaceMiniPlayerFrame
      key={task.turnId}
      containerRef={containerRef}
      {...(composerRef ? { composerRef } : {})}
      overlay
      label="Computer preview"
      title={task.label}
      bodyChrome={0}
      aspect={aspect}
      position={position}
      width={width}
      onPlace={(next) => {
        setPosition(next.position);
        if (next.width !== undefined) setWidth(next.width);
      }}
      actions={
        <>
          <div
            className={`pointer-events-none absolute inset-x-0 top-0 flex items-center gap-1.5 bg-linear-to-b from-black/50 to-transparent p-2 pb-5 text-white ${reveal}`}
          >
            <span className="min-w-0 flex-1 truncate pl-1 text-xs font-medium drop-shadow-md">
              {task.label}
            </span>
            <button
              type="button"
              className={control}
              aria-label={toggleLabel}
              title={toggleLabel}
              onClick={() => setWidth(large ? null : largeWidth)}
            >
              {large ? (
                <Minimize2Icon className="size-3.5" />
              ) : (
                <Maximize2Icon className="size-3.5" />
              )}
            </button>
            <button
              type="button"
              className={control}
              aria-label="Hide preview"
              title="Hide preview"
              onClick={() => setHidden(true)}
            >
              <XIcon className="size-4" />
            </button>
          </div>
          <div
            className={`pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-2 bg-linear-to-t from-black/65 to-transparent px-2 pb-2 pt-5 text-xs text-white ${error ? "" : reveal}`}
          >
            <button
              type="button"
              className={control + " bg-red-600! hover:bg-red-700!"}
              aria-label="Stop"
              title="Stop computer use"
              onClick={() =>
                void api
                  .stopTask(threadId)
                  .catch((cause: unknown) =>
                    setError(errorMessage(cause, "Could not stop Computer.")),
                  )
              }
            >
              <SquareIcon className="size-3 fill-current" />
            </button>
            <span
              role="status"
              title={error ?? status}
              className="min-w-0 flex-1 truncate drop-shadow-md"
            >
              {error ?? (frame ? status : "")}
            </span>
            <GripIcon className="size-3.5 self-end drop-shadow-md" />
          </div>
        </>
      }
    >
      {frame ? (
        <img
          src={frame}
          alt="Live view of the agent's current target"
          draggable={false}
          className="pointer-events-none size-full object-contain"
          onLoad={({ currentTarget: image }) => {
            if (image.naturalWidth && image.naturalHeight)
              setAspect(image.naturalWidth / image.naturalHeight);
          }}
        />
      ) : (
        <div className="flex size-full items-center justify-center px-6 text-center text-xs text-muted-foreground">
          {status}
        </div>
      )}
    </WorkspaceMiniPlayerFrame>
  );
}
