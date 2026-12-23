import type { ServerProvider, ModelSelection } from "@ryco/contracts";
import { Effect } from "effect";
import { AgentControlPlanValidationError } from "./Errors.ts";
import { isAgentControlProviderReady } from "./Services/AgentControlActionValidator.ts";

const fail = (reason: AgentControlPlanValidationError["reason"], detail: string) =>
  Effect.fail(new AgentControlPlanValidationError({ reason, detail }));

export const providerForSelection = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
) => {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  if (!provider || !isAgentControlProviderReady(provider)) {
    return fail(
      "provider-unavailable",
      `Provider instance '${selection.instanceId}' is unavailable.`,
    );
  }
  const model = provider.models.find((candidate) => candidate.slug === selection.model);
  if (!model) {
    return fail(
      "model-unavailable",
      `Model '${selection.model}' is unavailable on instance '${selection.instanceId}'.`,
    );
  }

  const seen = new Set<string>();
  for (const option of selection.options ?? []) {
    if (seen.has(option.id)) {
      return fail("invalid-options", `Model option '${option.id}' is duplicated.`);
    }
    seen.add(option.id);
    const descriptor = model.capabilities?.optionDescriptors?.find(
      (candidate) => candidate.id === option.id,
    );
    if (!descriptor) {
      return fail("invalid-options", `Model option '${option.id}' is unavailable.`);
    }
    if (descriptor.type === "boolean") {
      if (typeof option.value !== "boolean") {
        return fail("invalid-options", `Model option '${option.id}' must be boolean.`);
      }
    } else if (
      typeof option.value !== "string" ||
      !descriptor.options.some((candidate) => candidate.id === option.value)
    ) {
      return fail("invalid-options", `Model option '${option.id}' has an unavailable value.`);
    }
  }
  return Effect.succeed(provider);
};
