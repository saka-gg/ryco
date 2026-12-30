import { i18n } from "@ryco/client-runtime/i18n";
import { mobileTerminalMessages } from "@ryco/client-runtime/i18n/messages/mobileTerminal";
import {
  resolveThreadTerminalLaunch,
  terminalsWaitingForUser,
} from "@ryco/client-runtime/state/terminal";
import { resolveThreadWorkspaceRoot } from "@ryco/client-runtime/state/files";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import { mobileHostedConnectionScopes } from "../../connection/hostedConnectionScopes.ts";
import type { PhoneCore } from "../../runtime.ts";
import {
  resolveAppearance,
  resolveAppearancePreferences,
} from "../settings/model/appearancePreferences.ts";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
} from "../settings/model/terminalPreferences.ts";
import { USER_ACTION_EXPIRY_RECHECK_MS } from "../thread/model/userActionRequestCardModel.ts";
import { createThreadReader } from "../thread/reader.ts";
import { threadServices } from "../thread/services.ts";
import type { terminalContract, WireTerminalSession } from "./contract.ts";
import { TERMINAL_RENDERER_VERSION } from "./model/terminalBridgeProtocol.ts";
import { terminalEnvironmentAccess } from "./model/terminalAccess.ts";
import {
  TERMINAL_COLORS,
  TerminalController,
  type TerminalControllerInputs,
  type TerminalControllerPorts,
  type TerminalControllerView,
} from "./model/terminalController.ts";
import {
  createMobileTerminalId,
  MOBILE_DEFAULT_TERMINAL_ID,
  type TerminalTabModel,
} from "./model/terminalSessionModel.ts";
import { createOutputFeed, type OutputFeed } from "./outputFeed.ts";
import {
  closeQuestion,
  createHint,
  deleteQuestion,
  screenTexts,
  sessionState,
  terminalFailure,
  terminalKeys,
  terminalLabels,
} from "./texts.ts";

type ScreenTopic = (typeof terminalContract)["topics"]["screen"];

const COLORS = {
  foreground: TERMINAL_COLORS.foreground!,
  background: TERMINAL_COLORS.background!,
  cursor: TERMINAL_COLORS.cursor!,
  ansi: ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"]
    .flatMap((_, index, names) =>
      index === 0 ? [...names, ...names.map((name) => `bright-${name}`)] : [],
    )
    .map((name) => TERMINAL_COLORS[name]!),
};

/** One open screen as the commands reach it, by its session. */
export interface OpenTerminal {
  readonly controller: TerminalController;
  readonly feed: OutputFeed;
  /** The size the emulators draw at; the first of a session starts it. */
  readonly resize: (columns: number, rows: number) => void;
  /** Shows the terminal its chat's screen was asked for, once it is known. */
  readonly showWanted: () => void;
}

export interface OpenTerminals {
  /** The terminals on screen, by session. */
  readonly sessions: Map<string, OpenTerminal>;
  /** The terminal a chat's screen was asked to show, by chat, until it does. */
  readonly wanted: Map<string, string>;
  /**
   * The handed-over terminals this phone was told of, by chat, while they wait. One that was closed
   * here stays closed until somebody asks for it again.
   */
  readonly handedOver: Map<string, ReadonlySet<string>>;
}

