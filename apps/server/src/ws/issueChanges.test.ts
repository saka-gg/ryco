import { assert, it } from "@effect/vitest";
import { ProjectId, type IssueChange, type IssueChangeScope } from "@ryco/contracts";
import { Effect, Queue, Stream } from "effect";
import { issueChangeFeed } from "./issueChanges.ts";

const projectId = ProjectId.make("app");
const tracker = { kind: "tracker", projectId, cwd: "/app" } as const;
const repository = { kind: "repository", cwd: "/app" } as const;
const jira = { kind: "jira", projectId } as const;
const githubRef = { tracker: "github", key: "42" } as const;
const jiraRef = { tracker: "jira", key: "ENG-1" } as const;
const resetPosition = (reader: ReturnType<typeof issueChangeFeed>, scope: IssueChangeScope) =>
  reader.subscribe(scope).pipe(
    Stream.runHead,
    Effect.map((item) => {
      if (item._tag !== "Some" || item.value.kind !== "resync")
        throw new Error("Missing first position");
      return item.value;
    }),
  );
const listen = (feed: ReturnType<typeof issueChangeFeed>, scope: IssueChangeScope) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<IssueChange>();
    yield* feed.subscribe(scope).pipe(
      Stream.runForEach((event) => Queue.offer(queue, event)),
      Effect.forkScoped,
    );
    const initial = yield* Queue.take(queue);
    assert.strictEqual(initial.kind, "resync");
    return queue;
  });

it.effect(
  "only notifies matching checkouts, projects and peers, without echoing the originating view",
  () =>
    Effect.gen(function* () {
      const node = {};
      const laptop = issueChangeFeed(node, {});
      const phone = issueChangeFeed(node, {});
      const own = yield* listen(laptop, tracker);
      const explorer = yield* listen(laptop, repository);
      const peer = yield* listen(phone, tracker);
      const workItems = yield* listen(phone, jira);
      const other = yield* listen(issueChangeFeed({}, {}), tracker);
      const change = { ...tracker, ref: githubRef };
      yield* laptop.publish({
        ...tracker,
        projectId: ProjectId.make("elsewhere"),
        cwd: "/other",
        ref: githubRef,
      });
      yield* laptop.publish(change);
      assert.deepEqual(yield* Queue.take(explorer), change);
      assert.deepEqual(yield* Queue.take(peer), change);
      const edit = { ...jira, ref: jiraRef };
      yield* laptop.publish(edit);
      assert.deepEqual(yield* Queue.take(own), edit);
      assert.deepEqual(yield* Queue.take(workItems), edit);
      assert.deepEqual(yield* Queue.take(peer), edit);
      const fromPhone = { ...repository, ref: githubRef };
      yield* phone.publish(fromPhone);
      assert.deepEqual(yield* Queue.take(own), fromPhone);
      assert.deepEqual(yield* Queue.take(explorer), fromPhone);
      assert.strictEqual(yield* Queue.size(other), 0);
      const elsewhere = {
        kind: "tracker",
        projectId: ProjectId.make("elsewhere"),
        ref: { tracker: "linear", key: "TEAM-2" },
      } as const;
      yield* phone.publish(elsewhere);
      assert.deepEqual(yield* Queue.take(own), elsewhere);
      assert.strictEqual(yield* Queue.size(workItems), 0);
    }).pipe(Effect.scoped),
);

it.effect("an issue in a project's former checkout cannot target its replacement", () =>
  Effect.gen(function* () {
    const node = {};
    const writer = issueChangeFeed(node, {});
    const reader = issueChangeFeed(node, {});
    const previous = { ...tracker, cwd: "/old" };
    yield* writer.publish({ ...previous, ref: githubRef });
    assert.strictEqual((yield* resetPosition(reader, tracker)).sequence, 0);
    const changes = yield* listen(reader, tracker);
    yield* writer.publish({ ...previous, ref: githubRef });
    // The project can still receive a Jira change without checkout metadata.
    const edit = { ...jira, ref: jiraRef };
    yield* writer.publish(edit);
    assert.deepEqual(yield* Queue.take(changes), edit);
    // If the checkout lookup failed, fall back to the project ID.
    const fallback = { kind: "tracker", projectId, ref: githubRef } as const;
    yield* writer.publish(fallback);
    assert.deepEqual(yield* Queue.take(changes), fallback);
  }).pipe(Effect.scoped),
);

it.effect(
  "collapses a burst by issue and recovers a lagging subscriber without losing future changes",
  () =>
    Effect.gen(function* () {
      const node = {};
      const feed = issueChangeFeed(node, {});
      const queue = yield* listen(issueChangeFeed(node, {}), tracker);
      const change = { ...repository, ref: githubRef };
      yield* feed.publish(change);
      yield* feed.publish(change);
      assert.deepEqual(yield* Queue.take(queue), change);
      for (let i = 1; i <= 129; i++)
        yield* feed.publish({ ...change, ref: { ...githubRef, key: String(i) } });
      const reset = yield* Queue.take(queue);
      assert.strictEqual(reset.kind, "resync");
      if (reset.kind === "resync") assert.strictEqual(reset.sequence, 131);
      yield* feed.publish(change);
      assert.deepEqual(yield* Queue.take(queue), change);
    }).pipe(Effect.scoped),
);

it.effect(
  "uses only the subscribed scope for a new reader's reset position, with a bounded fallback",
  () =>
    Effect.gen(function* () {
      const node = {};
      const writer = issueChangeFeed(node, {});
      const reader = issueChangeFeed(node, {});
      const reset = () => resetPosition(reader, tracker);
      const first = yield* reset();
      yield* writer.publish({ ...repository, cwd: "/other", ref: githubRef });
      assert.deepEqual(yield* reset(), first);
      yield* writer.publish({ ...repository, ref: githubRef });
      assert.deepEqual(yield* reset(), { ...first, sequence: 2 });
      for (let i = 0; i < 129; i++)
        yield* writer.publish({
          ...repository,
          cwd: "/other",
          ref: { ...githubRef, key: String(i) },
        });
      assert.deepEqual(yield* reset(), { ...first, sequence: 3 });
    }),
);
