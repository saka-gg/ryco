import { EnvironmentId, type RuntimeMode } from "@ryco/contracts";
import {
  HUB_APP_PROJECTS_PER_NODE_MAX,
  type HubAppAccess,
  type HubAppNode,
  type HubAppPermission,
} from "@ryco/contracts/hub-apps";
import { excludeChatProjects } from "@ryco/shared/projectKind";
import { ChevronDownIcon, FolderIcon, HandIcon, Loader2Icon, ZapIcon } from "lucide-react";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";

import { cn } from "~/lib/utils";
import { hostedWebConnectionScopes } from "../../../hostedHub/hostedConnectionScopes";
import { selectEnvironmentState, selectProjectsForEnvironment, useStore } from "../../../store";
import {
  CAUTION_RUNTIME_MODE,
  runtimeModeConfig,
  runtimeModeOptions,
} from "../../chat/sessionPolicyPresentation";
import { DeviceIcon } from "../../DeviceIcon";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { DisclosureRegion } from "../../ui/DisclosureRegion";
import { Radio, RadioGroup } from "../../ui/radio-group";
import { Switch } from "../../ui/switch";
import { HUB_DISCLOSURE_CLASS_NAME, HUB_GROUP_CLASS_NAME } from "../shell/HubSection";
import { HubAppDeviceSwitch } from "./HubAppDeviceStatus";
import {
  HUB_APP_PERMISSION_PRESENTATION,
  hubAppMayUseNode,
  hubAppNodeCeilingNote,
  hubAppProjectLimit,
  setHubAppNodeScopeKind,
  setHubAppNodeSelected,
  setHubAppPermission,
  setHubAppProjectLimit,
} from "./hubAppAccess.logic";

const NOTHING_REQUESTED: ReadonlySet<HubAppPermission> = new Set();

/**
 * Everything a person decides about an app: what it may do, how far its threads
 * go without asking, and where. One component for the connect page, the app's
 * own page and a new access token, so the three can never offer different things.
 *
 * It holds nothing itself: every change is the next whole access.
 */
export function HubAppAccessEditor({
  access,
  nodes,
  onChange,
  requested = NOTHING_REQUESTED,
  disabled = false,
}: {
  readonly access: HubAppAccess;
  readonly nodes: ReadonlyArray<HubAppNode>;
  readonly onChange: (next: HubAppAccess) => void;
  /** Permissions the app asked for that are off: marked, never turned on for the person. */
  readonly requested?: ReadonlySet<HubAppPermission>;
  readonly disabled?: boolean;
}) {
  const runsThreads = access.permissions.includes("threads:write");
  const changesAnything = runsThreads || access.permissions.includes("projects:write");

  return (
    <div>
      <EditorSection title="What it may do">
        <ul role="list" className="divide-y divide-border/50">
          {HUB_APP_PERMISSION_PRESENTATION.map((entry) => (
            <PermissionRow
              key={entry.permission}
              label={entry.label}
              description={entry.description}
              checked={access.permissions.includes(entry.permission)}
              askedFor={requested.has(entry.permission)}
              disabled={disabled}
              onCheckedChange={(allowed) =>
                onChange(setHubAppPermission(access, entry.permission, allowed))
              }
            />
          ))}
        </ul>
      </EditorSection>

      {/* Only what the permissions make meaningful, so a read-only app asks nothing about
          approvals. Each section brings its own space, so a closed one leaves none. */}
      <DisclosureRegion
        open={runsThreads}
        className={HUB_DISCLOSURE_CLASS_NAME}
        contentClassName={cn(HUB_DISCLOSURE_CLASS_NAME, "pt-7")}
      >
        <EditorSection
          title="Threads run with"
          hint="The most a thread may do without asking you. The app can ask for less."
        >
          <ChoiceList<RuntimeMode>
            label="Threads run with"
            value={access.maxRuntimeMode}
            disabled={disabled}
            onChange={(maxRuntimeMode) => onChange({ ...access, maxRuntimeMode })}
            options={runtimeModeOptions.map((mode) => {
              const { icon: Icon, label, description } = runtimeModeConfig[mode];
              return {
                value: mode,
                label,
                description,
                icon: <Icon aria-hidden />,
                caution: mode === CAUTION_RUNTIME_MODE,
              };
            })}
          />
        </EditorSection>
      </DisclosureRegion>

      <DisclosureRegion
        open={changesAnything}
        className={HUB_DISCLOSURE_CLASS_NAME}
        contentClassName={cn(HUB_DISCLOSURE_CLASS_NAME, "pt-7")}
      >
        <EditorSection title="Approval">
          <ChoiceList<HubAppAccess["approvals"]>
            label="Approval"
            value={access.approvals}
            disabled={disabled}
            onChange={(approvals) => onChange({ ...access, approvals })}
            options={[
              {
                value: "none",
                label: "Run at once",
                description: "What the app asks for starts right away.",
                icon: <ZapIcon aria-hidden />,
              },
              {
                value: "device",
                label: "Ask me first",
                description:
                  "Every change waits until you approve it on the device or on this Hub's home.",
                icon: <HandIcon aria-hidden />,
              },
            ]}
          />
        </EditorSection>
      </DisclosureRegion>

      <div className="pt-7">
        <DevicesSection access={access} nodes={nodes} disabled={disabled} onChange={onChange} />
      </div>
    </div>
  );
}

