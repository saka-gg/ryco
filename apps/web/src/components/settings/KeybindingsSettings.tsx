// apps/web/src/components/settings/KeybindingsSettings.tsx
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AlertTriangleIcon, PlusIcon, SearchIcon, Undo2Icon, XIcon } from "lucide-react";
import {
  type KeybindingCommand,
  type KeybindingRule,
  type KeybindingShortcut,
  type ResolvedKeybindingsConfig,
  type StaticKeybindingCommand,
} from "@ryco/contracts";
import { parseKeybindingShortcut } from "@ryco/shared/keybindings";
import { useShallow } from "zustand/react/shallow";

import { cn, isMacPlatform } from "../../lib/utils";
import {
  KEYBINDING_CATEGORIES,
  getCommandMeta,
  keybindingRowId,
  type KeybindingCategory,
} from "../../lib/keybindingCategories";
import {
  WHEN_PRESETS,
  describeWhen,
  presetForWhen,
  serializeWhenAst,
} from "../../lib/keybindingWhenPresets";
import { buildConflictIndex, type ConflictEntry } from "../../lib/keybindingConflicts";
import {
  eventToShortcut,
  formatShortcutTokens,
  serializeShortcut,
} from "../../lib/shortcutCapture";
import { Schema } from "effect";
import { KeybindingsConfig, STATIC_KEYBINDING_COMMANDS } from "@ryco/contracts";
import {
  APP_DEFAULT_KEYBINDINGS,
  APP_DEFAULT_RESOLVED_KEYBINDINGS,
  scopedScriptCommand,
} from "@ryco/client-runtime/state/settings";
import {
  useAllAppKeybindings,
  useAppKeybindingsState,
  retryAppKeybindings,
  resetAppKeybindings,
} from "../../appKeybindings";
import { importLegacyKeybindings, replaceAppKeybindings } from "../../appKeybindingsEditing";
import { selectProjectsAcrossEnvironments, useStore } from "../../store";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  flashSettingsTarget,
  SettingsEmpty,
  SettingsNotice,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { errorMessage } from "~/lib/errorMessage";
import { settingsKeyboardMessages } from "@ryco/client-runtime/i18n/messages/settingsKeyboard";
import { useTranslation, type Translator } from "../../i18n";

type KeyboardTranslator = Translator<typeof settingsKeyboardMessages.source>;

function isStaticCommand(command: KeybindingCommand): command is StaticKeybindingCommand {
  return (STATIC_KEYBINDING_COMMANDS as ReadonlyArray<string>).includes(command);
}

/** A command's title in the reader's language; script titles arrive already translated. */
function commandTitle(
  t: KeyboardTranslator,
  command: KeybindingCommand,
  scriptTitle: string | undefined,
): string {
  if (isStaticCommand(command)) return t(`command.${command}`);
  if (scriptTitle !== undefined) return scriptTitle;
  const match = command.match(/^script\.([a-z0-9][a-z0-9-]*)\.run$/);
  return t("command.runScript", { script: match?.[1] ?? command });
}

/** A `when` condition in the reader's language: a preset's label, or the raw expression. */
function whenLabel(t: KeyboardTranslator, when: string | undefined): string {
  const preset = presetForWhen(when);
  if (preset) return t(`when.${preset.id}`);
  return when ?? t("when.always");
}

type DraftRule = KeybindingRule & { __id: string };

interface CommandRowData {
  readonly command: KeybindingCommand;
  readonly title: string;
  readonly indicesInDraft: ReadonlyArray<number>;
  readonly status: "default" | "modified" | "custom";
}

interface CategoryGroup {
  readonly category: KeybindingCategory;
  readonly rows: ReadonlyArray<CommandRowData>;
}

const DEFAULT_RULE_KEY_BY_COMMAND = (() => {
  const map = new Map<KeybindingCommand, Set<string>>();
  for (const rule of APP_DEFAULT_KEYBINDINGS) {
    const key = `${rule.key}|${rule.when ?? ""}`;
    const set = map.get(rule.command) ?? new Set();
    set.add(key);
    map.set(rule.command, set);
  }
  return map;
})();

/**
 * Every built-in command, bound by default or not: page commands such as
 * `pullRequests.open` ship without a key and would otherwise be unbindable here.
 */
const DEFAULT_COMMANDS = new Set<KeybindingCommand>([
  ...APP_DEFAULT_KEYBINDINGS.map((r: KeybindingRule) => r.command),
  ...STATIC_KEYBINDING_COMMANDS,
]);

