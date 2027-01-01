import "../../index.css";

import { EnvironmentId, MessageId, TurnId } from "@ryco/contracts";
import { page } from "vite-plus/test/browser";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { syncDocumentPresentationTier } from "../../lib/presentationTier";
import type { ChatImageAttachment } from "../../types";
import { ContextCompactionRow } from "./ContextCompactionRow";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { ImageChoiceCtx, SentImages, TimelineImages, type ImageChoice } from "./TimelineImages";
import { UsageLimitPauseCtx, UsageLimitRow } from "./UsageLimitRow";
import type { UsageLimitPause } from "./usageLimitBanner";

const AT = "2026-08-10T10:00:00.000Z";
const ENVIRONMENT = EnvironmentId.make("environment-local");
const PIXELS = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="10"><rect width="16" height="10" fill="teal"/></svg>',
)}`;

let mounted: Awaited<ReturnType<typeof render>> | null = null;

beforeAll(async () => {
  // The frozen phone tier keeps its own cards.
  await page.viewport(1_280, 720);
  syncDocumentPresentationTier();
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

describe("ContextCompactionRow", () => {
  type Row = Extract<MessagesTimelineRow, { kind: "context-compaction" }>;
  const row = (state: "compacting" | "compacted", summary: string | null = null): Row => ({
    kind: "context-compaction",
    id: "compaction",
    createdAt: AT,
    live: state === "compacting",
    marker: {
      id: "compaction",
      activityId: "compaction",
      createdAt: AT,
      label: "Chat compacted",
      turnId: TurnId.make("turn"),
      state,
      compaction: {
        trigger: "auto",
        tokensBefore: 184_000,
        tokensAfter: state === "compacting" ? null : 31_000,
        durationMs: null,
        keptMessages: null,
        summary,
      },
    },
  });
  const view = (value: Row, betweenTurns = false) => (
    <ContextCompactionRow
      betweenTurns={betweenTurns}
      row={value}
      timestamp="10:00"
      markdownCwd={undefined}
      environmentId={ENVIRONMENT}
    />
  );

  it("counts down once it is through, then tells both sizes and what was kept", async () => {
    mounted = await render(view(row("compacting")));
    await expect.element(page.getByRole("status")).toMatchTextContent("Compacting the chat184k");

    await mounted.rerender(view(row("compacted", "- the five changes")));
    // The live line stays up while its number runs down.
    await expect.element(page.getByRole("status")).toBeInTheDocument();
    const mark = page.getByRole("button", { name: /Chat compacted\s*184k to 31k tokens/ });
    await expect.element(mark).toHaveAttribute("aria-expanded", "false");
    await mark.click();
    await expect.element(page.getByText("the five changes")).toBeVisible();
  });

  it("only tells the sizes of one without a summary", async () => {
    mounted = await render(view(row("compacted")));
    await expect.element(page.getByText("184k to 31k tokens")).toBeVisible();
    expect(document.querySelector("[data-context-compaction] button")).toBeNull();
  });

  it("keeps its room inside itself, so it folds away with its turn", async () => {
    const room = () =>
      getComputedStyle(document.querySelector("[data-context-compaction]")!).paddingBottom;
    mounted = await render(view(row("compacted")));
    expect(room()).toBe("14px");
    await mounted.rerender(view(row("compacted"), true));
    expect(room()).toBe("26px");
  });
});

describe("TimelineImages", () => {
  const image = (name: string): ChatImageAttachment => ({
    type: "image",
    id: name,
    name,
    mimeType: "image/svg+xml",
    sizeBytes: 10,
    previewUrl: PIXELS,
  });
  const view = (options: {
    names: ReadonlyArray<string>;
    pending?: number;
    choice?: ImageChoice;
    onImageExpand?: (preview: { choose?: (name: string) => (() => void) | null }) => void;
  }) => (
    <ImageChoiceCtx value={options.choice ? [options.choice] : []}>
      <TimelineImages
        sources={options.names.map((name) => ({
          messageId: MessageId.make(name),
          attachments: [image(name)],
        }))}
        pendingImages={options.pending ?? 0}
        environmentId={ENVIRONMENT}
        threadId={undefined}
        onImageExpand={(options.onImageExpand ?? (() => {})) as never}
      />
    </ImageChoiceCtx>
  );
  const tiles = () => [...document.querySelectorAll<HTMLElement>(".timeline-image")];

  it("keeps a place for each image on its way, and brings the image into focus there", async () => {
    mounted = await render(view({ names: ["meadow.png"], pending: 2 }));
    expect(tiles()).toHaveLength(3);
    const waiting = tiles()[1]!.getBoundingClientRect();
    expect(tiles()[1]!.dataset.imageFocus).toBe("none");

    await mounted.rerender(view({ names: ["meadow.png", "paper.png"], pending: 1 }));
    await expect.poll(() => tiles()[1]!.dataset.imageFocus).toBe("done");
    expect(tiles()[1]!.getBoundingClientRect().toJSON()).toEqual(waiting.toJSON());
  });

  it("marks the image a question chose, and lets the opened image be chosen", async () => {
    const onPick = vi.fn();
    const onImageExpand = vi.fn();
    const labelByKey = new Map([
      ["meadow", "Meadow"],
      ["paper", "Paper"],
    ]);
    const names = ["meadow.png", "paper.png"];
    mounted = await render(
      view({ names, onImageExpand, choice: { labelByKey, picked: null, onPick } }),
    );
    await page.getByRole("button", { name: "Preview paper.png" }).click();
    await vi.waitFor(() => expect(onImageExpand).toHaveBeenCalledOnce());
    onImageExpand.mock.calls[0]![0].choose("paper.png")();
    expect(onPick).toHaveBeenCalledWith("Paper");

    // The tick is there before the pick, so it can spring in.
    const tick = tiles()[1]!.querySelector<HTMLElement>(".timeline-image-tick")!;
    expect(getComputedStyle(tick).transform).toBe("matrix(0, 0, 0, 0, 0, 0)");
    await mounted.rerender(view({ names, choice: { labelByKey, picked: "Paper", onPick: null } }));
    expect(tiles().map((tile) => tile.dataset.imageChoice)).toEqual(["passed", "picked"]);
    expect(tiles()[1]!.querySelector(".timeline-image-tick")).toBe(tick);
  });

  it("shows sent images as small tiles that open from where they are", async () => {
    const onImageExpand = vi.fn();
    mounted = await render(
      <SentImages
        messageId={MessageId.make("sent")}
        images={[image("old.png"), image("new.png")]}
        environmentId={ENVIRONMENT}
        threadId={undefined}
        onImageExpand={onImageExpand}
      />,
    );
    const tile = page.getByRole("button", { name: "Preview new.png" }).element() as HTMLElement;
    const { width, height } = tile.getBoundingClientRect();
    expect([width, height]).toEqual(window.innerWidth <= 480 ? [104, 66] : [132, 84]);
    tile.click();
    await vi.waitFor(() => expect(onImageExpand).toHaveBeenCalledOnce());
    expect(onImageExpand.mock.calls[0]![0]).toMatchObject({ index: 1, from: tile });
  });
});

describe("UsageLimitRow", () => {
  it("says why the turn stands still and runs what the reader presses", async () => {
    const run = vi.fn();
    const pause: UsageLimitPause = {
      limitId: "limit",
      quiet: false,
      provider: "Claude",
      phase: "limited",
      title: "",
      description: "",
      resetAt: null,
      resumesAtReset: false,
      error: null,
      busy: false,
      actions: [{ id: "account", label: "Continue on Work", primary: true, run }],
    } as UsageLimitPause;
    mounted = await render(
      <UsageLimitPauseCtx value={pause}>
        <UsageLimitRow />
      </UsageLimitPauseCtx>,
    );
    await expect.element(page.getByText("Claude has reached its limit.")).toBeVisible();
    await expect
      .element(page.getByText("Nobody said when it resets. Nothing is lost."))
      .toBeVisible();
    await page.getByRole("button", { name: "Continue on Work" }).click();
    expect(run).toHaveBeenCalledOnce();

    await mounted.rerender(
      <UsageLimitPauseCtx value={{ ...pause, busy: true, error: "The account is signed out." }}>
        <UsageLimitRow />
      </UsageLimitPauseCtx>,
    );
    await expect.element(page.getByRole("button", { name: "Continue on Work" })).toBeDisabled();
    await expect.element(page.getByRole("alert")).toMatchTextContent("The account is signed out.");
  });
});
