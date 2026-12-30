import { describe, expect, it } from "vite-plus/test";

import type { ChangeRequestTone } from "./changeRequestBadge.ts";
import { homeChat, t } from "./homeChatFixture.ts";
import type { HomeChat } from "./homeListModel.ts";
import {
  chatFacts,
  rowNow,
  rowParts,
  rowSentence,
  rowTitle,
  type HomeRowFacts,
  type RowGroup,
} from "./homeRowModel.ts";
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
  group: null,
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

describe("a chat of a work group", () => {
  const group = (fields: Partial<RowGroup> = {}): RowGroup => ({
    title: "Native app",
    named: false,
    isCoordinator: false,
    spansProjects: false,
    spansMachines: false,
    ...fields,
  });
  const member = (fields: Partial<HomeRowFacts> = {}) =>
    facts({ layout: "member", nested: true, group: group(), ...fields });

  it("needs one line in its open group: what it does, or when it last did", () => {
    const rests = chat();
    expect(line(rests, member())).toBe("");
    expect(rowNow(rests, member())).toMatchObject({ label: "3 min ago", tone: "plain" });
    expect(rowNow(chat({ status: "approval" }), member())).toMatchObject({
      label: "Approval",
      waited: "3 min",
    });
    const startedAt = new Date(ago(14)).toISOString();
    expect(rowNow(chat({ status: "working", startedAt }), member())).toMatchObject({ startedAt });
  });

  it("has a second line only for what sets it apart", () => {
    expect(line(chat({ status: "failed", failure: "No space" }), member())).toBe(
      "Failed · No space",
    );
    expect(line(chat({}, { temporary: true }), member())).toBe("Temporary");
    expect(line(chat({ status: "working" }), member({ away: "offline" }))).toBe("Studio offline");
    const spread = group({ spansProjects: true, spansMachines: true });
    expect(line(chat(), member({ group: spread }))).toBe("ryco · Studio");
    // The machine once, not twice.
    expect(line(chat(), member({ group: spread, away: "offline" }))).toBe("Studio offline · ryco");
  });

  it("says of every temporary chat that it is one, in a group or not", () => {
    const brief = chat({}, { temporary: true });
    for (const layout of ["search", "section", "project"] as const) {
      expect(line(brief, facts({ layout })), layout).toContain("Temporary");
    }
  });

  it("is called Coordinator rather than by its group's title a second time", () => {
    const lead = group({ isCoordinator: true });
    expect(rowTitle(chat(), member({ group: lead }))).toBe("Fix login");
    expect(line(chat(), member({ group: lead }))).toBe("Coordinator");
    const same = member({ group: { ...lead, title: "Fix login" } });
    expect(rowTitle(chat(), same)).toBe("Coordinator");
    expect(line(chat(), same)).toBe("");
    expect(rowSentence(chat(), same)).toMatch(/^Fix login\. Coordinator\. /u);
  });

  it("marks its group next to it, and names it where the group is not listed", () => {
    const asks = chat({ status: "approval" }, { parentTitle: "Ship it" });
    expect(rowParts(asks, facts({ group: group() }))).toMatchObject([
      { text: "ryco", icon: "group" },
    ]);
    expect(line(asks, facts({ group: group({ named: true }) }))).toBe("ryco · Native app");
    // The one that gave it its title does not say that twice.
    const own = facts({ group: group({ named: true, title: "Fix login" }) });
    expect(rowParts(asks, own)).toMatchObject([{ text: "ryco", icon: "group" }]);
  });

  it("says its group to VoiceOver, and in its open group no more than the row", () => {
    const asks = chat({ status: "approval" }, { parentTitle: "Ship it" });
    expect(rowSentence(asks, member())).toBe(
      "Fix login. Approval, waiting 3 minutes. In group Native app",
    );
    expect(rowSentence(asks, facts({ group: group() }))).toContain("Project: ryco");
  });

  it("says under a long press who started it and with whom it wrote", () => {
    const labels = chatFacts(chat({}, { parentTitle: "Ship it" }), facts({ group: group() }), [
      "Icons",
      "Docs",
    ]);
    expect(labels).toEqual(
      expect.arrayContaining([
        { label: "Group", value: "Native app" },
        { label: "Started by", value: "Ship it" },
        { label: "Messages", value: "Icons, Docs" },
      ]),
    );
  });
});
