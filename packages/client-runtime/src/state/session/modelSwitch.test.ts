import {
  ContextHandoffId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
} from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ChatMessage } from "../threads/types.ts";
import type { ContextHandoffTimelineEntry } from "./contextHandoff.ts";
import {
  deriveModelSwitchEntries,
  describeModelSwitch,
  type ModelSwitchCatalogProvider,
} from "./modelSwitch.ts";
import { deriveTimelineEntries } from "./session-logic.ts";
import { createTimelineEntryIndex } from "./timeline-index.ts";

const claude = ProviderInstanceId.make("claude");
const codex = ProviderInstanceId.make("codex");

function selection(
  model: string,
  effort?: string,
  extra: Record<string, string | boolean> = {},
  instanceId = claude,
): ModelSelection {
  const options = Object.entries({
    ...(effort === undefined ? {} : { effort }),
    ...extra,
  }).map(([id, value]) => ({ id, value }));
  return { instanceId, model, ...(options.length > 0 ? { options } : {}) };
}

let clock = 0;
function user(id: string, modelSelection?: ModelSelection): ChatMessage {
  clock += 1;
  return {
    id: MessageId.make(id),
    role: "user",
    text: id,
    streaming: false,
    createdAt: `2026-12-01T00:00:${String(clock).padStart(2, "0")}.000Z`,
    ...(modelSelection === undefined ? {} : { modelSelection }),
  };
}

function reply(id: string): ChatMessage {
  clock += 1;
  return {
    id: MessageId.make(id),
    role: "assistant",
    text: id,
    streaming: false,
    createdAt: `2026-12-01T00:00:${String(clock).padStart(2, "0")}.000Z`,
  };
}

const effortDescriptor = {
  id: "effort",
  label: "Effort",
  type: "select",
  options: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
    { id: "ultrathink", label: "Ultrathink" },
  ],
  promptInjectedValues: ["ultrathink"],
} as const;

const catalog: ReadonlyArray<ModelSwitchCatalogProvider> = [
  {
    instanceId: claude,
    models: [
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        shortName: "Opus 5.5",
        capabilities: {
          optionDescriptors: [effortDescriptor, { id: "fastMode", label: "Fast", type: "boolean" }],
        },
      },
      {
        slug: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        shortName: "Sonnet 5.5",
        capabilities: { optionDescriptors: [effortDescriptor] },
      },
      { slug: "plain", name: "Plain", capabilities: null },
    ],
  },
];

const describe_ = (from: ModelSelection, to: ModelSelection) =>
  describeModelSwitch({ from, to }, catalog)?.label ?? null;

describe("deriveModelSwitchEntries", () => {
  it("anchors each change to the user message it took effect with, chaining through replies", () => {
    const first = user("first", selection("claude-opus-5-5", "low"));
    const second = user("second", selection("claude-opus-5-5", "high"));
    const third = user("third", selection("claude-sonnet-5-5", "high"));
    const entries = deriveModelSwitchEntries([first, reply("a"), second, reply("b"), third]);
    expect(entries.map((entry) => [entry.targetMessageId, entry.from, entry.to])).toEqual([
      [second.id, first.modelSelection, second.modelSelection],
      [third.id, second.modelSelection, third.modelSelection],
    ]);
    expect(entries[0]).toMatchObject({ id: "model-switch:second", createdAt: second.createdAt });
  });

  it("shows nothing for the first message, an unchanged selection or another provider instance", () => {
    expect(deriveModelSwitchEntries([user("only", selection("claude-opus-5-5"))])).toEqual([]);
    expect(
      deriveModelSwitchEntries([
        user("a", selection("claude-opus-5-5", "high")),
        user("b", selection("claude-opus-5-5", "high")),
        // The context handoff divider shows a switch of instance.
        user("c", selection("gpt-6", "high", {}, codex)),
      ]),
    ).toEqual([]);
  });

  it("skips messages that recorded no selection: steers, wakes and older nodes", () => {
    const first = user("first", selection("claude-opus-5-5"));
    const steer: ChatMessage = { ...user("steer"), dispatchMode: "steer" };
    const last = user("last", selection("claude-sonnet-5-5"));
    const entries = deriveModelSwitchEntries([first, steer, user("legacy"), last]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ targetMessageId: last.id, from: first.modelSelection });
  });

  it("keeps an unchanged entry identical across rebuilds", () => {
    const messages = [
      user("first", selection("claude-opus-5-5")),
      user("second", selection("claude-sonnet-5-5")),
    ];
    const before = deriveModelSwitchEntries(messages);
    const previous = (messageId: MessageId) =>
      before.find((entry) => entry.targetMessageId === messageId);
    // A snapshot reload decodes new but equal selections.
    const reloaded = [
      user("first", selection("claude-opus-5-5")),
      user("second", selection("claude-sonnet-5-5")),
    ].map((message, index) => Object.assign(message, { createdAt: messages[index]!.createdAt }));
    expect(deriveModelSwitchEntries(reloaded, previous)[0]).toBe(before[0]);
  });
});

