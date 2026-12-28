import {
  DEFAULT_RESPONSE_STREAMING_MODE,
  type ResponseStreamingMode,
  ServerSettings,
  type ServerSettingsPatch,
} from "@ryco/contracts/settings";
import * as Equal from "effect/Equal";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { deepMerge } from "./Struct.ts";
import { fromLenientJson } from "./schemaJson.ts";
import { createModelSelection } from "./model.ts";
import { nextSettingsSharing, resolveSettingsSharingPatch } from "./settingsSharing.ts";

const PersistedSettingsObjectJson = fromLenientJson(Schema.Record(Schema.String, Schema.Unknown));

export interface PersistedServerObservabilitySettings {
  readonly otlpTracesUrl: string | undefined;
  readonly otlpMetricsUrl: string | undefined;
}

export function normalizePersistedServerSettingString(
  value: string | null | undefined,
): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export function extractPersistedServerObservabilitySettings(input: {
  readonly observability?: {
    readonly otlpTracesUrl?: string;
    readonly otlpMetricsUrl?: string;
  };
}): PersistedServerObservabilitySettings {
  return {
    otlpTracesUrl: normalizePersistedServerSettingString(input.observability?.otlpTracesUrl),
    otlpMetricsUrl: normalizePersistedServerSettingString(input.observability?.otlpMetricsUrl),
  };
}

export function parsePersistedServerObservabilitySettings(
  raw: string,
): PersistedServerObservabilitySettings {
  try {
    // Decode only this key so an unrelated invalid setting cannot hide the endpoints.
    const persisted = Schema.decodeUnknownSync(PersistedSettingsObjectJson)(raw);
    const decoded = Schema.decodeUnknownSync(ServerSettings)(
      persisted.observability === undefined ? {} : { observability: persisted.observability },
    );
    return extractPersistedServerObservabilitySettings(decoded);
  } catch {
    return { otlpTracesUrl: undefined, otlpMetricsUrl: undefined };
  }
}

/**
 * The streaming mode a legacy `enableLegacyTokenStreaming` value stands for: on is token
 * output; off leaves token output for the default and keeps any other mode.
 */
function responseStreamingModeFromLegacyTokenStreaming(
  enabled: boolean,
  current: ResponseStreamingMode,
): ResponseStreamingMode {
  if (enabled) return "token";
  return current === "token" ? DEFAULT_RESPONSE_STREAMING_MODE : current;
}

/**
 * Upgrades a settings file written by an older version; everything else in the object is left to
 * the schema. Before `responseStreamingMode`, a saved token-streaming opt-in keeps token output.
 * Before `tokenSaving`, a picked default token mode turns it on for good, so choosing "Off" for
 * the default later does not take the controls away.
 */
export function migrateLegacyServerSettings(persisted: unknown): unknown {
  if (!Predicate.isObject(persisted)) return persisted;
  const tokenOutput =
    !Object.hasOwn(persisted, "responseStreamingMode") &&
    persisted.enableLegacyTokenStreaming === true;
  const tokenSaving =
    !Object.hasOwn(persisted, "tokenSaving") &&
    (persisted.defaultAgentTokenMode === "balanced" ||
      persisted.defaultAgentTokenMode === "aggressive");
  if (!tokenOutput && !tokenSaving) return persisted;
  return {
    ...persisted,
    ...(tokenOutput ? { responseStreamingMode: "token" satisfies ResponseStreamingMode } : {}),
    ...(tokenSaving ? { tokenSaving } : {}),
  };
}

function shouldReplaceTextGenerationModelSelection(
  patch: ServerSettingsPatch["textGenerationModelSelection"] | undefined,
): boolean {
  return Boolean(patch && (patch.instanceId !== undefined || patch.model !== undefined));
}

function mergeModelSelectionOptionsById(input: {
  current: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined;
  patch: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined;
}): Array<{ id: string; value: string | boolean }> | undefined {
  if (input.patch === undefined) {
    return input.current ? [...input.current] : undefined;
  }
  if (input.patch.length === 0) {
    return undefined;
  }

  const merged = new Map((input.current ?? []).map((selection) => [selection.id, selection.value]));
  for (const selection of input.patch) {
    merged.set(selection.id, selection.value);
  }
  return [...merged.entries()].map(([id, value]) => ({ id, value }));
}

