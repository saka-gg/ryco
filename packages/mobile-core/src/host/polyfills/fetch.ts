import type { HostCallbacks, NativeHost } from "../native.ts";
import { HostAbortSignal } from "./abort.ts";
import { bytesOf } from "./text.ts";

type HeadersInit =
  | HostHeaders
  | Iterable<readonly [string, string]>
  | Readonly<Record<string, string>>;

const FORBIDDEN_VALUE = /[\0\r\n]/u;

export class HostHeaders {
  readonly #values = new Map<string, string>();

  constructor(init?: HeadersInit | null) {
    if (init === undefined || init === null) return;
    const entries =
      typeof (init as Iterable<unknown>)[Symbol.iterator] === "function"
        ? (init as Iterable<readonly [string, string]>)
        : Object.entries(init as Readonly<Record<string, string>>);
    for (const [name, value] of entries) this.append(name, value);
  }

  append(name: string, value: string) {
    const key = String(name).toLowerCase();
    const existing = this.#values.get(key);
    this.set(key, existing === undefined ? value : `${existing}, ${value}`);
  }

  set(name: string, value: string) {
    const text = String(value).trim();
    if (FORBIDDEN_VALUE.test(text)) throw new TypeError(`Invalid value for header ${name}.`);
    this.#values.set(String(name).toLowerCase(), text);
  }

  get(name: string): string | null {
    return this.#values.get(String(name).toLowerCase()) ?? null;
  }

  has(name: string): boolean {
    return this.#values.has(String(name).toLowerCase());
  }

  delete(name: string) {
    this.#values.delete(String(name).toLowerCase());
  }

  forEach(callback: (value: string, name: string, headers: HostHeaders) => void) {
    for (const [name, value] of this) callback(value, name, this);
  }

  keys() {
    return this.#values.keys();
  }

  values() {
    return this.#values.values();
  }

  entries() {
    return this.#values.entries();
  }

  [Symbol.iterator]() {
    return this.#values.entries();
  }
}

/** The whole body is in memory before the promise resolves; there is no body stream. */
export class HostResponse {
  readonly status: number;
  readonly url: string;
  readonly headers: HostHeaders;
  readonly statusText = "";
  readonly #body: ArrayBuffer;

  constructor(
    body: ArrayBuffer,
    init: { readonly status: number; readonly url: string; readonly headers: HostHeaders },
  ) {
    this.#body = body;
    this.status = init.status;
    this.url = init.url;
    this.headers = init.headers;
  }

  get ok(): boolean {
    return this.status >= 200 && this.status < 300;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.#body.slice(0);
  }

  async text(): Promise<string> {
    return new TextDecoder().decode(this.#body);
  }

  async json(): Promise<unknown> {
    return JSON.parse(await this.text()) as unknown;
  }
}

export interface HostRequestInit {
  readonly method?: string;
  readonly headers?: HeadersInit;
  readonly body?: string | ArrayBuffer | ArrayBufferView | null;
  readonly signal?: HostAbortSignal | null;
}

export function createFetch(host: Pick<NativeHost, "fetchAbort" | "fetchStart">) {
  let nextId = 1;
  const pending = new Map<
    number,
    {
      readonly resolve: (response: HostResponse) => void;
      readonly reject: (error: unknown) => void;
    }
  >();

  const fetch = (input: unknown, init: HostRequestInit = {}): Promise<HostResponse> =>
    new Promise((resolve, reject) => {
      const { signal } = init;
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const url = new URL(String(input)).href;
      const headers = new HostHeaders(init.headers);
      const body = init.body ?? null;
      if (typeof body === "string" && !headers.has("content-type")) {
        headers.set("content-type", "text/plain;charset=UTF-8");
      }
      const id = nextId;
      nextId += 1;
      const onAbort = () => {
        if (!pending.delete(id)) return;
        host.fetchAbort(id);
        reject(signal!.reason);
      };
      const settle =
        <Value>(finish: (value: Value) => void) =>
        (value: Value) => {
          signal?.removeEventListener("abort", onAbort);
          finish(value);
        };
      pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      signal?.addEventListener("abort", onAbort);
      host.fetchStart(
        id,
        url,
        (init.method ?? "GET").toUpperCase(),
        Object.fromEntries(headers),
        body === null || typeof body === "string" ? body : bytesOf(body),
      );
    });

  const take = (id: number) => {
    const request = pending.get(id);
    pending.delete(id);
    return request;
  };
  const callbacks: Pick<HostCallbacks, "fetchCompleted" | "fetchFailed"> = {
    fetchCompleted: (id, status, url, headers, body) =>
      take(id)?.resolve(new HostResponse(body, { status, url, headers: new HostHeaders(headers) })),
    // The browser's words, which `connectFailure` sorts as "unreachable".
    fetchFailed: (id, message) =>
      take(id)?.reject(new TypeError("Failed to fetch", { cause: new Error(message) })),
  };
  return { fetch, callbacks };
}
