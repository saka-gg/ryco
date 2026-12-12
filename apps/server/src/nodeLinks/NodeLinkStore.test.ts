/**
 * The link file on disk: a file this node cannot read never turns into an empty one that the
 * next write saves over the links in it.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@ryco/contracts";
import { NodeLinkId, type NodeLinkInbound } from "@ryco/contracts/node-links";
import { assert, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";

import { ServerSecretStoreLive } from "../auth/Layers/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { NODE_LINK_STORE_FILE_NAME, makeNodeLinkStore } from "./NodeLinkStore.ts";

const inbound = (linkId: string): NodeLinkInbound => ({
  linkId: NodeLinkId.make(linkId),
  peerEnvironmentId: EnvironmentId.make("env-laptop"),
  peerLabel: "Laptop",
  role: "operator",
  createdAt: "2026-12-12T10:00:00.000Z",
});

const layer = ServerSecretStoreLive.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-node-link-store-" })),
  Layer.provideMerge(NodeServices.layer),
);

/** Writes `contents` as the link file, then opens the store over it. */
const openOver = (contents: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig;
    yield* fs.makeDirectory(stateDir, { recursive: true });
    const filePath = path.join(stateDir, NODE_LINK_STORE_FILE_NAME);
    yield* fs.writeFileString(filePath, contents);
    const store = yield* makeNodeLinkStore;
    const asideFiles = (yield* fs.readDirectory(stateDir)).filter((name) =>
      name.startsWith(`${NODE_LINK_STORE_FILE_NAME}.corrupt-`),
    );
    return { store, fs, filePath, stateDir, path, asideFiles };
  });

it.describe("NodeLinkStore", () => {
  it.effect("moves an unreadable file aside before anything writes over it", () =>
    Effect.gen(function* () {
      const damaged = '{"version":1,"outbound":[],"inbound":[{"linkId":"link_a';
      const { store, fs, filePath, stateDir, path, asideFiles } = yield* openOver(damaged);
      assert.strictEqual(asideFiles.length, 1);
      assert.strictEqual(yield* fs.readFileString(path.join(stateDir, asideFiles[0]!)), damaged);
      assert.isFalse(yield* fs.exists(filePath));
      assert.deepStrictEqual(yield* store.listInbound, []);

      yield* store.putInbound(inbound("link_bbbbbbbbbbbbbbbbbbbb"));
      assert.strictEqual((yield* store.listInbound).length, 1);
      assert.strictEqual(yield* fs.readFileString(path.join(stateDir, asideFiles[0]!)), damaged);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps records it cannot read and writes them back as they are", () =>
    Effect.gen(function* () {
      const fromNewerNode = { linkId: "link_cccccccccccccccccccc", shape: "from a newer node" };
      const { store, fs, filePath, asideFiles } = yield* openOver(
        JSON.stringify({
          version: 1,
          outbound: [],
          inbound: [inbound("link_aaaaaaaaaaaaaaaaaaaa"), fromNewerNode],
        }),
      );
      assert.strictEqual(asideFiles.length, 0);
      assert.strictEqual((yield* store.listInbound).length, 1);

      yield* store.removeInbound(NodeLinkId.make("link_aaaaaaaaaaaaaaaaaaaa"));
      const saved = JSON.parse(yield* fs.readFileString(filePath));
      assert.deepStrictEqual(saved.inbound, [fromNewerNode]);
    }).pipe(Effect.provide(layer)),
  );
});
