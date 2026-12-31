import { describe, expect, it } from "vitest";

import {
  agentsLabel,
  bumpedKinds,
  deckNews,
  dragStep,
  EMPTY_BATCH,
  fitBars,
  LINGER_MS,
  MAX_BARS,
  mergeAskOrder,
  nextAskView,
  nextBatch,
  NO_ASKS,
  planSteps,
  showAsk,
  threadsDetail,
  turnAskView,
  type AskEntry,
  type DeckSnapshot,
} from "./deck.logic";

const ask = (id: string, blocking = true): AskEntry => ({ id, blocking });

describe("nextBatch", () => {
  const step = (
    batch: Parameters<typeof nextBatch>[0],
    live: string[],
    now: number,
    known = ["a", "b"],
    held = false,
  ) => nextBatch(batch, { known, live: new Set(live), held, now });

  it("shows nothing for work that was over before the chat was opened", () => {
    expect(step(EMPTY_BATCH, [], 0)).toBe(EMPTY_BATCH);
  });

  it("keeps finished ones until all of their kind are done, then lets them go together", () => {
    const both = step(EMPTY_BATCH, ["a", "b"], 0);
    const one = step(both, ["b"], 10_000);
    expect(one.ids).toEqual(["a", "b"]);
    expect(one.doneAt).toBeNull();
    const done = step(one, [], 20_000);
    expect(done).toEqual({ ids: ["a", "b"], doneAt: 20_000 });
    expect(step(done, [], 20_000 + LINGER_MS - 1)).toBe(done);
    expect(step(done, [], 20_000 + LINGER_MS)).toBe(EMPTY_BATCH);
  });

  it("keeps them while the reader has them open", () => {
    const done = { ids: ["a"], doneAt: 0 };
    expect(step(done, [], LINGER_MS * 3, ["a"], true)).toBe(done);
  });

  it("starts over when one of them runs again", () => {
    expect(step({ ids: ["a"], doneAt: 5 }, ["a"], 6, ["a"])).toEqual({ ids: ["a"], doneAt: null });
  });

  it("drops what no longer exists", () => {
    expect(step({ ids: ["a", "gone"], doneAt: null }, ["a"], 0, ["a"]).ids).toEqual(["a"]);
  });
});

describe("asks", () => {
  it("puts what blocks before what can wait, and leaves the others in place", () => {
    expect(mergeAskOrder(["soft"], [ask("soft", false), ask("hard")])).toEqual(["hard", "soft"]);
    expect(mergeAskOrder(["a", "soft"], [ask("b"), ask("a"), ask("soft", false)])).toEqual([
      "a",
      "b",
      "soft",
    ]);
  });

  it("keeps the shown one when another arrives behind it", () => {
    const first = nextAskView(NO_ASKS, [ask("a")], false);
    const second = nextAskView(first, [ask("a"), ask("b")], false);
    expect(second).toMatchObject({ shown: "a", position: 0, order: ["a", "b"] });
  });

  it("lets something that blocks replace one that can wait, but not under the reader", () => {
    const soft = nextAskView(NO_ASKS, [ask("soft", false)], false);
    const asks = [ask("soft", false), ask("hard")];
    expect(nextAskView(soft, asks, false).shown).toBe("hard");
    const held = nextAskView(soft, asks, true);
    expect(held).toMatchObject({ shown: "soft", position: 1, order: ["hard", "soft"] });
    // Letting go later does not swap it either: only an arrival does.
    expect(nextAskView(held, asks, false).shown).toBe("soft");
  });

  it("goes on with the neighbour once one is answered", () => {
    const three = nextAskView(NO_ASKS, [ask("a"), ask("b"), ask("c")], false);
    const middle = turnAskView(three, 1);
    expect(middle.shown).toBe("b");
    expect(nextAskView(middle, [ask("a"), ask("c")], false).shown).toBe("c");
    const last = turnAskView(three, -1);
    expect(last).toMatchObject({ shown: "c", direction: -1 });
    expect(nextAskView(last, [ask("a"), ask("b")], false).shown).toBe("b");
    expect(nextAskView(last, [], false)).toMatchObject({ shown: null, order: [] });
  });

  it("jumps to one by name, in the direction it lies", () => {
    const three = nextAskView(NO_ASKS, [ask("a"), ask("b"), ask("c")], false);
    const last = showAsk(three, "c");
    expect(last).toMatchObject({ shown: "c", position: 2, direction: 1 });
    expect(showAsk(last, "a").direction).toBe(-1);
    expect(showAsk(three, "nope")).toBe(three);
  });
});

