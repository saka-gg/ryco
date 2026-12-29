import { describe, expect, it } from "vite-plus/test";

import type { ChangeRequestTone } from "./changeRequestBadge.ts";
import { homeChat, t } from "./homeChatFixture.ts";
import type { HomeChat } from "./homeListModel.ts";
import { chatFacts, rowNow, rowParts, rowSentence, type HomeRowFacts } from "./homeRowModel.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

const MINUTE = 60_000;
const NOW = new Date(2026, 9, 15, 14, 0).getTime();
const ago = (minutes: number) => NOW - minutes * MINUTE;

const chat = (fields: Partial<HomeChat> = {}, row: Partial<InboxThreadRow> = {}): HomeChat =>
  homeChat(
    "a",
    {
      changedAt: ago(3),
      restedAt: ago(3),
      branch: "fix/login",
      providerLabel: "Claude",
      ...fields,
    },
    { title: "Fix login", ...row },
  );
const facts = (fields: Partial<HomeRowFacts> = {}): HomeRowFacts => ({
  t,
  nowMs: NOW,
  layout: "section",
  query: "",
  nested: false,
  away: null,
  namesMachine: true,
  request: { text: null, loading: false },
  ...fields,
});
/** The line as it reads: pieces that belong together with a space, the others with a dot. */
const line = (of: HomeChat, given = facts()) =>
  rowParts(of, given).reduce(
    (text, { text: next, joined, loading }) =>
      `${text}${text === "" ? "" : joined ? " " : " · "}${loading ? "…" : next}`,
    "",
  );
const badge = (tone: ChangeRequestTone, label = "#662"): NonNullable<HomeChat["pullRequest"]> => ({
  badge: { kind: "pull-request", tone, label, accessibilityLabel: `Pull request ${label}.` },
  failing: false,
});

describe("a waiting row", () => {
  it("says the kind, how long it waits, and one line of the request", () => {
    const asks = chat({ status: "approval" });
    expect(rowNow(asks, facts())).toMatchObject({
      icon: "approval",
      label: "Approval",
      waited: "3 min",
    });
    expect(line(asks, facts({ request: { text: "bun run test", loading: false } }))).toBe(
      "ryco · bun run test",
    );
    expect(line(asks, facts({ request: { text: null, loading: true } }))).toBe("ryco · …");
    expect(line(asks)).toBe("ryco");
  });

  it("does not say that a plan is waited for, nor a wait under a minute", () => {
    expect(rowNow(chat({ status: "plan" }), facts())).toMatchObject({
      label: "Plan ready",
      waited: null,
    });
    expect(rowNow(chat({ status: "question", changedAt: ago(0.5) }), facts())!.waited).toBeNull();
  });
});

describe("a working row", () => {
  const works = chat({ status: "working", startedAt: new Date(ago(14)).toISOString() });

  it("leaves its running time to the clock", () => {
    expect(rowNow(works, facts())).toMatchObject({ label: "", startedAt: works.startedAt });
    expect(rowNow(chat({ status: "connecting" }), facts())!.label).toBe("Starting");
  });

  it("does not say again what its heading says, but when it was last heard of", () => {
    expect(rowNow(chat({ status: "working" }), facts())).toMatchObject({
      label: "3 min ago",
      tone: "plain",
      startedAt: null,
    });
    // Without a heading the word is news.
    expect(line(chat({ status: "working" }), facts({ layout: "search" }))).toBe("ryco · Working");
  });

  it("says that only something in the background goes on", () => {
    const background = { ...works, background: true };
    expect(rowNow(background, facts())!.startedAt).toBe(works.startedAt);
    expect(line(background)).toBe("ryco · In the background");
    expect(rowSentence(background, facts())).toMatch(
      /^Fix login\. Working in the background for 14 minutes\./u,
    );
  });

  it("does not count on while its machine is away", () => {
    expect(rowNow(works, facts({ away: "offline" }))).toMatchObject({
      label: "3 min ago",
      tone: "plain",
      startedAt: null,
    });
    expect(line(works, facts({ away: "offline" }))).toBe("ryco · Studio offline");
    // With all of them away the machine control says it once.
    expect(line(works, facts({ away: "offline", namesMachine: false }))).toBe("ryco");
  });

  it("says its pull request and its queue", () => {
    const busy = chat(
      { status: "working", queued: 1, pullRequest: badge("draft") },
      { followUpQueue: { label: "1 queued", title: "1 follow-up queued", held: false } },
    );
    expect(line(busy)).toBe("ryco · #662 draft · 1 queued");
  });
});

describe("a row at rest", () => {
  it("says when, and what matters of it first", () => {
    expect(line(chat({}, { pinned: true }))).toBe("ryco · Pinned · 3 min ago");
    expect(line(chat({ pullRequest: badge("merged") }))).toBe("ryco · 3 min ago · #662 merged");
    expect(line(chat(), facts({ layout: "project" }))).toBe("3 min ago");
  });

  it("says why it failed", () => {
    expect(line(chat({ status: "failed", failure: "Disk full" }))).toBe(
      "ryco · Failed 3 min ago · Disk full",
    );
    const resetAt = new Date(2026, 9, 15, 18, 0).toISOString();
    expect(line(chat({ status: "failed", limit: { resetAt } }))).toMatch(
      /^ryco · Failed 3 min ago · Usage limit reached, resets (18:00|6:00 PM)$/u,
    );
  });

  it("says a pull request's last known state, and its checks only where they are watched", () => {
    const failing = { ...badge("open"), failing: true };
    expect(line(chat({ pullRequest: failing }))).toBe("ryco · 3 min ago · #662 checks failing");
    expect(line(chat({ pullRequest: badge("open") }))).toBe("ryco · 3 min ago · #662 open");
  });

  it("says under By project what the end of the title's line says elsewhere", () => {
    const given = facts({ layout: "project" });
    expect(line(chat({ status: "approval" }), given)).toBe("Approval 3 min");
    expect(rowNow(chat({ status: "approval" }), given)).toBeNull();
  });
});

it("says everything in one sentence, also what the row leaves out", () => {
  const sentence = rowSentence(
    chat(
      {
        status: "working",
        startedAt: new Date(ago(125)).toISOString(),
        pullRequest: badge("open"),
      },
      { pinned: true, parentTitle: "Ship it" },
    ),
    facts(),
  );
  expect(sentence).toBe(
    "Fix login. Working for 2 hours 5 minutes. Pinned. Project: ryco. Branch: fix/login. Machine: Studio. Agent: Claude. Pull request #662, open, last known state. Delegated from Ship it",
  );
});

it("lists under a long press what a chat has, and nothing else", () => {
  expect(
    chatFacts(chat({ status: "approval", queued: 2, pullRequest: badge("open") }), facts()),
  ).toEqual([
    { label: "State", value: "Approval, waiting 3 min" },
    { label: "Project", value: "ryco" },
    { label: "Branch", value: "fix/login" },
    { label: "Machine", value: "Studio" },
    { label: "Agent", value: "Claude" },
    { label: "Pull request", value: "#662 open" },
    { label: "Queued", value: "2 follow-ups" },
  ]);
});
