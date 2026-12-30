import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import {
  buildProjectCopyRunPlan,
  judgeCopyDestination,
  nodePathBasename,
  projectCopyFolderSupportOf,
  projectCopyFollowUpDefaults,
  projectCopySourceCanonicalKey,
  resolveCopyDestination,
  type CopyDestinationSuggestion,
  type ProjectCopyMode,
  type ProjectCopySourceFacts,
  type ProjectCopyTargetFacts,
} from "@ryco/client-runtime/projectCopy";
import { copyParentFolderOf } from "@ryco/client-runtime/projectCopy/destinationMemory";
import {
  copySourceRows,
  copyTargetCards,
  initialCopySource,
  initialCopyTarget,
  type CopyProgressContext,
} from "@ryco/client-runtime/projectCopy/dialog";
import {
  copyDestinationUsable,
  copyExplicitDestinationPath,
  copyFormBlockedReason,
  copyProgressContextOf,
  copyResumeMismatch,
  copyResumePin,
  DEFAULT_COPY_USER_CHOICES,
  legacyCopyProject,
  legacySourceHints,
  planCopyOptions,
  resumableCopyRecord,
  type CopyUserChoices,
} from "@ryco/client-runtime/projectCopy/form";
import type { ProjectCopyJobRecord } from "@ryco/client-runtime/projectCopy";
import { catalogPlatformOs } from "@ryco/client-runtime/state/nodes";
import { selectProjectsAcrossEnvironments, useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentApi, EnvironmentId, ScopedProjectRef } from "@ryco/contracts";
import type { ServerConfig } from "@ryco/contracts";
import type {
  NodePathHints,
  ProjectCheckRemoteAccessResult,
  ProjectExportInspection,
} from "@ryco/contracts/project-copy";

import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import type { EnvironmentApis } from "../../connection/environmentApis.ts";
import type { CopyNodes } from "./copies.ts";
import { copyMembersOf } from "./model/copyScreenModel.ts";
import { createKeyedRead, createNodeHold, errorText } from "./nodeReads.ts";
import type { PhoneCopies } from "./phoneCopies.ts";

/** A copy the form started, with what its progress needs to word its steps. */
export interface StartedCopy {
  readonly copyId: string;
  readonly title: string;
  readonly targetLabel: string;
  readonly context: CopyProgressContext;
}

export interface CopyFormInput {
  readonly project: ScopedProjectRef;
  readonly targetEnvironmentId: EnvironmentId | null;
  /** A copy whose upload stopped when the app closed, started again with its ids. */
  readonly resumeCopyId: string | null;
}

/** What the person changed; null follows what the machines suggest. */
interface Picks {
  readonly sourceKey: string | null;
  readonly targetId: EnvironmentId | null;
  /** The folder a project folder is made in, for the machine it was picked on. */
  readonly parent: { readonly targetId: EnvironmentId | null; readonly path: string } | null;
  /** The machine's own suggestion, also over the folder used last time. */
  readonly usesSuggestion: boolean;
  readonly choices: CopyUserChoices;
  readonly runSetup: boolean | null;
  readonly setupCommand: string | null;
  readonly followUp: boolean;
  readonly followUpPrompt: string | null;
}

const NO_PICKS: Picks = {
  sourceKey: null,
  targetId: null,
  parent: null,
  usesSuggestion: false,
  choices: DEFAULT_COPY_USER_CHOICES,
  runSetup: null,
  setupCommand: null,
  followUp: false,
  followUpPrompt: null,
};

/** Changes when the machine's connection does, so what was read before it is read again. */
const connectionIds = new WeakMap<EnvironmentApi, number>();
let nextConnectionId = 1;
function connectionKey(environmentId: EnvironmentId, api: EnvironmentApi, ...rest: string[]) {
  let id = connectionIds.get(api);
  if (id === undefined) {
    id = nextConnectionId;
    nextConnectionId += 1;
    connectionIds.set(api, id);
  }
  return [environmentId, id, ...rest].join("\u0000");
}

