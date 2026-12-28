import { describe, expect, it } from "vite-plus/test";

import {
  createNearbySide,
  isNearbyValue,
  matchesNearbyCommitment,
  nearbyCommitment,
  type NearbySecretSide,
  openNearbyChannel,
} from "./nearbyAdding.ts";

const publicSide = ({ key, nonce }: NearbySecretSide) => ({ key, nonce });

const conversation = () => {
  const app = createNearbySide();
  const device = createNearbySide();
  return {
    app,
    device,
    atApp: openNearbyChannel({ own: app, app, device: publicSide(device) })!,
    atDevice: openNearbyChannel({ own: device, app: publicSide(app), device })!,
  };
};

describe("two sides that heard each other", () => {
  it("show the same six digits and read each other", () => {
    const { atApp, atDevice } = conversation();
    expect(atApp.code).toMatch(/^\d{6}$/u);
    expect(atDevice.code).toBe(atApp.code);
    expect(atApp.open(atDevice.seal("WDJB-MJHT"))).toBe("WDJB-MJHT");
    expect(atDevice.provedBy("state", atApp.proof("state"))).toBe(true);
  });

  it("tell one step's proof from the other's", () => {
    const { atApp, atDevice } = conversation();
    expect(atDevice.provedBy("cancel", atApp.proof("state"))).toBe(false);
    expect(atDevice.provedBy("state", undefined)).toBe(false);
  });
});

describe("somebody in between", () => {
  it("gets different digits on the two screens, and reads nothing", () => {
    const app = createNearbySide();
    const device = createNearbySide();
    const between = createNearbySide();
    const atApp = openNearbyChannel({ own: app, app, device: publicSide(between) })!;
    const atDevice = openNearbyChannel({ own: device, app: publicSide(between), device })!;
    expect(atApp.code).not.toBe(atDevice.code);
    expect(atApp.open(atDevice.seal("WDJB-MJHT"))).toBeNull();
  });

  it("cannot change what the app committed to", () => {
    const app = createNearbySide();
    const commitment = nearbyCommitment(app);
    expect(isNearbyValue(commitment)).toBe(true);
    expect(matchesNearbyCommitment(commitment, publicSide(app))).toBe(true);
    expect(
      matchesNearbyCommitment(commitment, { key: app.key, nonce: createNearbySide().nonce }),
    ).toBe(false);
  });

  it("cannot use a key that gives everybody the same secret", () => {
    const app = createNearbySide();
    const weak = Buffer.alloc(32).toString("base64url");
    expect(
      openNearbyChannel({ own: app, app, device: { key: weak, nonce: createNearbySide().nonce } }),
    ).toBeNull();
  });

  it("cannot alter a sealed code", () => {
    const { atApp, atDevice } = conversation();
    const sealed = Buffer.from(atDevice.seal("WDJB-MJHT"), "base64url");
    sealed[14] = sealed[14]! ^ 1;
    expect(atApp.open(sealed.toString("base64url"))).toBeNull();
    expect(atApp.open("")).toBeNull();
    expect(atApp.open(7)).toBeNull();
  });
});
