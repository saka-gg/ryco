/**
 * What `ryco_capabilities` says about a model on both Agent Control surfaces: its slug, its name
 * and the options a `modelSelection` may carry for it, which `providerForSelection.ts` checks
 * against the same descriptors.
 *
 * @module agentControl/modelOptionSummary
 */
import {
  AGENT_CONTROL_MCP_MODELS_PER_INSTANCE_MAX,
  type AgentControlMcpModelSummary,
  type ProviderOptionDescriptor,
  type ServerProvider,
} from "@ryco/contracts";

/** Marks the value a select option has when it is not sent, and a boolean that is on then. */
export const MODEL_OPTION_DEFAULT_MARK = "*";

/**
 * One short string per option a selection may set. A boolean option is its id (`fastMode`); a
 * select option is its id and its values (`reasoningEffort=low|medium*|high`). A select option
 * without values cannot be set, so it is left out.
 */
export const summarizeModelOptions = (
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<string> =>
  (descriptors ?? []).flatMap((descriptor) => {
    if (descriptor.type === "boolean") {
      return [
        descriptor.currentValue === true
          ? `${descriptor.id}${MODEL_OPTION_DEFAULT_MARK}`
          : descriptor.id,
      ];
    }
    if (descriptor.options.length === 0) return [];
    const current =
      descriptor.currentValue ?? descriptor.options.find((choice) => choice.isDefault === true)?.id;
    const values = descriptor.options.map((choice) =>
      choice.id === current ? `${choice.id}${MODEL_OPTION_DEFAULT_MARK}` : choice.id,
    );
    return [`${descriptor.id}=${values.join("|")}`];
  });

/** A provider instance's models as `ryco_capabilities` lists them; `options` only when it has any. */
export const agentControlModelSummaries = (
  models: ServerProvider["models"],
): ReadonlyArray<AgentControlMcpModelSummary> =>
  models.slice(0, AGENT_CONTROL_MCP_MODELS_PER_INSTANCE_MAX).map((model) => {
    const options = summarizeModelOptions(model.capabilities?.optionDescriptors);
    return {
      slug: model.slug,
      name: model.name,
      ...(options.length === 0 ? {} : { options }),
    };
  });
