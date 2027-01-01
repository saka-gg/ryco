import { type MessageId, ProviderInstanceId } from "@ryco/contracts";
import { createModelCapabilities } from "@ryco/shared/model";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  readPrimaryEnvironmentDescriptor,
  writePrimaryEnvironmentDescriptor,
} from "../environments/primary";
import { useSavedEnvironmentRegistryStore } from "../environments/runtime";
import { useUiStateStore } from "../uiStateStore";
import {
  configureContextHandoffProviders,
  createSnapshotForTargetUser,
  createSnapshotWithPendingUserInput,
  findComposerProviderModelPicker,
  LOCAL_ENVIRONMENT_ID,
  mountChatView,
  NOW_ISO,
  REMOTE_ENVIRONMENT_ID,
  setupChatViewBrowserSuite,
  THREAD_ID,
  THREAD_REF,
  waitForComposerEditor,
  waitForElement,
  waitForServerConfigToApply,
  WIDE_FOOTER_VIEWPORT,
} from "./ChatView.browser.helpers";

vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

const microphone = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { phase: "idle" };
  return {
    state,
    listeners,
    to(phase: string) {
      state.phase = phase;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../speech/useComposerDictation", () => ({
  useComposerDictation: () => {
    const phase = useSyncExternalStore(
      (listener) => {
        microphone.listeners.add(listener);
        return () => void microphone.listeners.delete(listener);
      },
      () => microphone.state.phase,
    );
    return {
      snapshot: { state: { phase }, startedAt: phase === "listening" ? 1 : null },
      active: phase !== "idle",
      levels: { current: [0.4] },
      controller: {
        start: () => microphone.to("listening"),
        finish: () => microphone.to("idle"),
        cancel: () => microphone.to("idle"),
      },
    };
  },
}));

setupChatViewBrowserSuite();

const card = () => document.querySelector<HTMLElement>(".composer-low")!;
const editor = () => document.querySelector<HTMLElement>('[data-testid="composer-editor"]')!;
const button = (label: RegExp) =>
  [...card().querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
    label.test(candidate.getAttribute("aria-label") ?? ""),
  );

/** In one line or open, and no longer moving. */
const expectShape = (shape: "line" | "open") =>
  vi.waitFor(() => {
    expect(card().dataset.chatComposerCompact).toBe(String(shape === "line"));
    expect(card().dataset.moving).toBeUndefined();
  });

/** Where the controls stand, from the card's bottom left corner. */
function places() {
  const box = card().getBoundingClientRect();
  return Object.fromEntries(
    [/^Add context/, /^Runtime mode/, /^Dictate/, /^Context window/, /^Send message/].map(
      (label) => {
        const rect = button(label)!.getBoundingClientRect();
        return [
          label.source,
          [rect.left - box.left, rect.top - box.bottom, rect.width, rect.height].map(Math.round),
        ];
      },
    ),
  );
}

async function mountAtRest(
  snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-composer-shape" as MessageId,
    targetText: "composer shape",
  }),
) {
  const mounted = await mountChatView({
    viewport: WIDE_FOOTER_VIEWPORT,
    snapshot: {
      ...snapshot,
      threads: snapshot.threads.map((thread) =>
        thread.id === THREAD_ID
          ? {
              ...thread,
              modelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: "claude-sonnet-4-6",
              },
            }
          : thread,
      ),
    },
    configureFixture: (fixture) => {
      configureContextHandoffProviders(fixture);
      fixture.serverConfig = {
        ...fixture.serverConfig,
        environment: {
          ...fixture.serverConfig.environment,
          capabilities: { ...fixture.serverConfig.environment.capabilities, agentTools: true },
        },
        providers: fixture.serverConfig.providers.map((provider) => ({
          ...provider,
          models: provider.models.map((model) => ({
            ...model,
            capabilities: createModelCapabilities({
              optionDescriptors: [
                {
                  id: "reasoningEffort",
                  label: "Reasoning",
                  type: "select",
                  options: [
                    { id: "low", label: "Low" },
                    { id: "high", label: "High", isDefault: true },
                  ],
                },
              ],
            }),
          })),
        })),
      };
    },
  });
  await waitForServerConfigToApply();
  await waitForComposerEditor();
  // A chat that opens takes the keyboard; the reader gives it back.
  await vi.waitFor(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    expect(card().dataset.chatComposerCompact).toBe("true");
  });
  await expectShape("line");
  return mounted;
}

