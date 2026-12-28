/**
 * localNetworkAccessRuntime - When this node's local network addresses are
 * open (`LocalNetworkAccess.ts`, which loads this on the first request).
 *
 * @module localNetworkAccessRuntime
 */
import type { AuthLocalNetworkAccess } from "@ryco/contracts";
import { Effect, Option, Schema } from "effect";
import type * as Http from "node:http";
import { networkInterfaces } from "node:os";

import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { SessionCredentialService } from "../auth/Services/SessionCredentialService.ts";
import { LINKED_DIRECT_ACCESS_SUBJECT } from "../auth/linkedDirectAccess.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { localNetworkAddresses } from "@ryco/shared/localNetworkAddresses";
import {
  certificateSha256,
  createLocalNetworkCertificate,
  type LocalNetworkCertificate,
} from "./localNetworkCertificate.ts";
import { createLocalNetworkListener, type LocalNetworkListener } from "./localNetworkListener.ts";

const SECRET_NAME = "local-network-certificate";
/** While open: how soon a new address, the switch or an ended link is noticed. */
export const LOCAL_NETWORK_CHECK_MS = 15_000;
/** A device that asked has this long to link before the addresses close again. */
export const LOCAL_NETWORK_UNLINKED_MS = 10 * 60_000;

const Stored = Schema.fromJsonString(
  Schema.Struct({
    certificatePem: Schema.String,
    privateKeyPem: Schema.String,
    port: Schema.NullOr(Schema.Number),
  }),
);
const decodeStored = Schema.decodeUnknownOption(Stored);
const encodeStored = Schema.encodeSync(Stored);

export interface LocalNetworkAccessPorts {
  readonly server: Http.Server;
  readonly run: <A, E>(
    effect: Effect.Effect<
      A,
      E,
      ServerSecretStore | SessionCredentialService | ServerSettingsService
    >,
  ) => Promise<A>;
  /** Test seams. */
  readonly readAddresses?: () => ReadonlyArray<string>;
  readonly nowMs?: () => number;
  readonly every?: (ms: number, run: () => Promise<void>) => () => void;
  readonly acceptsPeer?: (address: string) => boolean;
}

export interface LocalNetworkAccessRuntime {
  /** A device that may use the addresses asks for them. */
  readonly open: () => Promise<AuthLocalNetworkAccess | null>;
  /** Opens them again after a restart when a linked device still holds a session. */
  readonly resume: () => Promise<void>;
  readonly origins: () => ReadonlyArray<string>;
  readonly close: () => Promise<void>;
}

/** A check that failed (the database is busy, say) is made again the next time. */
const repeat = (ms: number, run: () => Promise<void>): (() => void) => {
  const timer = setInterval(() => void run().catch(() => undefined), ms);
  timer.unref();
  return () => clearInterval(timer);
};

const origin = (address: string, port: number) => `https://${address}:${String(port)}`;

export function createLocalNetworkAccessRuntime(
  ports: LocalNetworkAccessPorts,
): LocalNetworkAccessRuntime {
  const nowMs = ports.nowMs ?? Date.now;
  const readAddresses = ports.readAddresses ?? (() => localNetworkAddresses(networkInterfaces()));
  let listener: LocalNetworkListener | null = null;
  let certificate: (LocalNetworkCertificate & { readonly port: number | null }) | null = null;
  let openedAt = Number.NEGATIVE_INFINITY;
  let stopWatching: (() => void) | null = null;
  let closed = false;

  const enabled = () =>
    ports.run(
      Effect.gen(function* () {
        return (yield* (yield* ServerSettingsService).getSettings).localNetworkConnections;
      }),
    );

  const hasLinkedDevice = () =>
    ports.run(
      Effect.gen(function* () {
        const sessions = yield* (yield* SessionCredentialService).listActive();
        return sessions.some((session) => session.subject === LINKED_DIRECT_ACCESS_SUBJECT);
      }),
    );

  const store = (next: NonNullable<typeof certificate>) => {
    certificate = next;
    return ports.run(
      Effect.gen(function* () {
        const secrets = yield* ServerSecretStore;
        yield* secrets.set(SECRET_NAME, new TextEncoder().encode(encodeStored(next)));
      }),
    );
  };

  const readCertificate = async () => {
    if (certificate !== null) return certificate;
    const bytes = await ports.run(
      Effect.gen(function* () {
        return yield* (yield* ServerSecretStore).get(SECRET_NAME);
      }),
    );
    const stored =
      bytes === null ? null : Option.getOrNull(decodeStored(new TextDecoder().decode(bytes)));
    if (stored !== null) return (certificate = stored);
    const created = { ...createLocalNetworkCertificate(nowMs()), port: null };
    await store(created);
    return created;
  };

  const shut = async () => {
    const open = listener;
    listener = null;
    await open?.close();
  };

  const listen = async (): Promise<LocalNetworkListener> => {
    const own = await readCertificate();
    listener ??= createLocalNetworkListener({
      server: ports.server,
      certificate: own,
      port: own.port,
      ...(ports.acceptsPeer === undefined ? {} : { acceptsPeer: ports.acceptsPeer }),
    });
    const open = listener;
    await open.sync(readAddresses());
    if (open.port() !== null && open.port() !== own.port) {
      await store({ ...own, port: open.port() });
    }
    return open;
  };

  const watch = () => {
    if (closed) return;
    stopWatching ??= (ports.every ?? repeat)(LOCAL_NETWORK_CHECK_MS, () => serialized(check));
  };
  const unwatch = () => {
    stopWatching?.();
    stopWatching = null;
  };

  /** Follows the machine's networks, the owner's switch and the links that are left. */
  const check = async () => {
    if (nowMs() - openedAt >= LOCAL_NETWORK_UNLINKED_MS && !(await hasLinkedDevice())) {
      unwatch();
      await shut();
    } else if (await enabled()) await listen();
    else await shut();
  };

  let work: Promise<unknown> = Promise.resolve();
  const serialized = <A>(run: () => Promise<A>): Promise<A> => {
    const result = work.then(run, run);
    work = result.catch(() => undefined);
    return result;
  };

  return {
    open: () =>
      serialized(async () => {
        if (closed) return null;
        openedAt = nowMs();
        watch();
        if (!(await enabled())) {
          await shut();
          return null;
        }
        const open = await listen();
        const port = open.port();
        const addresses = open.addresses();
        if (port === null || addresses.length === 0) return null;
        return {
          certificateSha256: certificateSha256((await readCertificate()).certificatePem),
          addresses: addresses.map((address) => ({
            httpBaseUrl: origin(address, port),
            wsBaseUrl: origin(address, port).replace(/^https/u, "wss"),
          })),
        };
      }),
    resume: () =>
      serialized(async () => {
        if (closed || !(await hasLinkedDevice())) return;
        watch();
        await check();
      }),
    origins: () => {
      const port = listener?.port() ?? null;
      return port === null ? [] : listener!.addresses().map((address) => origin(address, port));
    },
    close: () =>
      serialized(async () => {
        closed = true;
        unwatch();
        await shut();
      }),
  };
}