describe("describeModelSwitch", () => {
  it("shows only what changed", () => {
    expect(describe_(selection("claude-opus-5-5"), selection("claude-sonnet-5-5"))).toBe(
      "Opus 5.5 → Sonnet 5.5",
    );
    expect(
      describe_(selection("claude-opus-5-5", "low"), selection("claude-opus-5-5", "high")),
    ).toBe("Low → High");
    expect(
      describe_(selection("claude-opus-5-5", "high"), selection("claude-sonnet-5-5", "medium")),
    ).toEqual("Opus 5.5 High → Sonnet 5.5 Medium");
    expect(
      describeModelSwitch(
        { from: selection("claude-opus-5-5", "low"), to: selection("claude-opus-5-5", "high") },
        catalog,
      ),
    ).toEqual({ from: "Low", to: "High", label: "Low → High" });
  });

  it("reads an unset effort as the model's default", () => {
    expect(describe_(selection("claude-opus-5-5"), selection("claude-opus-5-5", "high"))).toBe(
      "Medium → High",
    );
    expect(describe_(selection("claude-opus-5-5"), selection("claude-opus-5-5", "medium"))).toBe(
      null,
    );
  });

  it("hides changes no one can see", () => {
    expect(
      describe_(
        selection("claude-opus-5-5"),
        selection("claude-opus-5-5", undefined, { fastMode: true }),
      ),
    ).toBe(null);
    // A cataloged model without an effort control ignores stale effort options.
    expect(describe_(selection("plain", "low"), selection("plain", "high"))).toBe(null);
    // An effort the model no longer offers reads as its default, like the composer's dial.
    expect(
      describe_(selection("claude-opus-5-5", "medium"), selection("claude-opus-5-5", "retired")),
    ).toBe(null);
    // Another provider instance is the context handoff's to show.
    expect(describe_(selection("claude-opus-5-5"), selection("gpt-6", undefined, {}, codex))).toBe(
      null,
    );
  });

  it("falls back to slugs and stated efforts without a catalog entry", () => {
    expect(describeModelSwitch({ from: selection("a"), to: selection("b") }, [])?.label).toBe(
      "a → b",
    );
    expect(
      describeModelSwitch(
        {
          from: selection("gpt", undefined, { reasoningEffort: "low" }, codex),
          to: selection("gpt", undefined, { reasoningEffort: "xhigh" }, codex),
        },
        [],
      )?.label,
    ).toBe("Low → Xhigh");
    // Without a catalog an unset effort has no known default.
    expect(
      describeModelSwitch({ from: selection("gpt"), to: selection("gpt", "high") }, []),
    ).toBeNull();
  });
});

describe("model switches in the timeline", () => {
  it("sit right above their message, after a context handoff anchored there", () => {
    const first = user("first", selection("claude-opus-5-5"));
    const answer = reply("answer");
    const second = user("second", selection("claude-sonnet-5-5"));
    const endpoint = {
      providerInstanceId: claude,
      driverKind: ProviderDriverKind.make("claudeAgent"),
      modelSlug: "claude-opus-5-5",
    };
    // A relocation keeps its provider instance, so a model change can come with it.
    const handoff: ContextHandoffTimelineEntry = {
      id: "context-handoff:h",
      activityId: "h",
      handoffId: ContextHandoffId.make("h"),
      createdAt: second.createdAt,
      turnId: null,
      status: "consumed",
      reason: "cwd-relocation",
      targetMessageId: second.id,
      targetTurnId: null,
      sources: [endpoint],
      target: endpoint,
    };
    const sources = {
      messages: [first, answer, second],
      proposedPlans: [],
      workEntries: [],
      contextCompactionEntries: [],
      contextHandoffEntries: [handoff],
      forkOriginEntries: [],
      userInputExchangeEntries: [],
    };
    const expected = [
      "message:first",
      "message:answer",
      "context-handoff:context-handoff:h",
      "model-switch:model-switch:second",
      "message:second",
    ];
    const index = createTimelineEntryIndex();
    const indexed = index.update(sources);
    expect(indexed.map((entry) => `${entry.kind}:${entry.id}`)).toEqual(expected);
    expect(
      deriveTimelineEntries([first, answer, second], [], [], [], [handoff]).map(
        (entry) => `${entry.kind}:${entry.id}`,
      ),
    ).toEqual(expected);

    // A streamed reply rebuilds the timeline; the divider keeps its identity.
    const streamed = index.update({
      ...sources,
      messages: [first, { ...answer, text: "answer, streamed" }, second],
    });
    expect(streamed[3]).toBe(indexed[3]);
  });
});
