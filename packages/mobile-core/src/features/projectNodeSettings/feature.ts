import { readEffectiveProjectPreferences } from "@ryco/client-runtime/state/settings";
import { projectPreferencesWritePatch } from "@ryco/client-runtime/state/settings/projectPreferenceEditing";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { CommandFailure, implementFeature, type Feature } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { projectContext } from "../projects/context.ts";
import { readProjectLink } from "./atlassian.ts";
import { projectNodeSettingsContract } from "./contract.ts";
import { defaultPatch, defaultsView, modelsView, submodules } from "./defaults.ts";
import { linkView, saveLink } from "./link.ts";
import { ownerPanel, text } from "./resource.ts";

export function projectNodeSettingsFeature(core: PhoneCore): Feature {
  const ctx = projectContext(core);
  const defaults = ownerPanel(core, ctx, {
    methods: [WS_METHODS.serverGetProjectPreferences, WS_METHODS.serverUpdateSettings],
    tracksConfig: true,
    load: ({ api, config, project }) =>
      readEffectiveProjectPreferences({ api, config, projectId: project.id }),
    readFailed: () => text()("defaults.readFailed"),
    writeFailed: () => text()("defaults.failed"),
  });
  const link = ownerPanel(core, ctx, {
    methods: [
      WS_METHODS.atlassianListConnections,
      WS_METHODS.atlassianGetProjectLink,
      WS_METHODS.atlassianSaveProjectLink,
    ],
    tracksConfig: false,
    load: ({ client, project }) => readProjectLink(client.atlassian, project.id),
    readFailed: () => text()("link.readFailed"),
    writeFailed: () => text()("link.failed"),
  });
  return implementFeature(projectNodeSettingsContract, {
    topics: {
      defaults: (ref) => {
        const reader = defaults.open(ref);
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { panel, entry } = reader.read();
            const t = text();
            return {
              state: {
                ...panel,
                title: t("defaults.title"),
                notice: entry && !entry.value ? t("defaults.unsupported") : panel.notice,
                submodules: entry ? submodules(entry.owner) : null,
              },
              lists: { rows: defaultsView(entry) },
            };
          },
        };
      },
      models: (params) => ({
        subscribe: (notify) => subscribeAll([ctx.subscribe, defaults.subscribe], notify),
        read: () => modelsView(defaults.current(params), params.query),
      }),
      link: (ref) => {
        const reader = link.open(ref);
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { panel, entry } = reader.read();
            const view = linkView(entry);
            return {
              state: {
                ...panel,
                ...view,
                notice:
                  entry && !view.fields
                    ? text()("link.noConnections", { machine: ctx.read(ref).machine?.label ?? "" })
                    : panel.notice,
              },
              lists: {},
            };
          },
        };
      },
    },
    commands: {
      saveDefault: (edit, { signal }) =>
        defaults.write(edit, signal, async (owner, effective) => {
          const patch = defaultPatch({ owner, value: effective }, edit);
          if (!patch || !effective) throw new CommandFailure("failed", text()("stale"));
          // Ending text entry without changing the prefix never creates a project override.
          if (Object.keys(patch).length === 0) return;
          await core.settings.writeMachine(
            owner.project.environmentId,
            projectPreferencesWritePatch({ effective, projectId: owner.project.id, patch }),
          );
        }),
      saveLink: (edit, { signal }) =>
        link.write(edit, signal, (owner, saved, check) =>
          saveLink(owner, saved, check, edit.fields),
        ),
      unlinkJira: (edit, { signal }) =>
        link.write(edit, signal, (owner, saved, check) => saveLink(owner, saved, check, null)),
    },
  });
}
