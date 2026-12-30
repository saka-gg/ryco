import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectToolsSettings";
import { projectRemoteChoices } from "@ryco/client-runtime/projectSettings/remotes";
import {
  PROJECT_SCRIPT_ICONS,
  projectScriptDraftError,
  type ProjectScriptDraft,
} from "@ryco/client-runtime/projectSettings/scripts";
import type { ProjectScript } from "@ryco/contracts";
import { sanitizeRemoteUrl } from "@ryco/shared/gitRemoteUrl";

// Expo uses the English source. The native topics supply the current translator on every read.
const english = sourceTranslator(mobileProjectToolsSettingsMessages);

/** The clone URL can carry credentials. A label or browser link needs no SSH user or query either. */
export function displayRemote(value: string): string {
  return sanitizeRemoteUrl(value)
    .replace(/[?#].*$/su, "")
    .replace(/^([a-z][a-z\d+.-]*:[\\/]+)?[^/\\]*@/iu, "$1");
}

/** A single remote can be opened, but only a choice between remotes needs a primary. */
export function projectRepository(
  project: Parameters<typeof projectRemoteChoices>[0],
  isRepo: boolean | null,
  busy: boolean,
  t = english,
) {
  const choices = projectRemoteChoices(project);
  const noRemotes = choices.remotes.length === 0;
  const notGit = noRemotes && isRepo === false;
  const automatic = choices.choosable
    ? {
        label: t("repo.auto"),
        detail: choices.autoRemoteName ? t("repo.current", { name: choices.autoRemoteName }) : null,
        selected: choices.preferred === null,
      }
    : null;
  const remotes = choices.remotes.map((remote) => ({
    id: remote.name,
    name: remote.name,
    location: remote.location,
    selected: remote.selected,
    browserUrl: remote.browserUrl,
    openLabel: t("repo.browser", { name: remote.name }),
  }));
  return {
    remotes,
    repository: {
      title: t("repo.title"),
      preferred: choices.preferred,
      automatic,
      footer: choices.choosable ? t("repo.footer") : null,
      empty: noRemotes
        ? {
            title: notGit ? t("repo.notGit") : t("repo.none"),
            detail: notGit ? t("repo.notGitDetail") : t("repo.noneDetail"),
          }
        : null,
      initialize: notGit ? (busy ? t("repo.initializing") : t("repo.initialize")) : null,
    },
  };
}

export function projectActions(scripts: readonly ProjectScript[], t = english) {
  return {
    title: t("actions.title"),
    footer: t("actions.footer"),
    add: t("actions.add"),
    rows: scripts.map((action) => ({
      id: action.id,
      action,
      editLabel: t("actions.edit", { name: action.name }),
      setup: action.runOnWorktreeCreate ? t("actions.setup") : null,
    })),
  };
}

/** The original action is kept unchanged while the person edits a copy. */
export function projectActionEditor(action: ProjectScript | null, busy: boolean, t = english) {
  return {
    title: action ? t("editor.title") : t("actions.add"),
    initial: {
      name: action?.name ?? "",
      command: action?.command ?? "",
      icon: action?.icon ?? "play",
      runOnWorktreeCreate: action?.runOnWorktreeCreate ?? false,
    } satisfies ProjectScriptDraft,
    name: t("editor.name"),
    nameLabel: t("editor.nameLabel"),
    nameHint: t("editor.nameHint"),
    command: t("editor.command"),
    commandHint: t("editor.commandHint"),
    icon: t("editor.icon"),
    icons: PROJECT_SCRIPT_ICONS.map(({ id }) => ({ id, label: t(`icon.${id}`) })),
    setup: t("editor.setup"),
    setupDetail: t("editor.setupDetail"),
    save: busy ? t("editor.saving") : action ? t("editor.save") : t("actions.add"),
    cancel: t("editor.cancel"),
    removal: action
      ? {
          label: t("editor.remove"),
          title: t("editor.question", { name: action.name }),
          detail: t("editor.warning"),
          confirm: t("editor.confirm"),
        }
      : null,
  };
}

export function prepareActionDraft(input: ProjectScriptDraft, t = english) {
  const draft = { ...input, name: input.name.trim(), command: input.command.trim() };
  if (projectScriptDraftError(draft)) {
    return {
      error: draft.name ? t("editor.missingCommand") : t("editor.missingName"),
      draft: null,
    };
  }
  return { error: null, draft };
}

/** Re-read the current list for each write. Only an edit to this action invalidates its draft. */
export function actionUnchanged(scripts: readonly ProjectScript[], previous: ProjectScript) {
  const current = scripts.find((script) => script.id === previous.id);
  return (
    current !== undefined &&
    current.name === previous.name &&
    current.command === previous.command &&
    current.icon === previous.icon &&
    current.runOnWorktreeCreate === previous.runOnWorktreeCreate
  );
}