/** One checkout of the project to another machine: what the machines say, and what was picked. */
export function createCopyForm(
  core: {
    readonly apis: EnvironmentApis;
    readonly copyNodes: CopyNodes;
    readonly copies: PhoneCopies;
    readonly now: () => number;
  },
  input: CopyFormInput,
) {
  const { apis, copyNodes, copies } = core;
  const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);
  const picks = createCell<Picks>(NO_PICKS);
  const attempt = createCell<{ readonly starting: boolean; readonly error: string | null }>({
    starting: false,
    error: null,
  });
  /** Counts what the machines answered. */
  const answers = createCell(0);
  const answered = () => answers.write(answers.read() + 1);
  let watchers = 0;
  const isLookedAt = () => watchers > 0;
  const isStored = createCell(false);
  /** The stopped copy this form goes on with; undefined until the stored ones were read. */
  let resumeRecord: ProjectCopyJobRecord | null | undefined;
  const openedAt = core.now();

  const sourceHold = createNodeHold(copyNodes.acquire, isLookedAt, answered);
  const targetHold = createNodeHold(copyNodes.acquire, isLookedAt, answered);
  const inspection = createKeyedRead<ProjectExportInspection>(isLookedAt, answered);
  const sourceHints = createKeyedRead<NodePathHints>(isLookedAt, answered);
  const targetHints = createKeyedRead<NodePathHints>(isLookedAt, answered);
  const destination = createKeyedRead<CopyDestinationSuggestion | null>(isLookedAt, answered);
  const remoteAccess = createKeyedRead<ProjectCheckRemoteAccessResult>(isLookedAt, answered);
  const targetConfig = createKeyedRead<ServerConfig | null>(isLookedAt, answered);
  const reads = [
    inspection,
    sourceHints,
    targetHints,
    destination,
    remoteAccess,
    targetConfig,
  ] as const;

  const hintsOf = (
    read: typeof sourceHints,
    environmentId: EnvironmentId | null,
    api: EnvironmentApi | undefined,
    isSupported: boolean,
  ) => {
    const ask = api?.projects.pathHints;
    return read.read(
      environmentId !== null && isSupported && api && ask
        ? connectionKey(environmentId, api, "hints")
        : null,
      () => ask!({}),
    ).data;
  };

  const membersOf = derived(
    ({ projects }: { readonly projects: ReturnType<typeof selectProjectsAcrossEnvironments> }) =>
      copyMembersOf(projects, input.project),
  );

  type Members = ReturnType<typeof membersOf>;
  type Nodes = ReturnType<typeof copyNodes.catalog.read>["nodes"];

  function readSource(member: Members[number] | null, nodes: Nodes) {
    const environmentId = member?.environmentId ?? null;
    const node = nodes.find((entry) => entry.environmentId === environmentId) ?? null;
    const api = environmentId === null ? undefined : apis.read(environmentId);
    const support = node?.projectCopySupport ?? "unknown";
    const inspect = api?.projects.exportInspect;
    const hold = sourceHold.hold(node?.presence === "offline" ? null : environmentId);
    const inspected = inspection.read(
      member && environmentId !== null && support === "yes" && api && inspect
        ? connectionKey(environmentId, api, "inspect", member.id)
        : null,
      () => inspect!({ projectId: member!.id }),
    );
    const hints = hintsOf(sourceHints, environmentId, api, support === "yes");
    const known = (
      facts: ProjectCopySourceFacts | null,
      repositoryRoot: string,
      error: string | null,
    ) => ({
      facts,
      repositoryRoot,
      error,
      hints: facts === null || member === null ? null : (hints ?? legacySourceHints(member)),
    });
    if (member === null || node === null || environmentId === null) return known(null, "", null);
    if (support === "no" || (support === "yes" && api !== undefined && !inspect)) {
      return known(
        {
          kind: "legacy",
          environmentId,
          label: node.label,
          platformOs: catalogPlatformOs(node.platformOs),
          projectId: member.id,
          project: legacyCopyProject(member),
        },
        member.repositoryIdentity?.rootPath ?? member.cwd,
        null,
      );
    }
    if (inspected.data === null) {
      return known(
        null,
        member.cwd,
        hold.status === "failed"
          ? hold.error
          : inspected.error &&
              translator()("copy.readFailed", {
                project: member.name,
                machine: node.label,
                reason: inspected.error,
              }),
      );
    }
    return known(
      {
        kind: "inspected",
        environmentId,
        label: node.label,
        platformOs: catalogPlatformOs(node.platformOs),
        transport: node.transport ?? hold.transport,
        checkoutPath: null,
        inspection: inspected.data,
      },
      inspected.data.repository.rootPath,
      null,
    );
  }

  /**
   * Where the copy goes: the suggestion (the source's place under the destination's home when it
   * has it, else its code folder), or the folder that was picked, judged on the destination.
   */
  function readDestination(
    environmentId: EnvironmentId | null,
    isSupported: boolean,
    source: ReturnType<typeof readSource>,
    manualParent: string | null,
    exactPath: string | null,
  ) {
    const api = environmentId === null ? undefined : apis.read(environmentId);
    const hints = hintsOf(targetHints, environmentId, api, isSupported);
    const preview = api?.projects.previewDestination;
    const { facts, repositoryRoot } = source;
    const leaf = facts
      ? nodePathBasename(repositoryRoot, source.hints?.pathSeparator ?? "/")
      : null;
    const canonicalKey = facts ? projectCopySourceCanonicalKey(facts) : null;
    const isKnown = environmentId !== null && isSupported && api && preview && hints && leaf;
    const answer = destination.read(
      isKnown
        ? connectionKey(
            environmentId,
            api,
            repositoryRoot,
            source.hints?.homeDirectory ?? "",
            leaf,
            canonicalKey ?? "",
            manualParent ?? "",
            exactPath ?? "",
          )
        : null,
      async () => {
        const explicitPath = copyExplicitDestinationPath({
          exactPath,
          manualParent,
          leaf,
          pathSeparator: hints!.pathSeparator,
        });
        return explicitPath === null
          ? resolveCopyDestination(
              {
                sourceRoot: repositoryRoot,
                sourceHints: source.hints,
                destHints: hints!,
                leafName: leaf!,
                placement: "mirror",
              },
              { preview: preview!, sourceCanonicalKey: canonicalKey },
            )
          : judgeCopyDestination({
              preview: await preview!({ path: explicitPath }),
              sourceCanonicalKey: canonicalKey,
              basis: "explicit",
            });
      },
    );
    return { hints, suggestion: answer.data, error: answer.error };
  }

  /** The destination's own settings: its agents, and what it can take. */
  function readConfig(environmentId: EnvironmentId | null, isHeld: boolean) {
    const api = environmentId === null ? undefined : apis.read(environmentId);
    return targetConfig.read(
      environmentId !== null && isHeld && api ? connectionKey(environmentId, api, "config") : null,
      async () => {
        const io = await copyNodes.createIo();
        try {
          return await io.readServerConfig(environmentId!);
        } finally {
          io.dispose();
        }
      },
    ).data;
  }

  /** Everything the page shows and Start needs, from one reading of the machines. */
  function read() {
    const t = translator();
    const { nodes } = copyNodes.catalog.read();
    const picked = picks.read();
    if (resumeRecord === undefined && isStored.read()) {
      resumeRecord =
        input.resumeCopyId === null
          ? null
          : copies.manager.readProjectCopyRecord(input.resumeCopyId);
    }
    const members = membersOf({ projects: selectProjectsAcrossEnvironments(useStore.getState()) });

    const sourceRows = copySourceRows({ members, nodes, labelOf: () => t("copy.machine") }, t);
    const sourceRow =
      sourceRows.find((row) => row.key === picked.sourceKey && row.selectable) ??
      initialCopySource(sourceRows, input.project);
    const sourceProject =
      members.find(
        ({ environmentId, id }) =>
          environmentId === sourceRow?.ref.environmentId && id === sourceRow.ref.projectId,
      ) ?? null;
    const source = readSource(sourceProject, nodes);
    const title = sourceProject?.name ?? members[0]?.name ?? t("copy.thisProject");
    const sourceLabel = sourceRow?.label ?? t("copy.source");
    // Where this checkout was copied to last time.
    const remembered = sourceRow ? copies.destinations.read(sourceRow.ref) : null;

    const cards = copyTargetCards({ nodes, members, nowMs: openedAt }, t);
    // A stopped copy goes on only to its own machine, waiting for it if it is not back yet.
    const resumeLabel =
      nodes.find((node) => node.environmentId === resumeRecord?.targetEnvironmentId)?.label ??
      t("copy.theMachine");
    const pin = copyResumePin({ record: resumeRecord ?? null, cards, targetLabel: resumeLabel }, t);
    const pickedCard = cards.find((card) => card.node.environmentId === picked.targetId);
    const targetId =
      pin !== null
        ? pin.targetEnvironmentId
        : pickedCard?.selectable
          ? pickedCard.node.environmentId
          : initialCopyTarget(
              cards,
              input.targetEnvironmentId,
              remembered?.targetEnvironmentId ?? null,
            );
    const targetNode = cards.find((card) => card.node.environmentId === targetId)?.node ?? null;
    const targetLabel = targetNode?.label ?? t("copy.destination");
    const held = targetHold.hold(targetId);
    const support = targetNode?.projectCopySupport ?? "unknown";

    // A stopped copy goes on into its own folder; else the one picked, or picked last time.
    const parentFolder =
      pin === null
        ? copyParentFolderOf({
            targetId,
            picked: picked.parent,
            remembered: picked.usesSuggestion ? null : remembered,
          })
        : { path: null, remembered: false };
    const exactPath = pin?.destinationPath ?? null;
    const folder = readDestination(
      targetId,
      support === "yes",
      source,
      parentFolder.path,
      exactPath,
    );
    const config = readConfig(targetId, held.status === "held");

    const facts: ProjectCopyTargetFacts = {
      label: targetLabel,
      platformOs: catalogPlatformOs(targetNode?.platformOs ?? null),
      projectCopySupport: held.status === "failed" ? "unknown" : support,
      folderCopySupport: projectCopyFolderSupportOf(config),
      transport: targetNode?.transport ?? held.transport,
      remoteAccess: null,
      destination: folder.suggestion,
    };
    const optionsWith = (target: ProjectCopyTargetFacts) =>
      source.facts && targetNode ? planCopyOptions(source.facts, target, picked.choices, t) : null;
    const draft = optionsWith(facts);
    const remoteUrl = draft?.modes.clone.available ? draft.modes.clone.remoteUrl : null;
    const targetApi = targetId === null ? undefined : apis.read(targetId);
    const checkRemote = targetApi?.projects.checkRemoteAccess;
    // Whether the destination reaches the clone remote, asked once there is a destination.
    const reached = remoteAccess.read(
      targetId !== null && support === "yes" && remoteUrl && targetApi && checkRemote
        ? connectionKey(targetId, targetApi, "remote", remoteUrl)
        : null,
      () => checkRemote!({ remoteUrl: remoteUrl! }),
    ).data;
    const target: ProjectCopyTargetFacts = { ...facts, remoteAccess: reached };
    const options = optionsWith(target);
    const mode: ProjectCopyMode = options?.choices.mode ?? "clone";
    const inspected = source.facts?.kind === "inspected" ? source.facts.inspection : null;

    const prefill = options?.setup.command ?? null;
    const runSetup = picked.runSetup ?? prefill !== null;
    const setupCommand = picked.setupCommand ?? prefill ?? "";
    const followUp = projectCopyFollowUpDefaults({ title, targetLabel, targetConfig: config }, t);
    const followUpPrompt = picked.followUpPrompt ?? followUp.prompt;
    const followUpInvalid =
      picked.followUp && (followUp.modelSelection === null || followUpPrompt.trim() === "");
    const blockedReason =
      pin?.waitingReason ??
      copyFormBlockedReason(
        {
          title,
          sourceLabel,
          targetLabel,
          hasSource: sourceRow !== null,
          sourceError: source.error,
          sourceChecked: source.facts !== null,
          targetHoldError: held.status === "failed" ? held.error : null,
          targetSupport: support,
          options,
          destination: folder.suggestion,
          destinationError: folder.error,
          // The phone holds direct machines without slots and few Hub ones at once.
          capReason: null,
          setupInvalid: runSetup && setupCommand.trim() === "",
          followUpProblem: followUpInvalid
            ? (followUp.unavailableReason ?? t("copy.promptRequired"))
            : null,
        },
        t,
      );
    return {
      members,
      sourceRows,
      sourceRow,
      source,
      title,
      sourceLabel,
      cards,
      pin,
      resumeLabel,
      targetId,
      targetLabel,
      target,
      parentFolder,
      exactPath,
      folder,
      options,
      mode,
      inspected,
      runSetup,
      setupCommand,
      followUp,
      followUpOn: picked.followUp,
      followUpPrompt,
      blockedReason,
      ...attempt.read(),
      /** Reading a machine failed, so trying again may help. */
      canCheckAgain: source.error !== null || held.status === "failed" || folder.error !== null,
      canStart:
        options !== null &&
        blockedReason === null &&
        // Which copy it goes on with is not known before the stored ones were read.
        (input.resumeCopyId === null || resumeRecord !== undefined) &&
        copyDestinationUsable(folder.suggestion) &&
        targetId !== null &&
        folder.hints !== null &&
        !attempt.read().starting,
    };
  }

  async function start(): Promise<StartedCopy | null> {
    const form = read();
    const { options, source, targetId, folder, title, targetLabel, sourceRow, pin } = form;
    if (!form.canStart || !options || !source.facts || targetId === null || !folder.hints) {
      return null;
    }
    const { modelSelection } = form.followUp;
    const refuse = (error: string) => {
      attempt.write({ starting: false, error });
      return null;
    };
    const built = buildProjectCopyRunPlan({
      planning: { source: source.facts, target: form.target },
      options,
      target: { environmentId: targetId, pathSeparator: folder.hints.pathSeparator },
      title,
      setup: form.runSetup ? { command: form.setupCommand.trim(), saveAsScript: false } : null,
      followUpThread:
        form.followUpOn && modelSelection
          ? {
              title: form.followUp.title,
              prompt: form.followUpPrompt.trim(),
              runtimeMode: form.followUp.runtimeMode,
              envMode: form.followUp.envMode,
              modelSelection,
            }
          : null,
      origin: { kind: "user", sourceLabel: form.sourceLabel.slice(0, 120), proposalId: null },
    });
    if (!built.ok) return refuse(built.reason);
    const { plan } = built;
    const sourceRef = sourceRow?.ref ?? null;
    const resume = resumableCopyRecord(resumeRecord ?? null, {
      sourceRef,
      targetEnvironmentId: targetId,
      destinationPath: plan.destinationPath,
    });
    // Never a new copy in place of the stopped one: that takes discarding it first.
    const mismatch = copyResumeMismatch(pin, resume);
    if (mismatch !== null) return refuse(translator()("copy.different"));
    attempt.write({ starting: true, error: null });
    try {
      const { copyId } = await copies.manager.startManagedProjectCopy({
        plan,
        toast: false,
        sourceRef,
        resume,
      });
      if (sourceRef) {
        copies.destinations.remember(sourceRef, {
          targetEnvironmentId: targetId,
          parentPath: form.parentFolder.path,
        });
      }
      // Cancelled later, the form starts a copy of its own.
      resumeRecord = null;
      attempt.write({ starting: false, error: null });
      return {
        copyId,
        title,
        targetLabel,
        context: copyProgressContextOf({
          plan,
          options,
          inspection: form.inspected,
          targetLabel,
          targetHome: folder.hints.homeDirectory,
        }),
      };
    } catch (cause) {
      return refuse(errorText(cause, translator()("copy.startFailed")));
    }
  }

  return {
    read,
    start,
    isLookedAt,
    pick: (next: Partial<Picks>): void => {
      attempt.write({ ...attempt.read(), error: null });
      picks.write({ ...picks.read(), ...next });
    },
    choose: (next: Partial<CopyUserChoices>): void =>
      picks.write({ ...picks.read(), choices: { ...picks.read().choices, ...next } }),
    /** Gives the stopped copy up; the form then starts a new one. */
    discardStopped: (): void => {
      if (resumeRecord) copies.manager.discardProjectCopy(resumeRecord.copyId);
      resumeRecord = null;
      attempt.write({ starting: false, error: null });
      answered();
    },
    checkAgain: (): void => {
      for (const each of [sourceHold, targetHold, ...reads]) each.again();
    },
    /** The machines are held, and read, while somebody looks. */
    subscribe: (onChange: () => void): (() => void) => {
      watchers += 1;
      void copies.whenLoaded().then(() => isStored.write(true));
      const stop = subscribeAll(
        [
          (changed) => useStore.subscribe(changed),
          copyNodes.catalog.subscribe,
          copyNodes.subscribeConnections,
          picks.subscribe,
          attempt.subscribe,
          answers.subscribe,
          isStored.subscribe,
        ],
        onChange,
      );
      return () => {
        stop();
        watchers -= 1;
        if (watchers > 0) return;
        sourceHold.release();
        targetHold.release();
        for (const each of reads) each.drop();
      };
    },
  };
}

export type CopyForm = ReturnType<typeof createCopyForm>;
export type CopyFormReading = ReturnType<CopyForm["read"]>;