it("rests in one line with its model and its words, and opens without moving a control", async () => {
  const mounted = await mountAtRest();
  try {
    expect(card().getBoundingClientRect().height).toBeCloseTo(48, 0);
    const model = await waitForElement(findComposerProviderModelPicker, "No model picker.");
    expect(model.textContent).toContain("Sonnet 4.6");
    expect(model.textContent).toContain("High");
    expect(button(/^Tools for/)!.getBoundingClientRect().width).toBe(0);
    // The text stands between the two ends of the row.
    const text = editor().getBoundingClientRect();
    expect(text.left).toBeGreaterThanOrEqual(
      button(/^Runtime mode/)!.getBoundingClientRect().right,
    );
    expect(text.right).toBeLessThanOrEqual(button(/^Dictate/)!.getBoundingClientRect().left);

    const atRest = places();
    await userEvent.click(editor());
    await expectShape("open");
    expect(places()).toEqual(atRest);
    expect(button(/^Tools for/)!.getBoundingClientRect().width).toBe(30);
    expect(button(/^Runtime mode/)!.getBoundingClientRect().width).toBe(30);
    expect(editor().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      button(/^Dictate/)!.getBoundingClientRect().top,
    );

    editor().blur();
    await expectShape("line");
    expect(places()).toEqual(atRest);
  } finally {
    await mounted.cleanup();
  }
});

it("travels between its two shapes, and not at all with reduced motion", async () => {
  const mounted = await mountAtRest();
  try {
    editor().focus();
    await vi.waitFor(() => expect(card().dataset.moving).toBe(""));
    expect(
      card()
        .getAnimations()
        .some(
          (move) => !(move instanceof CSSTransition) && move.effect?.getTiming().duration === 420,
        ),
    ).toBe(true);
    await expectShape("open");

    document.documentElement.style.setProperty("--app-motion-duration-stack", "0ms");
    editor().blur();
    await vi.waitFor(() => expect(card().dataset.chatComposerCompact).toBe("true"));
    expect(card().dataset.moving).toBeUndefined();
    expect(card().getBoundingClientRect().height).toBeCloseTo(48, 0);
  } finally {
    document.documentElement.style.removeProperty("--app-motion-duration-stack");
    await mounted.cleanup();
  }
});

it("is open at once in a chat that opens", async () => {
  let moves = 0;
  const watch = new MutationObserver(() => void (moves += 1));
  watch.observe(document, { subtree: true, attributeFilter: ["data-moving"] });
  const mounted = await mountChatView({
    viewport: WIDE_FOOTER_VIEWPORT,
    snapshot: createSnapshotForTargetUser({
      targetMessageId: "msg-user-composer-arrival" as MessageId,
      targetText: "composer arrival",
    }),
  });
  try {
    await waitForComposerEditor();
    await expectShape("open");
    expect(document.activeElement).toBe(editor());
    expect(moves).toBe(0);
    editor().blur();
    await vi.waitFor(() => expect(moves).toBeGreaterThan(0));
    await expectShape("line");
  } finally {
    watch.disconnect();
    await mounted.cleanup();
  }
});

