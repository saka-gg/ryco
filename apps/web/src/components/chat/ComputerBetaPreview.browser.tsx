import "../../index.css";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import type { ComputerBetaState, ComputerBetaUpdate, DesktopBridge } from "@ryco/contracts";
import { ComputerBetaPreview } from "./ComputerBetaPreview";
function Preview() {
  const containerRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={containerRef}
      data-testid="chat"
      className="relative"
      style={{ width: 760, height: 600 }}
    >
      <ComputerBetaPreview
        threadId="thread"
        containerRef={containerRef}
        composerRef={composerRef}
      />
      <div ref={composerRef} className="absolute inset-x-0 bottom-0" style={{ height: 80 }} />
    </div>
  );
}
const previous = window.desktopBridge;
afterEach(() => {
  if (previous) window.desktopBridge = previous;
  else delete window.desktopBridge;
});
function fixture(autoPreview = true, turnId = "turn") {
  let state: ComputerBetaState = {
    supported: true,
    preferences: { defaultEnabled: false, autoPreview, previewSize: "compact", cursorColor: null },
    permissions: {
      platform: "macos",
      supported: true,
      enabled: false,
      status: "ready",
      shortcut: null,
      accessibilityPermission: "granted",
      inputMonitoringPermission: "granted",
      screenRecordingPermission: "granted",
      message: null,
      appDisplayName: "Ryco",
    },
    inputMonitorReady: true,
    setup: { missing: [], escapeStop: true, staleGrant: false },
    approvedApps: [],
    error: null,
  };
  const listeners = new Set<(event: ComputerBetaUpdate) => void>();
  const setPreview = vi.fn(async () => {});
  const stopTask = vi.fn(async () => {});
  const setup = vi.fn(async () => state);
  const prepare = vi.fn(async () => null);
  const getHistory = vi.fn(async () => ({
    entries: [],
    nextCursor: null,
    truncated: false,
    status: "available" as const,
  }));
  const setPreferences = vi.fn(async (preferences: ComputerBetaState["preferences"]) => {
    state = { ...state, preferences };
    return state;
  });
  window.desktopBridge = {
    computerBeta: {
      getState: async () => state,
      checkPermissions: async () => state,
      setPreferences,
      setup,
      prepare,
      setPreview,
      stopTask,
      getHistory,
      onUpdate: (listener: (event: ComputerBetaUpdate) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  } as unknown as DesktopBridge;
  const send = (event: ComputerBetaUpdate) => {
    for (const listener of listeners) listener(event);
  };
  const target = (targetId = "cua:100:200") => {
    const target = { threadId: "thread", turnId, targetId, label: "Calculator" };
    state = { ...state, targets: [target] };
    send({ type: "target", ...target });
  };
  const frame = (targetId = "cua:100:200") =>
    send({
      type: "frame",
      threadId: "thread",
      turnId,
      targetId,
      sequence: 1,
      mimeType: "image/png",
      bytes: Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
        ),
        (c) => c.charCodeAt(0),
      ),
    });
  return { target, frame, send, setPreview, stopTask, setup, prepare, setPreferences, getHistory };
}
it("keeps preview close separate from Stop, clears replacement pixels and rejects retired frames", async () => {
  const f = fixture();
  const view = await render(
    <div className="relative h-[700px] w-[1000px]">
      <Preview />
    </div>,
  );
  f.target();
  f.frame();
  await expect.element(view.getByRole("img")).toBeVisible();
  await vi.waitFor(() => expect(f.setPreview).toHaveBeenLastCalledWith("thread", true));
  await view.getByRole("button", { name: "Hide preview" }).click();
  await expect.element(view.getByRole("button", { name: "Show Computer" })).toBeVisible();
  await vi.waitFor(() => expect(f.setPreview).toHaveBeenLastCalledWith("thread", false));
  expect(f.stopTask).not.toHaveBeenCalled();
  await view.getByRole("button", { name: "Show Computer" }).click();
  f.target("cua:100:201");
  await expect.element(view.getByRole("img")).not.toBeInTheDocument();
  f.frame("cua:100:201");
  await expect.element(view.getByRole("img")).toBeVisible();
  await view.getByRole("button", { name: "Stop", exact: true }).click();
  expect(f.stopTask).toHaveBeenCalledWith("thread");
  f.send({ type: "ended", threadId: "thread", turnId: "turn" });
  f.frame("cua:100:201");
  await expect
    .element(view.getByRole("region", { name: "Computer preview" }))
    .not.toBeInTheDocument();
});
it("does not show another thread's pixels and respects automatic-preview preference", async () => {
  const f = fixture(false);
  const view = await render(<Preview />);
  await vi.waitFor(() => expect(f.setPreview).toHaveBeenCalled());
  f.send({
    type: "target",
    threadId: "other",
    turnId: "other-turn",
    targetId: "private",
    label: "Other",
  });
  await expect
    .element(view.getByRole("region", { name: "Computer preview" }))
    .not.toBeInTheDocument();
  f.target();
  await expect.element(view.getByRole("button", { name: "Show Computer" })).toBeVisible();
  expect(f.stopTask).not.toHaveBeenCalled();
});
it("restores hidden and expanded presentation when returning to an active task", async () => {
  const f = fixture(true, "remount-turn");
  const first = await render(<Preview />);
  f.target();
  await first.getByRole("button", { name: "Expand preview" }).click();
  await first.getByRole("button", { name: "Hide preview" }).click();
  await first.unmount();
  const second = await render(<Preview />);
  await expect.element(second.getByRole("button", { name: "Show Computer" })).toBeVisible();
  await vi.waitFor(() => expect(f.setPreview).toHaveBeenLastCalledWith("thread", false));
  await second.getByRole("button", { name: "Show Computer" }).click();
  await expect.element(second.getByRole("button", { name: "Compact preview" })).toBeVisible();
  expect(f.stopTask).not.toHaveBeenCalled();
  f.send({ type: "ended", threadId: "thread", turnId: "remount-turn" });
});