/**
 * Patches a per-project override map entry by entry, so edits to different projects never
 * collide: a null entry (or one `keeps` rejects) removes the project's override, which then
 * inherits again; any other entry replaces it. Project ids are data, prototype names included.
 */
function patchProjectOverrides<Value, PatchValue extends Value>(
  current: Readonly<Record<string, Value>>,
  patch: Readonly<Record<string, PatchValue | null>>,
  keeps: (value: PatchValue) => boolean = () => true,
): Record<string, Value> {
  const overrides = new Map<string, Value>(Object.entries(current));
  for (const [projectId, value] of Object.entries(patch)) {
    if (value === null || !keeps(value)) overrides.delete(projectId);
    else overrides.set(projectId, value);
  }
  return Object.fromEntries(overrides);
}

/**
 * Applies a server settings patch while treating textGenerationModelSelection as
 * replace-on-provider/model updates. This prevents stale nested options from
 * surviving a reset patch that intentionally omits options.
 *
 * `settingsSharing` entries are resolved first (`resolveSettingsSharingPatch`: a catch-up the
 * node no longer needs drops its value too; a non-shareable key throws), and the sharing record
 * is written with the values in the same result, so a value and its stamp land together.
 */
export function applyServerSettingsPatch(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): ServerSettings {
  const sharing = resolveSettingsSharingPatch(current, patch);
  const next = applyResolvedServerSettingsPatch(current, sharing.patch);
  return { ...next, settingsSharing: nextSettingsSharing(current, next, sharing.entries) };
}

