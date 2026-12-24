/** A private test actor over inherited stdio; never starts a server or opens an existing DB. */
import { createInterface } from "node:readline";
import { Effect, Layer, Logger, Schema } from "effect";
import { SELECTED_THREAD_READ_SCOPE } from "../SelectedThreadContentReader.ts";
import {
  DisposableSelectedThreadContentLayer,
  makeDisposableSelectedThreadContent,
} from "./disposableSelectedThreadContent.ts";

const ID = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const Identity = Schema.Struct({
  accountId: ID,
  nodeId: ID,
  clientId: ID,
  grantId: ID,
  scope: Schema.Literal(SELECTED_THREAD_READ_SCOPE),
});
const Init = Schema.Struct({
  identity: Identity,
  projectId: ID,
  selectedThreadId: ID,
  neighborThreadId: ID,
});
const Operation = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("read"), identity: Identity, request: Schema.Unknown }),
  Schema.Struct({ operation: Schema.Literal("revoke") }),
  Schema.Struct({ operation: Schema.Literal("check"), identity: Identity }),
]);
const decodeInit = Schema.decodeUnknownSync(Init);
const decodeOperation = Schema.decodeUnknownSync(Operation);
const send = (result: unknown) => process.stdout.write(JSON.stringify({ result }) + "\n");

if (import.meta.main) {
  if (
    process.env.RYCO_DISPOSABLE_CONTENT_ACTOR !== "1" ||
    process.stdin.isTTY ||
    process.stdout.isTTY
  ) {
    throw new Error("Disposable content actor requires explicitly scoped inherited pipes");
  }
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const reader = lines[Symbol.asyncIterator]();
  const next = Effect.promise(() => reader.next());
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* next;
        if (first.done || first.value.length > 4_096) return;
        const fixture = yield* makeDisposableSelectedThreadContent(
          decodeInit(JSON.parse(first.value)),
        );
        send(true);
        for (let count = 0; count < 100; count++) {
          const line = yield* next;
          if (line.done || line.value.length > 4_096) return;
          const request = decodeOperation(JSON.parse(line.value));
          if (request.operation === "revoke") {
            fixture.revoke();
            send(true);
          } else if (request.operation === "check") {
            send(yield* Effect.promise((signal) => fixture.check(request.identity, signal)));
          } else {
            const result = yield* Effect.promise((signal) =>
              fixture.read(request.identity, request.request, signal),
            );
            send(result);
          }
        }
      }).pipe(
        Effect.provide(
          DisposableSelectedThreadContentLayer.pipe(Layer.provideMerge(Logger.layer([]))),
        ),
      ),
    );
  } finally {
    lines.close();
  }
}