it("fits the frame edge to edge, moves and resizes inside the chat and keeps the composer clear", async () => {
  const f = fixture(true, "floating-turn");
  const view = await render(<Preview />);
  f.target();
  f.frame();
  const preview = view.getByRole("region", { name: "Computer preview" });
  await expect.element(preview).toBeVisible();
  const controls = view.getByRole("button", { name: "Hide preview" }).element().parentElement!;
  const move = view.getByRole("button", { name: "Move preview" });
  await move.hover();
  await vi.waitFor(() => expect(getComputedStyle(controls).opacity).toBe("1"));
  await view.getByTestId("chat").hover({ position: { x: 20, y: 20 } });
  // Touch emulation in another browser test can leave Chromium reporting
  // hover: none. Keep the controls reachable on those devices.
  const restingOpacity = window.matchMedia("(hover: hover)").matches ? "0" : "1";
  await vi.waitFor(() => expect(getComputedStyle(controls).opacity).toBe(restingOpacity));
  const rect = () => preview.element().getBoundingClientRect();
  const chat = view.getByTestId("chat").element();
  const bounds = () => chat.getBoundingClientRect();
  await vi.waitFor(() => expect(rect().width).toBe(rect().height));
  expect(view.getByRole("img").element().getBoundingClientRect().toJSON()).toEqual(rect().toJSON());
  const before = rect();
  const drag = (element: Element, x: number, y: number) => {
    for (const [type, clientX, clientY] of [
      ["pointerdown", 0, 0],
      ["pointermove", x, y],
      ["pointerup", x, y],
    ] as const) {
      element.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerId: 23, clientX, clientY }),
      );
    }
  };
  drag(view.getByRole("button", { name: "Move preview" }).element(), -140, 50);
  await vi.waitFor(() => expect(rect().left).toBe(before.left - 140));
  expect(rect().top).toBe(before.top + 50);
  drag(
    view.getByRole("separator", { name: "Resize from the bottom right edge" }).element(),
    70,
    70,
  );
  await vi.waitFor(() => expect(rect().width).toBe(before.width + 70));
  expect(rect().height).toBe(before.height + 70);
  drag(view.getByRole("button", { name: "Move preview" }).element(), 900, 900);
  await vi.waitFor(() => expect(rect().right).toBe(bounds().right - 12));
  expect(rect().bottom).toBe(bounds().bottom - 80 - 12);
  await view.getByRole("button", { name: "Hide preview" }).click();
  await view.getByRole("button", { name: "Show Computer" }).click();
  await vi.waitFor(() => expect(rect().width).toBe(before.width + 70));
  expect(rect().right).toBe(bounds().right - 12);
  if (chat instanceof HTMLElement) chat.style.width = "270px";
  await vi.waitFor(() => expect(rect().right).toBeLessThanOrEqual(bounds().left + 270));
  expect(f.stopTask).not.toHaveBeenCalled();
  await view.unmount();
});
