/**
 * The sentence: when + where, each value a token that opens its picker.
 *
 *   Every [day] from [tomorrow 09:00] for [30 days] on [This device]
 *   in [a new worktree] off [main]
 *
 * A heartbeat runs into one chat instead: "… in [an existing chat] called
 * [Fix CI flakes]".
 *
 * Without a project each run goes to "… in [a new chat]" (its own folder) or
 * into one existing chat without a project; there is no checkout or branch.
 *
 * A webhook schedule has no times: "When its webhook is called, it runs on
 * [This device] in [a new worktree] off [main]".
 *
 * Each connective is glued to its token, so a line never ends on "on" /
 * "for" / "from". Parts that only apply to repeating schedules, to worktree
 * runs or to a heartbeat stay in place, hidden, and fade in when they apply
 * again.
 */
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import type { ScheduleDraft } from "@ryco/client-runtime/state/agentControl";
import type { EnvironmentId, ThreadEnvMode, ThreadId } from "@ryco/contracts";
import { AUTOMATION_LIMITS } from "@ryco/shared/automationSchedule";
import { FolderIcon, GitForkIcon, MessageSquareIcon, PlusIcon } from "lucide-react";
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

import { useTranslation } from "~/i18n";

import { DeviceIcon } from "../../../DeviceIcon";
import type { AutomationsTranslator } from "../../scheduleWords";
import { IntervalPicker } from "../../pickers/IntervalPicker";
import { PickerRadioRow, type PickerRadioOption } from "../../pickers/PickerRadioRow";
import { UntilPicker, type UntilVia } from "../../pickers/UntilPicker";
import { WhenField, type WhenVia } from "../../pickers/WhenField";
import { Tip } from "../dialogControls";
import type { HeartbeatChat } from "../heartbeatChats.logic";
import { animateSentenceChange } from "./editorMotion";
import { ChatToken } from "./ChatToken";
import {
  calendarChoiceOf,
  type CalendarChoice,
  type SentenceWords,
} from "@ryco/client-runtime/state/automations/editor";
import type { EditorTokenKind } from "./editorModel.logic";
import { RefToken } from "./RefToken";
import { TokenMenu, TokenPopover } from "./tokenPopups";

/** A device a new schedule can go to. */
export interface SentenceDevice {
  readonly key: string;
  readonly label: string;
  readonly environmentId: EnvironmentId;
  /** The checkout's folder, as the list says it ("~/Code/ryco"). */
  readonly path: string;
}

/**
 * What a token's message is, by id (`aria-describedby`): the inline
 * messages for the times, the footer's refusal for the branch.
 */
export type SentenceMessageIds = Partial<Record<"start" | "interval" | "end" | "ref", string>>;

/** Where runs go: a new chat's checkout each time, or one existing chat (a heartbeat). */
export type SentenceRunsIn = ThreadEnvMode | "chat";

/**
 * A heartbeat's chat, where the device takes one (or the draft already has
 * one): the chats it can run into, and whether one is being picked for a
 * draft that has none yet.
 */
export interface SentenceHeartbeat {
  readonly chats: readonly HeartbeatChat[];
  readonly choosing: boolean;
}

/** The open token, and what was typed on it (a letter on the time token). */
export interface OpenToken {
  readonly kind: EditorTokenKind;
  readonly text: string | null;
}

export interface SentenceEditorProps {
  readonly editorId: string;
  readonly draft: ScheduleDraft;
  readonly words: SentenceWords;
  readonly nowMs: number;
  readonly open: OpenToken | null;
  readonly onOpenChange: (kind: EditorTokenKind, open: boolean) => void;
  readonly onTokenKeyDown: (kind: EditorTokenKind, event: KeyboardEvent<HTMLButtonElement>) => void;
  /** Tokens with a message point at it (`aria-describedby`) and are marked invalid. */
  readonly messageIds: SentenceMessageIds;
  /** The device: a menu for a new schedule on a project with several devices, else plain text. */
  readonly device: SentenceDevice | null;
  readonly devices: readonly SentenceDevice[] | null;
  readonly deviceTip: string | null;
  /** Where the branch list is read (the checkout's folder on its device). */
  readonly refSource: { readonly environmentId: EnvironmentId; readonly cwd: string } | null;
  readonly onInterval: (ms: number) => void;
  /** Repeat on the calendar instead of an interval (weekdays at the first run's time). */
  readonly onCalendar: (choice: CalendarChoice) => void;
  readonly onStart: (ms: number) => void;
  readonly onEnd: (ms: number) => void;
  readonly onDevice: (key: string) => void;
  /** "an existing chat" in the menu, and its chat token; null where the device has no heartbeats. */
  readonly heartbeat: SentenceHeartbeat | null;
  /** The "No project" scope: runs go to a new chat or an existing chat, never a checkout. */
  readonly withoutProject: boolean;
  readonly onEnv: (choice: SentenceRunsIn) => void;
  /** The "Runs in" menu closed (the chat list opens after it, focus settled). */
  readonly onEnvClosed: () => void;
  readonly onRef: (ref: string) => void;
  readonly onChat: (threadId: ThreadId) => void;
  /** The chat list closed (picked or not). */
  readonly onChatClosed: () => void;
  /** A picker accepted a value it closes on (a preset, a typed time): fold it away shortly. */
  readonly onPicked: (kind: EditorTokenKind) => void;
}