function ruleKeyId(rule: KeybindingRule, index: number): string {
  return `${rule.command}|${rule.key}|${rule.when ?? ""}|${index}`;
}

function resolvedToRule(resolved: ResolvedKeybindingsConfig[number]): KeybindingRule {
  return {
    key: serializeShortcut(resolved.shortcut),
    command: resolved.command,
    when: serializeWhenAst(resolved.whenAst),
  };
}

function snapshotToDraft(resolved: ResolvedKeybindingsConfig): DraftRule[] {
  return resolved.map((rule, index) => ({
    ...resolvedToRule(rule),
    __id: ruleKeyId(rule as unknown as KeybindingRule, index),
  }));
}

function stripDraftIds(draft: ReadonlyArray<DraftRule>): KeybindingRule[] {
  return draft.map(({ __id: _id, ...rule }) => rule);
}

function defaultRulesFor(command: KeybindingCommand): KeybindingRule[] {
  return APP_DEFAULT_KEYBINDINGS.filter((rule: KeybindingRule) => rule.command === command).map(
    (r: KeybindingRule) => Object.assign({}, r),
  );
}

function commandStatus(
  command: KeybindingCommand,
  draftRules: KeybindingRule[],
): CommandRowData["status"] {
  if (!DEFAULT_COMMANDS.has(command)) return "custom";
  const defaultKeys = DEFAULT_RULE_KEY_BY_COMMAND.get(command);
  // A built-in that ships unbound (a page command) is at its default while unbound.
  if (!defaultKeys) return draftRules.length === 0 ? "default" : "custom";
  if (draftRules.length !== defaultKeys.size) return "modified";
  for (const rule of draftRules) {
    const key = `${rule.key}|${rule.when ?? ""}`;
    if (!defaultKeys.has(key)) return "modified";
  }
  return "default";
}

function matchesSearch(
  rule: KeybindingRule,
  titles: ReadonlyArray<string>,
  needle: string,
  t: KeyboardTranslator,
): boolean {
  if (!needle) return true;
  // English and the reader's language both match.
  const haystack = [
    ...titles.map((title) => title.toLowerCase()),
    rule.command.toLowerCase(),
    rule.key.toLowerCase(),
    describeWhen(rule.when).toLowerCase(),
    whenLabel(t, rule.when).toLowerCase(),
  ];
  return haystack.some((value) => value.includes(needle));
}

function genId(): string {
  return Math.random().toString(36).slice(2);
}

interface PanelContextValue {
  readonly platform: string;
  readonly draft: ReadonlyArray<DraftRule>;
  readonly conflictsByCommand: ReadonlyMap<KeybindingCommand, ReadonlyArray<ConflictEntry>>;
  readonly onRebind: (index: number, shortcut: KeybindingShortcut) => void;
  readonly onAddBinding: (command: KeybindingCommand) => void;
  readonly onRemoveBinding: (index: number) => void;
  readonly onChangeWhen: (index: number, when: string | undefined) => void;
  readonly onResetBinding: (index: number) => void;
  readonly onResetCommand: (command: KeybindingCommand) => void;
  readonly scrollToCommand: (command: KeybindingCommand) => void;
  readonly rowRefs: RefObject<Map<KeybindingCommand, HTMLDivElement | null>>;
}

