import { temporaryChatMessages } from "@ryco/client-runtime/i18n/messages/temporaryChat";
import {
  describeTemporaryThread,
  isArchivedThreadStub,
  temporaryStatusTickMs,
  temporarySpan,
  temporaryTimeLeftMs,
} from "@ryco/client-runtime/state/threads";
import {
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  PROVIDER_DISPLAY_NAMES,
  type ScopedThreadRef,
  type ServerConfig,
} from "@ryco/contracts";
import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";
import { DRIVERS_DELETING_CONVERSATIONS, sameTemporaryRule } from "@ryco/shared/temporaryThread";
import { HatGlassesIcon } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useEnvironmentServerConfigSelector } from "../../hooks/useChatsAvailability";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { selectSidebarThreadSummaryByRef, useStore } from "../../store";
import { setTemporaryRule } from "../../temporaryChats";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toastManager";
import {
  ruleText,
  spanText,
  statusText,
} from "@ryco/client-runtime/state/threads/temporaryThreadWords";
import { TemporaryRuleFields } from "./TemporaryRulePanel";

/**
 * Everything the chat and the sidebar show about temporary chats, as one chunk: an app without one
 * never loads it (`TemporaryChatSlots.tsx`). What a chat's rule means is docs/temporary-chats.md.
 */

/** The driver behind a model choice, so the panel can say what that provider keeps. */
function useDriver(
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId | null | undefined,
): ProviderDriverKind | null {
  return useEnvironmentServerConfigSelector(
    environmentId,
    useCallback(
      (config: ServerConfig | null) =>
        config?.providers.find((provider) => provider.instanceId === instanceId)?.driver ?? null,
      [instanceId],
    ),
  );
}

