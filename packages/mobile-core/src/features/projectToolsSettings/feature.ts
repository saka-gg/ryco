import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectToolsSettings";
import { projectRemoteChoices } from "@ryco/client-runtime/projectSettings/remotes";
import {
  withAddedProjectScript,
  withoutProjectScript,
  withUpdatedProjectScript,
} from "@ryco/client-runtime/projectSettings/scripts";
import type { Project } from "@ryco/client-runtime/state/threads";
import type { ProjectScript } from "@ryco/contracts";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";

import {
  CommandFailure,
  failureOf,
  implementFeature,
  type Feature,
} from "../../bridge/implement.ts";
import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { projectContext, type ProjectRef } from "../projects/context.ts";
import { projectToolsSettingsContract } from "./contract.ts";
import {
  actionUnchanged,
  displayRemote,
  prepareActionDraft,
  projectActionEditor,
  projectActions,
  projectRepository,
} from "./model/projectToolsSettings.ts";

type Checkout = ProjectRef & { readonly cwd: string };
const keyOf = ({ environmentId, projectId }: ProjectRef) =>
  JSON.stringify([environmentId, projectId]);
const text = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsSettingsMessages);
const fail = failureOf(projectToolsSettingsContract.commands.saveAction);

export function projectToolsSettingsFeature(core: PhoneCore): Feature {
  const ctx = projectContext(core);
  const { apis } = core.composer.services;
  // The commands replace the entire actions list. Serialize changes to a single checkout.
  const writes = createCell<ReadonlyMap<string, "initializing" | "choosing" | "editing">>(
    new Map(),
  );
  const initialized = createCell<Checkout | null>(null);

  function checkout(ref: Checkout, previous?: ProjectScript | null) {
    const { project, unavailable } = ctx.read(ref);
    const reason =
      unavailable ??
      (!project || project.cwd !== ref.cwd
        ? text()("repo.changed")
        : previous && !actionUnchanged(project.scripts, previous)
          ? text()("actions.changed")
          : null);
    return { project, reason };
  }

  async function write(
    ref: Checkout,
    operation: "initializing" | "choosing" | "editing",
    fallback:
      | "repo.initFailed"
      | "repo.chooseFailed"
      | "actions.saveFailed"
      | "actions.deleteFailed",
    previous: ProjectScript | null,
    change: (project: Project) => Promise<void>,
  ) {
    const key = keyOf(ref);
    const { project, reason } = checkout(ref, previous);
    if (!project || reason || writes.read().has(key))
      throw fail("failed", reason ?? text()(fallback));
    writes.write(new Map(writes.read()).set(key, operation));
    try {
      await change(project);
      return {};
    } catch (cause) {
      if (cause instanceof CommandFailure) throw cause;
      throw fail("failed", text()(fallback), cause);
    } finally {
      const next = new Map(writes.read());
      next.delete(key);
      writes.write(next);
    }
  }

  function page(ref: ProjectRef) {
    const id = EnvironmentId.make(ref.environmentId);
    const key = keyOf(ref);
    const status = createCell<boolean | null>(null);
    let asked: { cwd: string; connection: ReturnType<typeof apis.readConnection> } | null = null;
    // The next shell may move the checkout, supply remotes, or belong to a new connection.
    // A slow answer for the old folder must never enable Git initialization in the new one.
    const inspect = () => {
      const { project, machine } = ctx.read(ref);
      const connection = apis.readConnection(id);
      if (
        !project ||
        project.repositoryIdentity ||
        !machine?.shellCurrent ||
        machine.stale ||
        !connection ||
        !ctx.allows(id, WS_METHODS.vcsRefreshStatus)
      ) {
        asked = null;
        status.write(null);
        return;
      }
      if (asked?.cwd === project.cwd && asked.connection === connection) return;
      const request = { cwd: project.cwd, connection };
      asked = request;
      status.write(null);
      void apis
        .ensure(id)
        .vcs.refreshStatus({ cwd: request.cwd })
        .then(
          (answer) => {
            if (asked === request) status.write(answer.isRepo);
          },
          // As in the Expo screen, an unknown status offers no initialization.
          () => {},
        );
    };

    const repositoryOf = derived(
      ({
        project,
        isRepo,
        busy,
        t,
      }: {
        project: Project | undefined;
        isRepo: boolean | null;
        busy: boolean;
        t: ReturnType<typeof text>;
      }) => {
        const { repository, remotes } = projectRepository(project ?? {}, isRepo, busy, t);
        return {
          repository,
          remotes: remotes.map((remote) => ({
            ...remote,
            location: displayRemote(remote.location),
            browserUrl: remote.browserUrl ? displayRemote(remote.browserUrl) : null,
          })),
        };
      },
    );
    const actionsOf = derived(
      ({ project, t }: { project: Project | undefined; t: ReturnType<typeof text> }) =>
        projectActions(project?.scripts ?? [], t),
    );

    return {
      read: () => {
        const { project, unavailable, canEdit } = ctx.read(ref);
        const t = text();
        const busy = writes.read().get(key);
        const editable = canEdit && !busy;
        const { remotes, repository } = repositoryOf({
          project,
          isRepo: asked?.cwd === project?.cwd ? status.read() : null,
          busy: busy === "initializing",
          t,
        });
        const actions = actionsOf({ project, t });
        return {
          state: {
            cwd: project?.cwd ?? "",
            unavailable,
            repository,
            canChoose: editable && repository.automatic !== null,
            canInitialize:
              editable && repository.initialize !== null && ctx.allows(id, WS_METHODS.vcsInit),
            actionsTitle: actions.title,
            actionsFooter: actions.footer,
            addAction: actions.add,
            canEdit: editable,
          },
          lists: { remotes, actions: actions.rows },
        };
      },
      subscribe: (onChange: () => void) => {
        inspect();
        const stop = subscribeAll(
          [
            (notify) =>
              ctx.subscribe(() => {
                inspect();
                notify();
              }),
            status.subscribe,
            writes.subscribe,
            () =>
              initialized.subscribe(() => {
                const changed = initialized.read();
                if (changed && keyOf(changed) === key && changed.cwd === asked?.cwd) {
                  // Supersede any read that began before initialization.
                  asked = { ...asked };
                  status.write(true);
                }
              }),
          ],
          onChange,
        );
        return () => {
          asked = null;
          stop();
        };
      },
    };
  }

  return implementFeature(projectToolsSettingsContract, {
    topics: {
      page,
      editor: (input) => ({
        read: () => {
          const t = text();
          const { reason } = checkout(input, input.previous);
          const busy = writes.read().get(keyOf(input));
          const editor = projectActionEditor(input.previous, busy === "editing", t);
          const { error } = prepareActionDraft(input.draft ?? editor.initial, t);
          const editable = !reason && !busy;
          return {
            state: {
              editor,
              unavailable: reason,
              validation: input.draft ? error : null,
              canSave: editable && error === null,
              canDelete: editable && input.previous !== null,
            },
            lists: {},
          };
        },
        subscribe: (onChange) => subscribeAll([ctx.subscribe, writes.subscribe], onChange),
      }),
    },
    commands: {
      chooseRemote: (ref) =>
        write(ref, "choosing", "repo.chooseFailed", null, async (project) => {
          const choices = projectRemoteChoices(project);
          if (
            !choices.choosable ||
            choices.preferred !== ref.previous ||
            (ref.remoteName !== null &&
              !choices.remotes.some((remote) => remote.name === ref.remoteName))
          ) {
            throw fail("failed", text()("repo.changed"));
          }
          if ((project.preferredRemoteName ?? null) !== ref.remoteName)
            await ctx.update(ref, { preferredRemoteName: ref.remoteName });
        }),
      initializeGit: (ref, { signal }) =>
        write(ref, "initializing", "repo.initFailed", null, async (project) => {
          const id = project.environmentId;
          const connection = apis.readConnection(id);
          if (
            project.repositoryIdentity ||
            !connection ||
            !ctx.allows(id, WS_METHODS.vcsRefreshStatus) ||
            !ctx.allows(id, WS_METHODS.vcsInit)
          )
            throw fail("failed", text()("repo.changed"));
          const api = apis.ensure(id);
          const status = await api.vcs.refreshStatus({ cwd: ref.cwd });
          const current = checkout(ref);
          if (
            signal.aborted ||
            typeof status.isRepo !== "boolean" ||
            current.reason ||
            current.project?.repositoryIdentity ||
            apis.readConnection(id) !== connection ||
            !ctx.allows(id, WS_METHODS.vcsInit)
          ) {
            throw fail("failed", current.reason ?? text()("repo.changed"));
          }
          // Git may already have been initialized elsewhere since the page opened.
          if (!status.isRepo) await api.vcs.init({ cwd: ref.cwd });
          if (apis.readConnection(id) === connection) initialized.write(ref);
        }),
      saveAction: (ref) =>
        write(ref, "editing", "actions.saveFailed", ref.previous, async (project) => {
          const { draft, error } = prepareActionDraft(ref.draft, text());
          if (!draft) throw fail("failed", error);
          const scripts = ref.previous
            ? withUpdatedProjectScript(project.scripts, ref.previous.id, draft)
            : withAddedProjectScript(project.scripts, draft).scripts;
          await ctx.update(ref, { scripts });
        }),
      deleteAction: (ref) =>
        write(ref, "editing", "actions.deleteFailed", ref.previous, (project) =>
          ctx.update(ref, { scripts: withoutProjectScript(project.scripts, ref.previous.id) }),
        ),
    },
  });
}
