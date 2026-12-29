import {
  watchThreadLocalServers,
  type ThreadLocalServersSubscribe,
} from "@ryco/client-runtime/rpc/threadLocalServers";
import type { ThreadLocalServerList } from "@ryco/contracts";
import { normalizeBrowserUrl } from "@ryco/shared/browserUrl";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell } from "../../bridge/source.ts";
import { remoteText } from "../../i18n/remoteText.ts";
import { createLiveSessions } from "../../remoteScreens/liveSessions.ts";
import { createThreadMachine } from "../../remoteScreens/threadMachine.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { browserContract } from "./contract.ts";
import { nodeBrowserUnavailableMessage, serverRows } from "./model/browserPreviewModel.ts";

type ServersTopic = (typeof browserContract)["topics"]["servers"];
type ServersParams = ServersTopic["params"]["Type"];

/** Why a server did not stop (`describeThreadLocalServerStopFailure`, in the reader's language). */
const STOP_FAILURES = {
  "not-found": "servers.stopNotFound",
  "identity-changed": "servers.stopChanged",
  "not-attributed": "servers.stopNotAttributed",
  "shared-group": "servers.stopShared",
  unsupported: "servers.stopUnsupported",
} as const;
const isStopReason = (reason: unknown): reason is keyof typeof STOP_FAILURES =>
  typeof reason === "string" && Object.hasOwn(STOP_FAILURES, reason);

function stopFailure(cause: unknown): string {
  const t = remoteText();
  const failure = cause as { readonly _tag?: unknown; readonly reason?: unknown } | null;
  if (failure?._tag !== "ThreadStopLocalServerError") return t("servers.stopNoAnswer");
  return t(isStopReason(failure.reason) ? STOP_FAILURES[failure.reason] : "servers.stopFailed");
}

function createServers(core: PhoneCore, params: ServersParams) {
  const machine = createThreadMachine(core, params);
  const { threadId } = machine;
  const changes = createCell(0);
  const changed = () => changes.write(changes.read() + 1);
  let running = false;
  let servers: ThreadLocalServerList | null = null;
  let stopping: string | null = null;
  let failure: string | null = null;
  let watching: {
    readonly subscribe: ThreadLocalServersSubscribe;
    readonly stop: () => void;
  } | null = null;

  const capabilities = () => machine.config()?.environment.capabilities;
  const reconcile = () => {
    const subscribe =
      running && machine.inFront() && capabilities()?.threadLocalServers === true
        ? machine.client()?.threads.subscribeLocalServers
        : undefined;
    if (watching?.subscribe === subscribe) return;
    watching?.stop();
    watching =
      subscribe === undefined
        ? null
        : {
            subscribe,
            stop: watchThreadLocalServers(subscribe, threadId, (next) => {
              servers = next;
              changed();
            }),
          };
  };

  const read = (): TopicValue<ServersTopic> => {
    const t = remoteText();
    const config = machine.config();
    const connected = machine.client() !== null;
    const previews = connected && config?.nodeBrowser?.available === true;
    const rows = connected && servers !== null ? serverRows(servers.servers, t) : [];
    const stops = capabilities()?.threadLocalServerStop === true;
    const mayStop = machine.environment()?.mutationReady === true && stopping === null;
    const empty = () => {
      const plain = { loading: false, detail: null };
      if (!connected) return { ...plain, title: t("servers.offline") };
      if (config !== null && capabilities()?.threadLocalServers !== true) {
        return { ...plain, title: t("servers.update") };
      }
      if (servers === null) return { ...plain, loading: true, title: t("servers.looking") };
      return { ...plain, title: t("servers.emptyTitle"), detail: t("servers.emptyDetail") };
    };
    return {
      state: {
        title: t("servers.title"),
        sectionTitle: t("servers.started"),
        notice:
          connected && config !== null && !previews
            ? nodeBrowserUnavailableMessage(config.nodeBrowser ?? null, t)
            : null,
        failure,
        empty: rows.length === 0 ? empty() : null,
        preview: previews
          ? {
              title: t("servers.previewAddress"),
              fieldLabel: t("servers.addressToPreview"),
              placeholder: t("page.addressPlaceholder"),
              actionLabel: t("browser.preview"),
              footnote: t("servers.footnote"),
            }
          : null,
      },
      lists: {
        servers: rows.map(({ detail, key, title, url }) => ({
          id: key,
          title,
          detail,
          url: normalizeBrowserUrl(url),
          canPreview: previews,
          stopLabel: stops ? t(stopping === key ? "servers.stopping" : "servers.stop") : null,
          stopAccessibilityLabel: t("servers.stopNamed", { title }),
          canStop: stops && mayStop,
        })),
      },
    };
  };

  return {
    read,
    subscribe: changes.subscribe,
    stop: async (id: string) => {
      const server = servers?.servers.find(
        ({ pid, port, startTimeMs }) => `${pid}:${startTimeMs}:${port}` === id,
      );
      const stopServer = machine.client()?.threads.stopLocalServer;
      const mutable = machine.environment()?.mutationReady === true;
      if (server === undefined || stopServer === undefined || !mutable || stopping !== null) return;
      const { pid, port, startTimeMs } = server;
      stopping = id;
      failure = null;
      changed();
      try {
        await stopServer({ threadId, pid, startTimeMs, port });
      } catch (cause) {
        failure = stopFailure(cause);
      }
      stopping = null;
      changed();
    },
    start: () => {
      running = true;
      const stops = [
        machine.retain(),
        machine.subscribe(() => {
          reconcile();
          changed();
        }),
      ];
      reconcile();
      return () => {
        running = false;
        for (const stop of stops) stop();
        reconcile();
      };
    },
  };
}

/** The open server lists, by chat. */
export function createServerLists(core: PhoneCore) {
  const sessions = createLiveSessions<ServersTopic, ReturnType<typeof createServers>>();
  const keyOf = (params: ServersParams) => JSON.stringify([params.environmentId, params.threadId]);
  return {
    find: (params: ServersParams) => sessions.find(keyOf(params)),
    topic: (params: ServersParams): TopicSource<ServersTopic> =>
      sessions.topic(keyOf(params), () => createServers(core, params)),
  };
}