function RulePanel({
  title,
  rule,
  driver,
  footer,
  onChange,
}: {
  readonly title: string;
  readonly rule: TemporaryThreadRule;
  readonly driver: ProviderDriverKind | null;
  /** What an open chat can do about it. */
  readonly footer?: ReactNode;
  readonly onChange: (rule: TemporaryThreadRule) => void;
}) {
  const t = useTranslation(temporaryChatMessages);
  const defaultRule = useSettings((settings) => settings.temporaryChatRule);
  const { updateSettings } = useUpdateSettings();
  const provider = driver === null ? null : (PROVIDER_DISPLAY_NAMES[driver] ?? driver);
  return (
    <div className="w-[min(21rem,calc(100vw-3rem))]">
      <p className="font-medium text-[13px] text-foreground">{title}</p>
      <p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">
        {t("panel.description")}
      </p>
      <div className="mt-1.5">
        <TemporaryRuleFields rule={rule} onChange={onChange} />
      </div>
      <div className="mt-1 rounded-lg bg-muted/50 px-3 py-2.5 text-[11.5px] text-muted-foreground leading-relaxed">
        <p className="font-medium text-foreground/80">{t("panel.staysTitle")}</p>
        <p className="mt-0.5">{t("panel.stays")}</p>
        {driver === null || provider === null ? null : (
          <p className="mt-1.5">
            {t(
              DRIVERS_DELETING_CONVERSATIONS.has(driver)
                ? "panel.staysProvider"
                : "panel.staysProviderCopy",
              { provider },
            )}
          </p>
        )}
      </div>
      {footer === undefined ? null : (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          {footer}
          {sameTemporaryRule(rule, defaultRule) ? null : (
            <Button
              size="xs"
              variant="ghost"
              className="-mr-1.5 text-muted-foreground"
              onClick={() => updateSettings({ temporaryChatRule: rule })}
            >
              {t("panel.default")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The switch above a new chat's composer: on or off, by the rule for new temporary chats. That rule
 * is behind a right-click (or the keyboard's menu key), and the same as in the settings.
 */
export function TemporaryDraftPill({
  draftId,
  environmentId,
  disabled,
  onClosed,
}: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onClosed?: (() => void) | undefined;
}) {
  const t = useTranslation(temporaryChatMessages);
  const pillRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const rule = useComposerDraftStore((store) => store.getDraftSession(draftId)?.temporary);
  const instanceId = useComposerDraftStore(
    (store) => store.getComposerDraft(draftId)?.activeProvider ?? null,
  );
  const driver = useDriver(environmentId, instanceId);
  const defaultRule = useSettings((settings) => settings.temporaryChatRule);
  const { updateSettings } = useUpdateSettings();
  const setRule = (next: TemporaryThreadRule | null) =>
    useComposerDraftStore.getState().setDraftThreadContext(draftId, { temporary: next });
  const on = rule !== undefined;
  return (
    <>
      <button
        ref={pillRef}
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={t("title")}
        title={t("pill.hint", { status: on ? ruleText(t, rule) : t("pill.offHint") })}
        disabled={disabled}
        data-disabled={disabled ? "" : undefined}
        data-on={on}
        className="new-thread-pill new-thread-worktree-toggle temporary-chat-pill"
        onClick={() => {
          setRule(on ? null : defaultRule);
          onClosed?.();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          setOpen(true);
        }}
      >
        <span aria-hidden className="new-thread-worktree-switch" />
        <HatGlassesIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{t("pill.off")}</span>
      </button>
      <Popover
        open={open && !disabled}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) onClosed?.();
        }}
      >
        <PopoverPopup
          anchor={pillRef}
          side="top"
          align="start"
          sideOffset={8}
          viewportClassName="p-4"
        >
          <RulePanel
            title={t("panel.settingsTitle")}
            rule={rule ?? defaultRule}
            driver={driver}
            onChange={(next) => {
              updateSettings({ temporaryChatRule: next });
              if (on) setRule(next);
            }}
          />
        </PopoverPopup>
      </Popover>
    </>
  );
}

/** The chat as this device knows it, with a clock that runs as fast as its words change. */
function useTemporaryChat(threadRef: ScopedThreadRef) {
  const t = useTranslation(temporaryChatMessages);
  const entry = useStore((state) => selectSidebarThreadSummaryByRef(state, threadRef));
  // An archived chat may be listed by a stub, which says too little.
  const thread = isArchivedThreadStub(entry) ? undefined : entry;
  const [tickMs, setTickMs] = useState(15_000);
  const nowMs = useRelativeTimeTick(tickMs);
  const status = thread ? describeTemporaryThread(thread, nowMs) : null;
  const wantedTickMs = temporaryStatusTickMs(status, nowMs);
  if (wantedTickMs !== tickMs) setTickMs(wantedTickMs);
  if (!thread?.temporary || status === null) return null;
  const belongs = thread.temporary.parentThreadId !== undefined;
  return {
    t,
    nowMs,
    status,
    thread,
    temporary: thread.temporary,
    text: belongs && status.kind === "open" ? t("status.children") : statusText(t, status, nowMs),
  };
}

function useRuleActions(threadRef: ScopedThreadRef) {
  const t = useTranslation(temporaryChatMessages);
  const [busy, setBusy] = useState(false);
  const run = (rule: TemporaryThreadRule | null) => {
    setBusy(true);
    void setTemporaryRule(threadRef, rule)
      .catch(() => {
        toastManager.add({
          type: "error",
          title: t(rule === null ? "keep.failed" : "change.failed"),
          description: t("error"),
        });
      })
      .finally(() => setBusy(false));
  };
  return { busy, keep: () => run(null), change: run };
}

/** An open temporary chat's place in the header: when it goes, and everything about it behind it. */
export function TemporaryChatBadge({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const chat = useTemporaryChat(threadRef);
  const actions = useRuleActions(threadRef);
  const driver = useDriver(threadRef.environmentId, chat?.thread.modelSelection?.instanceId);
  if (chat === null) return null;
  const { t, status, nowMs, text } = chat;
  const leftMs = status.kind === "due" ? temporaryTimeLeftMs(status, nowMs) : null;
  const soon = leftMs !== null && leftMs < 2 * 60_000;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={t("pill.label", { status: text })}
        title={text}
        className={cn(
          "[-webkit-app-region:no-drag] flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-dashed px-2.5 text-xs tabular-nums outline-hidden ring-ring transition-colors hover:bg-accent focus-visible:ring-2",
          soon
            ? "border-warning/60 text-warning-foreground"
            : "border-border text-muted-foreground hover:text-foreground",
        )}
      >
        <HatGlassesIcon aria-hidden className="size-3.5 shrink-0" />
        {leftMs === null ? t("pill.off") : spanText(t, temporarySpan(leftMs))}
      </PopoverTrigger>
      <PopoverPopup align="end" sideOffset={8} viewportClassName="p-4">
        <RulePanel
          title={text}
          rule={chat.temporary.rule}
          driver={driver}
          onChange={actions.change}
          footer={
            <Button size="xs" disabled={actions.busy} onClick={actions.keep}>
              {t("keep.action")}
            </Button>
          }
        />
      </PopoverPopup>
    </Popover>
  );
}

/** The line over an open temporary chat's composer: what happens to it, and the way to keep it. */
export function TemporaryChatBar({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const chat = useTemporaryChat(threadRef);
  const { busy, keep } = useRuleActions(threadRef);
  if (chat === null) return null;
  const { t, text } = chat;
  return (
    <div
      role="group"
      aria-label={t("title")}
      className="mx-auto mb-1.5 flex w-full max-w-(--chat-composer-max-width) items-center gap-1.5 px-3 text-muted-foreground text-xs"
    >
      <HatGlassesIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate tabular-nums">
        <span className="font-medium text-foreground/80">{t("title")}</span>
        <span aria-hidden> · </span>
        {text}
      </span>
      <Button
        size="xs"
        variant="ghost"
        className="ml-auto h-6 shrink-0 text-muted-foreground hover:text-foreground"
        aria-label={t("keep.action")}
        disabled={busy}
        onClick={keep}
      >
        {t("keep.short")}
      </Button>
    </div>
  );
}

/** What a row's mark says on hover or focus. */
export function TemporaryRowHint({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const chat = useTemporaryChat(threadRef);
  return chat === null ? null : <>{`${chat.t("title")} · ${chat.text}`}</>;
}

/** The time left beside a row's mark, once the chat is about to go. */
export function TemporaryRowTime({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const chat = useTemporaryChat(threadRef);
  if (chat === null || chat.status.kind !== "due") return null;
  const leftMs = temporaryTimeLeftMs(chat.status, chat.nowMs);
  if (leftMs > 10 * 60_000) return null;
  return <>{spanText(chat.t, temporarySpan(leftMs))}</>;
}
