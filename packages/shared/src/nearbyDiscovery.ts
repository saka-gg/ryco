/**
 * nearbyDiscovery - How Ryco finds a device on the local network that waits to
 * be added to an account (`docs/adding-devices.md`): the few messages of
 * multicast DNS service discovery (RFC 6762, RFC 6763) it needs for
 * `_ryco._tcp.local`, and nothing else of DNS.
 *
 * What a message says is a hint from anyone on the network. Reading one is
 * bounded, and the address of a device is where its answer came from, never one
 * the message names.
 *
 * @module nearbyDiscovery
 */

export const MDNS_GROUP = "224.0.0.251";
export const MDNS_PORT = 5353;
export const NEARBY_SERVICE = "_ryco._tcp.local";
/** The version of what a found device speaks (`nearbyAdding.ts`); another one is not asked. */
export const NEARBY_PROTOCOL_VERSION = 1;
/** Longer messages are not read. Ours are a tenth of it. */
export const MDNS_MESSAGE_MAX_BYTES = 1_500;

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;
const TYPE_ANY = 255;
const CLASS_IN = 1;
/** In a question: answer to me alone. In a record: replaces what was cached. */
const TOP_BIT = 0x8000;
const RESPONSE_FLAGS = 0x8400;
/** Short, so an answer is forgotten soon after the device stops giving it. */
const RECORD_TTL_SECONDS = 10;
const MAX_QUESTIONS = 8;
const MAX_RECORDS = 32;
const LABEL_MAX_BYTES = 63;
const NAME_MAX_BYTES = 255;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** What the device is: the app on somebody's computer, or a server without a window. */
export type NearbyDeviceKind = "app" | "server";

export interface NearbyAnnouncement {
  /** Made for one stretch of waiting; names nothing about the device or an account. */
  readonly instanceId: string;
  readonly name: string;
  readonly kind: NearbyDeviceKind;
  readonly version: string;
  readonly protocol: number;
  readonly port: number;
}

const INSTANCE_ID = /^[A-Za-z0-9_-]{16,32}$/u;
const VERSION = /^[0-9A-Za-z.+-]{1,32}$/u;
/** Control characters and the marks that reorder text: a name must read as it is written. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** A device's name as it may be sent and shown: one line, at most what a DNS label holds. */
export function nearbyDeviceName(value: string): string {
  const line = value.replace(UNPRINTABLE, " ").replace(/\s+/gu, " ").trim();
  let name = "";
  let bytes = 0;
  for (const character of line) {
    bytes += encoder.encode(character).length;
    if (bytes > LABEL_MAX_BYTES) break;
    name += character;
  }
  return name.trim();
}

class MessageWriter {
  readonly #bytes: number[] = [];
  readonly #names = new Map<string, number>();

  u16(value: number): void {
    this.#bytes.push((value >>> 8) & 0xff, value & 0xff);
  }

  u32(value: number): void {
    this.u16(value >>> 16);
    this.u16(value & 0xffff);
  }

  text(value: string): void {
    const bytes = encoder.encode(value);
    this.#bytes.push(bytes.length, ...bytes);
  }

  /** A name whose endings are written once and pointed at after that. */
  name(labels: ReadonlyArray<string>): void {
    for (let index = 0; index < labels.length; index += 1) {
      const rest = labels.slice(index).join("\u0000");
      const known = this.#names.get(rest);
      if (known !== undefined) {
        this.u16(0xc000 | known);
        return;
      }
      this.#names.set(rest, this.#bytes.length);
      this.text(labels[index]!);
    }
    this.#bytes.push(0);
  }

  record(labels: ReadonlyArray<string>, type: number, klass: number, data: () => void): void {
    this.name(labels);
    this.u16(type);
    this.u16(klass);
    this.u32(RECORD_TTL_SECONDS);
    const lengthAt = this.#bytes.length;
    this.u16(0);
    data();
    const length = this.#bytes.length - lengthAt - 2;
    this.#bytes[lengthAt] = (length >>> 8) & 0xff;
    this.#bytes[lengthAt + 1] = length & 0xff;
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.#bytes);
  }
}

const SERVICE_LABELS = NEARBY_SERVICE.split(".");

