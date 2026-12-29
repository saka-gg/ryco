import {
  mcpFormPendingSecretKeys,
  parseMcpSecretField,
  setMcpFormSecretCleared,
  setMcpFormSecretValue,
  type McpSecretKind,
  type McpServerFormState,
} from "@ryco/client-runtime/state/settings/mcpServers";

import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileMachineMessages } from "@ryco/client-runtime/i18n/messages/mobileMachine";

import type { AgentsMenuAction } from "@ryco/mobile-core/features/settings/model/agentsModel";

type AgentsTranslator = Translator<typeof mobileMachineMessages.source>;

/**
 * The MCP server editor's write-only secrets: environment values and static headers. The node
 * returns only which keys hold a value, never the value, so a row says "Set", "New value" or
 * "Clears on save", and its menu replaces, clears or keeps it. Nothing is ever prefilled.
 */

export function secretKindLabel(kind: McpSecretKind, t: AgentsTranslator): string {
  return kind === "env" ? t("agents.secret.kind.env") : t("agents.secret.kind.header");
}

export interface McpSecretRowView {
  readonly id: string;
  readonly kind: McpSecretKind;
  readonly key: string;
  readonly kindLabel: string;
  /** Set, New value or Clears on save, in the language showing. */
  readonly value: string;
  readonly actions: ReadonlyArray<AgentsMenuAction>;
}

export const SECRET_ACTION = {
  replace: "replace",
  clear: "clear",
  keep: "keep",
  drop: "drop",
} as const;

export function mcpSecretRows(
  form: McpServerFormState,
  t: AgentsTranslator,
): ReadonlyArray<McpSecretRowView> {
  const pending = new Set<string>();
  for (const kind of ["env", "header"] as const) {
    for (const key of mcpFormPendingSecretKeys(form, kind)) pending.add(`${kind}.${key}`);
  }
  const stored = form.secretFields.flatMap((field) => {
    const parsed = parseMcpSecretField(field);
    if (!parsed) return [];
    const cleared = form.clearedSecretFields.includes(field);
    const replaced = pending.has(field);
    const value = replaced
      ? t("agents.secret.newValue")
      : cleared
        ? t("agents.secret.clearsOnSave")
        : t("provider.field.set");
    return [
      {
        id: field,
        kind: parsed.kind,
        key: parsed.key,
        kindLabel: secretKindLabel(parsed.kind, t),
        value,
        actions: [
          { id: SECRET_ACTION.replace, title: t("provider.secret.replace") },
          replaced
            ? { id: SECRET_ACTION.keep, title: t("agents.secret.keepStored") }
            : cleared
              ? { id: SECRET_ACTION.keep, title: t("agents.secret.keep") }
              : {
                  id: SECRET_ACTION.clear,
                  title: t("agents.secret.clearOnSave"),
                  destructive: true,
                },
        ],
      } satisfies McpSecretRowView,
    ];
  });
  const storedFields = new Set(form.secretFields);
  const added = [...pending]
    .filter((field) => !storedFields.has(field))
    .flatMap((field) => {
      const parsed = parseMcpSecretField(field);
      if (!parsed) return [];
      return [
        {
          id: field,
          kind: parsed.kind,
          key: parsed.key,
          kindLabel: secretKindLabel(parsed.kind, t),
          value: t("agents.secret.newValue"),
          actions: [
            { id: SECRET_ACTION.replace, title: t("provider.secret.replace") },
            { id: SECRET_ACTION.drop, title: t("machine.remove"), destructive: true },
          ],
        } satisfies McpSecretRowView,
      ];
    });
  return [...stored, ...added];
}

/** Applies a secret row's menu action other than Replace (which first asks for the value). */
export function applyMcpSecretAction(
  form: McpServerFormState,
  row: McpSecretRowView,
  actionId: string,
): McpServerFormState {
  switch (actionId) {
    case SECRET_ACTION.clear:
      return setMcpFormSecretCleared(
        setMcpFormSecretValue(form, row.kind, row.key, null),
        row.id,
        true,
      );
    case SECRET_ACTION.keep:
      return setMcpFormSecretCleared(
        setMcpFormSecretValue(form, row.kind, row.key, null),
        row.id,
        false,
      );
    case SECRET_ACTION.drop:
      return setMcpFormSecretValue(form, row.kind, row.key, null);
    default:
      return form;
  }
}

/** Why a typed key or value cannot be taken, or null when it can. */
export function mcpSecretEntryProblem(
  key: string,
  value: string,
  t: AgentsTranslator,
): string | null {
  if (key.trim().length === 0) return t("agents.secret.problem.noName");
  if (/[=\r\n]/.test(key)) return t("agents.secret.problem.badName");
  if (value.length === 0) return t("agents.secret.problem.noValue");
  if (/[\r\n]/.test(value)) return t("agents.secret.problem.badValue");
  return null;
}

/** The answer of an iOS login-password prompt, which arrives as `{ login, password }`. */
export function readLoginPassword(
  value: unknown,
): { readonly login: string; readonly password: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const { login, password } = value as { login?: unknown; password?: unknown };
  return typeof login === "string" && typeof password === "string" ? { login, password } : null;
}
