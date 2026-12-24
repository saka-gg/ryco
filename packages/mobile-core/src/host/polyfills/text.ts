import type { NativeHost } from "../native.ts";
import { namedError } from "./errors.ts";

const EMPTY = new Uint8Array(0);

export function bytesOf(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (value instanceof Uint8Array) return value;
  return ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : new Uint8Array(value);
}

/** How many bytes at the end start a UTF-8 sequence the bytes do not finish. */
function incompleteTail(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back]!;
    if ((byte & 0xc0) === 0x80) continue;
    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return length > back ? back : 0;
  }
  return 0;
}

export function createTextCodecs(host: Pick<NativeHost, "utf8Decode" | "utf8Encode">) {
  class HostTextEncoder {
    readonly encoding = "utf-8";

    encode(value: unknown = ""): Uint8Array {
      return new Uint8Array(host.utf8Encode(String(value)));
    }

    encodeInto(value: string, target: Uint8Array): { read: number; written: number } {
      let read = 0;
      let written = 0;
      for (const character of value) {
        const bytes = this.encode(character);
        if (written + bytes.length > target.length) break;
        target.set(bytes, written);
        written += bytes.length;
        read += character.length;
      }
      return { read, written };
    }
  }

  /** UTF-8 only: the wire formats the runtime reads use nothing else. */
  class HostTextDecoder {
    readonly encoding = "utf-8";
    readonly fatal: boolean;
    readonly ignoreBOM: boolean;
    #pending = EMPTY;
    #started = false;

    constructor(
      label: string = "utf-8",
      options: { readonly fatal?: boolean; readonly ignoreBOM?: boolean } = {},
    ) {
      if (!/^\s*(?:utf-?8|unicode-1-1-utf-8)\s*$/iu.test(label)) {
        throw new RangeError(`The encoding "${label}" is not supported.`);
      }
      this.fatal = options.fatal === true;
      this.ignoreBOM = options.ignoreBOM === true;
    }

    decode(
      input?: ArrayBuffer | ArrayBufferView,
      options: { readonly stream?: boolean } = {},
    ): string {
      let bytes = input === undefined ? EMPTY : bytesOf(input);
      if (this.#pending.length > 0) {
        const joined = new Uint8Array(this.#pending.length + bytes.length);
        joined.set(this.#pending);
        joined.set(bytes, this.#pending.length);
        bytes = joined;
        this.#pending = EMPTY;
      }
      const stream = options.stream === true;
      if (stream) {
        const tail = incompleteTail(bytes);
        if (tail > 0) {
          this.#pending = bytes.slice(bytes.length - tail);
          bytes = bytes.subarray(0, bytes.length - tail);
        }
      }
      const text = bytes.length === 0 ? "" : host.utf8Decode(bytes, this.fatal);
      if (text === null) {
        this.#started = false;
        throw new TypeError("The encoded data was not valid UTF-8.");
      }
      const atStart = !this.#started;
      this.#started = stream && (this.#started || text.length > 0);
      return atStart && !this.ignoreBOM && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    }
  }

  return { TextEncoder: HostTextEncoder, TextDecoder: HostTextDecoder };
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUE_BY_CHARACTER = new Map([...ALPHABET].map((character, index) => [character, index]));

const invalidCharacter = () =>
  namedError("InvalidCharacterError", "The string contains invalid characters.");

export function btoa(value: unknown): string {
  const input = String(value);
  let output = "";
  for (let index = 0; index < input.length; index += 3) {
    const [first, second, third] = [0, 1, 2].map((offset) => input.charCodeAt(index + offset));
    if (first! > 255 || second! > 255 || third! > 255) throw invalidCharacter();
    const bits = (first! << 16) | ((second! || 0) << 8) | (third! || 0);
    output += ALPHABET[bits >> 18]! + ALPHABET[(bits >> 12) & 63]!;
    output += index + 1 < input.length ? ALPHABET[(bits >> 6) & 63]! : "=";
    output += index + 2 < input.length ? ALPHABET[bits & 63]! : "=";
  }
  return output;
}

export function atob(value: unknown): string {
  let input = String(value).replace(/[\t\n\f\r ]/gu, "");
  if (input.length % 4 === 0) input = input.replace(/={1,2}$/u, "");
  if (input.length % 4 === 1) throw invalidCharacter();
  let output = "";
  let bits = 0;
  let count = 0;
  for (const character of input) {
    const digit = VALUE_BY_CHARACTER.get(character);
    if (digit === undefined) throw invalidCharacter();
    bits = ((bits << 6) | digit) & 0xffffff;
    count += 6;
    if (count >= 8) {
      count -= 8;
      output += String.fromCharCode((bits >> count) & 255);
    }
  }
  return output;
}
