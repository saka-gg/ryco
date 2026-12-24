import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  DisposableSelectedThreadContentLayer,
  DISPOSABLE_NODE_CONTENT_KNOWN_TEXT,
  makeDisposableSelectedThreadContent,
} from "./disposableSelectedThreadContent.ts";

it.effect("uses one exact disposable issuer-bound identity and revokes older pagination", () =>
  Effect.gen(function* () {
    const identity = {
      accountId: "fixture-user",
      nodeId: "fixture-node",
      clientId: "fixture-client",
      grantId: "8c9ca049-f589-423a-bcf1-7b6ac27418d7",
      scope: "ryco:thread:read",
    } as const;
    const fixture = yield* makeDisposableSelectedThreadContent({
      identity,
      projectId: "fixture-project",
      selectedThreadId: "fixture-thread",
      neighborThreadId: "not-shared",
    });
    const first = yield* Effect.promise(() => fixture.read(identity, { collection: "messages" }));
    assert.equal(first?.entry?.text, DISPOSABLE_NODE_CONTENT_KNOWN_TEXT.selectedNew);
    const cursor = first?.nextCursor;
    if (!cursor) throw new Error("Missing synthetic cursor");
    assert.isNull(
      yield* Effect.promise(() =>
        fixture.read(
          { ...identity, accountId: "second-account" },
          { collection: "messages", cursor },
        ),
      ),
    );
    const older = yield* Effect.promise(() =>
      fixture.read(identity, { collection: "messages", cursor }),
    );
    assert.equal(older?.entry?.text, DISPOSABLE_NODE_CONTENT_KNOWN_TEXT.selectedOld);
    assert.isNull(older?.nextCursor);
    const tool = yield* Effect.promise(() =>
      fixture.read(identity, { collection: "tool-results" }),
    );
    assert.equal(tool?.entry?.text, DISPOSABLE_NODE_CONTENT_KNOWN_TEXT.selectedTool);
    assert.isTrue(yield* Effect.promise(() => fixture.check(identity)));
    fixture.revoke();
    assert.isFalse(yield* Effect.promise(() => fixture.check(identity)));
    assert.isNull(yield* Effect.promise(() => fixture.read(identity, { collection: "messages" })));
  }).pipe(Effect.provide(DisposableSelectedThreadContentLayer)),
);

it.effect("keeps alternate synthetic fixture messages and tool results distinct", () =>
  Effect.gen(function* () {
    const identity = {
      accountId: "fixture-user",
      nodeId: "fixture-second-node",
      clientId: "fixture-client",
      grantId: "8c9ca049-f589-423a-bcf1-7b6ac27418d8",
      scope: "ryco:thread:read",
    } as const;
    const fixture = yield* makeDisposableSelectedThreadContent({
      identity,
      projectId: "fixture-project",
      selectedThreadId: "fixture-second-selected-thread",
      neighborThreadId: "not-shared",
    });
    const first = yield* Effect.promise(() => fixture.read(identity, { collection: "messages" }));
    assert.equal(first?.entry?.text, "Disposable alternate final answer");
    const cursor = first?.nextCursor;
    if (!cursor) throw new Error("Missing synthetic alternate cursor");
    const older = yield* Effect.promise(() =>
      fixture.read(identity, { collection: "messages", cursor }),
    );
    assert.equal(older?.entry?.text, "Disposable alternate earlier message");
    assert.isNull(older?.nextCursor);
    const tool = yield* Effect.promise(() =>
      fixture.read(identity, { collection: "tool-results" }),
    );
    assert.equal(tool?.entry?.text, "Disposable alternate forecast");
    fixture.revoke();
    assert.isFalse(yield* Effect.promise(() => fixture.check(identity)));
    assert.isNull(yield* Effect.promise(() => fixture.read(identity, { collection: "messages" })));
  }).pipe(Effect.provide(DisposableSelectedThreadContentLayer)),
);
