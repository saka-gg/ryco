import type {
  AgentToolOverrides,
  AgentToolsList,
  EnvironmentId,
  ProviderDriverKind,
  ThreadId,
} from "@ryco/contracts";
import {
  agentToolEnabled,
  agentToolsDriverSupport,
  agentToolsListInput,
  agentToolsSupported,
  threadToolOverridesSetCommand,
  toggleAgentToolOverride,
  type AgentToolKind,
  type ComposerThreadTarget,
} from "@ryco/client-runtime/state/composer";
import { fullThreadEntry } from "@ryco/client-runtime/state/threads";
import { LoaderIcon, TriangleAlertIcon, WrenchIcon } from "lucide-react";
import { memo, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readEnvironmentApi } from "../../environmentApi";
import { readEnvironmentConnection } from "../../environments/runtime";
import { useEnvironmentServerConfigSelector } from "../../hooks/useChatsAvailability";
import { newCommandId } from "../../lib/utils";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import { selectEnvironmentState, useStore } from "../../store";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { cn } from "~/lib/utils";
import { errorMessage } from "~/lib/errorMessage";

const NOTE_CLASS_NAME = "px-2 py-1.5 text-[11px] leading-snug text-muted-foreground";

/**
 * The composer's Tools menu: Ryco's own MCP servers and skills for this thread, each switched
 * on or off. A thread's switch is written at once (the node restarts an idle session with it);
 * a draft keeps its switches and sends them with the thread its first send creates. Hidden on
 * nodes without the `agentTools` capability.
 */
