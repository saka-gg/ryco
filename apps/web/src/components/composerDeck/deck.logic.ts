// FILE: deck.logic.ts
// Purpose: The deck's rules without its looks: how finished work leaves the line, in which order
//          what needs the reader is asked, and what is worth a word at the line's right end.
// Layer: Composer
// Exports: batches, ask order and choice, news, check states, chip wording

export type DeckKind = "goal" | "origin" | "agents" | "threads" | "watch" | "tasks" | "queue";
export type DeckPanelId = DeckKind | "log" | "all";

export const plural = (count: number, one: string): string =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

/* ---- finished work stays until all of its kind are done, then leaves together ---- */

export const LINGER_MS = 4_200;

export interface Batch {
  /** Everything that ran since the chip was last empty, in the order it appeared. */
  readonly ids: ReadonlyArray<string>;
  /** When the last of them finished; null while one still runs. */
  readonly doneAt: number | null;
}

export const EMPTY_BATCH: Batch = { ids: [], doneAt: null };

/**
 * `known`: everything that exists, in order. `live`: what still runs, waits or failed. `held`: the
 * reader has it open, so nothing leaves under their eyes.
 */
export function nextBatch(
  batch: Batch,
  input: {
    readonly known: ReadonlyArray<string>;
    readonly live: ReadonlySet<string>;
    readonly held: boolean;
    readonly now: number;
  },
): Batch {
  const before = new Set(batch.ids);
  const kept = batch.ids.filter((id) => input.known.includes(id));
  const ids = [...kept, ...input.known.filter((id) => input.live.has(id) && !before.has(id))];
  if (ids.length === 0) return batch.ids.length === 0 ? batch : EMPTY_BATCH;
  const running = ids.some((id) => input.live.has(id));
  const doneAt = running ? null : (batch.doneAt ?? input.now);
  if (doneAt !== null && !input.held && input.now - doneAt >= LINGER_MS) return EMPTY_BATCH;
  if (
    doneAt === batch.doneAt &&
    ids.length === batch.ids.length &&
    ids.every((id, index) => id === batch.ids[index])
  ) {
    return batch;
  }
  return { ids, doneAt };
}

/* ---- what needs the reader, one at a time ---- */

export interface AskEntry {
  readonly id: string;
  /** Something waits for it. The others can wait themselves. */
  readonly blocking: boolean;
}

/** Those already in line keep their place; a new one that blocks goes before what can wait. */
export function mergeAskOrder(
  previous: ReadonlyArray<string>,
  asks: ReadonlyArray<AskEntry>,
): ReadonlyArray<string> {
  const byId = new Map(asks.map((ask) => [ask.id, ask]));
  const order = previous.filter((id) => byId.has(id));
  for (const ask of asks) {
    if (order.includes(ask.id)) continue;
    const firstSoft = ask.blocking ? order.findIndex((id) => !byId.get(id)!.blocking) : -1;
    if (firstSoft === -1) order.push(ask.id);
    else order.splice(firstSoft, 0, ask.id);
  }
  return order.length === previous.length && order.every((id, index) => id === previous[index])
    ? previous
    : order;
}

export interface AskView {
  readonly order: ReadonlyArray<string>;
  readonly shown: string | null;
  /** The shown one's place, so its neighbour takes over once it is answered. */
  readonly position: number;
  /** Which way the shown one slid in: 1 from the right, -1 from the left. */
  readonly direction: 1 | -1;
}

export const NO_ASKS: AskView = { order: [], shown: null, position: 0, direction: 1 };

/**
 * The one in view stays put; new ones line up behind it. Only something that blocks may take the
 * place of what can wait, and never while the reader is on it (`held`).
 */
