import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsDataMessages } from "@ryco/client-runtime/i18n/messages/settingsData";
import { resolveChatsAvailability } from "@ryco/client-runtime/state/composer";
import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import type { ServerConfig } from "@ryco/contracts";
import {
  CHAT_FOLDER_CLEANUP_DAY_OPTIONS,
  type ChatFolderCleanupAfterDays,
  DEFAULT_CHAT_FOLDER_CLEANUP_AFTER_DAYS,
} from "@ryco/contracts/settings";

import { useTranslation } from "../../i18n";
import { useServerConfig } from "../../rpc/serverState";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SETTINGS_CONTROL_WIDTH } from "./settingsLayout";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";

/** A node without chat support ignores both settings. */
function nodeKeepsChats(config: NodeSettingsConfig): boolean {
  const availability = resolveChatsAvailability(config as Pick<ServerConfig, "chats">);
  return availability.available || availability.reason !== "unsupported";
}

/** An older node omits the cleanup setting; it never removes chat folders. */
function nodeCleansChatFolders(config: NodeSettingsConfig): boolean {
  return nodeKeepsChats(config) && config.settings.chatFolderCleanupAfterDays !== undefined;
}

/** Where the shown device keeps chats now. */
function ChatsFolderAvailability() {
  const t = useTranslation(settingsDataMessages);
  const config = useServerConfig();
  if (config === null) return null;
  const availability = resolveChatsAvailability(config);
  return availability.available ? (
    <span className="block break-all">
      {t("chats.effective", {
        path: availability.root ?? (config.settings.chatsRoot || t("chats.managed")),
      })}
    </span>
  ) : (
    <span data-testid="chats-folder-unavailable" className="block">
      {t("chats.unavailable", { reason: availability.message })}
    </span>
  );
}

const cleanupLabel = (
  t: Translator<typeof settingsDataMessages.source>,
  days: ChatFolderCleanupAfterDays,
) => (days === null ? t("chats.never") : t("chats.after", { count: days }));

/**
 * The chats folder and empty chat folder cleanup, next to "Worktree root": shared across
 * devices, each path validated by the device that keeps it.
 */
export function ChatsFolderSettings() {
  const t = useTranslation(settingsDataMessages);
  return (
    <>
      <SharedSettingRow
        settingKey="chatsRoot"
        description={t("chats.folderDescription")}
        status={<ChatsFolderAvailability />}
        knowsSetting={nodeKeepsChats}
        unknownSettingStatus={t("chats.unsupported")}
        defaultValue=""
        resetLabel={t("chats.folderResetName")}
        render={(control) => (
          <DraftInput
            className={SETTINGS_CONTROL_WIDTH.lg}
            value={control.value}
            disabled={control.disabled}
            onCommit={(root) => control.onChange(root.trim())}
            placeholder={t("chats.managed")}
            aria-label={sharedControlLabel(t("chats.folderLabel"), control)}
            spellCheck={false}
            autoCapitalize="none"
          />
        )}
      />
      <SharedSettingRow
        settingKey="chatFolderCleanupAfterDays"
        description={t("chats.cleanupDescription")}
        knowsSetting={nodeCleansChatFolders}
        unknownSettingStatus={t("chats.cleanupUnknown")}
        defaultValue={DEFAULT_CHAT_FOLDER_CLEANUP_AFTER_DAYS}
        resetLabel={t("chats.cleanupResetName")}
        render={(control) => (
          <Select
            value={control.value?.toString() ?? "never"}
            disabled={control.disabled}
            onValueChange={(next) => {
              if (control.disabled) return;
              const days = next === "never" ? null : Number(next);
              if (
                days === null ||
                CHAT_FOLDER_CLEANUP_DAY_OPTIONS.includes(
                  days as Exclude<ChatFolderCleanupAfterDays, null>,
                )
              ) {
                control.onChange(days as ChatFolderCleanupAfterDays);
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className={SETTINGS_CONTROL_WIDTH.md}
              aria-label={sharedControlLabel(t("chats.cleanupLabel"), control)}
            >
              <SelectValue>{cleanupLabel(t, control.value)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {CHAT_FOLDER_CLEANUP_DAY_OPTIONS.map((days) => (
                <SelectItem key={days} hideIndicator value={String(days)}>
                  {cleanupLabel(t, days)}
                </SelectItem>
              ))}
              <SelectItem hideIndicator value="never">
                {cleanupLabel(t, null)}
              </SelectItem>
            </SelectPopup>
          </Select>
        )}
      />
    </>
  );
}