function EditorSection({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <section>
      <h3 className="font-medium text-sm">{title}</h3>
      {hint ? <p className="mt-0.5 text-muted-foreground text-xs">{hint}</p> : null}
      <div className={cn(HUB_GROUP_CLASS_NAME, "mt-2.5")}>{children}</div>
    </section>
  );
}

function PermissionRow({
  label,
  description,
  checked,
  askedFor,
  disabled,
  onCheckedChange,
}: {
  readonly label: string;
  readonly description: string;
  readonly checked: boolean;
  readonly askedFor: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <li>
      <label
        htmlFor={id}
        className="flex cursor-pointer items-center gap-4 px-4 py-2.5 transition-colors hover:bg-accent/30 has-disabled:cursor-default has-disabled:hover:bg-transparent"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 font-medium text-sm">
            <span id={`${id}-name`}>{label}</span>
            {askedFor ? (
              <span className="rounded-full bg-info/8 px-1.5 py-px font-normal text-[11px] text-info-foreground dark:bg-info/16">
                The app asks for this
              </span>
            ) : null}
          </span>
          <span
            id={`${id}-description`}
            className="mt-0.5 block text-pretty text-muted-foreground text-xs"
          >
            {description}
          </span>
        </span>
        <Switch
          id={id}
          checked={checked}
          disabled={disabled}
          // Named by its title alone: the whole row labels it, description included.
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-description`}
          onCheckedChange={(next) => onCheckedChange(Boolean(next))}
        />
      </label>
    </li>
  );
}

interface ChoiceOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly description: string;
  readonly icon: ReactNode;
  readonly caution?: boolean;
}

/** One of a few, each with its own line of explanation. The whole row is the target. */
function ChoiceList<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: ReadonlyArray<ChoiceOption<T>>;
  readonly disabled: boolean;
  readonly onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(next) => onChange(next as T)}
      className="gap-0 divide-y divide-border/50"
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <label
            key={option.value}
            className={cn(
              "flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors",
              selected ? "bg-accent/40" : "hover:bg-accent/25",
              disabled && "cursor-default opacity-64",
            )}
          >
            <Radio
              value={option.value}
              aria-labelledby={`${id}-${option.value}-name`}
              aria-describedby={`${id}-${option.value}`}
            />
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5",
                option.caution && selected && "text-warning",
              )}
            >
              {option.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span id={`${id}-${option.value}-name`} className="block font-medium text-sm">
                {option.label}
              </span>
              <span
                id={`${id}-${option.value}`}
                className="mt-0.5 block text-pretty text-muted-foreground text-xs"
              >
                {option.description}
              </span>
            </span>
          </label>
        );
      })}
    </RadioGroup>
  );
}

function DevicesSection({
  access,
  nodes,
  disabled,
  onChange,
}: {
  readonly access: HubAppAccess;
  readonly nodes: ReadonlyArray<HubAppNode>;
  readonly disabled: boolean;
  readonly onChange: (next: HubAppAccess) => void;
}) {
  return (
    <section>
      <h3 className="font-medium text-sm">Devices</h3>
      <div className={cn(HUB_GROUP_CLASS_NAME, "mt-2.5")}>
        <RadioGroup
          aria-label="Devices"
          value={access.nodeScope.kind}
          disabled={disabled}
          onValueChange={(kind) =>
            onChange(
              setHubAppNodeScopeKind(access, kind as HubAppAccess["nodeScope"]["kind"], nodes),
            )
          }
          className="flex-row flex-wrap gap-x-6 gap-y-2 px-4 py-3"
        >
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Radio value="all" /> All devices, including ones added later
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Radio value="selected" /> Only the ones I pick
          </label>
        </RadioGroup>
        {nodes.length === 0 ? (
          <p className="border-border/60 border-t px-4 py-3 text-muted-foreground text-xs">
            No devices on this account yet. Apps can use the first one you add.
          </p>
        ) : (
          <ul role="list" className="divide-y divide-border/50 border-border/60 border-t">
            {nodes.map((node) => (
              <DeviceAccessRow
                key={node.nodeId}
                node={node}
                access={access}
                disabled={disabled}
                onChange={onChange}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function DeviceAccessRow({
  node,
  access,
  disabled,
  onChange,
}: {
  readonly node: HubAppNode;
  readonly access: HubAppAccess;
  readonly disabled: boolean;
  readonly onChange: (next: HubAppAccess) => void;
}) {
  const picking = access.nodeScope.kind === "selected";
  const included = hubAppMayUseNode(access, node.nodeId);
  const limit = hubAppProjectLimit(access, node.nodeId);
  const note = hubAppNodeCeilingNote(access, node);
  const [choosingProjects, setChoosingProjects] = useState(false);
  const projectsId = useId();
  const showProjects = included && choosingProjects;

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className={cn("flex min-w-0 items-center gap-3", picking && "cursor-pointer")}>
          {picking ? (
            <Checkbox
              checked={included}
              disabled={disabled}
              aria-labelledby={`${projectsId}-device`}
              onCheckedChange={(checked) =>
                onChange(setHubAppNodeSelected(access, node.nodeId, checked === true))
              }
            />
          ) : null}
          <DeviceIcon
            environmentId={EnvironmentId.make(node.environmentId)}
            label={node.label}
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span
            id={`${projectsId}-device`}
            className={cn(
              "truncate font-medium text-sm transition-colors",
              !included && "text-muted-foreground",
            )}
          >
            {node.label}
          </span>
        </label>
        <HubAppDeviceSwitch node={node} />
        {included ? (
          <Button
            size="xs"
            variant="ghost"
            className="-mr-2 ml-auto text-muted-foreground"
            disabled={disabled}
            aria-expanded={choosingProjects}
            aria-controls={projectsId}
            aria-label={`Projects on ${node.label}: ${projectLimitLabel(limit)}`}
            onClick={() => setChoosingProjects((open) => !open)}
          >
            {projectLimitLabel(limit)}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "transition-transform duration-(--app-motion-duration-pop)",
                choosingProjects && "rotate-180",
              )}
            />
          </Button>
        ) : null}
      </div>
      {included && (note.runtimeMode !== null || note.asksFirst) ? (
        <p className="mt-1.5 pl-7 text-muted-foreground text-xs leading-relaxed">
          {note.runtimeMode !== null
            ? `This device allows ${runtimeModeConfig[note.runtimeMode].label} at most, so threads there run with that. `
            : null}
          {note.asksFirst ? "This device asks you before every change." : null}
        </p>
      ) : null}
      {included && limit?.length === 0 && !choosingProjects ? (
        <p className="mt-1.5 pl-7 text-warning-foreground text-xs">
          No projects picked, so the app cannot use this device.
        </p>
      ) : null}
      <DisclosureRegion
        open={showProjects}
        className={HUB_DISCLOSURE_CLASS_NAME}
        contentClassName={HUB_DISCLOSURE_CLASS_NAME}
      >
        <div id={projectsId} className="pt-3">
          {/* Mounted only while open: it holds the device's connection to list its projects. */}
          {showProjects ? (
            <ProjectPicker
              node={node}
              limit={limit}
              disabled={disabled}
              onChange={(projectIds) =>
                onChange(setHubAppProjectLimit(access, node.nodeId, projectIds))
              }
            />
          ) : null}
        </div>
      </DisclosureRegion>
    </li>
  );
}

function projectLimitLabel(limit: ReadonlyArray<string> | null): string {
  if (limit === null) return "All projects";
  if (limit.length === 0) return "No projects";
  return limit.length === 1 ? "1 project" : `${String(limit.length)} projects`;
}

/**
 * Which of a device's projects the app may use. The Hub knows projects only by
 * id, so their names come from the device itself: what this browser already has,
 * or, while this is open, what it loads over the device's ordinary connection.
 */
function ProjectPicker({
  node,
  limit,
  disabled,
  onChange,
}: {
  readonly node: HubAppNode;
  readonly limit: ReadonlyArray<string> | null;
  readonly disabled: boolean;
  readonly onChange: (projectIds: ReadonlyArray<string> | null) => void;
}) {
  const environmentId = EnvironmentId.make(node.environmentId);
  const loaded = useStore((state) => {
    const environment = selectEnvironmentState(state, environmentId);
    return environment.bootstrapComplete || environment.hydratedFromCacheAt !== undefined;
  });
  const allProjects = useStore(
    useShallow((state) => selectProjectsForEnvironment(state, environmentId)),
  );
  const projects = useMemo(
    () =>
      excludeChatProjects(allProjects)
        .filter((project) => project.archivedAt == null)
        .toSorted((left, right) => left.name.localeCompare(right.name)),
    [allProjects],
  );
  const online = node.status !== "offline";

  useEffect(() => {
    if (loaded || !online) return;
    return hostedWebConnectionScopes.retain(environmentId, { type: "interactive" });
  }, [environmentId, loaded, online]);

  const known = new Set<string>(projects.map((project) => project.id));
  const unknown = (limit ?? []).filter((id) => !known.has(id));

  return (
    // On the device's own text column: part of its row, not a box in it.
    <div className="pb-1 pl-7">
      <RadioGroup
        aria-label={`Projects on ${node.label}`}
        value={limit === null ? "all" : "picked"}
        disabled={disabled}
        onValueChange={(next) =>
          onChange(
            next === "all"
              ? null
              : projects.slice(0, HUB_APP_PROJECTS_PER_NODE_MAX).map((project) => project.id),
          )
        }
        className="flex-row flex-wrap gap-x-6 gap-y-2"
      >
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Radio value="all" /> All projects
        </label>
        <label
          className={cn("flex cursor-pointer items-center gap-2 text-sm", !loaded && "opacity-64")}
        >
          <Radio value="picked" disabled={!loaded && limit === null} /> Only the ones I pick
        </label>
      </RadioGroup>
      {!loaded ? (
        <p role="status" className="mt-3 flex items-center gap-2 text-muted-foreground text-xs">
          {online ? (
            <>
              <Loader2Icon
                aria-hidden
                className="size-3.5 animate-spin motion-reduce:animate-none"
              />
              Loading the projects on {node.label}…
            </>
          ) : (
            <>
              {node.label} is offline, so its projects can't be listed now. You can pick them later.
            </>
          )}
        </p>
      ) : limit !== null ? (
        <ul role="list" className="mt-3 grid gap-x-4 gap-y-1 sm:grid-cols-2">
          {projects.map((project) => (
            <li key={project.id} className="min-w-0">
              <label className="flex min-h-7 cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={limit.includes(project.id)}
                  disabled={
                    disabled ||
                    (!limit.includes(project.id) && limit.length >= HUB_APP_PROJECTS_PER_NODE_MAX)
                  }
                  onCheckedChange={(checked) =>
                    onChange(
                      checked === true
                        ? [...limit, project.id]
                        : limit.filter((id) => id !== project.id),
                    )
                  }
                />
                <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{project.name}</span>
              </label>
            </li>
          ))}
          {projects.length === 0 ? (
            <li className="text-muted-foreground text-xs">No projects on this device yet.</li>
          ) : null}
        </ul>
      ) : null}
      {loaded && unknown.length > 0 ? (
        <p className="mt-3 flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          {unknown.length === 1
            ? "1 picked project is no longer on this device."
            : `${String(unknown.length)} picked projects are no longer on this device.`}
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange((limit ?? []).filter((id) => known.has(id)))}
          >
            Remove
          </Button>
        </p>
      ) : null}
    </div>
  );
}