it("keeps access in place when the mode beside it shows only in the open card", async () => {
  useUiStateStore.getState().setAlwaysUseBuildMode(false);
  const mounted = await mountAtRest();
  try {
    const mode = button(/^Interaction mode/)!;
    expect(mode.getBoundingClientRect().width).toBe(0);
    const atRest = places();
    await userEvent.click(editor());
    await expectShape("open");
    expect(mode.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(places()).toEqual(atRest);
  } finally {
    useUiStateStore.getState().setAlwaysUseBuildMode(true);
    await mounted.cleanup();
  }
});

it("opens its menus from the shape it has", async () => {
  const mounted = await mountAtRest();
  try {
    const access = () => button(/^Runtime mode/)!;
    await userEvent.click(access());
    await vi.waitFor(() => expect(access().getAttribute("aria-expanded")).toBe("true"));
    await expectShape("line");
    await userEvent.click(page.getByRole("option", { name: /^Supervised/ }));
    await vi.waitFor(() => expect(access().getAttribute("aria-expanded")).toBe("false"));
    await expectShape("line");

    // While writing, the cursor stays in the text, and comes back to it.
    await userEvent.click(editor());
    await expectShape("open");
    for (const label of [/^Add context/, /^Tools for/]) {
      await userEvent.click(button(label)!);
      await vi.waitFor(() => expect(button(label)!.getAttribute("aria-expanded")).toBe("true"));
      await expectShape("open");
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() => expect(document.activeElement).toBe(editor()));
      await expectShape("open");
    }
  } finally {
    await mounted.cleanup();
  }
});

it("takes a click between its controls as one on the text", async () => {
  const mounted = await mountAtRest();
  try {
    const box = card().getBoundingClientRect();
    await userEvent.click(card(), { position: { x: box.width / 2, y: 2 } });
    expect(document.activeElement).toBe(editor());
    await expectShape("open");
    await userEvent.click(card(), {
      position: { x: box.width / 2, y: card().getBoundingClientRect().height - 20 },
    });
    expect(document.activeElement).toBe(editor());
    expect(card().dataset.chatComposerCompact).toBe("false");
    expect(card().dataset.moving).toBeUndefined();
  } finally {
    await mounted.cleanup();
  }
});

it("still opens while its machine is away and nothing can be written", async () => {
  const mounted = await mountAtRest();
  const primary = readPrimaryEnvironmentDescriptor()!;
  try {
    // The thread's machine becomes a saved one that is not connected.
    writePrimaryEnvironmentDescriptor({ ...primary, environmentId: REMOTE_ENVIRONMENT_ID });
    useSavedEnvironmentRegistryStore.getState().upsert({
      environmentId: LOCAL_ENVIRONMENT_ID,
      label: "Workstation",
      httpBaseUrl: "https://workstation.example.test",
      wsBaseUrl: "wss://workstation.example.test/ws",
      createdAt: NOW_ISO,
      lastConnectedAt: NOW_ISO,
    });
    await vi.waitFor(() => expect(editor().getAttribute("contenteditable")).toBe("false"));
    await expectShape("line");
    await userEvent.click(editor());
    await expectShape("open");
    expect(card().getBoundingClientRect().height).toBeGreaterThan(100);
    await userEvent.click(page.getByText(/^assistant filler/).last());
    await expectShape("line");

    // Tabbing through it opens it too.
    button(/^Runtime mode/)!.focus();
    button(/^Runtime mode/)!.blur();
    await expectShape("line");
    button(/^Add context/)!.focus();
    await userEvent.tab();
    await expectShape("open");
  } finally {
    writePrimaryEnvironmentDescriptor(primary);
    await mounted.cleanup();
  }
});

it("listens in the shape it had", async () => {
  const mounted = await mountAtRest();
  try {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "Said before");
    await vi.waitFor(() => expect(editor().textContent).toBe("Said before"));
    editor().blur();
    await expectShape("line");
    await userEvent.click(button(/^Dictate/)!);
    const row = await waitForElement(
      () => card().querySelector<HTMLElement>(".composer-dictation"),
      "No dictation row.",
    );
    expect(card().getBoundingClientRect().height).toBeCloseTo(48, 0);
    expect(editor().getBoundingClientRect().width).toBe(0);
    expect(row.getBoundingClientRect().height).toBe(36);
    microphone.to("idle");
    await expectShape("line");

    editor().focus();
    await expectShape("open");
    microphone.to("listening");
    await waitForElement(() => card().querySelector(".composer-dictation"), "No dictation row.");
    editor().blur();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expectShape("open");
    expect(editor().getBoundingClientRect().width).toBeGreaterThan(0);
  } finally {
    microphone.to("idle");
    await mounted.cleanup();
  }
});

