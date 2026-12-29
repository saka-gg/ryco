import "../../index.css";

// A steer landing in a running turn, on the real timeline (real LegendList, real CSS): the
// steered message joins the turn instead of restarting it.

import { EnvironmentId, MessageId, TurnId } from "@ryco/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { createRef, type RefObject } from "react";
import { page } from "vite-plus/test/browser";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { __resetThemeControllerForTests } from "../../hooks/useTheme";
import { syncDocumentPresentationTier } from "../../lib/presentationTier";
import type { deriveTimelineEntries } from "../../session-logic";
import { useTierOverrideStore } from "../../tierOverrideStore";
import { MessagesTimeline } from "./MessagesTimeline";

type TimelineEntries = ReturnType<typeof deriveTimelineEntries>;
type TimelineEntry = TimelineEntries[number];

const ENVIRONMENT = EnvironmentId.make("environment-local");
const THREAD_KEY = "environment-local:steer-thread";
const TURN = TurnId.make("steer-turn");
const NO_TURN_DIFFS = new Map();
const NO_REVERT_COUNTS = new Map();
const noop = () => {};

/**
 * Set to a directory under apps/web to keep a screenshot of each stage, for example
 * `VITE_RYCO_STEER_SHOTS=$PWD/.vitest/steer-shots`. The waits below exist only for the shots.
 */
const SHOTS_DIR: string | undefined = import.meta.env.VITE_RYCO_STEER_SHOTS;

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
async function frames(count: number): Promise<void> {
  for (let frame = 0; frame < count; frame += 1) await nextFrame();
}

const STARTED_AT = Date.now() - 14_000;
const at = (second: number) => new Date(STARTED_AT + second * 1000).toISOString();

function message(
  id: string,
  role: "user" | "assistant",
  text: string,
  second: number,
  extra: Partial<Extract<TimelineEntry, { kind: "message" }>["message"]> = {},
): TimelineEntry {
  return {
    id,
    kind: "message",
    createdAt: at(second),
    message: {
      id: MessageId.make(id),
      role,
      text,
      turnId: TURN,
      createdAt: at(second),
      completedAt: at(second),
      streaming: false,
      ...extra,
    },
  };
}

function command(id: string, text: string, second: number, completed = true): TimelineEntry {
  return {
    id,
    kind: "work",
    createdAt: at(second),
    entry: {
      id,
      createdAt: at(second),
      label: "Ran command",
      command: text,
      completed,
      tone: "tool",
      itemType: "command_execution",
      turnId: TURN,
    },
  };
}

const BEFORE_STEER: TimelineEntries = [
  message(
    "prompt",
    "user",
    "Add retry with backoff to the sync client and cover it with tests.",
    0,
  ),
  message(
    "reply-1",
    "assistant",
    "I'll start with the sync client: the retry belongs around `pushBatch`, where a dropped connection surfaces today.",
    2,
  ),
  command("read-client", "sed -n 1,160p src/sync/client.ts", 3),
  command("grep-push", 'rg -n "pushBatch" src', 4),
  message(
    "reply-2",
    "assistant",
    "The client retries nothing yet. I'm adding an exponential backoff helper and wiring it into `pushBatch`.",
    6,
  ),
  command("run-tests", "bun run test -- src/sync/client.test.ts", 7, false),
];

const STEER = message(
  "steer",
  "user",
  "Cap the backoff at 30 seconds, and don't retry on 4xx responses.",
  9,
  { dispatchMode: "steer" },
);

const AFTER_STEER: TimelineEntries = [
  ...BEFORE_STEER.slice(0, -1),
  command("run-tests", "bun run test -- src/sync/client.test.ts", 7),
  STEER,
  message(
    "reply-3",
    "assistant",
    "Got it: a 30 second ceiling, and 4xx responses fail right away. Adjusting the helper before I go on with the tests.",
    12,
    { streaming: true, completedAt: undefined },
  ),
  command("edit-backoff", "apply_patch src/sync/backoff.ts", 13, false),
];

