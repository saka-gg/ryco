import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Deferred, Effect, Option } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  cancelWorktreeDependencyReuse,
  pendingWorktreeDependencyReuse,
  startWorktreeDependencyReuse,
} from "./worktreeDependencyReuseRegistry.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const checkout = async () => {
  const dir = await realpath(await mkdtemp(nodePath.join(tmpdir(), "ryco-reuse-registry-")));
  dirs.push(dir);
  return dir;
};

describe("worktree dependency reuse registry", () => {
  it("lets a setup script wait for the reuse of its checkout until it settles", async () => {
    const worktree = await checkout();
    await Effect.runPromise(
      Effect.gen(function* () {
        const release = yield* Deferred.make<void>();
        yield* startWorktreeDependencyReuse(worktree, Deferred.await(release));

        // Found through another spelling of the same path.
        const pending = yield* pendingWorktreeDependencyReuse(`${worktree}/.`);
        expect(Option.isSome(pending)).toBe(true);
        const waited = yield* Option.getOrThrow(pending).pipe(Effect.timeoutOption("20 millis"));
        expect(Option.isNone(waited)).toBe(true);

        yield* Deferred.succeed(release, undefined);
        yield* Option.getOrThrow(pending);
        expect(Option.isNone(yield* pendingWorktreeDependencyReuse(worktree))).toBe(true);
      }),
    );
  });

  it("answers none for a checkout without a reuse", async () => {
    const worktree = await checkout();
    const pending = await Effect.runPromise(pendingWorktreeDependencyReuse(worktree));
    expect(Option.isNone(pending)).toBe(true);
  });

  it("stops a running reuse and waits for it to let go before a removal", async () => {
    const worktree = await checkout();
    await Effect.runPromise(
      Effect.gen(function* () {
        const interrupted = yield* Deferred.make<void>();
        yield* startWorktreeDependencyReuse(
          worktree,
          Effect.never.pipe(Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))),
        );

        yield* cancelWorktreeDependencyReuse(worktree);

        expect(yield* Deferred.isDone(interrupted)).toBe(true);
        expect(Option.isNone(yield* pendingWorktreeDependencyReuse(worktree))).toBe(true);
      }),
    );
  });

  it("settles a reuse that fails, so nothing waits on it forever", async () => {
    const worktree = await checkout();
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* startWorktreeDependencyReuse(worktree, Effect.die(new Error("clone crashed")));
        const pending = yield* pendingWorktreeDependencyReuse(worktree);
        if (Option.isSome(pending)) yield* pending.value;
        expect(Option.isNone(yield* pendingWorktreeDependencyReuse(worktree))).toBe(true);
      }),
    );
  });
});
