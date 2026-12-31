/** A checkout and, optionally, the schedule or editor to show on /automations. */
export interface AutomationsSearch {
  readonly env?: string;
  readonly project?: string;
  readonly automation?: string;
  readonly mode?: "new" | "edit";
}

function id(value: unknown, maxLength = 256): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

export function parseAutomationsSearch(raw: Record<string, unknown>): AutomationsSearch {
  const env = id(raw.env);
  const project = id(raw.project);
  const automation = id(raw.automation, 128);
  // Never apply a partially specified checkout or editor link to the last project.
  if (!env || !project) return {};
  if (raw.mode === "new") return { env, project, mode: "new" };
  if (!automation) return { env, project };
  return { env, project, automation, ...(raw.mode === "edit" ? { mode: "edit" } : {}) };
}