function Timeline(props: {
  readonly entries: TimelineEntries;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly theme: "light" | "dark";
}) {
  return (
    <div style={{ width: 860, height: 620 }} className="bg-background text-foreground">
      <MessagesTimeline
        key={THREAD_KEY}
        isWorking
        activeTurnInProgress
        activeTurnId={TURN}
        activeTurnStartedAt={at(0)}
        listRef={props.listRef}
        timelineEntries={props.entries}
        turnDiffSummaryByAssistantMessageId={NO_TURN_DIFFS}
        routeThreadKey={THREAD_KEY}
        onOpenTurnDiff={noop}
        revertTurnCountByUserMessageId={NO_REVERT_COUNTS}
        onRevertUserMessage={noop}
        onUndoTurn={noop}
        isRevertingCheckpoint={false}
        onImageExpand={noop}
        activeThreadEnvironmentId={ENVIRONMENT}
        markdownCwd={undefined}
        resolvedTheme={props.theme}
        timestampFormat="24-hour"
        workspaceRoot={undefined}
        onIsAtEndChange={noop}
        liveFollowEnabled
      />
    </div>
  );
}

async function shot(name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  await page.screenshot({ path: `${SHOTS_DIR}/${name}.png` });
}

describe("a steer in the running turn", () => {
  beforeEach(async () => {
    await page.viewport(860, 620);
    useTierOverrideStore.setState({ override: "desktop" });
    syncDocumentPresentationTier();
  });

  afterEach(() => {
    localStorage.removeItem("ryco:theme");
    __resetThemeControllerForTests();
    document.documentElement.classList.remove("dark");
  });

  for (const theme of ["dark", "light"] as const) {
    it(`joins the turn it steers (${theme})`, async () => {
      localStorage.setItem("ryco:theme", theme);
      __resetThemeControllerForTests();
      document.documentElement.classList.toggle("dark", theme === "dark");
      const listRef = createRef<LegendListRef | null>();
      const steeredRow = () => document.querySelector<HTMLElement>('[data-steered-message="true"]');
      const screen = await render(
        <Timeline entries={BEFORE_STEER} listRef={listRef} theme={theme} />,
      );
      await frames(30);
      await shot(`${theme}-1-working`);
      expect(steeredRow()).toBeNull();

      await screen.rerender(
        <Timeline entries={[...BEFORE_STEER, STEER]} listRef={listRef} theme={theme} />,
      );
      // It arrived while the turn works: it plays its entrance and waits to be picked up.
      await expect.poll(() => steeredRow()?.dataset.steerPickingUp).toBe("true");
      await expect.poll(() => steeredRow()?.classList.contains("steer-enter")).toBe(true);
      expect(steeredRow()?.textContent).toContain("Cap the backoff at 30 seconds");
      expect(steeredRow()?.textContent).toContain("Picking this up at the next step");
      expect(steeredRow()?.querySelector("[data-steer-node]")).not.toBeNull();
      await shot(`${theme}-2-steer-entering`);
      // The entrance ends on its own, so a row scrolled away and back does not replay it.
      await expect
        .poll(() => steeredRow()?.classList.contains("steer-enter"), { timeout: 3_000 })
        .toBe(false);
      await shot(`${theme}-3-steer-landed`);

      await screen.rerender(<Timeline entries={AFTER_STEER} listRef={listRef} theme={theme} />);
      // The reply arrived, so the wait for it is over; the message stays in the turn.
      await expect.poll(() => steeredRow()?.dataset.steerPickingUp).toBe("false");
      if (SHOTS_DIR) await new Promise((resolve) => setTimeout(resolve, 900));
      await shot(`${theme}-4-reply-continues`);
      expect(steeredRow()?.textContent).toContain("Cap the backoff at 30 seconds");
    });
  }
});
