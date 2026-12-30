import { i18n } from "@ryco/client-runtime/i18n";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import {
  moveUsageFallbackProvider,
  NEW_THREAD_PROVIDER_FALLBACK_OPTIONS,
  setUsageFallbackProviderExcluded,
  usageFallbackProviderRows,
} from "@ryco/client-runtime/state/settings/usageFallbackSettings";
import type { ServerConfig } from "@ryco/contracts";
import {
  CHAT_FOLDER_CLEANUP_DAY_OPTIONS,
  DEFAULT_RESPONSE_STREAMING_MODE,
  GIT_REF_NAME_PATTERN,
  GIT_WRITING_INSTRUCTIONS_MAX_LENGTH,
  WORKTREE_BRANCH_PREFIX_MAX_LENGTH,
} from "@ryco/contracts/settings";

import { machinePageValue, machineSettings, machineText } from "../machineSettings.ts";
import {
  menuRow,
  openRow,
  promptField,
  promptRow,
  switchRow,
  type PageReference,
  type PageRow,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

interface Option<Value> {
  readonly value: Value;
  readonly label: string;
  readonly description?: string;
}

function usagePriceCount(count: number): string {
  const t = machineText();
  return count === 0
    ? t("work.limits.usagePricesProvider")
    : t("work.limits.usagePricesCustom", { count });
}

/**
 * One machine's work defaults: where chats and worktrees go, how commits and pull requests are
 * written, how replies stream, and what happens at a usage limit. Shared settings: an edit here
 * is this machine's value, like the desktop's row.
 */
export function machineWorkPage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const { write, writeShared } = machine;

  const rowsFor = (isEnabled: boolean) => {
    const t = machineText();
    /** One of a few choices; the chosen one's description shows under the label. */
    const choice = <Value extends string | number | null>(input: {
      readonly id: string;
      readonly label: string;
      readonly value: Value;
      readonly options: ReadonlyArray<Option<Value>>;
      readonly detail?: string;
      readonly save: (value: Value) => Promise<void>;
    }) => {
      const current = input.options.find(({ value }) => value === input.value);
      return menuRow({
        id: input.id,
        label: input.label,
        value: current?.label ?? String(input.value),
        detail: current?.description ?? input.detail,
        isEnabled,
        choices: input.options.map(({ value, label }) => ({
          id: String(value),
          label,
          isSelected: value === input.value,
        })),
        choose: (id) => {
          const picked = input.options.find(({ value }) => String(value) === id);
          if (picked !== undefined && picked.value !== input.value) return input.save(picked.value);
        },
      });
    };
    /** A text edited in a sheet. An empty one is the machine's default. */
    const text = (input: {
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly empty: string;
      readonly placeholder: string;
      readonly isMultiline?: boolean;
      readonly problem?: (value: string) => string | null;
      readonly save: (value: string) => Promise<void>;
    }) =>
      promptRow({
        id: input.id,
        label: input.label,
        value: input.isMultiline ? null : input.value || input.empty,
        detail: input.isMultiline ? input.value || input.empty : null,
        isEnabled,
        title: input.label,
        confirmLabel: t("machine.save"),
        fields: [
          promptField({
            id: input.id,
            label: input.label,
            placeholder: input.placeholder,
            text: input.value,
            isMultiline: input.isMultiline ?? false,
          }),
        ],
        submit: async ([entered = ""]) => {
          const value = entered.trim();
          const problem = input.problem?.(value) ?? null;
          if (problem !== null) throw new Error(problem);
          if (value !== input.value) await input.save(value);
        },
      });
    const toggle = (
      id: string,
      label: string,
      detail: string,
      isOn: boolean,
      set: (value: boolean) => Promise<void>,
    ) => switchRow({ id, label, detail, isOn, isEnabled, set });
    return { choice, text, toggle };
  };

  const fallbackRows = (config: ServerConfig, isEnabled: boolean): ReadonlyArray<PageRow> => {
    const t = machineText();
    const { usageFallbackProviders: saved } = config.settings;
    const rows = usageFallbackProviderRows(config.providers, saved);
    return rows.map(({ instanceId, label, excluded }, index) =>
      menuRow({
        id: `fallback.${instanceId}`,
        label: `${index + 1}. ${label}`,
        value: excluded ? t("work.limits.leftOut") : t("provider.field.on"),
        isEnabled,
        choices: [
          ...(index > 0 ? [{ id: "up", label: t("work.limits.moveUp"), isSelected: false }] : []),
          ...(index < rows.length - 1
            ? [{ id: "down", label: t("work.limits.moveDown"), isSelected: false }]
            : []),
          {
            id: "include",
            label: excluded ? t("work.limits.include") : t("work.limits.leaveOut"),
            isSelected: false,
          },
        ],
        choose: (id) =>
          write({
            usageFallbackProviders:
              id === "include"
                ? setUsageFallbackProviderExcluded(saved, instanceId, !excluded)
                : moveUsageFallbackProvider(rows, saved, instanceId, id === "up" ? -1 : 1),
          }),
      }),
    );
  };

  return {
    read: () => {
      const t = machineText();
      const tChat = i18n.translator(i18n.getSnapshot(), settingsChatMessages);
      const now = machine.read();
      return machinePageValue(t("work.title"), now, (config) => {
        const { settings } = config;
        const { capabilities } = config.environment;
        const { choice, text, toggle } = rowsFor(now.editable);
        return [
          {
            id: "chats",
            title: t("work.chats.title"),
            footer: t("work.chats.footer"),
            rows: [
              text({
                id: "chats-root",
                label: t("work.chats.folder"),
                value: settings.chatsRoot,
                empty: t("machine.default"),
                // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                placeholder: "~/Ryco Chats",
                save: (value) => writeShared("chatsRoot", value),
              }),
              choice({
                id: "chat-cleanup",
                label: t("work.chats.cleanup"),
                value: settings.chatFolderCleanupAfterDays,
                options: [
                  ...CHAT_FOLDER_CLEANUP_DAY_OPTIONS.map((days) => ({
                    value: days as typeof settings.chatFolderCleanupAfterDays,
                    label: t("work.chats.cleanupAfter", { count: days }),
                  })),
                  { value: null, label: t("work.chats.cleanupNever") },
                ],
                save: (value) => writeShared("chatFolderCleanupAfterDays", value),
              }),
            ],
          },
          {
            id: "worktrees",
            title: t("work.worktrees.title"),
            footer: t("work.worktrees.footer"),
            rows: [
              text({
                id: "worktree-root",
                label: t("work.worktrees.root"),
                value: settings.worktreeRoot,
                empty: t("machine.default"),
                // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                placeholder: "~/ryco-worktrees",
                save: (value) => writeShared("worktreeRoot", value),
              }),
              text({
                id: "branch-prefix",
                label: t("work.worktrees.prefix"),
                value: settings.worktreeBranchPrefix,
                empty: t("machine.none"),
                // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                placeholder: "ryco",
                problem: (value) =>
                  value.length > WORKTREE_BRANCH_PREFIX_MAX_LENGTH
                    ? t("work.worktrees.prefixTooLong", { max: WORKTREE_BRANCH_PREFIX_MAX_LENGTH })
                    : GIT_REF_NAME_PATTERN.test(value)
                      ? null
                      : t("work.worktrees.prefixInvalid"),
                save: (value) => writeShared("worktreeBranchPrefix", value),
              }),
              toggle(
                "branch-change-types",
                t("work.worktrees.changeType"),
                t("work.worktrees.changeTypeDetail"),
                settings.worktreeBranchChangeTypes,
                (value) => writeShared("worktreeBranchChangeTypes", value),
              ),
            ],
          },
          {
            id: "git",
            title: t("work.git.title"),
            footer: t("work.git.footer"),
            rows: [
              ...(capabilities.gitWritingStyle === true
                ? [
                    choice({
                      id: "writing-style",
                      label: t("work.git.writingStyle"),
                      value: settings.gitWritingStyle,
                      options: (["default", "repository", "conventional"] as const).map(
                        (value) => ({
                          value,
                          label: t(`work.writingStyle.${value}`),
                          description: t(`work.writingStyle.${value}Description`),
                        }),
                      ),
                      save: (value) => writeShared("gitWritingStyle", value),
                    }),
                  ]
                : []),
              ...(
                [
                  [
                    "commitMessageInstructions",
                    t("work.git.commitMessages"),
                    t("work.git.commitPlaceholder"),
                  ],
                  [
                    "pullRequestInstructions",
                    t("work.git.pullRequests"),
                    t("work.git.pullRequestPlaceholder"),
                  ],
                ] as const
              ).map(([key, label, placeholder]) =>
                text({
                  id: key,
                  label,
                  value: settings[key],
                  empty: t("work.git.noInstructions"),
                  placeholder,
                  isMultiline: true,
                  problem: (value) =>
                    value.length > GIT_WRITING_INSTRUCTIONS_MAX_LENGTH
                      ? t("work.worktrees.prefixTooLong", {
                          max: GIT_WRITING_INSTRUCTIONS_MAX_LENGTH,
                        })
                      : null,
                  save: (value) => writeShared(key, value),
                }),
              ),
              ...(capabilities.changeRequestTemplates === true
                ? [
                    toggle(
                      "pull-request-templates",
                      t("work.git.templates"),
                      t("work.git.templatesDetail"),
                      settings.pullRequestTemplates,
                      (value) => writeShared("pullRequestTemplates", value),
                    ),
                  ]
                : []),
            ],
          },
          ...(capabilities.responseStreamingModes === true
            ? [
                {
                  id: "responses",
                  title: tChat("responses.title"),
                  footer: t("work.responses.footer"),
                  rows: [
                    choice({
                      id: "streaming",
                      label: t("work.responses.showReplies"),
                      value: settings.responseStreamingMode ?? DEFAULT_RESPONSE_STREAMING_MODE,
                      options: [
                        {
                          value: "paragraph" as const,
                          label: tChat("streaming.paragraph"),
                          description: tChat("streaming.paragraphDescription"),
                        },
                        {
                          value: "turn" as const,
                          label: tChat("streaming.turn"),
                          description: tChat("streaming.turnDescription"),
                        },
                        {
                          value: "token" as const,
                          label: tChat("streaming.tokenShort"),
                          description: tChat("streaming.tokenDescription"),
                        },
                      ],
                      save: (value) => writeShared("responseStreamingMode", value),
                    }),
                  ],
                },
              ]
            : []),
          {
            id: "limits",
            title: t("work.limits.title"),
            footer: t("work.limits.footer"),
            rows: [
              toggle(
                "auto-resume",
                t("work.limits.autoResume"),
                t("work.limits.autoResumeDetail"),
                settings.autoResumeLimitedThreads,
                (value) => writeShared("autoResumeLimitedThreads", value),
              ),
              toggle(
                "snooze-limited",
                t("work.limits.snooze"),
                t("work.limits.snoozeDetail"),
                settings.snoozeLimitedThreads,
                (value) => writeShared("snoozeLimitedThreads", value),
              ),
              ...(capabilities.usageLimitAccountFallback === true
                ? [
                    toggle(
                      "hand-off",
                      t("work.limits.handOff"),
                      t("work.limits.handOffDetail"),
                      settings.handOffLimitedThreads,
                      (value) => writeShared("handOffLimitedThreads", value),
                    ),
                    toggle(
                      "avoid-limited",
                      t("work.limits.avoid"),
                      t("work.limits.avoidDetail"),
                      settings.newThreadsAvoidLimitedAccounts,
                      (value) => writeShared("newThreadsAvoidLimitedAccounts", value),
                    ),
                  ]
                : []),
              ...(capabilities.usageLimitProviderFallback === true
                ? [
                    choice({
                      id: "provider-fallback",
                      label: t("work.limits.providerFallback"),
                      value: settings.newThreadsProviderFallback,
                      options: NEW_THREAD_PROVIDER_FALLBACK_OPTIONS.map(({ value }) => ({
                        value,
                        label: t(`work.limits.providerFallback.${value}`),
                        description: t(`work.limits.providerFallback.${value}Description`),
                      })),
                      save: (value) => writeShared("newThreadsProviderFallback", value),
                    }),
                    ...(settings.newThreadsProviderFallback === "off"
                      ? []
                      : fallbackRows(config, now.editable)),
                  ]
                : []),
              ...(capabilities.usagePriceOverrides === true
                ? [
                    openRow({
                      id: "usage-prices",
                      label: t("work.limits.usagePrices"),
                      value: usagePriceCount(Object.keys(settings.usagePriceOverrides).length),
                      target: { kind: "usage-prices", environmentId: machine.environmentId },
                    }),
                  ]
                : []),
            ],
          },
        ];
      });
    },
    subscribe: machine.subscribe,
  };
}