describe("news", () => {
  const snapshot = (change: Partial<DeckSnapshot> = {}): DeckSnapshot => ({
    agents: [],
    threads: [],
    tasks: [],
    watches: [],
    queue: [],
    ...change,
  });

  it("tells what finished, came back, ended, broke and turned green", () => {
    const before = snapshot({
      agents: [{ id: "1", name: "Links", state: "live" }],
      threads: [{ id: "2", name: "Press kit", state: "ask" }],
      tasks: [{ id: "3", name: "Dev server" }],
      watches: [
        { id: "4", name: "#48", failing: 0, passed: false },
        { id: "5", name: "#51", failing: 0, passed: false },
      ],
    });
    const after = snapshot({
      agents: [{ id: "1", name: "Links", state: "done" }],
      threads: [{ id: "2", name: "Press kit", state: "done" }],
      watches: [
        { id: "4", name: "#48", failing: 1, passed: false },
        { id: "5", name: "#51", failing: 0, passed: true },
      ],
    });
    expect(deckNews(before, after).map((news) => news.text)).toEqual([
      "Links finished",
      "Press kit came back",
      "Dev server ended",
      "A check failed on #48",
      "#51 is green",
    ]);
  });

  it("says nothing about what was already so when the chat was opened", () => {
    const after = snapshot({
      agents: [{ id: "1", name: "Links", state: "done" }],
      watches: [{ id: "4", name: "#48", failing: 2, passed: true }],
    });
    expect(deckNews(snapshot(), after)).toEqual([]);
  });

  it("bumps the chip something came to", () => {
    const working = snapshot({ threads: [{ id: "2", name: "Press kit", state: "live" }] });
    const asking = snapshot({
      threads: [{ id: "2", name: "Press kit", state: "ask" }],
      queue: ["q1"],
    });
    expect([...bumpedKinds(working, asking)].toSorted()).toEqual(["queue", "threads"]);
    expect(bumpedKinds(asking, asking).size).toBe(0);
  });
});

describe("words", () => {
  it("counts agents and chats", () => {
    expect(agentsLabel(2, 3)).toBe("2 of 3 agents");
    expect(agentsLabel(3, 3)).toBe("3 agents");
    expect(agentsLabel(0, 1)).toBe("1 agent done");
    expect(threadsDetail({ asking: 1, working: 1, failed: 0, returned: 1 })).toBe(
      "1 needs you · 1 working · 1 returned",
    );
    expect(threadsDetail({ asking: 2, working: 0, failed: 0, returned: 0 })).toBe("2 need you");
  });

  it("reads a plan's steps from its list", () => {
    expect(planSteps("# T\n\n1. **Rebuild** the header\n2) Use `cards`\n\n- not this")).toEqual([
      "Rebuild the header",
      "Use cards",
    ]);
    expect(planSteps("- [ ] One\n- [Two](x)\n  - nested")).toEqual(["One", "Two"]);
    expect(planSteps("Just words")).toEqual([]);
  });
});

describe("fitBars", () => {
  it("leaves short pipelines alone and never hides a failure in a long one", () => {
    expect(fitBars(["ok", "run"])).toEqual(["ok", "run"]);
    const many = fitBars([...Array(60).fill("ok"), "bad", ...Array(3).fill("run")]);
    expect(many).toHaveLength(MAX_BARS);
    expect(many).toContain("bad");
  });
});

describe("dragStep", () => {
  it("moves one place past half a row, and not past the end", () => {
    expect(dragStep(16, 34, { up: 1, down: 1 })).toBe(0);
    expect(dragStep(18, 34, { up: 1, down: 1 })).toBe(1);
    expect(dragStep(-18, 34, { up: 0, down: 1 })).toBe(0);
    expect(dragStep(-18, 34, { up: 1, down: 0 })).toBe(-1);
  });
});