function applyResolvedServerSettingsPatch(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): ServerSettings {
  const selectionPatch = patch.textGenerationModelSelection;
  for (const [field, value] of Object.entries(patch.expectedNodePreferences ?? {})) {
    if (!Equal.equals(current[field as keyof typeof current] ?? null, value))
      throw new Error("Node preferences changed elsewhere. Reload before saving.");
  }
  if (patch.expectedThreadAutoSettleAfterDays !== undefined) {
    // Off (null) is a value someone chose, so only a missing key counts as never set.
    const actual =
      current.threadAutoSettleAfterDays === undefined
        ? "absent"
        : current.threadAutoSettleAfterDays;
    if (actual !== patch.expectedThreadAutoSettleAfterDays)
      throw new Error("The auto-settle rule changed elsewhere. Reload before saving.");
  }
  for (const [projectId, expected] of Object.entries(patch.expectedProjectPreferences ?? {})) {
    const currentPreferences = current.projectPreferences[projectId] ?? {};
    for (const [field, value] of Object.entries(expected)) {
      const actual =
        field === "initialModelSelection" && !Object.hasOwn(currentPreferences, field)
          ? "absent"
          : (currentPreferences[field as keyof typeof currentPreferences] ?? null);
      if (!Equal.equals(actual, value))
        throw new Error("Project preferences changed elsewhere. Reload before saving.");
    }
  }
  const {
    expectedProjectPreferences: _expected,
    expectedNodePreferences: _expectedNode,
    expectedThreadAutoSettleAfterDays: _expectedAutoSettle,
    projectPreferences: _projects,
    cliProxyHubs: _cliProxyHubs,
    usagePriceOverrides: _usagePriceOverrides,
    mcpServers: _mcpServers,
    disabledSkills: _disabledSkills,
    projectAgentTools: _projectAgentTools,
    enableLegacyTokenStreaming: legacyTokenStreaming,
    settingsSharing: _settingsSharing,
    ...persistedPatch
  } = patch;
  let next = deepMerge(current, persistedPatch);
  if (patch.responseStreamingMode === undefined && legacyTokenStreaming !== undefined)
    next = {
      ...next,
      responseStreamingMode: responseStreamingModeFromLegacyTokenStreaming(
        legacyTokenStreaming,
        current.responseStreamingMode,
      ),
    };
  if (patch.initialModelSelection !== undefined)
    next = { ...next, initialModelSelection: patch.initialModelSelection };
  if (patch.projectPreferences !== undefined) {
    const projects = new Map(Object.entries(current.projectPreferences));
    for (const [projectId, preferencesPatch] of Object.entries(patch.projectPreferences)) {
      if (preferencesPatch === null) {
        projects.delete(projectId);
        continue;
      }
      const preferences = { ...projects.get(projectId) };
      for (const [field, value] of Object.entries(preferencesPatch)) {
        if (value === null && field !== "initialModelSelection")
          delete preferences[field as keyof typeof preferences];
        else Object.assign(preferences, { [field]: value });
      }
      if (Object.keys(preferences).length) projects.set(projectId, preferences);
      else projects.delete(projectId);
    }
    next = { ...next, projectPreferences: Object.fromEntries(projects) };
  }
  if (patch.projectWorktreeSubmodules !== undefined)
    next = {
      ...next,
      projectWorktreeSubmodules: patchProjectOverrides(
        current.projectWorktreeSubmodules,
        patch.projectWorktreeSubmodules,
      ),
    };
  if (patch.projectGitWritingStyle !== undefined)
    next = {
      ...next,
      projectGitWritingStyle: patchProjectOverrides(
        current.projectGitWritingStyle,
        patch.projectGitWritingStyle,
      ),
    };
  if (patch.projectWorktreeRoots !== undefined)
    next = {
      ...next,
      // An empty root inherits too.
      projectWorktreeRoots: patchProjectOverrides(
        current.projectWorktreeRoots,
        patch.projectWorktreeRoots,
        (root) => root !== "",
      ),
    };
  if (patch.projectStorageRetention !== undefined)
    next = {
      ...next,
      projectStorageRetention: patchProjectOverrides(
        current.projectStorageRetention,
        patch.projectStorageRetention,
      ),
    };
  if (patch.projectLifecycleSuggestions !== undefined)
    next = {
      ...next,
      projectLifecycleSuggestions: patchProjectOverrides(
        current.projectLifecycleSuggestions,
        patch.projectLifecycleSuggestions,
      ),
    };
  if (patch.cliProxyHubs !== undefined) {
    const hubs = new Map(Object.entries(current.cliProxyHubs));
    for (const [hubId, hub] of Object.entries(patch.cliProxyHubs)) {
      if (hub === null) hubs.delete(hubId);
      else hubs.set(hubId, hub);
    }
    next = { ...next, cliProxyHubs: Object.fromEntries(hubs) as ServerSettings["cliProxyHubs"] };
  }
  if (patch.mcpServers !== undefined) {
    // Servers are replaced whole: deepMerge would mix a stdio and an http transport, or keep a
    // variable the client removed.
    const servers = new Map(Object.entries(current.mcpServers));
    for (const [name, server] of Object.entries(patch.mcpServers)) {
      if (server === null) servers.delete(name);
      else servers.set(name, server);
    }
    next = { ...next, mcpServers: Object.fromEntries(servers) };
  }
  if (patch.disabledSkills !== undefined)
    next = { ...next, disabledSkills: [...new Set(patch.disabledSkills)].toSorted() };
  if (patch.projectAgentTools !== undefined)
    next = {
      ...next,
      // Empty switches inherit too.
      projectAgentTools: patchProjectOverrides(
        current.projectAgentTools,
        patch.projectAgentTools,
        (tools) =>
          Object.keys(tools.mcpServers ?? {}).length + Object.keys(tools.skills ?? {}).length > 0,
      ),
    };
  if (patch.usagePriceOverrides !== undefined) {
    // Entries are replaced whole: a mapping never keeps the price it replaces.
    const overrides = new Map(Object.entries(current.usagePriceOverrides));
    for (const [model, override] of Object.entries(patch.usagePriceOverrides)) {
      if (override === null) overrides.delete(model);
      else overrides.set(model, override);
    }
    next = { ...next, usagePriceOverrides: Object.fromEntries(overrides) };
  }
  const nextWithReplacements =
    patch.providerInstances !== undefined
      ? {
          ...next,
          providerInstances: patch.providerInstances,
        }
      : next;
  if (!selectionPatch) {
    return nextWithReplacements;
  }

  const instanceId = selectionPatch.instanceId ?? current.textGenerationModelSelection.instanceId;
  const model = selectionPatch.model ?? current.textGenerationModelSelection.model;
  const options = shouldReplaceTextGenerationModelSelection(selectionPatch)
    ? selectionPatch.options
    : mergeModelSelectionOptionsById({
        current: current.textGenerationModelSelection.options,
        patch: selectionPatch.options,
      });

  return {
    ...nextWithReplacements,
    textGenerationModelSelection: createModelSelection(instanceId, model, options),
  };
}