/** The question "which devices wait to be added here?", answered to the asking socket alone. */
export function encodeNearbyQuery(id: number): Uint8Array {
  const writer = new MessageWriter();
  writer.u16(id);
  writer.u16(0);
  writer.u16(1);
  writer.u16(0);
  writer.u16(0);
  writer.u16(0);
  writer.name(SERVICE_LABELS);
  writer.u16(TYPE_PTR);
  writer.u16(CLASS_IN | TOP_BIT);
  return writer.bytes();
}

class MessageError extends Error {}

class MessageReader {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  offset = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  #need(count: number): void {
    if (this.offset + count > this.#bytes.length) throw new MessageError("short message");
  }

  u16(): number {
    this.#need(2);
    const value = this.#view.getUint16(this.offset);
    this.offset += 2;
    return value;
  }

  skip(count: number): void {
    this.#need(count);
    this.offset += count;
  }

  take(count: number): Uint8Array {
    this.#need(count);
    const taken = this.#bytes.subarray(this.offset, this.offset + count);
    this.offset += count;
    return taken;
  }

  /** Follows pointers only backwards, so no message makes this go round in circles. */
  name(): ReadonlyArray<string> {
    const labels: string[] = [];
    let total = 0;
    let at = this.offset;
    let end: number | null = null;
    for (;;) {
      const length = this.#bytes[at];
      if (length === undefined) throw new MessageError("short name");
      if (length === 0) {
        this.offset = end ?? at + 1;
        return labels;
      }
      if ((length & 0xc0) === 0xc0) {
        const low = this.#bytes[at + 1];
        if (low === undefined) throw new MessageError("short pointer");
        const target = ((length & 0x3f) << 8) | low;
        if (target >= at) throw new MessageError("forward pointer");
        end ??= at + 2;
        at = target;
        continue;
      }
      if (length > LABEL_MAX_BYTES || at + 1 + length > this.#bytes.length) {
        throw new MessageError("bad label");
      }
      total += length + 1;
      if (total > NAME_MAX_BYTES) throw new MessageError("long name");
      labels.push(decoder.decode(this.#bytes.subarray(at + 1, at + 1 + length)));
      at += length + 1;
    }
  }
}

const sameLabels = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.length === right.length &&
  left.every((label, index) => label.toLowerCase() === right[index]!.toLowerCase());

/** `null` for anything that is not a well-formed message. */
function readMessage<A>(bytes: Uint8Array, read: (reader: MessageReader) => A | null): A | null {
  if (bytes.length > MDNS_MESSAGE_MAX_BYTES) return null;
  try {
    return read(new MessageReader(bytes));
  } catch {
    // A short message, a bad name or bad UTF-8.
    return null;
  }
}

export interface NearbyQuestion {
  readonly id: number;
  /** It may be answered to the asking address alone. */
  readonly unicast: boolean;
}

/** The question for waiting Ryco devices in a message, or `null` when it holds none. */
export function parseNearbyQuestion(bytes: Uint8Array): NearbyQuestion | null {
  return readMessage(bytes, (reader) => {
    const id = reader.u16();
    const flags = reader.u16();
    const questions = reader.u16();
    // A response, or something else than a plain query.
    if ((flags & 0xf800) !== 0 || questions === 0 || questions > MAX_QUESTIONS) return null;
    reader.skip(6);
    for (let index = 0; index < questions; index += 1) {
      const name = reader.name();
      const type = reader.u16();
      const klass = reader.u16();
      if (
        sameLabels(name, SERVICE_LABELS) &&
        (type === TYPE_PTR || type === TYPE_ANY) &&
        (klass & ~TOP_BIT) === CLASS_IN
      ) {
        return { id, unicast: (klass & TOP_BIT) !== 0 };
      }
    }
    return null;
  });
}

/**
 * The one answer a waiting device gives. `question` is repeated for a client
 * that is no multicast DNS responder itself (RFC 6762, section 6.7); without one
 * it goes to everybody.
 */
export function encodeNearbyAnswer(
  announcement: NearbyAnnouncement,
  address: string,
  question: { readonly id: number } | null,
): Uint8Array {
  const instance = [announcement.name, ...SERVICE_LABELS];
  const host = [`ryco-${announcement.instanceId.toLowerCase()}`, "local"];
  const replaces = question === null ? CLASS_IN | TOP_BIT : CLASS_IN;
  const writer = new MessageWriter();
  writer.u16(question?.id ?? 0);
  writer.u16(RESPONSE_FLAGS);
  writer.u16(question === null ? 0 : 1);
  writer.u16(1);
  writer.u16(0);
  writer.u16(3);
  if (question !== null) {
    writer.name(SERVICE_LABELS);
    writer.u16(TYPE_PTR);
    writer.u16(CLASS_IN);
  }
  writer.record(SERVICE_LABELS, TYPE_PTR, CLASS_IN, () => writer.name(instance));
  writer.record(instance, TYPE_SRV, replaces, () => {
    writer.u32(0);
    writer.u16(announcement.port);
    writer.name(host);
  });
  writer.record(instance, TYPE_TXT, replaces, () => {
    writer.text(`txtvers=${String(announcement.protocol)}`);
    writer.text(`id=${announcement.instanceId}`);
    writer.text(`v=${announcement.version}`);
    writer.text(`k=${announcement.kind}`);
  });
  writer.record(host, TYPE_A, replaces, () => {
    const octets = address.split(".").map(Number);
    writer.u16((octets[0]! << 8) | octets[1]!);
    writer.u16((octets[2]! << 8) | octets[3]!);
  });
  return writer.bytes();
}

function readText(data: Uint8Array): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (let at = 0; at < data.length;) {
    const length = data[at]!;
    if (at + 1 + length > data.length) throw new MessageError("short text");
    const entry = decoder.decode(data.subarray(at + 1, at + 1 + length));
    const equals = entry.indexOf("=");
    const key = entry.slice(0, Math.max(0, equals)).toLowerCase();
    if (key !== "" && !values.has(key)) values.set(key, entry.slice(equals + 1));
    at += length + 1;
  }
  return values;
}

/**
 * The waiting device a message answers for, or `null`. A message speaks for the
 * one device that sent it, so a second instance in it is ignored.
 */
export function parseNearbyAnswer(bytes: Uint8Array): NearbyAnnouncement | null {
  return readMessage(bytes, (reader) => {
    reader.skip(2);
    const flags = reader.u16();
    if ((flags & 0x8000) === 0) return null;
    const questions = reader.u16();
    const records = reader.u16() + reader.u16() + reader.u16();
    if (questions > MAX_QUESTIONS || records > MAX_RECORDS) return null;
    for (let index = 0; index < questions; index += 1) {
      reader.name();
      reader.skip(4);
    }
    let instance: ReadonlyArray<string> | null = null;
    let port: number | null = null;
    let text: ReadonlyMap<string, string> | null = null;
    for (let index = 0; index < records; index += 1) {
      const name = reader.name();
      const type = reader.u16();
      const klass = reader.u16() & ~TOP_BIT;
      reader.skip(4);
      const length = reader.u16();
      const end = reader.offset + length;
      if (klass === CLASS_IN && type === TYPE_PTR && sameLabels(name, SERVICE_LABELS)) {
        instance ??= reader.name();
      } else if (klass === CLASS_IN && instance !== null && sameLabels(name, instance)) {
        if (type === TYPE_SRV && length >= 7) {
          reader.skip(4);
          port ??= reader.u16();
        } else if (type === TYPE_TXT) text ??= readText(reader.take(length));
      }
      if (reader.offset > end) return null;
      reader.skip(end - reader.offset);
    }
    if (instance === null || port === null || port === 0 || text === null) return null;
    if (!sameLabels(instance.slice(1), SERVICE_LABELS)) return null;
    const instanceId = text.get("id") ?? "";
    const version = text.get("v") ?? "";
    const protocol = Number(text.get("txtvers"));
    const name = nearbyDeviceName(instance[0]!);
    if (
      !INSTANCE_ID.test(instanceId) ||
      !VERSION.test(version) ||
      !Number.isSafeInteger(protocol) ||
      protocol < 1 ||
      name === ""
    ) {
      return null;
    }
    return {
      instanceId,
      name,
      kind: text.get("k") === "app" ? "app" : "server",
      version,
      protocol,
      port,
    };
  });
}