it("keeps its shape while an answer above it is pressed", async () => {
  const mounted = await mountAtRest(createSnapshotWithPendingUserInput());
  try {
    await userEvent.click(editor());
    await expectShape("open");
    const answer = await waitForElement(
      () => document.querySelector<HTMLButtonElement>(".composer-frame .deck button"),
      "Nothing is asked.",
    );
    // Prevented, the press leaves the focus where it is.
    expect(
      answer.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
    ).toBe(false);
    expect(document.activeElement).toBe(editor());
  } finally {
    await mounted.cleanup();
  }
});

it("fits a narrow pane, and always says where it runs", async () => {
  const mounted = await mountAtRest();
  try {
    const capsule = () => page.getByTestId("composer-env").element().getBoundingClientRect();
    const middle = (box: DOMRect) => box.left + box.width / 2;
    const terminal = () =>
      page
        .getByRole("button", { name: "Toggle terminal drawer" })
        .element()
        .getBoundingClientRect();
    expect(middle(terminal())).toBeCloseTo(middle(card().getBoundingClientRect()), 0);
    expect(capsule().height).toBeCloseTo(34, 0);

    await mounted.setContainerSize({ width: 740, height: 900 });
    await vi.waitFor(() => expect(card().getBoundingClientRect().width).toBeLessThan(420));
    await expectShape("line");
    expect(button(/^Dictate/)!.getBoundingClientRect().width).toBe(0);
    expect(editor().getBoundingClientRect().width).toBeGreaterThanOrEqual(60);
    const env = page.getByTestId("composer-env");
    expect(middle(terminal())).toBeCloseTo(middle(card().getBoundingClientRect()), 0);
    await expect.element(env.getByText("main")).toBeVisible();
    expect(capsule().width).toBeLessThanOrEqual(card().getBoundingClientRect().width);

    editor().focus();
    await expectShape("open");
    const end = card().getBoundingClientRect().right;
    for (const control of card().querySelectorAll("button")) {
      expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(end);
    }
  } finally {
    await mounted.cleanup();
  }
});

it("slides the terminal in and out with the composer on top of it", async () => {
  const mounted = await mountAtRest();
  try {
    const drawer = () => document.querySelector<HTMLElement>(".thread-terminal-drawer");
    const toggle = () =>
      page.getByRole("button", { name: "Toggle terminal drawer" }).element() as HTMLElement;
    const bottoms: number[] = [];
    let watching = true;
    const watch = () => {
      if (!watching) return;
      bottoms.push(card().getBoundingClientRect().bottom);
      requestAnimationFrame(watch);
    };
    const atRest = card().getBoundingClientRect().bottom;
    toggle().click();
    await vi.waitFor(() => expect(drawer()).not.toBeNull());
    await vi.waitFor(() => {
      expect(drawer()!.parentElement!.getAnimations()).toEqual([]);
      expect(card().getBoundingClientRect().bottom).toBeLessThan(atRest - 100);
    });

    const open = card().getBoundingClientRect().bottom;
    watch();
    toggle().click();
    await vi.waitFor(() => expect(drawer()).toBeNull());
    watching = false;
    expect(card().getBoundingClientRect().bottom).toBeCloseTo(atRest, 0);
    // On its way, rather than there at once, and never back up.
    expect(bottoms.some((at) => at > open + 20 && at < atRest - 20)).toBe(true);
    for (const [index, at] of bottoms.entries()) {
      expect(at).toBeGreaterThanOrEqual((bottoms[index - 1] ?? open) - 1);
    }

    // With reduced motion it is gone at once.
    document.documentElement.style.setProperty("--app-motion-duration-stack", "0ms");
    toggle().click();
    await vi.waitFor(() => expect(card().getBoundingClientRect().bottom).toBeCloseTo(open, 0));
    toggle().click();
    for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
    expect(card().getBoundingClientRect().bottom).toBeCloseTo(atRest, 0);
  } finally {
    document.documentElement.style.removeProperty("--app-motion-duration-stack");
    await mounted.cleanup();
  }
});
