import { NEARBY_BODY_MAX_BYTES, NEARBY_PATHS } from "@ryco/shared/nearbyAdding";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { type NearbyHost, openNearbyHost } from "./nearbyHost.ts";

let host: NearbyHost | null = null;
afterEach(async () => {
  await host?.close();
  host = null;
});

const open = async (accepts = true) => {
  host = await openNearbyHost(
    () => [],
    (step, body) => ({ status: 200, body: { step, ...body } }),
    // A test has no private address of its own.
    accepts ? () => true : undefined,
  );
  return `http://127.0.0.1:${String(host!.port)}`;
};
const post = (origin: string, path: string, body: string, headers: Record<string, string> = {}) =>
  fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

describe("openNearbyHost", () => {
  it("answers the four steps, and is nothing else of the node", async () => {
    const origin = await open();
    const answer = await post(origin, NEARBY_PATHS.reveal, '{"id":"a"}');
    expect(await answer.json()).toEqual({ step: "reveal", id: "a" });
    expect((await fetch(origin + NEARBY_PATHS.state)).status).toBe(404);
    expect((await post(origin, "/.well-known/ryco/environment", "{}")).status).toBe(404);
  });

  it("answers no page in a browser", async () => {
    const origin = await open();
    const headers = { origin: "https://example.test" };
    expect((await post(origin, NEARBY_PATHS.start, "{}", headers)).status).toBe(403);
    const plain = { "content-type": "text/plain" };
    expect((await post(origin, NEARBY_PATHS.start, "{}", plain)).status).toBe(403);
  });

  it("reads only small JSON objects", async () => {
    const origin = await open();
    expect((await post(origin, NEARBY_PATHS.state, "[1]")).status).toBe(400);
    expect((await post(origin, NEARBY_PATHS.state, "{")).status).toBe(400);
    const long = JSON.stringify({ id: "a".repeat(NEARBY_BODY_MAX_BYTES) });
    expect((await post(origin, NEARBY_PATHS.state, long)).status).toBe(400);
  });

  it("slows one address down, sooner when it starts conversations", async () => {
    const origin = await open();
    const statuses = [];
    for (let index = 0; index < 5; index += 1) {
      statuses.push((await post(origin, NEARBY_PATHS.start, "{}")).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 429]);
  });

  it("takes the next port when its own is in use", async () => {
    await open();
    const first = host;
    await open();
    expect(host?.port).toBeGreaterThan(0);
    expect(host?.port).not.toBe(first?.port);
    await first?.close();
  });

  it("talks to nobody outside its network", async () => {
    const origin = await open(false);
    await expect(post(origin, NEARBY_PATHS.start, "{}")).rejects.toThrow();
  });
});
