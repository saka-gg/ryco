import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectNodeSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectNodeSettings";
import {
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
  type WsRpcClient,
} from "@ryco/client-runtime/rpc";
import type { Project } from "@ryco/client-runtime/state/threads";
import type { EnvironmentApi, ServerConfig } from "@ryco/contracts";

import { CommandFailure } from "../../bridge/implement.ts";
import { createCell, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { projectContext, ProjectRef } from "../projects/context.ts";

export const text = () => i18n.translator(i18n.getSnapshot(), mobileProjectNodeSettingsMessages);

export interface Owner {
  readonly project: Project;
  readonly client: WsRpcClient;
  readonly api: EnvironmentApi;
  readonly config: ServerConfig;
  readonly shell: object;
}

/** A second read found a changed value. The panel must offer a fresh reading. */
export class ChangedReading extends CommandFailure<"failed"> {
  constructor() {
    super("failed", text()("stale"));
  }
}

export interface Edit extends ProjectRef {
  readonly revision: string;
}

const keyOf = (ref: ProjectRef) => JSON.stringify([ref.environmentId, ref.projectId]);

/**
 * Only an open panel can authorize an edit. A new reading, a new session, or the
 * loss of the accepted shell retires the old revision, even on the same machine.
 */
export function ownerPanel<Value>(
  core: PhoneCore,
  ctx: ReturnType<typeof projectContext>,
  options: {
    readonly methods: readonly string[];
    readonly tracksConfig: boolean;
    readonly load: (owner: Owner) => Promise<Value>;
    readonly readFailed: () => string;
    readonly writeFailed: () => string;
  },
) {
  const active = new Map<string, { readonly owner: Owner; readonly value: Value }>();
  const saving = new Set<string>();
  const changed = createCell<{ readonly refresh: string | null }>({ refresh: null });
  function ownerOf(ref: ProjectRef): Owner | null {
    const { project, canEdit, access } = ctx.read(ref);
    if (
      !project ||
      !canEdit ||
      !access.canManageNode ||
      !options.methods.every((method) => ctx.allows(ref.environmentId, method))
    )
      return null;
    const id = project.environmentId;
    const connection = core.registry.driver.supervisor.read(id);
    const api = core.composer.services.apis.read(id);
    const config = readEnvironmentServerConfig(id);
    const shell = connection?.shellSnapshotReadiness.read();
    if (!config || !api || !connection || !shell) return null;
    return { project, api, config, client: connection.client, shell };
  }

  const same = (a: Owner | null, b: Owner | null) =>
    a?.project.environmentId === b?.project.environmentId &&
    a?.project.id === b?.project.id &&
    a?.project.cwd === b?.project.cwd &&
    a?.shell === b?.shell &&
    a?.client === b?.client &&
    (!options.tracksConfig || a?.config === b?.config);

  function current(edit: Edit) {
    const entry = active.get(edit.revision);
    return entry && same(entry.owner, ownerOf(edit)) ? entry : null;
  }

  function open(ref: ProjectRef) {
    const key = keyOf(ref);
    let owner: Owner | null = null;
    let revision: string | null = null;
    let failed = false;
    let generation = 0;
    function clear() {
      generation++;
      if (revision) active.delete(revision);
      revision = null;
      failed = false;
    }
    return {
      subscribe(notify: () => void) {
        const follow = (refresh = false) => {
          const next = ownerOf(ref);
          if (!refresh && same(owner, next)) {
            notify();
            return;
          }
          clear();
          owner = next;
          notify();
          if (!next) return;
          const request = generation;
          void options.load(next).then(
            (value) => {
              if (generation !== request || !same(next, ownerOf(ref))) return;
              revision = core.composer.services.newId();
              active.set(revision, { owner: next, value });
              notify();
            },
            () => {
              if (generation !== request) return;
              failed = true;
              notify();
            },
          );
        };
        const stop = subscribeAll(
          [
            ctx.subscribe,
            core.settings.subscribeConnections,
            subscribeEnvironmentServerConfigs,
            () => changed.subscribe(() => follow(changed.read().refresh === key)),
          ],
          () => follow(),
        );
        follow();
        return () => {
          stop();
          clear();
          owner = null;
        };
      },
      read() {
        const t = text();
        const { access, unavailable } = ctx.read(ref);
        const problem =
          unavailable ?? access.nodeReason ?? (owner === null ? t("unavailable") : null);
        const entry = revision && !problem ? current({ ...ref, revision }) : null;
        return {
          panel: {
            revision: entry ? revision : null,
            loading: !problem && !failed && !entry,
            notice: problem ?? (failed ? options.readFailed() : null),
            retry: !problem && failed ? t("retry") : null,
            saving: saving.has(key) ? t("saving") : null,
            cancel: t("cancel"),
          },
          entry,
        };
      },
    };
  }

  async function write(
    edit: Edit,
    signal: AbortSignal,
    perform: (owner: Owner, value: Value, check: () => void) => Promise<unknown>,
  ) {
    const key = keyOf(edit);
    const stale = () => new CommandFailure("failed", text()("stale"));
    const entry = current(edit);
    if (!entry || saving.has(key) || signal.aborted) throw stale();
    const check = () => {
      if (signal.aborted || current(edit) !== entry) throw stale();
    };
    saving.add(key);
    changed.write({ refresh: null });
    let refresh = false;
    try {
      check();
      await perform(entry.owner, entry.value, check);
      // A settings push from the write may already have started the new read.
      refresh = active.has(edit.revision);
      return {};
    } catch (cause) {
      if (cause instanceof ChangedReading) refresh = true;
      if (cause instanceof CommandFailure) throw cause;
      // A refused compare-and-set needs the machine's new defaults before a retry.
      refresh = options.tracksConfig;
      throw new CommandFailure("failed", options.writeFailed());
    } finally {
      saving.delete(key);
      changed.write({ refresh: refresh ? key : null });
    }
  }
  return { open, current, write, subscribe: changed.subscribe };
}
