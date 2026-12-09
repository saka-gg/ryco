/**
 * The quiet divider a thread shows above the user message where the model or the reasoning
 * effort changed within one provider instance: `Opus 5.5 → Sonnet 5.5`, `Low → High`, or both,
 * `Opus 5.5 High → Sonnet 5.5 Medium`. A switch to another provider instance is a context
 * handoff and keeps its own divider.
 *
 * Each user message records the selection its turn was sent with
 * (`OrchestrationMessage.modelSelection`); the divider compares it with the latest earlier
 * message that recorded one, so dividers chain. Messages from nodes that did not record it show
 * none. History pages merge into the same message list, so a divider at a page boundary appears
 * once the page before it is loaded.
 */
import type {
  MessageId,
  ModelSelection,
  ProviderInstanceId,
  ServerProviderModel,
} from "@ryco/contracts";
import {
  getModelDisplayLabel,
  getModelSelectionStringOptionValue,
  sameModelSelection,
} from "@ryco/shared/model";

import { EFFORT_OPTION_IDS, getFavoriteEffort } from "../composer/modelFavorites.ts";
import type { ChatMessage } from "../threads/types.ts";

export interface ModelSwitchTimelineEntry {
  readonly id: string;
  /** The target message's; the timeline places the divider right above that message. */
  readonly createdAt: string;
  readonly targetMessageId: MessageId;
  readonly from: ModelSelection;
  readonly to: ModelSelection;
}

/**
 * The selection changes between consecutive user messages on one provider instance, each
 * anchored to the message it took effect with. `previous` (the last result's entry of a target
 * message) keeps unchanged entries identical, so a timeline that rebuilds on every streamed
 * delta keeps its rows. Whether a change is visible needs the provider catalog:
 * `describeModelSwitch`.
 */
export function deriveModelSwitchEntries(
  messages: ReadonlyArray<ChatMessage>,
  previous?: (messageId: MessageId) => ModelSwitchTimelineEntry | undefined,
): ModelSwitchTimelineEntry[] {
  const entries: ModelSwitchTimelineEntry[] = [];
  let from: ModelSelection | undefined;
  for (const message of messages) {
    const to = message.role === "user" ? message.modelSelection : undefined;
    if (to === undefined) continue;
    if (from !== undefined && from.instanceId === to.instanceId && !sameModelSelection(from, to)) {
      const reused = previous?.(message.id);
      entries.push(
        reused !== undefined &&
          reused.createdAt === message.createdAt &&
          sameModelSelection(reused.from, from) &&
          sameModelSelection(reused.to, to)
          ? reused
          : {
              id: `model-switch:${message.id}`,
              createdAt: message.createdAt,
              targetMessageId: message.id,
              from,
              to,
            },
      );
    }
    from = to;
  }
  return entries;
}

/** What `describeModelSwitch` reads of a provider: `ServerProvider` satisfies it. */
export interface ModelSwitchCatalogProvider {
  readonly instanceId: ProviderInstanceId;
  readonly models: ReadonlyArray<
    Pick<ServerProviderModel, "slug" | "name" | "shortName" | "subProvider" | "capabilities">
  >;
}

export interface ModelSwitchDescription {
  /** What the thread used before: the model's name, its effort, or both. */
  readonly from: string;
  readonly to: string;
  /** `<from> → <to>`, for screen readers and plain-text surfaces. */
  readonly label: string;
}

interface ResolvedEffort {
  readonly value: string;
  readonly label: string;
}

/**
 * The effort a selection runs with, read like the composer's effort control: an unset effort is
 * the model's default. A cataloged model without an effort control has none, whatever stale
 * options the selection still carries. Without a catalog entry only a stated effort counts.
 */
function resolveEffort(
  selection: ModelSelection,
  model: ModelSwitchCatalogProvider["models"][number] | undefined,
): ResolvedEffort | undefined {
  if (model !== undefined) return getFavoriteEffort(model.capabilities, selection.options);
  for (const id of EFFORT_OPTION_IDS) {
    const value = getModelSelectionStringOptionValue(selection, id);
    if (value) return { value, label: `${value[0]?.toUpperCase() ?? ""}${value.slice(1)}` };
  }
  return undefined;
}

/**
 * The divider's text for a selection change, showing only what changed, or null when the change
 * is invisible (another speed tier, an effort set to the default it already had) or crosses
 * provider instances (the context handoff divider shows those).
 */
export function describeModelSwitch(
  change: Pick<ModelSwitchTimelineEntry, "from" | "to">,
  providers: ReadonlyArray<ModelSwitchCatalogProvider>,
): ModelSwitchDescription | null {
  const { from, to } = change;
  if (from.instanceId !== to.instanceId) return null;
  const models = providers.find((provider) => provider.instanceId === from.instanceId)?.models;
  const fromModel = models?.find((model) => model.slug === from.model);
  const toModel = models?.find((model) => model.slug === to.model);
  const fromEffort = resolveEffort(from, fromModel);
  const toEffort = resolveEffort(to, toModel);
  const effortChanged =
    fromEffort !== undefined && toEffort !== undefined && fromEffort.value !== toEffort.value;
  const modelChanged = from.model !== to.model;
  if (!modelChanged && !effortChanged) return null;

  let fromName: string | null = null;
  let toName: string | null = null;
  if (modelChanged) {
    fromName = fromModel ? getModelDisplayLabel(fromModel, { preferShortName: true }) : from.model;
    toName = toModel ? getModelDisplayLabel(toModel, { preferShortName: true }) : to.model;
    // Two models the catalog names alike still read as a change.
    if (fromName === toName) {
      fromName = from.model;
      toName = to.model;
    }
  }
  const side = (name: string | null, effort: ResolvedEffort | undefined) =>
    [name, effortChanged ? effort?.label : null].filter((part) => part).join(" ");
  const fromText = side(fromName, fromEffort);
  const toText = side(toName, toEffort);
  return { from: fromText, to: toText, label: `${fromText} → ${toText}` };
}