/** A chat's terminals: the shared controller, with the phone's emulators as its renderer. */
export function terminalScreenTopic(
  core: PhoneCore,
  open: OpenTerminals,
  params: ScreenTopic["params"]["Type"],
): TopicSource<ScreenTopic> {
  const services = threadServices(core);
  const reader = createThreadReader(services, params);
  const { appLifecycle, frameScheduler } = core.platform;
  const { store, historyMirrors } = core.terminals;
  const translate = () => i18n.translator(i18n.getSnapshot(), mobileTerminalMessages);

  let changed: () => void = () => undefined;
  let waiting: ReadonlyArray<string> = [];
  let machine = "";
  let isOffline = false;
  let isKnown = false;
  /** The controller's renderer this feed stands for. */
  let generation = 0;
  let session = "";
  let feed: OutputFeed;

  const ports: TerminalControllerPorts = {
    store,
    // The app hands over what the person pastes and copies by itself.
    clipboard: { getString: async () => "", setString: async () => undefined },
    lifecycle: {
      isForeground: appLifecycle.isForeground,
      subscribe: (listener) =>
        appLifecycle.subscribe((event) => {
          if (event === "background") listener(false);
          else if (event === "foreground") listener(true);
        }),
    },
    createTerminalId: () => createMobileTerminalId(core.platform.randomUUID()),
    historyMirrors,
    showsKeptHistory: true,
    historyOmissionMarker: () => `\r\n[terminal] ${translate()("output.omitted")}\r\n`,
    reopensAfterReconnect: true,
    scheduleFrame: (callback) => frameScheduler.scheduleFrame(callback),
    setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const controller = new TerminalController(reader.environmentId, reader.threadId, ports);

  const showWanted = () => {
    const wanted = open.wanted.get(reader.key);
    if (wanted === undefined) return;
    if (!controller.getSnapshot().tabs.some((tab) => tab.terminalId === wanted)) return;
    open.wanted.delete(reader.key);
    controller.selectTerminal(wanted);
  };

  /** A handed-over terminal runs on the machine, whether this phone heard it start or not. */
  const registerWaiting = () => {
    const told = open.handedOver.get(reader.key);
    for (const terminalId of waiting) {
      if (told?.has(terminalId) && open.wanted.get(reader.key) !== terminalId) continue;
      const state = store.getState();
      const isFirst = state.terminalStateByThreadKey[reader.key] === undefined;
      state.ensureTerminal(reader.ref, terminalId, { active: isFirst });
      // A chat's first record comes with a terminal nobody started, and showing that starts it.
      if (isFirst && terminalId !== MOBILE_DEFAULT_TERMINAL_ID) {
        state.closeTerminal(reader.ref, MOBILE_DEFAULT_TERMINAL_ID);
      }
    }
    if (waiting.length > 0) open.handedOver.set(reader.key, new Set(waiting));
    else open.handedOver.delete(reader.key);
  };

  /** A new renderer asks the app to start its emulators over. */
  const connect = () => {
    const connected = controller.getSnapshot().rendererGeneration;
    if (connected === generation) return;
    generation = connected;
    open.sessions.delete(session);
    session = core.platform.randomUUID();
    let isReady = false;
    const next = createOutputFeed({
      receive: (message) => controller.receive(message, connected),
      onChange: () => changed(),
    });
    feed = next;
    controller.connectRenderer(connected, next.send);
    open.sessions.set(session, {
      controller,
      feed: next,
      showWanted: () => {
        registerWaiting();
        showWanted();
      },
      resize: (columns, rows) => {
        next.resize(columns, rows);
        if (isReady) return;
        isReady = true;
        controller.receive(
          { type: "ready", rendererVersion: TERMINAL_RENDERER_VERSION },
          connected,
        );
      },
    });
  };
  connect();

  const inputsOf = derived(
    (inputs: Pick<TerminalControllerInputs, keyof TerminalControllerInputs>) => inputs,
  );
  let applied: TerminalControllerInputs | null = null;

  /** Brings the controller up to date with the machine and the chat. */
  const sync = () => {
    const view = reader.read();
    const { project, worktree, environment } = view;
    const thread = view.thread ?? null;
    const access = terminalEnvironmentAccess(environment ?? undefined);
    machine = environment?.label ?? "";
    isOffline = access.connectionState === "offline";
    isKnown = thread !== null || view.environmentState?.bootstrapComplete === true;
    // Resolved exactly like the desktop: the node relaunches a live shell, and wipes its history,
    // when an open names another folder or environment.
    const threadWorktreePath = worktree?.worktreePath ?? thread?.worktreePath ?? null;
    const launch = resolveThreadTerminalLaunch({
      projectCwd: project?.cwd ?? null,
      threadWorktreePath,
      launchContext: store.getState().terminalLaunchContextByThreadKey[reader.key] ?? null,
    });
    const inputs = inputsOf({
      cwd: launch ? launch.cwd : resolveThreadWorkspaceRoot({ thread, worktree, project }),
      worktreePath: launch ? launch.worktreePath : threadWorktreePath,
      runtimeEnv: launch?.runtimeEnv ?? null,
      api: services.readApi(reader.environmentId),
      connectionState: access.connectionState,
      mutationReady: access.mutationReady,
      fontSize: fontSize(),
    });
    waiting = terminalsWaitingForUser(thread?.activities ?? [], Date.now());
    if (inputs !== applied) {
      applied = inputs;
      controller.update(inputs);
    }
    connect();
    registerWaiting();
    showWanted();
  };

  const fontSize = () =>
    resolveAppearance(resolveAppearancePreferences(core.preferences.getPreferencesSnapshot()))
      .terminalFontSize;

  const keysOf = derived(({ t }: { t: ReturnType<typeof translate> }) => terminalKeys(t));
  const labelsOf = derived(({ t }: { t: ReturnType<typeof translate> }) => terminalLabels(t));
  const sessionsOf = derived(
    (input: {
      readonly t: ReturnType<typeof translate>;
      readonly tabs: TerminalControllerView["tabs"];
      readonly waiting: ReadonlyArray<string>;
    }) =>
      input.tabs.map((tab) => wireSession(input.t, tab, input.waiting.includes(tab.terminalId))),
  );

  return {
    read: (): TopicValue<ScreenTopic> => {
      const t = translate();
      const view = controller.getSnapshot();
      const terminalId = view.activeTerminalId;
      const shown = view.tabs.find((tab) => tab.active) ?? null;
      const handedOver = terminalId !== null && waiting.includes(terminalId);
      const texts = isKnown
        ? screenTexts(t, view.screenState, {
            machine,
            isOffline,
            exitCode: shown?.exitCode ?? null,
          })
        : { placeholder: null, loading: t("title"), notice: null };
      return {
        state: {
          session,
          terminalId,
          title: shown?.label ?? t("title"),
          ...texts,
          failure: view.error === null ? null : terminalFailure(t, view.error),
          writable: view.writable,
          secretInput: handedOver || feed.asksForSecret(terminalId),
          handedOver,
          pasting: view.pasting,
          canChange: view.hasSession && view.mutationReady && view.busyAction === null,
          canCreate: view.canCreateTerminal,
          createHint: view.mutationReady && !view.canCreateTerminal ? createHint(t) : null,
          fontSize: fontSize(),
          minFontSize: MIN_TERMINAL_FONT_SIZE,
          maxFontSize: MAX_TERMINAL_FONT_SIZE,
          colors: COLORS,
          labels: labelsOf({ t }),
        },
        lists: {
          terminals: sessionsOf({ t, tabs: view.tabs, waiting }),
          output: feed.read(),
          keys: keysOf({ t }),
        },
      };
    },
    subscribe: (onChange) => {
      changed = onChange;
      let stopped = false;
      let scheduled = false;
      let expiry: ReturnType<typeof setTimeout> | null = null;
      const syncNow = () => {
        sync();
        // A hand-off ends with its time alone.
        if (expiry !== null) clearTimeout(expiry);
        if (waiting.length > 0) expiry = setTimeout(syncSoon, USER_ACTION_EXPIRY_RECHECK_MS);
        onChange();
      };
      // The stores change with every word of a reply; once a frame is enough here.
      const syncSoon = () => {
        if (scheduled || stopped) return;
        scheduled = true;
        frameScheduler.scheduleFrame(() => {
          scheduled = false;
          if (!stopped) syncNow();
        });
      };
      syncNow();
      const release = [
        reader.retain(false),
        mobileHostedConnectionScopes.retain(reader.environmentId, {
          type: "terminal",
          threadId: reader.threadId,
        }),
        subscribeAll(
          [
            reader.subscribe,
            (listener) =>
              store.subscribe((state, previous) => {
                if (
                  state.terminalLaunchContextByThreadKey !==
                  previous.terminalLaunchContextByThreadKey
                ) {
                  listener();
                }
              }),
            core.preferences.subscribePreferences,
          ],
          syncSoon,
        ),
        controller.subscribe(() => {
          connect();
          onChange();
        }),
        i18n.subscribe(onChange),
        controller.attach(),
      ];
      return () => {
        stopped = true;
        if (expiry !== null) clearTimeout(expiry);
        for (const end of release.reverse()) end();
        open.sessions.delete(session);
        open.wanted.delete(reader.key);
      };
    },
  };
}

function wireSession(
  t: ReturnType<typeof i18n.translator<(typeof mobileTerminalMessages)["source"]>>,
  tab: TerminalTabModel,
  waiting: boolean,
): WireTerminalSession {
  const alive = tab.status === "running" || tab.status === "starting";
  return {
    id: tab.terminalId,
    label: tab.label,
    ...sessionState(t, { ...tab, waiting }),
    isShown: tab.active,
    closeQuestion: alive ? closeQuestion(t) : null,
    deleteQuestion: deleteQuestion(t),
  };
}
