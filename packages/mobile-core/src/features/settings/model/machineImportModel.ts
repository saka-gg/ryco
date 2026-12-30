/**
 * The phone's per-machine "Import conversations" screen as plain data. The flow itself is the
 * shared controller (`@ryco/client-runtime/state/sessionImport`, `conversationImport.ts`) the
 * web's Settings panel uses; this file only adapts the machine to it: who may import, which
 * client the calls go to, the machine's projects and the button's words.
 */
import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileMachineMessages } from "@ryco/client-runtime/i18n/messages/mobileMachine";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import {
  SESSION_IMPORT_NO_MODEL,
  SESSION_IMPORT_NO_PROVIDER,
  SESSION_IMPORT_RECONNECT,
  SESSION_IMPORT_STATUS_ALREADY_IMPORTED,
  SESSION_IMPORT_STATUS_IMPORTED,
  SESSION_IMPORT_STATUS_IMPORTING,
  SESSION_IMPORT_STATUS_QUARANTINED,
  type ConversationImportProject,
  type ConversationImportView,
  type SessionImportClient,
} from "@ryco/client-runtime/state/sessionImport";
import type { EnvironmentId, ProjectKind } from "@ryco/contracts";
import { excludeChatProjects } from "@ryco/shared/projectKind";

/**
 * The machine's import calls, read fresh for every call: its live connection's client. Throws
 * without one. The shared controller refuses every call itself once this device is no longer
 * the machine's connected owner (`SESSION_IMPORT_RECONNECT`), so an import already running
 * stops with that reason on the item it reached rather than outliving that access.
 */
export function createMachineImportClient(
  readClient: () => WsRpcClient | null,
): () => SessionImportClient {
  return () => {
    const client = readClient();
    if (!client) throw new Error(SESSION_IMPORT_RECONNECT);
    return client.sessionImport;
  };
}

/** The machine's projects that can receive imports, by name. Chats are never a destination. */
export function machineImportProjects(
  projects: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly environmentId: EnvironmentId;
    readonly kind?: ProjectKind | undefined;
  }>,
  environmentId: EnvironmentId,
): ReadonlyArray<ConversationImportProject> {
  return excludeChatProjects(projects.filter((project) => project.environmentId === environmentId))
    .map((project) => ({ id: project.id, name: project.name }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

/** The primary button: what a tap does now. */
export function machineImportButtonLabel(
  view: ConversationImportView,
  t: Translator<typeof mobileMachineMessages.source>,
): string {
  if (view.busy) return t("import.button.working");
  if (view.importableCount === 0) return t("import.button.select");
  return t("import.button.run", { count: view.importableCount });
}

/** The primary button takes a tap: a run may start and would import something. */
export function machineImportCanRun(view: ConversationImportView): boolean {
  return view.canRun && view.importableCount > 0;
}

const STATUS_WORDS = {
  [SESSION_IMPORT_STATUS_IMPORTING]: "import.status.importing",
  [SESSION_IMPORT_STATUS_IMPORTED]: "import.status.imported",
  [SESSION_IMPORT_STATUS_ALREADY_IMPORTED]: "import.status.alreadyImported",
  [SESSION_IMPORT_STATUS_QUARANTINED]: "import.status.quarantined",
  [SESSION_IMPORT_RECONNECT]: "import.status.reconnect",
  [SESSION_IMPORT_NO_PROVIDER]: "import.status.noProvider",
  [SESSION_IMPORT_NO_MODEL]: "import.status.noModel",
} as const;

/** What the shared flow says, in the chosen language; what the machine says stays as it is. */
export function machineImportStatus(
  text: string,
  t: Translator<typeof mobileMachineMessages.source>,
): string {
  const key = Object.hasOwn(STATUS_WORDS, text)
    ? STATUS_WORDS[text as keyof typeof STATUS_WORDS]
    : null;
  return key === null ? text : t(key);
}
