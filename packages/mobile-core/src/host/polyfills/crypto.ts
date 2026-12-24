import type { NativeHost } from "../native.ts";
import { namedError } from "./errors.ts";

/** The most random bytes one call may ask for, as in browsers. */
const MAX_RANDOM_BYTES = 65_536;

/** `getRandomValues` and `randomUUID`; there is no `crypto.subtle` (use the host's hooks). */
export function createCrypto(host: Pick<NativeHost, "fillRandom" | "randomUUID">) {
  return {
    getRandomValues: <Target extends ArrayBufferView>(target: Target): Target => {
      if (target.byteLength > MAX_RANDOM_BYTES) {
        throw namedError("QuotaExceededError", "Too many random bytes in one call.");
      }
      host.fillRandom(new Uint8Array(target.buffer, target.byteOffset, target.byteLength));
      return target;
    },
    randomUUID: () => host.randomUUID(),
  };
}