const ENV_ITEMS = [
  {
    value: "worktree",
    labelKey: "sentence.env.worktree",
    hintKey: "sentence.env.worktreeHint",
    icon: <GitForkIcon aria-hidden="true" />,
  },
  {
    value: "local",
    labelKey: "sentence.env.local",
    hintKey: "sentence.env.localHint",
    icon: <FolderIcon aria-hidden="true" />,
  },
] as const;

const EXISTING_CHAT_ITEM = {
  value: "chat",
  labelKey: "sentence.env.chat",
  hintKey: "sentence.env.chatHint",
  icon: <MessageSquareIcon aria-hidden="true" />,
} as const;

const HEARTBEAT_ENV_ITEMS = [...ENV_ITEMS, EXISTING_CHAT_ITEM] as const;

/** Without a project: a new chat each run (`local`: its own new folder), or one existing chat. */
const NEW_CHAT_ITEM = {
  value: "local",
  labelKey: "sentence.env.newChat",
  hintKey: "sentence.env.newChatHint",
  // An icon the dialog already loads: a new one regroups the shared lucide chunks.
  icon: <PlusIcon aria-hidden="true" />,
} as const;
const WITHOUT_PROJECT_ENV_ITEMS = [NEW_CHAT_ITEM] as const;
const WITHOUT_PROJECT_HEARTBEAT_ENV_ITEMS = [NEW_CHAT_ITEM, EXISTING_CHAT_ITEM] as const;

function envItems(withoutProject: boolean, heartbeat: boolean, t: AutomationsTranslator) {
  const items = withoutProject
    ? heartbeat
      ? WITHOUT_PROJECT_HEARTBEAT_ENV_ITEMS
      : WITHOUT_PROJECT_ENV_ITEMS
    : heartbeat
      ? HEARTBEAT_ENV_ITEMS
      : ENV_ITEMS;
  return items.map((item) => ({
    value: item.value,
    icon: item.icon,
    label: t(item.labelKey),
    hint: t(item.hintKey),
  }));
}

function Pair(props: {
  readonly hidden?: boolean;
  readonly m?: string;
  readonly children: ReactNode;
}) {
  return (
    <span className="ae-pair" data-m={props.m} hidden={props.hidden}>
      {props.children}
    </span>
  );
}

/** Repeat at the first run's time of day, on these days; it holds the wall-clock time. */
const calendarOptions = (
  t: AutomationsTranslator,
): ReadonlyArray<PickerRadioOption<CalendarChoice>> => [
  {
    value: "daily",
    label: t("sentence.calendar.daily"),
    ariaLabel: t("sentence.calendar.dailyAria"),
  },
  {
    value: "weekdays",
    label: t("sentence.calendar.weekdays"),
    ariaLabel: t("sentence.calendar.weekdaysAria"),
  },
  {
    value: "weekly",
    label: t("sentence.calendar.weekly"),
    ariaLabel: t("sentence.calendar.weeklyAria"),
  },
];

