import type { InflateRaw } from "../platform/hubHost.ts";
import type { HostCallbacks, NativeHost } from "./native.ts";

/** The host's inflater as a promise. */
export function createHostInflater(host: Pick<NativeHost, "inflateStart">): {
  readonly inflateRaw: InflateRaw;
  readonly callbacks: Pick<HostCallbacks, "inflated" | "inflateFailed">;
} {
  let nextId = 1;
  const pending = new Map<
    number,
    { readonly resolve: (output: Uint8Array) => void; readonly reject: (error: Error) => void }
  >();
  const take = (id: number) => {
    const call = pending.get(id);
    pending.delete(id);
    return call;
  };
  return {
    inflateRaw: (body, maxOutputBytes) =>
      new Promise((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        pending.set(id, { resolve, reject });
        host.inflateStart(id, body, maxOutputBytes);
      }),
    callbacks: {
      inflated: (id, output) => take(id)?.resolve(new Uint8Array(output)),
      inflateFailed: (id, message) => take(id)?.reject(new Error(message)),
    },
  };
}