export function nextAskView(view: AskView, asks: ReadonlyArray<AskEntry>, held: boolean): AskView {
  const order = mergeAskOrder(view.order, asks);
  const blocking = new Set(asks.filter((ask) => ask.blocking).map((ask) => ask.id));
  let { shown, direction } = view;
  if (shown === null || !order.includes(shown)) {
    shown = order[Math.min(view.position, order.length - 1)] ?? null;
    direction = 1;
  } else if (!held && !blocking.has(shown)) {
    const arrived = order.find((id) => blocking.has(id) && !view.order.includes(id));
    if (arrived !== undefined) {
      shown = arrived;
      direction = 1;
    }
  }
  const position = shown === null ? 0 : order.indexOf(shown);
  if (order === view.order && shown === view.shown && position === view.position) return view;
  return { order, shown, position, direction };
}

/** The next one either way, round and round. */
export function turnAskView(view: AskView, step: 1 | -1): AskView {
  const count = view.order.length;
  if (count < 2) return view;
  const position = (view.position + step + count) % count;
  return { ...view, position, shown: view.order[position]!, direction: step };
}

export function showAsk(view: AskView, id: string): AskView {
  const position = view.order.indexOf(id);
  if (position === -1 || id === view.shown) return view;
  return { ...view, position, shown: id, direction: position >= view.position ? 1 : -1 };
}

/* ---- checks ---- */

export type BarState = "run" | "ok" | "am" | "bad" | "wait";

/** A pull request's checks in counts, for its row and its chip. */
export interface CheckProgress {
  readonly states: ReadonlyArray<BarState>;
  readonly passed: number;
}

export const checkProgress = (states: ReadonlyArray<BarState>): CheckProgress => ({
  states,
  passed: states.filter((state) => state === "ok").length,
});

/** More checks than fit are told by share, so a bar never grows with the size of a pipeline. */
export const MAX_BARS = 12;

export function fitBars(states: ReadonlyArray<BarState>): ReadonlyArray<BarState> {
  if (states.length <= MAX_BARS) return states;
  const rank: Record<BarState, number> = { bad: 4, am: 3, run: 2, wait: 1, ok: 0 };
  const sorted = [...states].sort((a, b) => ORDER_OF[a] - ORDER_OF[b]);
  return Array.from({ length: MAX_BARS }, (_, index) => {
    const from = Math.floor((index * sorted.length) / MAX_BARS);
    const to = Math.max(from + 1, Math.floor(((index + 1) * sorted.length) / MAX_BARS));
    // A failure among many stays visible.
    return sorted
      .slice(from, to)
      .reduce((worst, state) => (rank[state] > rank[worst] ? state : worst));
  });
}

const ORDER_OF: Record<BarState, number> = { ok: 0, bad: 1, am: 2, run: 3, wait: 4 };

/* ---- news ---- */

interface NewsSubject {
  readonly id: string;
  readonly name: string;
}

export interface DeckSnapshot {
  readonly agents: ReadonlyArray<NewsSubject & { readonly state: "live" | "done" | "failed" }>;
  readonly threads: ReadonlyArray<
    NewsSubject & { readonly state: "live" | "ask" | "done" | "failed" }
  >;
  readonly tasks: ReadonlyArray<NewsSubject>;
  readonly watches: ReadonlyArray<
    NewsSubject & { readonly failing: number; readonly passed: boolean }
  >;
  readonly queue: ReadonlyArray<string>;
}

export interface DeckNews {
  readonly kind: DeckKind;
  readonly text: string;
  readonly tone: "good" | "bad";
}