export function KeybindingsSettingsPanel() {
  const t = useTranslation(settingsKeyboardMessages);
  const { hydrated, error: persistenceError } = useAppKeybindingsState();
  const resolvedKeybindings = useAllAppKeybindings();
  const platform = typeof navigator !== "undefined" ? navigator.platform : "";
  const isMac = isMacPlatform(platform);
  const [importRules, setImportRules] = useState<readonly KeybindingRule[] | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importProject, setImportProject] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  // Subscribe to the project list with shallow-equal compare (the array
  // identity is unstable across renders but its element references are stable
  // until a project actually changes — exactly what `useShallow` is for).
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const projectScriptCommands = useMemo(() => {
    const commands = new Set<KeybindingCommand>();
    const titles = new Map<KeybindingCommand, string>();
    for (const project of projects) {
      for (const script of project.scripts) {
        const command = scopedScriptCommand(
          { environmentId: project.environmentId, projectId: project.id },
          script.id,
        );
        commands.add(command);
        if (!titles.has(command)) {
          titles.set(
            command,
            t("command.runProjectScript", {
              script: script.name,
              project: project.name,
              environment: project.environmentId,
            }),
          );
        }
      }
    }
    return { commandList: Array.from(commands), titles };
  }, [projects, t]);

  const [draft, setDraft] = useState<DraftRule[]>(() => snapshotToDraft(resolvedKeybindings));
  const [localSnapshotKey, setLocalSnapshotKey] = useState(() =>
    JSON.stringify(stripDraftIds(snapshotToDraft(resolvedKeybindings))),
  );
  const draftDirtyRef = useRef(false);
  const [saving, setSaving] = useState(false);

  // Reconcile with local preference changes. Node configuration never enters this snapshot.
  useEffect(() => {
    const nextKey = JSON.stringify(stripDraftIds(snapshotToDraft(resolvedKeybindings)));
    if (nextKey === localSnapshotKey) return;
    setLocalSnapshotKey(nextKey);
    if (!draftDirtyRef.current) {
      setDraft(snapshotToDraft(resolvedKeybindings));
    }
  }, [resolvedKeybindings, localSnapshotKey]);

  const persistDraft = useCallback(
    async (nextDraft: ReadonlyArray<DraftRule>) => {
      if (draftDirtyRef.current) return;
      draftDirtyRef.current = true;
      setSaving(true);
      try {
        await replaceAppKeybindings(stripDraftIds(nextDraft).filter((rule) => rule.key.length > 0));
      } catch (error: unknown) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("error.saveFailed"),
            description: errorMessage(error, t("error.unknown")),
          }),
        );
        // Revert the editor when local persistence fails.
        setDraft(snapshotToDraft(resolvedKeybindings));
      } finally {
        draftDirtyRef.current = false;
        setSaving(false);
      }
    },
    [resolvedKeybindings, t],
  );

  const handleRebind = useCallback(
    (index: number, shortcut: KeybindingShortcut) => {
      if (draftDirtyRef.current) return;
      setDraft((current) => {
        const next = current.slice();
        const existing = next[index];
        if (!existing) return current;
        const newKey = serializeShortcut(shortcut);
        if (newKey === existing.key) return current;
        next[index] = { ...existing, key: newKey, __id: existing.__id };
        void persistDraft(next);
        return next;
      });
    },
    [persistDraft],
  );

  const handleAddBinding = useCallback((command: KeybindingCommand) => {
    if (draftDirtyRef.current) return;
    setDraft((current) => {
      const placeholder: DraftRule = {
        command,
        key: "",
        when: undefined,
        __id: `placeholder-${genId()}`,
      };
      // Insert placeholder right after the command's other bindings.
      const lastIndex = (() => {
        let li = -1;
        current.forEach((rule, i) => {
          if (rule.command === command) li = i;
        });
        return li;
      })();
      if (lastIndex === -1) {
        return [...current, placeholder];
      }
      const next = [
        ...current.slice(0, lastIndex + 1),
        placeholder,
        ...current.slice(lastIndex + 1),
      ];
      return next;
    });
  }, []);

  const handleRemoveBinding = useCallback(
    (index: number) => {
      if (draftDirtyRef.current) return;
      setDraft((current) => {
        const next = current.slice();
        next.splice(index, 1);
        void persistDraft(next);
        return next;
      });
    },
    [persistDraft],
  );

  const handleChangeWhen = useCallback(
    (index: number, when: string | undefined) => {
      if (draftDirtyRef.current) return;
      setDraft((current) => {
        const next = current.slice();
        const existing = next[index];
        if (!existing) return current;
        if ((existing.when ?? undefined) === when) return current;
        next[index] = { ...existing, when, __id: existing.__id };
        void persistDraft(next);
        return next;
      });
    },
    [persistDraft],
  );

  const handleResetBinding = useCallback(
    (index: number) => {
      if (draftDirtyRef.current) return;
      setDraft((current) => {
        const target = current[index];
        if (!target) return current;
        const command = target.command;
        if (!DEFAULT_COMMANDS.has(command)) {
          // Not a default-backed command — fall through to delete.
          const next = current.slice();
          next.splice(index, 1);
          void persistDraft(next);
          return next;
        }
        // Reset the command entirely to its defaults.
        const defaults = defaultRulesFor(command);
        const next = current.filter((rule) => rule.command !== command);
        for (const defaultRule of defaults) {
          next.push({ ...defaultRule, __id: `default-${command}-${genId()}` });
        }
        void persistDraft(next);
        return next;
      });
    },
    [persistDraft],
  );

  const handleResetCommand = useCallback(
    (command: KeybindingCommand) => {
      if (draftDirtyRef.current) return;
      setDraft((current) => {
        const next = current.filter((rule) => rule.command !== command);
        if (DEFAULT_COMMANDS.has(command)) {
          for (const defaultRule of defaultRulesFor(command)) {
            next.push({
              ...defaultRule,
              __id: `default-${command}-${genId()}`,
            });
          }
        }
        void persistDraft(next);
        return next;
      });
    },
    [persistDraft],
  );

  const handleRestoreAllDefaults = useCallback(async () => {
    if (draftDirtyRef.current) return;
    draftDirtyRef.current = true;
    setSaving(true);
    try {
      await resetAppKeybindings();
      setDraft(snapshotToDraft(APP_DEFAULT_RESOLVED_KEYBINDINGS));
    } catch (error: unknown) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("error.restoreFailed"),
          description: errorMessage(error, t("error.unknown")),
        }),
      );
      setDraft(snapshotToDraft(resolvedKeybindings));
    } finally {
      draftDirtyRef.current = false;
      setSaving(false);
    }
  }, [resolvedKeybindings, t]);

  const rowRefs = useRef(new Map<KeybindingCommand, HTMLDivElement | null>());
  const scrollToCommand = useCallback((command: KeybindingCommand) => {
    const node = rowRefs.current.get(command);
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    flashSettingsTarget(node);
  }, []);

  const [searchInput, setSearchInput] = useState("");
  const deferredSearch = useDeferredValue(searchInput.trim().toLowerCase());

  const conflictsByCommand = useMemo(() => buildConflictIndex(draft), [draft]);

  const groups = useMemo<ReadonlyArray<CategoryGroup>>(() => {
    // Collect all commands referenced by the draft, plus all defaults that
    // are unbound (have no draft rule), plus all known project scripts.
    const draftIndicesByCommand = new Map<KeybindingCommand, number[]>();
    draft.forEach((rule, index) => {
      const existing = draftIndicesByCommand.get(rule.command);
      if (existing) existing.push(index);
      else draftIndicesByCommand.set(rule.command, [index]);
    });

    const commandSet = new Set<KeybindingCommand>([
      ...draftIndicesByCommand.keys(),
      ...DEFAULT_COMMANDS,
      ...projectScriptCommands.commandList,
    ]);

    const rowsByCategory = new Map<string, CommandRowData[]>();
    for (const command of commandSet) {
      const indices = draftIndicesByCommand.get(command) ?? [];
      const rules = indices.map((i) => draft[i]!).filter(Boolean);
      const meta = getCommandMeta(command, projectScriptCommands.titles.get(command));
      const title = commandTitle(t, command, projectScriptCommands.titles.get(command));
      const titles = [title, meta.title];
      const status = commandStatus(command, rules);

      // Search filter — match against any associated rule, or the title/command id.
      const placeholderRule: KeybindingRule = {
        key: "",
        command,
        when: undefined,
      };
      const matches =
        deferredSearch.length === 0 ||
        matchesSearch(placeholderRule, titles, deferredSearch, t) ||
        rules.some((rule) => matchesSearch(rule, titles, deferredSearch, t));
      if (!matches) continue;

      const row: CommandRowData = {
        command,
        title,
        indicesInDraft: indices,
        status,
      };
      const categoryRows = rowsByCategory.get(meta.category.id);
      if (categoryRows) categoryRows.push(row);
      else rowsByCategory.set(meta.category.id, [row]);
    }

    const sortedGroups: CategoryGroup[] = [];
    for (const category of Object.values(KEYBINDING_CATEGORIES).toSorted(
      (a, b) => a.sortWeight - b.sortWeight,
    )) {
      const rows = rowsByCategory.get(category.id);
      if (!rows || rows.length === 0) continue;
      rows.sort((a, b) => {
        const aMeta = getCommandMeta(a.command, projectScriptCommands.titles.get(a.command));
        const bMeta = getCommandMeta(b.command, projectScriptCommands.titles.get(b.command));
        return aMeta.sortWeight - bMeta.sortWeight;
      });
      sortedGroups.push({ category, rows });
    }
    return sortedGroups;
  }, [draft, deferredSearch, projectScriptCommands, t]);

  const totalVisibleRows = groups.reduce((acc, group) => acc + group.rows.length, 0);

  const context: PanelContextValue = useMemo(
    () => ({
      platform,
      draft,
      conflictsByCommand,
      onRebind: handleRebind,
      onAddBinding: handleAddBinding,
      onRemoveBinding: handleRemoveBinding,
      onChangeWhen: handleChangeWhen,
      onResetBinding: handleResetBinding,
      onResetCommand: handleResetCommand,
      scrollToCommand,
      rowRefs,
    }),
    [
      platform,
      draft,
      conflictsByCommand,
      handleRebind,
      handleAddBinding,
      handleRemoveBinding,
      handleChangeWhen,
      handleResetBinding,
      handleResetCommand,
      scrollToCommand,
    ],
  );

  const hasLegacyScripts = importRules?.some((rule) => rule.command.startsWith("script.")) ?? false;
  const importTarget = projects.find(
    (project) => JSON.stringify([project.environmentId, project.id]) === importProject,
  );
  const importReady = importRules !== null && (!hasLegacyScripts || importTarget !== undefined);
  const readImport = async (file: File) => {
    setImportError(null);
    setImportRules(null);
    try {
      if (file.size > 1024 * 1024) throw new Error(t("error.fileTooLarge"));
      const rules = Schema.decodeUnknownSync(KeybindingsConfig)(JSON.parse(await file.text()));
      setImportRules(rules);
    } catch (error) {
      setImportError(errorMessage(error, t("error.invalidFile")));
    }
  };
  const importReviewed = async () => {
    if (!importRules || !importReady) return;
    setImportBusy(true);
    setImportError(null);
    try {
      const mapped = importRules.map((rule) => {
        if (!rule.command.startsWith("script.")) return rule;
        const id = rule.command.slice("script.".length, -".run".length);
        if (!importTarget?.scripts.some((script) => script.id === id)) {
          throw new Error(t("error.missingScript", { script: id }));
        }
        return {
          ...rule,
          command: scopedScriptCommand(
            {
              environmentId: importTarget.environmentId,
              projectId: importTarget.id,
            },
            id,
          ),
        };
      });
      await importLegacyKeybindings(mapped);
      setImportRules(null);
    } catch (error) {
      setImportError(errorMessage(error, t("error.importFailed")));
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <SettingsPageContainer>
      {persistenceError ? (
        <SettingsNotice tone="warning" title={t("persistence.title")}>
          <p>{persistenceError}</p>
          <p>{t("persistence.hint")}</p>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void retryAppKeybindings().catch(() => undefined)}
          >
            {t("persistence.retry")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={saving}
            onClick={() => void handleRestoreAllDefaults()}
          >
            {t("persistence.replace")}
          </Button>
        </SettingsNotice>
      ) : null}
      <fieldset disabled={!hydrated || saving || importBusy} className="contents">
        <SettingsSection
          title={t("app.title")}
          headerAction={
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void handleRestoreAllDefaults()}
              disabled={!hydrated}
            >
              <Undo2Icon /> {t("app.restoreDefaults")}
            </Button>
          }
        >
          <SettingsRow title={t("app.savedTitle")} description={t("app.savedDescription")} />
        </SettingsSection>
        <SettingsSection title={t("import.title")}>
          <SettingsRow
            title={t("import.rowTitle")}
            description={t("import.rowDescription")}
            status={
              <input
                type="file"
                accept=".json,application/json"
                aria-label={t("import.fileLabel")}
                disabled={!hydrated || importBusy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void readImport(file);
                  event.target.value = "";
                }}
              />
            }
          />
          {importRules ? (
            <div className="flex flex-col gap-3 p-4">
              <p className="text-xs text-muted-foreground">
                {t("import.selected", { count: importRules.length })}
              </p>
              <ul className="max-h-48 overflow-y-auto text-xs font-mono">
                {importRules.map((rule, index) => (
                  <li key={ruleKeyId(rule, index)}>
                    {rule.command}: {rule.key}
                    {rule.when ? ` · ${rule.when}` : ""}
                  </li>
                ))}
              </ul>
              {hasLegacyScripts ? (
                <label className="text-xs">
                  {t("import.assignScripts")}
                  <select
                    aria-label={t("import.projectLabel")}
                    value={importProject}
                    onChange={(event) => setImportProject(event.target.value)}
                  >
                    <option value="">{t("import.chooseProject")}</option>
                    {projects.map((project) => (
                      <option
                        key={JSON.stringify([project.environmentId, project.id])}
                        value={JSON.stringify([project.environmentId, project.id])}
                      >
                        {project.name} · {project.environmentId}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <div className="flex gap-2">
                <Button
                  size="xs"
                  disabled={!importReady || importBusy}
                  onClick={() => void importReviewed()}
                >
                  {t("import.confirm")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={importBusy}
                  onClick={() => setImportRules(null)}
                >
                  {t("import.cancel")}
                </Button>
              </div>
            </div>
          ) : null}
          {importError ? (
            <SettingsNotice tone="warning" title={t("import.failedTitle")}>
              {importError}
            </SettingsNotice>
          ) : null}
        </SettingsSection>

        <div className="flex flex-col gap-2">
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              aria-label={t("search.label")}
              placeholder={t("search.placeholder")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </InputGroup>
          <p className="px-0.5 text-xs text-muted-foreground">{t("search.hint")}</p>
        </div>

        {totalVisibleRows === 0 ? (
          <SettingsEmpty
            icon={<SearchIcon />}
            title={t("search.noMatchTitle")}
            description={t("search.noMatchDescription")}
          />
        ) : (
          groups.map((group) => (
            <SettingsSection
              key={group.category.id}
              title={t(`category.${group.category.id as keyof typeof KEYBINDING_CATEGORIES}`)}
            >
              {group.rows.map((row) => (
                <CommandRow
                  key={row.command}
                  row={row}
                  context={context}
                  isMac={isMac}
                  scriptTitle={projectScriptCommands.titles.get(row.command)}
                />
              ))}
            </SettingsSection>
          ))
        )}
      </fieldset>
    </SettingsPageContainer>
  );
}

interface CommandRowProps {
  readonly row: CommandRowData;
  readonly context: PanelContextValue;
  readonly isMac: boolean;
  readonly scriptTitle: string | undefined;
}

const CommandRow = memo(function CommandRow({
  row,
  context,
  isMac,
  scriptTitle: _scriptTitle,
}: CommandRowProps) {
  const ruleEntries = row.indicesInDraft.map((index) => ({
    index,
    rule: context.draft[index]!,
  }));
  const t = useTranslation(settingsKeyboardMessages);
  const conflicts = context.conflictsByCommand.get(row.command) ?? [];
  const visibleConflicts = conflicts.slice(0, 3);

  return (
    <div
      id={keybindingRowId(row.command)}
      data-keybinding-command={row.command}
      ref={(node) => {
        context.rowRefs.current.set(row.command, node);
      }}
      className={cn(
        "group flex flex-col gap-2 border-t border-border/60 px-4 py-3.5 first:border-t-0 transition-colors duration-300 data-[flash=true]:bg-primary/8 sm:px-5",
      )}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">{row.title}</span>
            <StatusPill status={row.status} />
          </div>
          <code className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">
            {row.command}
          </code>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
          {ruleEntries.length === 0 ? (
            <ShortcutChip
              key="placeholder"
              draftIndex={-1}
              rule={{ command: row.command, key: "", when: undefined }}
              context={context}
              isMac={isMac}
              isPrimary
              isPlaceholder
              onAddPlaceholder={() => context.onAddBinding(row.command)}
            />
          ) : (
            ruleEntries.map(({ index, rule }, i) => (
              <ShortcutChip
                key={`${index}-${rule.__id}`}
                draftIndex={index}
                rule={rule}
                context={context}
                isMac={isMac}
                isPrimary={i === 0}
                isPlaceholder={rule.key.length === 0}
              />
            ))
          )}
          {ruleEntries.length > 0 ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => context.onAddBinding(row.command)}
                    className="inline-flex size-6 items-center justify-center rounded-md border border-dashed border-border/60 text-muted-foreground/60 transition-colors hover:border-border hover:text-foreground"
                    aria-label={t("row.addAnotherFor", { command: row.title })}
                  >
                    <PlusIcon className="size-3.5" />
                  </button>
                }
              />
              <TooltipPopup side="top">{t("row.addAnother")}</TooltipPopup>
            </Tooltip>
          ) : null}
          {row.status !== "default" && DEFAULT_COMMANDS.has(row.command) ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => context.onResetCommand(row.command)}
                    className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground/50 transition-colors hover:text-foreground"
                    aria-label={t("row.resetFor", { command: row.title })}
                  >
                    <Undo2Icon className="size-3.5" />
                  </button>
                }
              />
              <TooltipPopup side="top">{t("row.reset")}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {visibleConflicts.length > 0 ? (
        <div className="settings-subsections-enter flex flex-col gap-1 rounded-[min(var(--radius-md),0.5rem)] border border-destructive/28 bg-destructive/6 px-2.5 py-1.5 text-[11px] text-destructive-foreground">
          {visibleConflicts.map((conflict) => (
            <ConflictLine
              key={`${conflict.key}-${conflict.otherCommand}`}
              conflict={conflict}
              isMac={isMac}
              platform={context.platform}
              onSelect={() => context.scrollToCommand(conflict.otherCommand)}
            />
          ))}
          {conflicts.length > visibleConflicts.length ? (
            <span className="opacity-70">
              {t("row.moreConflicts", { count: conflicts.length - visibleConflicts.length })}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

function StatusPill({ status }: { status: CommandRowData["status"] }) {
  const t = useTranslation(settingsKeyboardMessages);
  if (status === "default") return null;
  return (
    <Badge size="sm" variant={status === "modified" ? "warning" : "info"}>
      {status === "modified" ? t("row.modified") : t("row.custom")}
    </Badge>
  );
}

interface ConflictLineProps {
  readonly conflict: ConflictEntry;
  readonly platform: string;
  readonly isMac: boolean;
  readonly onSelect: () => void;
}

function ConflictLine({ conflict, platform, isMac, onSelect }: ConflictLineProps) {
  const t = useTranslation(settingsKeyboardMessages);
  const parsedKey = parseKeybindingShortcut(conflict.key);
  const tokens = parsedKey ? formatShortcutTokens(parsedKey, { platform }) : [conflict.key];

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <AlertTriangleIcon className="size-3 shrink-0 text-destructive" />
      <span className="inline-flex items-center gap-0.5 font-mono">
        {tokens.map((token) => (
          <KeyToken key={token} token={token} isMac={isMac} />
        ))}
      </span>
      <span>{t("row.alsoBoundTo")}</span>
      <button
        type="button"
        onClick={onSelect}
        className="rounded bg-destructive/20 px-1.5 py-0.5 font-medium text-destructive-foreground hover:bg-destructive/30"
      >
        {commandTitle(t, conflict.otherCommand, undefined)}
      </button>
      {conflict.otherWhen !== undefined ? (
        <span className="opacity-70">
          {t.rich("row.whenCondition", {
            condition: whenLabel(t, conflict.otherWhen),
            code: (chunks) => (
              <code key="code" className="font-mono">
                {chunks}
              </code>
            ),
          })}
        </span>
      ) : null}
    </div>
  );
}

interface ShortcutChipProps {
  readonly draftIndex: number;
  readonly rule: KeybindingRule;
  readonly context: PanelContextValue;
  readonly isMac: boolean;
  readonly isPrimary: boolean;
  readonly isPlaceholder?: boolean;
  readonly onAddPlaceholder?: () => void;
}

function ShortcutChip({
  draftIndex,
  rule,
  context,
  isMac,
  isPlaceholder,
  onAddPlaceholder,
}: ShortcutChipProps) {
  const t = useTranslation(settingsKeyboardMessages);
  const [isRecording, setIsRecording] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const chipRef = useRef<HTMLButtonElement | null>(null);

  const parsedShortcut = useMemo<KeybindingShortcut | null>(() => {
    if (rule.key.length === 0) return null;
    return parseKeybindingShortcut(rule.key);
  }, [rule.key]);

  const tokens = parsedShortcut
    ? formatShortcutTokens(parsedShortcut, { platform: context.platform })
    : [];

  const startRecording = useCallback(() => {
    if (isPlaceholder && draftIndex === -1 && onAddPlaceholder) {
      onAddPlaceholder();
      // Defer recording start to after the new chip mounts.
      setTimeout(() => {
        // Find the just-added chip and focus it; rely on auto-focus heuristic below.
        const els = document.querySelectorAll<HTMLButtonElement>(
          `[data-chip-pending-record="true"]`,
        );
        els.forEach((el) => {
          el.click();
        });
      }, 50);
      return;
    }
    setIsRecording(true);
  }, [isPlaceholder, draftIndex, onAddPlaceholder]);

  // Window-level keydown capture during recording.
  useEffect(() => {
    if (!isRecording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();

      if (event.key === "Escape" && !hasModifier(event)) {
        setIsRecording(false);
        return;
      }
      if (event.key === "Tab" && !hasModifier(event)) {
        setIsRecording(false);
        return;
      }
      if (event.key === "Backspace" && !hasModifier(event)) {
        if (draftIndex >= 0) {
          context.onRemoveBinding(draftIndex);
        }
        setIsRecording(false);
        return;
      }
      const shortcut = eventToShortcut(event, { platform: context.platform });
      if (!shortcut) return;
      if (draftIndex >= 0) {
        context.onRebind(draftIndex, shortcut);
      }
      setSavedFlash(true);
      setIsRecording(false);
      setTimeout(() => setSavedFlash(false), 220);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [isRecording, draftIndex, context]);

  useEffect(() => {
    if (!isRecording) return;
    chipRef.current?.focus();
  }, [isRecording]);

  const onChipKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isRecording) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      startRecording();
    }
  };

  const handleRemove = () => {
    if (draftIndex >= 0) context.onRemoveBinding(draftIndex);
  };

  if (isPlaceholder && draftIndex === -1 && tokens.length === 0) {
    return (
      <button
        ref={chipRef}
        type="button"
        onClick={() => onAddPlaceholder?.()}
        onKeyDown={onChipKeyDown}
        className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-border/60 bg-transparent px-2 text-[11px] text-muted-foreground/70 transition-colors hover:border-border hover:text-foreground"
      >
        <PlusIcon className="size-3" /> {t("row.noShortcut")}
      </button>
    );
  }

  return (
    <span className="relative inline-flex items-center gap-1">
      <button
        ref={chipRef}
        type="button"
        aria-pressed={isRecording}
        aria-label={t("row.editFor", { command: rule.command })}
        data-chip-pending-record={tokens.length === 0 && draftIndex >= 0 ? "true" : undefined}
        onClick={startRecording}
        onKeyDown={onChipKeyDown}
        className={cn(
          "inline-flex h-6 items-center gap-1 rounded-[min(var(--radius-md),0.4rem)] border px-2 font-mono text-[11px] transition-[background-color,border-color,color] duration-150",
          isRecording
            ? "keybinding-chip-recording border-primary/60 bg-primary/10 text-foreground"
            : savedFlash
              ? "border-success/50 bg-success/12 text-foreground"
              : "border-border bg-muted/60 text-foreground hover:bg-muted",
        )}
      >
        {isRecording ? (
          <span className="text-[11px] tracking-[0.04em]">{t("row.pressShortcut")}</span>
        ) : tokens.length === 0 ? (
          <span className="text-muted-foreground/60">{t("row.clickToSet")}</span>
        ) : (
          tokens.map((token) => <KeyToken key={token} token={token} isMac={isMac} />)
        )}
        {!isRecording && rule.when !== undefined ? (
          <span className="ml-1 hidden sm:inline">·</span>
        ) : null}
      </button>
      <WhenChip
        currentWhen={rule.when}
        onChange={(next) => context.onChangeWhen(draftIndex, next)}
        disabled={draftIndex < 0 || isRecording}
      />
      {draftIndex >= 0 && !isRecording ? (
        <button
          type="button"
          onClick={handleRemove}
          aria-label={t("row.remove")}
          className="opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
        >
          <XIcon className="size-3 text-muted-foreground/60 hover:text-destructive" />
        </button>
      ) : null}
    </span>
  );
}

function KeyToken({ token, isMac }: { token: string; isMac: boolean }) {
  const isSymbol = isMac && token.length === 1 && /[⌀-⏿←-⇿]/.test(token);
  return (
    <span
      className={cn("rounded px-1 leading-none", isSymbol ? "bg-transparent" : "bg-foreground/10")}
    >
      {token}
    </span>
  );
}

interface WhenChipProps {
  readonly currentWhen: string | undefined;
  readonly onChange: (next: string | undefined) => void;
  readonly disabled: boolean;
}

function WhenChip({ currentWhen, onChange, disabled }: WhenChipProps) {
  const t = useTranslation(settingsKeyboardMessages);
  const preset = presetForWhen(currentWhen);
  const description = whenLabel(t, currentWhen);

  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            disabled={disabled}
            className={cn(
              "inline-flex h-5 items-center gap-1 rounded-[min(var(--radius-sm),0.3rem)] bg-muted/50 px-1.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50",
              currentWhen === undefined && "italic opacity-70",
            )}
            aria-label={t("when.label", { condition: description })}
          >
            {currentWhen === undefined
              ? t("when.alwaysChip")
              : description.toLocaleLowerCase(t.locale)}
          </button>
        }
      />
      <MenuPopup side="bottom" align="end" className="min-w-[220px]">
        {!preset && currentWhen !== undefined ? (
          <div className="px-2 py-1.5 text-[10px] text-muted-foreground">
            {t.rich("when.current", {
              expression: currentWhen,
              code: (chunks) => (
                <code key="code" className="font-mono">
                  {chunks}
                </code>
              ),
            })}
          </div>
        ) : null}
        {WHEN_PRESETS.map((entry) => (
          <MenuItem
            key={entry.id}
            onClick={() => onChange(entry.value)}
            className={cn(
              "flex items-center justify-between text-[12px]",
              entry.value === currentWhen && "font-semibold text-foreground",
            )}
          >
            <span>{t(`when.${entry.id}`)}</span>
            {entry.value === undefined ? (
              <span className="text-[10px] text-muted-foreground/60">{t("when.noCondition")}</span>
            ) : (
              <code className="text-[10px] font-mono text-muted-foreground/60">{entry.value}</code>
            )}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function hasModifier(event: KeyboardEvent | ReactKeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
}
