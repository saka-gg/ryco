import { describe, expect, it } from "vite-plus/test";

import {
  encodeNearbyAnswer,
  encodeNearbyQuery,
  MDNS_MESSAGE_MAX_BYTES,
  type NearbyAnnouncement,
  nearbyDeviceName,
  parseNearbyAnswer,
  parseNearbyQuestion,
} from "./nearbyDiscovery.ts";

const device: NearbyAnnouncement = {
  instanceId: "Zk3v0a1b2c3d4e5f6g7h8i",
  name: "Studio Mac mini",
  kind: "server",
  version: "0.1.73-nightly.4+a1b2c3",
  protocol: 1,
  port: 49_213,
};

/** The question another responder asks: from the shared port, and answered to everybody. */
const sharedQuestion = () => {
  const bytes = encodeNearbyQuery(0);
  bytes[bytes.length - 2] = 0;
  return bytes;
};

describe("the question", () => {
  it("is recognized, with who may be answered", () => {
    expect(parseNearbyQuestion(encodeNearbyQuery(4711))).toEqual({ id: 4711, unicast: true });
    expect(parseNearbyQuestion(sharedQuestion())).toEqual({ id: 0, unicast: false });
  });

  it("is only ours: another service, an answer or a cut message is none", () => {
    const other = encodeNearbyQuery(1);
    other[14] = "x".charCodeAt(0);
    expect(parseNearbyQuestion(other)).toBeNull();
    expect(parseNearbyQuestion(encodeNearbyAnswer(device, "192.168.1.9", null))).toBeNull();
    const query = encodeNearbyQuery(1);
    for (let length = 0; length < query.length; length += 1) {
      expect(parseNearbyQuestion(query.subarray(0, length))).toBeNull();
    }
  });
});

describe("the answer", () => {
  it("carries what the list shows, and stays small", () => {
    for (const question of [{ id: 7 }, null]) {
      const bytes = encodeNearbyAnswer(device, "192.168.1.9", question);
      expect(parseNearbyAnswer(bytes)).toEqual(device);
      expect(bytes.length).toBeLessThan(300);
    }
  });

  it("keeps a name in any script", () => {
    const named = { ...device, name: nearbyDeviceName("Büro-Rechner 二") };
    expect(parseNearbyAnswer(encodeNearbyAnswer(named, "10.0.0.2", null))).toEqual(named);
  });

  it("is nothing when it is a question, cut short or too long", () => {
    const bytes = encodeNearbyAnswer(device, "192.168.1.9", null);
    expect(parseNearbyAnswer(encodeNearbyQuery(1))).toBeNull();
    for (let length = 0; length < bytes.length; length += 1) {
      const parsed = parseNearbyAnswer(bytes.subarray(0, length));
      expect(parsed).toBeNull();
    }
    const long = new Uint8Array(MDNS_MESSAGE_MAX_BYTES + 1);
    long.set(bytes);
    expect(parseNearbyAnswer(long)).toBeNull();
  });

  it("survives any changed byte: the device, another reading of it, or nothing", () => {
    const bytes = encodeNearbyAnswer(device, "192.168.1.9", null);
    for (let index = 0; index < bytes.length; index += 1) {
      for (const value of [0, 0x3f, 0xc0, 0xff]) {
        const changed = bytes.slice();
        changed[index] = value;
        const parsed = parseNearbyAnswer(changed);
        if (parsed === null) continue;
        expect(parsed.name).toBe(nearbyDeviceName(parsed.name));
        expect(parsed.instanceId).toMatch(/^[A-Za-z0-9_-]{16,32}$/u);
      }
    }
  });

  it("does not follow a name that points at itself", () => {
    const bytes = encodeNearbyAnswer(device, "192.168.1.9", null);
    bytes[12] = 0xc0;
    bytes[13] = 12;
    expect(parseNearbyAnswer(bytes)).toBeNull();
  });

  it("refuses an identifier or a version made to mislead", () => {
    const answer = (changes: Partial<NearbyAnnouncement>) =>
      parseNearbyAnswer(encodeNearbyAnswer({ ...device, ...changes }, "192.168.1.9", null));
    expect(answer({ instanceId: "../../../etc/passwd" })).toBeNull();
    expect(answer({ version: "1 (your account expired)" })).toBeNull();
    expect(answer({ port: 0 })).toBeNull();
    expect(answer({ protocol: 2 })?.protocol).toBe(2);
  });
});

describe("a device's name", () => {
  it("is one line without marks that reorder or hide text", () => {
    expect(nearbyDeviceName("Mac\u202e mini\n\u200b (yours)\u0000")).toBe("Mac mini (yours)");
    expect(nearbyDeviceName(" \n ")).toBe("");
  });

  it("is cut between characters where a label ends", () => {
    expect(nearbyDeviceName("é".repeat(60))).toBe("é".repeat(31));
  });
});
