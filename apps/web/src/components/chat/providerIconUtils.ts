import { ProviderDriverKind } from "@ryco/contracts";
import {
  getModelDisplayLabel as getSharedModelDisplayLabel,
  getModelDisplayName as getSharedModelDisplayName,
} from "@ryco/shared/model";
import {
  ACPRegistryIcon,
  ClaudeAI,
  DevinIcon,
  Gemini,
  GithubCopilotIcon,
  GrokIcon,
  type Icon,
  OpenAI,
  OpenCodeIcon,
  PiAgentIcon,
} from "../Icons";

export const PROVIDER_ICON_BY_PROVIDER: Partial<Record<ProviderDriverKind, Icon>> = {
  [ProviderDriverKind.make("acpRegistry")]: ACPRegistryIcon,
  [ProviderDriverKind.make("codex")]: OpenAI,
  [ProviderDriverKind.make("claudeAgent")]: ClaudeAI,
  [ProviderDriverKind.make("copilot")]: GithubCopilotIcon,
  [ProviderDriverKind.make("opencode")]: OpenCodeIcon,
  [ProviderDriverKind.make("cursor")]: GrokIcon,
  [ProviderDriverKind.make("grok")]: GrokIcon,
  [ProviderDriverKind.make("antigravity")]: Gemini,
  [ProviderDriverKind.make("devin")]: DevinIcon,
  [ProviderDriverKind.make("pi")]: PiAgentIcon,
};

export type ModelEsque = {
  slug: string;
  name: string;
  shortName?: string | undefined;
  subProvider?: string | undefined;
  isUnavailable?: boolean | undefined;
  isLegacy?: boolean | undefined;
  isCustom?: boolean | undefined;
};

export function getDisplayModelName(
  model: ModelEsque,
  options?: { preferShortName?: boolean },
): string {
  return getSharedModelDisplayName(model, options);
}

export function getTriggerDisplayModelName(model: ModelEsque): string {
  return getDisplayModelName(model, { preferShortName: true });
}

export function getTriggerDisplayModelLabel(model: ModelEsque): string {
  return getSharedModelDisplayLabel(model, { preferShortName: true });
}

/**
 * Shorten versioned GPT names beside the Codex icon, including names with a space after GPT.
 */
export function withoutProviderPrefix(name: string, driverKind: ProviderDriverKind): string {
  const [, rest] = (driverKind === "codex" && /^GPT(?:-|\s+)(\d.*)$/iu.exec(name)) || [];
  return rest?.replace(/-(?=[A-Z])/gu, " ") ?? name;
}
