import "../../index.css";
import "../composerDeck/composerLow.css";

import {
  DICTATION_IDLE,
  isDictationActive,
  type DictationState,
} from "@ryco/client-runtime/dictation";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import type { WebComposerDictation } from "../../speech/useComposerDictation";
import { ComposerDictationControl } from "./ComposerDictationControl";
import { ComposerSendControls } from "./ComposerSendControls";

const nothing = () => {};
const cancel = vi.fn();

/** The row while a turn runs, with a microphone in this state. */
function Row(props: { readonly dictation: DictationState; readonly hasText: boolean }) {
  const snapshot = { state: props.dictation, startedAt: null };
  const dictation: WebComposerDictation = {
    snapshot,
    active: isDictationActive(props.dictation),
    levels: { current: [] },
    controller: {
      getSnapshot: () => snapshot,
      subscribe: () => nothing,
      start: nothing,
      finish: nothing,
      cancel,
      dismissError: nothing,
      dispose: nothing,
    },
  };
  return (
    <ComposerSendControls
      isRunning
      hasSendableContent={props.hasText}
      followUps={{
        primary: { label: "Queue", title: "Queue", shortcut: "↵" },
        alternate: null,
        onAlternate: nothing,
      }}
      answers={null}
      showPlanFollowUpPrompt={false}
      promptHasText={props.hasText}
      isSendBusy={false}
      isConnecting={false}
      isEnvironmentUnavailable={false}
      isPreparingWorktree={false}
      mic={<ComposerDictationControl dictation={dictation} />}
      meter={null}
      onInterrupt={nothing}
      onImplementPlanInNewThread={nothing}
    />
  );
}

let mounted: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  cancel.mockClear();
});

it("gives the idle microphone's place to the follow-ups once there is text", async () => {
  const dictate = page.getByRole("button", { name: "Dictate" });
  mounted = await render(<Row dictation={DICTATION_IDLE} hasText={false} />);
  await expect.element(dictate).toBeVisible();
  await mounted.rerender(<Row dictation={DICTATION_IDLE} hasText />);
  await expect
    .element(page.getByRole("button", { name: "Queue", exact: false }).first())
    .toBeVisible();
  await expect.element(dictate).not.toBeInTheDocument();
});

it("still ends a recording on Escape, and tells what went wrong, once speech became text", async () => {
  const listening: DictationState = { phase: "listening", error: null, errorAction: null };
  mounted = await render(<Row dictation={listening} hasText />);
  await userEvent.keyboard("{Escape}");
  expect(cancel).toHaveBeenCalledTimes(1);
  await mounted.rerender(
    <Row dictation={{ phase: "error", error: "No speech service", errorAction: null }} hasText />,
  );
  await expect.element(page.getByRole("alert")).toMatchTextContent("No speech service");
  await expect.element(page.getByRole("alert")).toBeVisible();
});