export function SentenceEditor(props: SentenceEditorProps) {
  const t = useTranslation(automationsMessages);
  const { editorId, draft, words, open } = props;
  const webhook = draft.kind === "webhook";
  const timed = !webhook;
  const repeat = timed && draft.kind !== "once";
  const heartbeat = props.heartbeat;
  const inChat = draft.target !== null || !!heartbeat?.choosing;
  const worktree = draft.envMode === "worktree" && !inChat && !props.withoutProject;
  const isOpen = (kind: EditorTokenKind) => open?.kind === kind;
  const tokenProps = (kind: EditorTokenKind) => ({
    type: "button" as const,
    className: "ae-tok",
    "data-tok": kind,
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => props.onTokenKeyDown(kind, event),
  });
  const invalid = (kind: "start" | "interval" | "end") =>
    props.messageIds[kind]
      ? { "data-invalid": "", "aria-invalid": true, "aria-describedby": props.messageIds[kind] }
      : {};

  // A part that applies again fades in; the sentence settles once.
  const sentenceRef = useRef<HTMLFieldSetElement | null>(null);
  const shownRef = useRef<Record<
    "repeat" | "timed" | "webhook" | "worktree" | "chat",
    boolean
  > | null>(null);
  useLayoutEffect(() => {
    const previous = shownRef.current;
    const shown = { repeat, timed, webhook, worktree, chat: inChat };
    shownRef.current = shown;
    const sentence = sentenceRef.current;
    if (!previous || !sentence) return;
    if (
      previous.repeat === repeat &&
      previous.timed === timed &&
      previous.worktree === worktree &&
      previous.chat === inChat
    )
      return;
    const appeared = Array.from(sentence.querySelectorAll<HTMLElement>("[data-m]")).filter(
      (part) => {
        const m = part.dataset.m as keyof typeof shown | undefined;
        return m !== undefined && shown[m] && !previous[m];
      },
    );
    animateSentenceChange(sentence, appeared);
  }, [repeat, timed, webhook, worktree, inChat]);

  const onStartChange = (ms: number) => props.onStart(ms);
  const onStartCommit = (
    _ms: number,
    info: { readonly changed: boolean; readonly via: WhenVia },
  ) => {
    if (info.changed && (info.via === "type" || info.via === "suggestion")) props.onPicked("start");
  };
  const onEndCommit = (_ms: number, info: { readonly via: UntilVia }) => {
    if (info.via === "preset" || info.via === "max") props.onPicked("end");
  };

  const device = props.device;
  return (
    <fieldset ref={sentenceRef} className="ae-sentence">
      <legend className="sr-only">{t("sentence.legend")}</legend>
      <Pair m="webhook" hidden={!webhook}>
        <span className="ae-w">{t("sentence.webhook")}</span>
      </Pair>{" "}
      <Pair m="repeat" hidden={!repeat}>
        <span className="ae-w">{t("sentence.every")}</span>{" "}
        <TokenPopover
          editorId={editorId}
          kind="interval"
          title={t("interval.repeatEvery")}
          open={isOpen("interval")}
          onOpenChange={(next) => props.onOpenChange("interval", next)}
          initialFocus='[role="radio"][aria-checked="true"]'
          trigger={
            <button
              {...tokenProps("interval")}
              {...invalid("interval")}
              aria-label={words.intervalLabel}
            >
              {words.interval}
            </button>
          }
        >
          <div className="pk flex min-w-0 flex-col items-start gap-2">
            <PickerRadioRow
              label={t("sentence.atThisTime")}
              options={calendarOptions(t)}
              value={calendarChoiceOf(draft)}
              onSelect={(choice, how) => {
                props.onCalendar(choice);
                if (how === "click") props.onPicked("interval");
              }}
            />
            <IntervalPicker
              valueMs={draft.intervalMs}
              label={t("interval.repeatEvery")}
              unselected={draft.kind === "calendar"}
              onChange={props.onInterval}
              onCommit={(ms) => {
                props.onInterval(ms);
                props.onPicked("interval");
              }}
            />
          </div>
        </TokenPopover>
      </Pair>{" "}
      <Pair m="timed" hidden={!timed}>
        <span className="ae-w">
          {draft.kind === "once" ? t("sentence.once") : t("sentence.from")}
        </span>{" "}
        <TokenPopover
          editorId={editorId}
          kind="start"
          title={draft.kind === "once" ? t("sentence.runsAt") : t("sentence.firstRun")}
          open={isOpen("start")}
          onOpenChange={(next) => props.onOpenChange("start", next)}
          initialFocus=".pk-input"
          trigger={
            <button {...tokenProps("start")} {...invalid("start")} aria-label={words.startLabel}>
              {words.start}
            </button>
          }
        >
          <WhenField
            value={draft.start}
            nowMs={props.nowMs}
            min={props.nowMs}
            max={props.nowMs + AUTOMATION_LIMITS.horizonMs}
            label={draft.kind === "once" ? t("sentence.runsAt") : t("sentence.firstRun")}
            initialText={open?.kind === "start" ? (open.text ?? undefined) : undefined}
            onChange={onStartChange}
            onCommit={onStartCommit}
            className="min-w-[340px]"
          />
        </TokenPopover>
      </Pair>{" "}
      <Pair m="repeat" hidden={!repeat}>
        <span className="ae-w">
          {words.endWord === "for" ? t("sentence.for") : t("sentence.until")}
        </span>{" "}
        <TokenPopover
          editorId={editorId}
          kind="end"
          title={t("until.label")}
          open={isOpen("end")}
          onOpenChange={(next) => props.onOpenChange("end", next)}
          initialFocus='[role="radio"][aria-checked="true"]'
          trigger={
            <button {...tokenProps("end")} {...invalid("end")} aria-label={words.endLabel}>
              {words.end}
            </button>
          }
        >
          <UntilPicker
            startMs={draft.start}
            valueMs={draft.endsAt}
            nowMs={props.nowMs}
            intervalMs={draft.intervalMs}
            label={t("until.label")}
            onChange={props.onEnd}
            onCommit={onEndCommit}
          />
        </TokenPopover>
      </Pair>{" "}
      <Pair>
        <span className="ae-w">{t("sentence.on")}</span>{" "}
        {props.devices && device ? (
          <TokenMenu
            editorId={editorId}
            kind="device"
            label={t("sentence.device")}
            open={isOpen("device")}
            onOpenChange={(next) => props.onOpenChange("device", next)}
            value={device.key}
            items={props.devices.map((candidate) => ({
              value: candidate.key,
              label: candidate.label,
              icon: (
                <DeviceIcon
                  environmentId={candidate.environmentId}
                  label={candidate.label}
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              ),
              aside: <span className="ad-path">{candidate.path}</span>,
            }))}
            onPick={props.onDevice}
            trigger={
              <button
                {...tokenProps("device")}
                aria-label={t("sentence.deviceAria", { device: device.label })}
              >
                {device.label}
              </button>
            }
          />
        ) : (
          <Tip label={props.deviceTip}>
            <span className="ae-tok is-static" data-tok-static="device">
              {device?.label ?? t("sentence.thisDevice")}
            </span>
          </Tip>
        )}
      </Pair>{" "}
      <Pair>
        <span className="ae-w">{t("sentence.in")}</span>{" "}
        <TokenMenu<SentenceRunsIn>
          editorId={editorId}
          kind="env"
          label={t("sentence.runsIn")}
          wide
          open={isOpen("env")}
          onOpenChange={(next) => props.onOpenChange("env", next)}
          value={draft.target !== null ? "chat" : draft.envMode}
          items={envItems(props.withoutProject, heartbeat !== null, t)}
          onPick={props.onEnv}
          onClosed={props.onEnvClosed}
          trigger={
            <button {...tokenProps("env")} aria-label={words.envLabel}>
              {words.env}
            </button>
          }
        />
      </Pair>{" "}
      {heartbeat ? (
        <>
          <Pair m="chat" hidden={!inChat}>
            <span className="ae-w">{t("sentence.called")}</span>{" "}
            <ChatToken
              editorId={editorId}
              chats={heartbeat.chats}
              value={draft.target?.threadId ?? null}
              display={words.chat}
              label={words.chatLabel}
              open={isOpen("chat")}
              onOpenChange={(next) => props.onOpenChange("chat", next)}
              onClosed={props.onChatClosed}
              onPick={props.onChat}
              onTokenKeyDown={(event) => props.onTokenKeyDown("chat", event)}
            />
          </Pair>{" "}
        </>
      ) : null}
      <Pair m="worktree" hidden={!worktree}>
        <span className="ae-w">{t("sentence.off")}</span>{" "}
        {props.refSource ? (
          <RefToken
            editorId={editorId}
            environmentId={props.refSource.environmentId}
            cwd={props.refSource.cwd}
            value={draft.baseRef}
            display={words.ref}
            label={words.refLabel}
            messageId={props.messageIds.ref}
            open={isOpen("ref")}
            onOpenChange={(next) => props.onOpenChange("ref", next)}
            onPick={props.onRef}
            onTokenKeyDown={(event) => props.onTokenKeyDown("ref", event)}
          />
        ) : (
          <span className="ae-tok ae-tok-ref is-static">{words.ref}</span>
        )}
      </Pair>
    </fieldset>
  );
}