/** What happened between two looks at the thread, the last of it last. */
export function deckNews(before: DeckSnapshot, after: DeckSnapshot): ReadonlyArray<DeckNews> {
  const news: DeckNews[] = [];
  const was = <T extends NewsSubject>(list: ReadonlyArray<T>, id: string) =>
    list.find((item) => item.id === id);
  for (const agent of after.agents) {
    if (was(before.agents, agent.id)?.state !== "live" || agent.state === "live") continue;
    const failed = agent.state === "failed";
    news.push({
      kind: "agents",
      text: `${agent.name} ${failed ? "failed" : "finished"}`,
      tone: failed ? "bad" : "good",
    });
  }
  for (const thread of after.threads) {
    const earlier = was(before.threads, thread.id)?.state;
    if (earlier !== "live" && earlier !== "ask") continue;
    if (thread.state === "done") {
      news.push({ kind: "threads", text: `${thread.name} came back`, tone: "good" });
    } else if (thread.state === "failed") {
      news.push({ kind: "threads", text: `${thread.name} failed`, tone: "bad" });
    }
  }
  for (const task of before.tasks) {
    if (was(after.tasks, task.id)) continue;
    news.push({ kind: "tasks", text: `${task.name} ended`, tone: "good" });
  }
  for (const watch of after.watches) {
    const earlier = was(before.watches, watch.id);
    if (!earlier) continue;
    if (watch.failing > earlier.failing) {
      news.push({ kind: "watch", text: `A check failed on ${watch.name}`, tone: "bad" });
    } else if (watch.passed && !earlier.passed) {
      news.push({ kind: "watch", text: `${watch.name} is green`, tone: "good" });
    }
  }
  return news;
}

/** Chips that jump a little: something came to them, or something of theirs changed. */
export function bumpedKinds(before: DeckSnapshot, after: DeckSnapshot): ReadonlySet<DeckKind> {
  const bumped = new Set<DeckKind>(deckNews(before, after).map((news) => news.kind));
  const grew = (old: ReadonlyArray<{ readonly id: string }>, now: ReadonlyArray<{ id: string }>) =>
    now.some((item) => !old.some((other) => other.id === item.id));
  if (grew(before.agents, after.agents)) bumped.add("agents");
  if (grew(before.threads, after.threads)) bumped.add("threads");
  if (grew(before.tasks, after.tasks)) bumped.add("tasks");
  if (grew(before.watches, after.watches)) bumped.add("watch");
  if (after.queue.some((id) => !before.queue.includes(id))) bumped.add("queue");
  const asked = after.threads.some(
    (thread) =>
      thread.state === "ask" &&
      before.threads.find((other) => other.id === thread.id)?.state === "live",
  );
  if (asked) bumped.add("threads");
  return bumped;
}

/* ---- chip wording ---- */

export function agentsLabel(live: number, total: number): string {
  if (live === 0) return `${plural(total, "agent")} done`;
  return live < total ? `${live} of ${plural(total, "agent")}` : plural(total, "agent");
}

export function threadsDetail(counts: {
  readonly asking: number;
  readonly working: number;
  readonly failed: number;
  readonly returned: number;
}): string {
  return [
    counts.asking > 0 && `${counts.asking} ${counts.asking === 1 ? "needs" : "need"} you`,
    counts.working > 0 && `${counts.working} working`,
    counts.failed > 0 && `${counts.failed} failed`,
    counts.returned > 0 && `${counts.returned} returned`,
  ]
    .filter((part) => part !== false)
    .join(" · ");
}

/** The steps of a plan, from its list items: numbered ones when it has them, else the bullets. */
export function planSteps(markdown: string): ReadonlyArray<string> {
  const items = (pattern: RegExp) =>
    [...markdown.matchAll(pattern)].map((match) =>
      match[1]!
        .replaceAll(/\*\*|__|`/gu, "")
        .replaceAll(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
        .trim(),
    );
  const numbered = items(/^\d+[.)]\s+(.+)$/gmu);
  return numbered.length > 0 ? numbered : items(/^[-*+]\s+(?:\[[ x]\]\s+)?(.+)$/gmu);
}

/** Where a dragged row lands: how many places it moved, by how far the pointer went. */
export function dragStep(
  distance: number,
  rowHeight: number,
  room: { readonly up: number; readonly down: number },
): -1 | 0 | 1 {
  if (distance > rowHeight / 2 && room.down > 0) return 1;
  if (distance < -rowHeight / 2 && room.up > 0) return -1;
  return 0;
}