export const ComposerToolsMenu = memo(function ComposerToolsMenu(props: {
  readonly environmentId: EnvironmentId;
  /** The server thread; null for a draft. */
  readonly threadId: ThreadId | null;
  /** The draft's composer target; read when `threadId` is null. */
  readonly draftTarget: ComposerThreadTarget | null;
  /** The provider the next turn runs on. */
  readonly driver: ProviderDriverKind;
  /** A turn is running: the node refuses to change tools mid-turn. */
  readonly running: boolean;
  readonly disabled: boolean;
  readonly disabledReason?: string | null | undefined;
  readonly compact?: boolean;
}) {
  const supported = useEnvironmentServerConfigSelector(props.environmentId, agentToolsSupported);
  const threadOverrides = useStore((state) =>
    props.threadId === null
      ? undefined
      : fullThreadEntry(
          selectEnvironmentState(state, props.environmentId).threadShellById[props.threadId],
        )?.toolOverrides,
  );
  const draft = useComposerDraftStore((store) =>
    props.threadId === null && props.draftTarget !== null
      ? store.getDraftThread(props.draftTarget)
      : null,
  );
  const overrides: AgentToolOverrides | undefined =
    props.threadId === null ? draft?.toolOverrides : threadOverrides;
  const projectId = props.threadId === null ? (draft?.projectId ?? null) : null;
  const pendingChat = draft?.pendingChat === true;

  const [list, setList] = useState<AgentToolsList | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestRef = useRef(0);

  if (!supported) return null;

  const load = () => {
    const client = readEnvironmentConnection(props.environmentId)?.client;
    if (!client) {
      setLoadError("This device is not connected.");
      return;
    }
    const request = ++requestRef.current;
    // Each open reads afresh: the composer may show another thread or project by now.
    setList(null);
    setLoading(true);
    setLoadError(null);
    client.server
      .listAgentTools(
        agentToolsListInput({
          threadId: props.threadId,
          // A chat's project does not exist yet: it starts from the settings alone.
          projectId: pendingChat ? null : projectId,
        }),
      )
      .then(
        (result) => {
          if (requestRef.current !== request) return;
          setList(result);
          setLoading(false);
        },
        (cause: unknown) => {
          if (requestRef.current !== request) return;
          setLoadError(errorMessage(cause, "Could not load the tools."));
          setLoading(false);
        },
      );
  };

  const support = agentToolsDriverSupport(list, props.driver);
  const blockedReason = props.disabled
    ? (props.disabledReason ?? "Tools can't be changed right now.")
    : props.running && props.threadId !== null
      ? "Tools can be changed once the turn ends."
      : null;

  const toggle = async (
    kind: AgentToolKind,
    name: string,
    on: boolean,
    defaultEnabled: boolean,
  ) => {
    const next = toggleAgentToolOverride(overrides, kind, name, on, defaultEnabled);
    if (props.threadId === null) {
      if (props.draftTarget !== null) {
        useComposerDraftStore
          .getState()
          .setDraftThreadContext(props.draftTarget, { toolOverrides: next ?? null });
      }
      return;
    }
    const api = readEnvironmentApi(props.environmentId);
    if (!api) return;
    setSaving(true);
    try {
      await api.orchestration.dispatchCommand(
        threadToolOverridesSetCommand({
          commandId: newCommandId(),
          threadId: props.threadId,
          toolOverrides: next,
          createdAt: new Date().toISOString(),
        }),
      );
    } catch (cause) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not change the thread's tools",
          description: errorMessage(cause, "Try again once the turn ends."),
        }),
      );
    }
    setSaving(false);
  };

  const servers = list?.mcpServers ?? [];
  const skills = list?.skills ?? [];
  const serversApply = support.mcpServers === "session";
  const skillsApply = support.skills === "session";
  const itemDisabled = blockedReason !== null || saving;
  const offCount = servers.filter(
    (server) => !agentToolEnabled(overrides, "mcpServers", server.name, server.defaultEnabled),
  ).length;

  return (
    <Menu
      onOpenChange={(open) => {
        if (open) load();
      }}
    >
      <MenuTrigger
        render={
          <Button
            size={props.compact ? "icon-xs" : "xs"}
            variant="ghost"
            className={cn(
              "shrink-0 gap-1 px-1.5 font-medium text-muted-foreground/80 hover:text-foreground/80",
              props.compact && "px-1",
            )}
            aria-label="Tools for this thread"
            title="MCP servers and skills for this thread"
          />
        }
      >
        <WrenchIcon className="size-4" />
        {props.compact ? null : <span>Tools</span>}
      </MenuTrigger>
      <MenuPopup align="start" className="w-72 max-w-[calc(100vw-2rem)]">
        {loading && list === null ? (
          <div className={cn(NOTE_CLASS_NAME, "flex items-center gap-2")}>
            <LoaderIcon className="size-3.5 animate-spin" />
            Loading tools…
          </div>
        ) : loadError ? (
          <p className={cn(NOTE_CLASS_NAME, "text-destructive-foreground")}>{loadError}</p>
        ) : (
          <>
            {support.note && (!serversApply || !skillsApply) ? (
              <p className={NOTE_CLASS_NAME}>{support.note}</p>
            ) : null}
            {blockedReason ? <p className={NOTE_CLASS_NAME}>{blockedReason}</p> : null}
            {props.threadId === null ? (
              <p className={NOTE_CLASS_NAME}>Your choice applies when the thread starts.</p>
            ) : null}
            <MenuGroup>
              <MenuGroupLabel>MCP servers{offCount > 0 ? ` · ${offCount} off` : ""}</MenuGroupLabel>
              {servers.length === 0 ? (
                <p className={NOTE_CLASS_NAME}>No Ryco servers on this device.</p>
              ) : (
                servers.map((server) => {
                  const on = agentToolEnabled(
                    overrides,
                    "mcpServers",
                    server.name,
                    server.defaultEnabled,
                  );
                  const commandOnly = support.stdioOnly === true && server.transport === "http";
                  return (
                    <MenuCheckboxItem
                      key={server.name}
                      variant="switch"
                      closeOnClick={false}
                      checked={on}
                      disabled={itemDisabled || !serversApply || commandOnly}
                      onCheckedChange={(checked) =>
                        void toggle(
                          "mcpServers",
                          server.name,
                          Boolean(checked),
                          server.defaultEnabled,
                        )
                      }
                    >
                      <span className="grid min-w-0 gap-0.5">
                        <span className="truncate font-mono text-xs">{server.name}</span>
                        <span
                          className="truncate text-[11px] text-muted-foreground"
                          title={server.summary}
                        >
                          {server.summary}
                        </span>
                        {commandOnly ? (
                          <span className="text-[11px] text-muted-foreground">
                            This provider takes command servers only.
                          </span>
                        ) : null}
                        {server.missingVariables.length > 0 ? (
                          <span className="flex items-center gap-1 text-[11px] text-warning-foreground">
                            <TriangleAlertIcon className="size-3 shrink-0" />
                            Left out: {server.missingVariables.join(", ")} not set
                          </span>
                        ) : null}
                      </span>
                    </MenuCheckboxItem>
                  );
                })
              )}
            </MenuGroup>
            {skills.length > 0 ? (
              <>
                <MenuSeparator />
                <MenuGroup>
                  <MenuGroupLabel>Skills</MenuGroupLabel>
                  <div className="max-h-56 overflow-y-auto">
                    {skills.map((skill) => (
                      <MenuCheckboxItem
                        key={skill.name}
                        variant="switch"
                        closeOnClick={false}
                        checked={agentToolEnabled(
                          overrides,
                          "skills",
                          skill.name,
                          skill.defaultEnabled,
                        )}
                        disabled={itemDisabled || !skillsApply}
                        onCheckedChange={(checked) =>
                          void toggle("skills", skill.name, Boolean(checked), skill.defaultEnabled)
                        }
                      >
                        <span className="grid min-w-0 gap-0.5">
                          <span className="truncate text-xs">{skill.name}</span>
                          {skill.description ? (
                            <span className="line-clamp-2 text-[11px] text-muted-foreground">
                              {skill.description}
                            </span>
                          ) : null}
                        </span>
                      </MenuCheckboxItem>
                    ))}
                  </div>
                </MenuGroup>
              </>
            ) : null}
            <MenuSeparator />
            <MenuItem
              onClick={() =>
                useSettingsDialogStore.getState().openSettings("mcp-servers", props.environmentId)
              }
            >
              Manage Ryco servers…
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
});
