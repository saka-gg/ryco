import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectCloneMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectClone";
import {
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import {
  ProjectImportId,
  ProjectCopyRemoteUrl,
  type NodePathHints,
} from "@ryco/contracts/project-copy";
import { PROJECT_COPY_WS_METHODS as methods } from "@ryco/contracts/project-copy-methods";
import { WS_METHODS } from "@ryco/contracts/rpc";
import {
  classifyRemoteUrl,
  isCloneableRemoteKind,
  sanitizeRemoteUrl,
} from "@ryco/shared/gitRemoteUrl";
import * as Schema from "effect/Schema";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { createCell, subscribeAll } from "../../bridge/source.ts";
import { nodeRoleAllows } from "../../connection/nodeRoleAccess.ts";
import type { PhoneCore } from "../../runtime.ts";
import { projectContext } from "../projects/context.ts";
import { projectCloneContract } from "./contract.ts";
import { cloneButton, cloneDraft, cloneInput, cloneStartPath } from "./model.ts";

type Form = (typeof projectCloneContract)["topics"]["form"]["params"]["Type"];
const text = () => i18n.translator(i18n.getSnapshot(), mobileProjectCloneMessages);
const failure = failureOf(projectCloneContract.commands.start);
const isRemote = Schema.is(ProjectCopyRemoteUrl);

// Check before deriving a title or a path. Neither progress nor the form may echo credentials.
function accepts(url: string) {
  const kind = classifyRemoteUrl(url);
  if (
    !isRemote(url) ||
    !isCloneableRemoteKind(kind) ||
    sanitizeRemoteUrl(url) !== url ||
    /[?#\\\s]/u.test(url)
  )
    return false;
  if (kind === "scp") return !url.endsWith(":/");
  try {
    const remote = new URL(url);
    return (
      !!remote.hostname &&
      remote.pathname.length > 1 &&
      !remote.password &&
      !(kind === "https" && remote.username)
    );
  } catch {
    return false;
  }
}

export function projectCloneFeature(core: PhoneCore): Feature {
  const ctx = projectContext(core);
  const { apis } = core.composer.services;
  const starting = createCell<ReadonlySet<string>>(new Set());
  type Api = NonNullable<ReturnType<typeof apis.read>>;
  // Share the lookup across form subscriptions as the person types. A new connection gets its own.
  const hints = new WeakMap<Api, Promise<NodePathHints | null>>();

  function target(environmentId: string) {
    const t = text();
    const id = EnvironmentId.make(environmentId);
    const snapshot = ctx.workspace.read();
    const node = ctx.machineOf(snapshot, id);
    const machine = node?.label ?? "";
    const api = apis.read(id);
    const allowed = (method: string) =>
      (node?.role === undefined || nodeRoleAllows(node.role, method)) && ctx.allows(id, method);
    const unavailable = !node
      ? t("missing")
      : node.connectionState === "read-only" ||
          (node.role !== undefined && !nodeRoleAllows(node.role, methods.importStart))
        ? t("denied", { machine })
        : !api ||
            !ctx.takesChanges(node) ||
            !allowed(methods.importStart) ||
            !allowed(methods.subscribeImport)
          ? t("offline", { machine })
          : !readEnvironmentServerConfig(id)?.environment.capabilities.projectCopy ||
              !api.projects.importStart
            ? t("unsupported", { machine })
            : null;
    return { id, api, machine, projects: snapshot.projects, unavailable, allowed };
  }

  function form({ environmentId, remoteUrl, parent }: Form) {
    const answer = createCell<{ api: Api; value: NodePathHints | null } | null>(null);
    let asked: Api | undefined;
    function ask() {
      const { api, unavailable, allowed } = target(environmentId);
      const lookup = api?.projects.pathHints;
      if (parent !== null || unavailable || !api || !lookup || !allowed(methods.pathHints)) {
        asked = undefined;
        return;
      }
      if (asked === api) return;
      asked = api;
      const reading = hints.get(api) ?? lookup({}).catch(() => null);
      hints.set(api, reading);
      void reading.then((value) => {
        if (asked === api) answer.write({ api, value });
      });
    }
    return {
      read: () => {
        const { projects, api, machine, unavailable, allowed } = target(environmentId);
        const t = text();
        const reply = answer.read();
        const ready = reply && reply.api === api ? reply : null;
        const loading =
          parent === null &&
          !unavailable &&
          !ready &&
          api?.projects.pathHints &&
          allowed(methods.pathHints)
            ? t("loading")
            : null;
        const path = parent ?? cloneStartPath(ready?.value, projects, environmentId).startPath;
        const url = remoteUrl.trim();
        const draft = accepts(url) ? cloneDraft(url, path) : null;
        const destination = draft?.destinationPath ?? null;
        const problem =
          !url || loading
            ? null
            : !draft?.folderName
              ? t("invalid")
              : !destination
                ? t("path")
                : null;
        const busy = starting.read().has(environmentId);
        const button = cloneButton(busy, draft?.folderName ?? null, machine, t);
        return {
          state: {
            title: t("title"),
            machine,
            repository: t("repository"),
            hint: t("hint"),
            folder: t("folder", { machine }),
            choose: t("choose"),
            cancel: t("cancel"),
            parent: path,
            destination: loading ? null : destination,
            unavailable,
            problem,
            loading,
            busy,
            canBrowse: !busy && unavailable === null && allowed(WS_METHODS.filesystemBrowse),
            action: button.label,
            canStart: !button.disabled && !unavailable && !loading && destination !== null,
          },
          lists: {},
        };
      },
      subscribe: (changed: () => void) => {
        ask();
        const end = subscribeAll(
          [ctx.subscribe, subscribeEnvironmentServerConfigs, starting.subscribe, answer.subscribe],
          () => {
            ask();
            changed();
          },
        );
        return () => {
          asked = undefined;
          end();
        };
      },
    };
  }

  return implementFeature(projectCloneContract, {
    topics: { form },
    commands: {
      start: async ({ environmentId, remoteUrl, parent, destination }, { signal }) => {
        const first = target(environmentId);
        const { machine, id } = first;
        if (first.unavailable) throw failure("failed", first.unavailable);
        if (starting.read().has(id)) throw failure("failed", text()("busy", { machine }));
        const url = remoteUrl.trim();
        if (!accepts(url)) throw failure("failed", text()("invalid"));
        const input = cloneInput({
          remoteUrl: url,
          parent,
          importId: ProjectImportId.make(core.platform.randomUUID()),
          projectId: ProjectId.make(core.platform.randomUUID()),
        });
        if (!input || input.destinationPath !== destination)
          throw failure("failed", text()("changed"));

        const check = captureReviewedSendReadiness(id, () => apis.readConnection(id));
        starting.write(new Set(starting.read()).add(id));
        try {
          await core.copies.whenLoaded();
          const { api, unavailable } = target(environmentId);
          try {
            check();
          } catch {
            throw failure("failed", unavailable ?? text()("offline", { machine }));
          }
          if (signal.aborted || !api?.projects.importStart || api !== first.api || unavailable)
            throw failure("failed", unavailable ?? text()("offline", { machine }));
          try {
            await api.projects.importStart(input);
          } catch {
            // A dropped reply does not mean the job did not start. Do not retry automatically.
            throw failure("failed", text()("failed", { machine }));
          }
          try {
            const { copyId } = await core.copies.manager.trackProjectImport({
              environmentId: id,
              importId: input.importId,
              projectId: input.projectId,
              title: input.title,
              action: "clone",
              sourceRef: null,
            });
            return { environmentId, projectId: input.projectId, copyId };
          } catch {
            throw failure("tracking", text()("tracking", { machine }));
          }
        } finally {
          const pending = new Set(starting.read());
          pending.delete(id);
          starting.write(pending);
        }
      },
    },
  });
}
