import { RELAY_CLOSE_REASONS } from "@ryco/contracts/relay";

/** Enough for a day of ordinary use, and small enough to never matter. */
const MAX_ENTRIES = 600;

export type ConnectionLogValue = string | number | boolean | null | undefined;

export interface ConnectionLog {
  /** `values` are statuses, counts and codes, never anything a person or a server wrote. */
  readonly note: (event: string, values?: Readonly<Record<string, ConnectionLogValue>>) => void;
  /** A machine as `m1`, `m2`, …: its id would tell whose log this is. */
  readonly machine: (environmentId: string) => string;
  /** Oldest first, one event a line. */
  readonly text: () => string;
}

/**
 * What happened to this phone's connections, in memory only, so that a problem
 * on a phone in somebody's hand can be read afterwards. Who may look at it is
 * not known, so it holds no address, token, name, id or text of a message.
 */
export function createConnectionLog(
  now: () => number = Date.now,
  limit = MAX_ENTRIES,
): ConnectionLog {
  const lines: string[] = [];
  const machines = new Map<string, string>();
  let dropped = 0;
  return {
    note: (event, values = {}) => {
      const said = Object.entries(values)
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => ` ${name}=${String(value)}`);
      lines.push(`${new Date(now()).toISOString()} ${event}${said.join("")}`);
      if (lines.length <= limit) return;
      lines.shift();
      dropped += 1;
    },
    machine: (environmentId) => {
      const known = machines.get(environmentId);
      if (known !== undefined) return known;
      const name = `m${machines.size + 1}`;
      machines.set(environmentId, name);
      return name;
    },
    text: () =>
      [...(dropped === 0 ? [] : [`(${dropped} older events are gone)`]), ...lines, ""].join("\n"),
  };
}

/** The app's one log. */
export const connectionLog = createConnectionLog();

const KNOWN_REASONS: ReadonlySet<string> = new Set([
  ...RELAY_CLOSE_REASONS,
  "closed",
  "protocol_invalid",
]);

/** A socket's close reason comes from the other side: only the protocol's own words are kept. */
export function knownCloseReason(reason: string): string | undefined {
  if (reason === "") return undefined;
  return KNOWN_REASONS.has(reason) ? reason : "other";
}

/** What a socket is for, without where it leads. */
export function socketPurpose(url: string): string {
  const { pathname } = new URL(url);
  if (pathname === "/v1/relay/client") return "relay";
  if (pathname === "/v1/relay/session") return "hub-session";
  return "machine";
}

export interface WatchedSocket {
  readonly addEventListener: (type: string, listener: (event: never) => void) => void;
}

let sockets = 0;

/** Writes down how a socket fares. Its number tells it from the ones before and after it. */
export function watchSocket<Socket extends WatchedSocket>(
  url: string,
  socket: Socket,
  log: ConnectionLog = connectionLog,
): Socket {
  sockets += 1;
  const which = { socket: sockets, for: socketPurpose(url) };
  log.note("socket-opening", which);
  socket.addEventListener("open", () => log.note("socket-open", which));
  socket.addEventListener("close", (event: { readonly code?: number; readonly reason?: string }) =>
    log.note("socket-closed", {
      ...which,
      code: event.code,
      reason: knownCloseReason(event.reason ?? ""),
    }),
  );
  return socket;
}
