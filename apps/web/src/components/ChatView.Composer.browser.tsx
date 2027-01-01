import {
  ORCHESTRATION_WS_METHODS,
  type EnvironmentApi,
  type EventId,
  type MessageId,
  type OrchestrationReadModel,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ProviderInstanceId,
  type ServerConfig,
  ThreadId,
  type TurnId,
  WS_METHODS,
} from "@ryco/contracts";
import { DEFAULT_CLIENT_SETTINGS, type SendShortcut } from "@ryco/contracts/settings";
import {
  PROMPT_STASH_STORAGE_KEY,
  stripInlineTerminalContextPlaceholders,
} from "@ryco/client-runtime/state/composer";
import { createModelCapabilities, createModelSelection } from "@ryco/shared/model";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";
import { useComposerDraftStore, DraftId } from "../composerDraftStore";
import { usePromptStashStore } from "../promptStashStore";
import {
  INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
  removeInlineTerminalContextPlaceholder,
} from "../lib/terminalContext";
import { isMacPlatform } from "../lib/utils";
import {
  __resetEnvironmentApiOverridesForTests,
  __setEnvironmentApiOverrideForTests,
  readEnvironmentApi,
} from "../environmentApi";
import { useMessageQueueStore } from "../messageQueueStore";
import { useSavedEnvironmentRegistryStore } from "../environments/runtime";
import {
  readPrimaryEnvironmentDescriptor,
  writePrimaryEnvironmentDescriptor,
} from "../environments/primary";
import { selectThreadByRef, useStore } from "../store";
import { useUiStateStore } from "../uiStateStore";
import { useTierOverrideStore } from "../tierOverrideStore";
import {
  getClientSettingsSnapshot,
  replaceClientSettingsSnapshot,
} from "../hooks/clientSettingsStore";
import {
  setupChatViewBrowserSuite,
  addThreadToSnapshot,
  serverThreadPath,
  threadKeyFor,
  waitForURL,
  COMPACT_FOOTER_VIEWPORT,
  DEFAULT_VIEWPORT,
  LOCAL_ENVIRONMENT_ID,
  NARROW_PHONE_VIEWPORT,
  NOW_ISO,
  PHONE_VIEWPORT,
  PROJECT_DRAFT_KEY,
  PROJECT_ID,
  REMOTE_ENVIRONMENT_ID,
  THREAD_ID,
  THREAD_KEY,
  THREAD_REF,
  WIDE_FOOTER_VIEWPORT,
  configureContextHandoffProviders,
  enableLiveThreadModelSelection,
  pushThreadModelSelection,
  createBrowserComposerImage,
  createDraftOnlySnapshot,
  createLifecycleSnapshot,
  createPromptStashEntry,
  createSnapshotForTargetUser,
  createSnapshotWithPendingUserInput,
  createSnapshotWithOptionalQuestions,
  createSnapshotWithPlanFollowUpPrompt,
  createSourceControlContext,
  createTerminalContext,
  dispatchComposerStashShortcut,
  enableComposerStashShortcut,
  expandPhoneComposerIfCollapsed,
  expectComposerActionsContained,
  findComposerProviderModelPicker,
  findScrollableAncestor,
  fixture,
  mountChatView,
  pressComposerKey,
  pressComposerUndo,
  releaseModShortcut,
  rpcHarness,
  selectAllComposerContent,
  setComposerSelectionByTextOffsets,
  setDraftThreadWithoutWorktree,
  toThreadWindowSnapshot,
  waitForButtonByText,
  waitForButtonContainingText,
  waitForComposerEditor,
  waitForComposerMenuItem,
  waitForComposerStashBinding,
  waitForComposerText,
  waitForElement,
  waitForInteractionModeButton,
  waitForLayout,
  waitForSelectItemContainingText,
  waitForSendButton,
  waitForServerConfigToApply,
  wsRequests,
} from "./ChatView.browser.helpers";
import { askSettles, openDeckPanel } from "./composerDeck/deckTestQueries";
import { resetDismissedPromptSuggestionsForTests } from "./chat/usePromptSuggestion";

// Hoisted per suite: a mock registered from the shared helpers runs after this file's static imports.
vi.mock("../lib/gitStatusState", () => import("../../test/gitStatusStateMock"));

/**
 * While set, every hosted capability answers as a hosted connection that is
 * being established (a node switch); otherwise the real (standard build) one.
 */
const hostedEstablishing = vi.hoisted(() => {
  let establishing = false;
  const listeners = new Set<() => void>();
  return {
    read: () => establishing,
    set: (next: boolean) => {
      establishing = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});
vi.mock("../hostedHub/capabilities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hostedHub/capabilities")>();
  const { useSyncExternalStore } = await import("react");
  const establishingCapability = Object.freeze({
    hosted: true,
    allowed: false,
    reason: "This action is unavailable while Hub authorization or the relay is stale.",
    kind: "establishing" as const,
  });
  return {
    ...actual,
    useHostedRpcCapability: (
      method: string,
      environmentId: Parameters<typeof actual.useHostedRpcCapability>[1],
    ) => {
      const establishing = useSyncExternalStore(
        hostedEstablishing.subscribe,
        hostedEstablishing.read,
      );
      const capability = actual.useHostedRpcCapability(method, environmentId);
      return establishing ? establishingCapability : capability;
    },
  };
});

/** Enter on the composer, holding the platform's mod key (Cmd / Ctrl) and Shift as asked. */
function pressComposerEnter(
  editor: HTMLElement,
  keys: { readonly mod: boolean; readonly shift?: boolean },
): void {
  const mac = isMacPlatform(navigator.platform);
  editor.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: keys.mod && mac,
      ctrlKey: keys.mod && !mac,
      shiftKey: keys.shift === true,
      bubbles: true,
      cancelable: true,
    }),
  );
}

describe("ChatView Composer (full app)", () => {
  setupChatViewBrowserSuite();

  it("offers Switch on, not Reconnect, when a draft's machine is switched off", async () => {
    // A draft outlives its machine being switched off (its threads go).
    setDraftThreadWithoutWorktree();
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
    });
    const previousPrimaryDescriptor = readPrimaryEnvironmentDescriptor();

    try {
      await waitForComposerEditor();
      // Re-point the primary so the thread's own environment is a saved
      // machine, and switch that machine off.
      expect(previousPrimaryDescriptor).not.toBeNull();
      writePrimaryEnvironmentDescriptor({
        ...previousPrimaryDescriptor!,
        environmentId: REMOTE_ENVIRONMENT_ID,
      });
      useSavedEnvironmentRegistryStore.getState().upsert({
        environmentId: LOCAL_ENVIRONMENT_ID,
        label: "Workstation",
        httpBaseUrl: "https://workstation.example.test",
        wsBaseUrl: "wss://workstation.example.test/ws",
        createdAt: NOW_ISO,
        lastConnectedAt: NOW_ISO,
        disabledAt: NOW_ISO,
      });

      const banner = page.getByRole("alert").filter({ hasText: "Workstation is switched off" });
      await expect.element(banner).toBeInTheDocument();
      // The composer says so too.
      await expect
        .element(page.getByText("Workstation is switched off").nth(1))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Reconnect", exact: true }))
        .not.toBeInTheDocument();
      await page.getByRole("button", { name: "Switch on", exact: true }).click();
      // The press loads the switch's own module first, which takes a busy machine over a second.
      await vi.waitFor(
        () => {
          expect(useSavedEnvironmentRegistryStore.getState().byId[LOCAL_ENVIRONMENT_ID]).toEqual(
            expect.not.objectContaining({ disabledAt: expect.anything() }),
          );
        },
        { timeout: 8_000 },
      );
      await expect.element(banner).not.toBeInTheDocument();
    } finally {
      writePrimaryEnvironmentDescriptor(previousPrimaryDescriptor);
      await mounted.cleanup();
    }
  });

  it("stashes globally, preserves contexts/model state, merges on keyboard restore, and deletes from the picker", async () => {
    const terminalContext = createTerminalContext({
      id: "stash-terminal",
      terminalLabel: "Terminal 1",
      lineStart: 3,
      lineEnd: 4,
      text: "git status",
    });
    const sourceControlContext = createSourceControlContext("stash-source");
    const draftStore = useComposerDraftStore.getState();
    draftStore.setPrompt(THREAD_REF, "Stashed text");
    draftStore.addTerminalContext(THREAD_REF, terminalContext);
    draftStore.addSourceControlContext(THREAD_REF, sourceControlContext);

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-stash-global" as MessageId,
        targetText: "stash global target",
      }),
      configureFixture: enableComposerStashShortcut,
    });

    try {
      await waitForComposerStashBinding("s");
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      const saveEvent = dispatchComposerStashShortcut({}, composerEditor);
      expect(saveEvent.defaultPrevented).toBe(true);

      let stashedId = "";
      await vi.waitFor(() => {
        const stash = usePromptStashStore.getState().entries;
        expect(stash).toHaveLength(1);
        expect(stash[0]?.prompt).toBe("Stashed text");
        stashedId = stash[0]?.id ?? "";
        const draft = useComposerDraftStore.getState().getComposerDraft(THREAD_REF);
        expect(stripInlineTerminalContextPlaceholders(draft?.prompt ?? "")).toBe("");
        expect(draft?.terminalContexts.map((context) => context.id)).toEqual(["stash-terminal"]);
        expect(draft?.sourceControlContexts.map((context) => context.id)).toEqual(["stash-source"]);
      });
      expect(localStorage.getItem(PROMPT_STASH_STORAGE_KEY)).toContain("Stashed text");

      await usePromptStashStore.getState().stashEntry(
        createPromptStashEntry({
          id: "newer-picker-entry",
          prompt: "Other stash",
        }),
      );
      const emptyShortcut = dispatchComposerStashShortcut();
      expect(emptyShortcut.defaultPrevented).toBe(true);
      await waitForElement(
        () => document.querySelector('[data-prompt-stash-picker="true"]'),
        "Empty stash shortcut should open the picker.",
      );
      const escapeEvent = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(escapeEvent);
      expect(escapeEvent.defaultPrevented).toBe(true);
      await vi.waitFor(() => {
        expect(document.querySelector('[data-prompt-stash-picker="true"]')).toBeNull();
      });
      dispatchComposerStashShortcut();
      await waitForElement(
        () => document.querySelector('[data-prompt-stash-picker="true"]'),
        "Empty stash shortcut should reopen the picker.",
      );
      const outsidePickerButton = document.createElement("button");
      document.body.append(outsidePickerButton);
      outsidePickerButton.focus();
      const outsidePickerArrow = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      outsidePickerButton.dispatchEvent(outsidePickerArrow);
      expect(outsidePickerArrow.defaultPrevented).toBe(false);
      outsidePickerButton.remove();

      const switchedSelection = createModelSelection(
        ProviderInstanceId.make("claudeAgent"),
        "claude-opus-4-6",
        [{ id: "effort", value: "max" }],
      );
      useComposerDraftStore.getState().setModelSelection(THREAD_REF, switchedSelection);
      useComposerDraftStore
        .getState()
        .setPrompt(THREAD_REF, `${INLINE_TERMINAL_CONTEXT_PLACEHOLDER}Current text`);
      await waitForLayout();

      const stashPicker = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-prompt-stash-picker="true"]'),
        "Unable to focus the stash picker.",
      );
      stashPicker.focus();
      await userEvent.keyboard("{ArrowUp}{ArrowDown}{ArrowDown}{Enter}");

      await vi.waitFor(() => {
        const draft = useComposerDraftStore.getState().getComposerDraft(THREAD_REF);
        expect(stripInlineTerminalContextPlaceholders(draft?.prompt ?? "")).toBe(
          "Current text\n\nStashed text",
        );
        expect(draft?.modelSelectionByProvider[ProviderInstanceId.make("claudeAgent")]).toEqual(
          switchedSelection,
        );
        expect(draft?.activeProvider).toBe("claudeAgent");
        expect(usePromptStashStore.getState().entries.map((entry) => entry.id)).not.toContain(
          stashedId,
        );
      });

      const mergedPrompt =
        useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt ?? "";
      const stashBadge = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('[data-prompt-stash-badge="true"]'),
        "Unable to find stash badge for deletion.",
      );
      stashBadge.click();
      const deleteButton = await waitForElement(
        () =>
          document.querySelector<HTMLButtonElement>(
            '[data-prompt-stash-delete="newer-picker-entry"]',
          ),
        "Unable to find stash delete button.",
      );
      deleteButton.focus();
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => {
        expect(usePromptStashStore.getState().entries).toEqual([]);
        expect(useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt).toBe(
          mergedPrompt,
        );
      });
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await vi.waitFor(() => {
        expect(document.querySelector('[data-prompt-stash-picker="true"]')).toBeNull();
      });

      await usePromptStashStore
        .getState()
        .stashEntry(createPromptStashEntry({ id: "keyboard-keep", prompt: "Keep" }));
      await usePromptStashStore
        .getState()
        .stashEntry(createPromptStashEntry({ id: "keyboard-delete", prompt: "Delete" }));
      const keyboardDeleteBadge = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('[data-prompt-stash-badge="true"]'),
        "Unable to find stash badge for keyboard deletion.",
      );
      keyboardDeleteBadge.click();
      const keyboardDeletePicker = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-prompt-stash-picker="true"]'),
        "Unable to focus stash picker for keyboard deletion.",
      );
      keyboardDeletePicker.focus();
      const deleteShortcut = new KeyboardEvent("keydown", {
        key: "Backspace",
        metaKey: isMacPlatform(navigator.platform),
        ctrlKey: !isMacPlatform(navigator.platform),
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(deleteShortcut);
      expect(deleteShortcut.defaultPrevented).toBe(true);
      await vi.waitFor(() => {
        expect(usePromptStashStore.getState().entries.map((entry) => entry.id)).toEqual([
          "keyboard-keep",
        ]);
        expect(useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt).toBe(
          mergedPrompt,
        );
      });

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      await vi.waitFor(() => {
        expect(document.querySelector('[data-prompt-stash-picker="true"]')).toBeNull();
      });

      const entriesBeforeIgnoredShortcuts = usePromptStashStore.getState().entries;
      const alreadyHandledShortcut = new KeyboardEvent("keydown", {
        key: "s",
        metaKey: isMacPlatform(navigator.platform),
        ctrlKey: !isMacPlatform(navigator.platform),
        bubbles: true,
        cancelable: true,
      });
      alreadyHandledShortcut.preventDefault();
      window.dispatchEvent(alreadyHandledShortcut);
      expect(usePromptStashStore.getState().entries).toBe(entriesBeforeIgnoredShortcuts);

      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      const dialogInput = document.createElement("input");
      dialog.append(dialogInput);
      document.body.append(dialog);
      dialogInput.focus();
      const ignoredInDialog = dispatchComposerStashShortcut({}, dialogInput);
      expect(ignoredInDialog.defaultPrevented).toBe(false);
      expect(usePromptStashStore.getState().entries).toBe(entriesBeforeIgnoredShortcuts);
      dialog.remove();

      const terminalInput = document.createElement("textarea");
      terminalInput.className = "xterm-helper-textarea";
      document.body.append(terminalInput);
      terminalInput.focus();
      const unresolvedInTerminal = dispatchComposerStashShortcut();
      expect(unresolvedInTerminal.defaultPrevented).toBe(false);
      terminalInput.remove();
    } finally {
      await mounted.cleanup();
    }
  });

  it("separates restored text from retained terminal placeholders", async () => {
    const draftStore = useComposerDraftStore.getState();
    draftStore.setPrompt(THREAD_REF, "Separated stash text");
    draftStore.addTerminalContext(
      THREAD_REF,
      createTerminalContext({
        id: "stash-separator-terminal",
        terminalLabel: "Terminal 1",
        lineStart: 3,
        lineEnd: 4,
        text: "git status",
      }),
    );
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-stash-separator" as MessageId,
        targetText: "stash separator target",
      }),
      configureFixture: enableComposerStashShortcut,
    });

    try {
      await waitForComposerStashBinding("s");
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      dispatchComposerStashShortcut();
      await vi.waitFor(() => {
        expect(usePromptStashStore.getState().entries).toHaveLength(1);
        expect(useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt).toBe(
          INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
        );
      });

      dispatchComposerStashShortcut();
      const row = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-prompt-stash-row]"),
        "Unable to find the terminal-separator stash row.",
      );
      row.click();
      await vi.waitFor(() => {
        expect(useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt).toBe(
          `${INLINE_TERMINAL_CONTEXT_PLACEHOLDER}\n\nSeparated stash text`,
        );
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("honors a custom composer stash binding without suppressing the unbound Save shortcut", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "Custom binding prompt");
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-stash-custom-binding" as MessageId,
        targetText: "stash custom binding target",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "composer.stash",
              shortcut: {
                key: "x",
                metaKey: false,
                ctrlKey: true,
                shiftKey: false,
                altKey: true,
                modKey: false,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });

    try {
      await waitForComposerStashBinding("x");
      expect(dispatchComposerStashShortcut().defaultPrevented).toBe(false);
      expect(usePromptStashStore.getState().entries).toEqual([]);

      const customEvent = new KeyboardEvent("keydown", {
        key: "x",
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(customEvent);
      expect(customEvent.defaultPrevented).toBe(true);
      await vi.waitFor(() => {
        expect(usePromptStashStore.getState().entries[0]?.prompt).toBe("Custom binding prompt");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("preserves edits and new attachments while another window holds the stash lock", async () => {
    const draftStore = useComposerDraftStore.getState();
    draftStore.setPrompt(THREAD_REF, "Snapshot");
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-stash-locked" as MessageId,
        targetText: "stash locked target",
      }),
      configureFixture: enableComposerStashShortcut,
    });
    try {
      await waitForComposerStashBinding("s");
      await navigator.locks.request(PROMPT_STASH_STORAGE_KEY, async () => {
        dispatchComposerStashShortcut();
        dispatchComposerStashShortcut();
        await vi.waitFor(async () => {
          const { pending } = await navigator.locks.query();
          expect(pending?.filter((lock) => lock.name === PROMPT_STASH_STORAGE_KEY)).toHaveLength(1);
        });
        expect(usePromptStashStore.getState().entries).toEqual([]);
        draftStore.setPrompt(THREAD_REF, "Snapshot continued");
        draftStore.addImage(
          THREAD_REF,
          createBrowserComposerImage({
            id: "new-image",
            name: "new.png",
          }),
        );
      });
      await vi.waitFor(() => {
        expect(usePromptStashStore.getState().entries.map((entry) => entry.prompt)).toEqual([
          "Snapshot",
        ]);
        expect(draftStore.getComposerDraft(THREAD_REF)?.prompt).toBe("Snapshot continued");
        expect(draftStore.getComposerDraft(THREAD_REF)?.images.map((image) => image.id)).toEqual([
          "new-image",
        ]);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps newer typing during image finalization and enforces restore dedupe and attachment caps", async () => {
    let resolveImageBytes!: (value: ArrayBuffer) => void;
    const delayedImageBytes = new Promise<ArrayBuffer>((resolve) => {
      resolveImageBytes = resolve;
    });
    const delayedImage = createBrowserComposerImage({
      id: "delayed-image",
      name: "delayed.png",
      arrayBuffer: () => delayedImageBytes,
      previewUrl: "blob:delayed-image",
    });
    const draftStore = useComposerDraftStore.getState();
    draftStore.setPrompt(THREAD_REF, "Image prompt");
    draftStore.addImage(THREAD_REF, delayedImage);

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-stash-images" as MessageId,
        targetText: "stash images target",
      }),
      configureFixture: enableComposerStashShortcut,
    });
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const revokeObjectUrl = vi.fn();
    URL.revokeObjectURL = revokeObjectUrl;

    try {
      await waitForComposerStashBinding("s");
      dispatchComposerStashShortcut();
      await vi.waitFor(() => {
        expect(usePromptStashStore.getState().entries[0]?.pendingImageCount).toBe(1);
        expect(useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.images ?? []).toEqual(
          [],
        );
      });

      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Typed while saving");
      resolveImageBytes(new Uint8Array([1, 2, 3]).buffer);
      await vi.waitFor(() => {
        expect(usePromptStashStore.getState().entries[0]?.pendingImageCount).toBe(0);
        expect(useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.prompt).toBe(
          "Typed while saving",
        );
        expect(revokeObjectUrl).toHaveBeenCalledWith("blob:delayed-image");
      });

      const finalizedImageBadge = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('[data-prompt-stash-badge="true"]'),
        "Unable to find finalized image stash badge.",
      );
      finalizedImageBadge.click();
      const delayedRow = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-prompt-stash-row]"),
        "Unable to find finalized image stash row.",
      );
      delayedRow.click();
      await vi.waitFor(() => {
        const draft = useComposerDraftStore.getState().getComposerDraft(THREAD_REF);
        expect(draft?.prompt).toBe("Typed while saving\n\nImage prompt");
        expect(draft?.images.map((image) => image.name)).toEqual(["delayed.png"]);
      });

      useComposerDraftStore.getState().clearPromptAndImages(THREAD_REF);
      const currentImages = [
        createBrowserComposerImage({
          id: "current-duplicate",
          name: "duplicate.png",
        }),
        // With the duplicate and the accepted one, the composer is full.
        ...Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 2 }, (_, index) =>
          createBrowserComposerImage({
            id: `current-${index}`,
            name: `current-${index}.png`,
            bytes: new Uint8Array([index + 10]),
          }),
        ),
      ];
      useComposerDraftStore.getState().addImages(THREAD_REF, currentImages);
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Current cap text");
      await usePromptStashStore.getState().stashEntry(
        createPromptStashEntry({
          id: "cap-entry",
          prompt: "Saved cap text",
          attachments: [
            {
              id: "saved-duplicate",
              name: "duplicate.png",
              mimeType: "image/png",
              sizeBytes: 3,
              dataUrl: "data:image/png;base64,AQID",
            },
            {
              id: "saved-accepted",
              name: "accepted.png",
              mimeType: "image/png",
              sizeBytes: 3,
              dataUrl: "data:image/png;base64,AQID",
            },
            {
              id: "saved-overflow",
              name: "overflow.png",
              mimeType: "image/png",
              sizeBytes: 3,
              dataUrl: "data:image/png;base64,AQID",
            },
          ],
        }),
      );

      const capBadge = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('[data-prompt-stash-badge="true"]'),
        "Unable to find attachment cap stash badge.",
      );
      capBadge.click();
      const capRow = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-prompt-stash-row="cap-entry"]'),
        "Unable to find attachment cap stash row.",
      );
      capRow.click();
      await vi.waitFor(() => {
        const draft = useComposerDraftStore.getState().getComposerDraft(THREAD_REF);
        expect(draft?.prompt).toBe("Current cap text\n\nSaved cap text");
        expect(draft?.images).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
        expect(draft?.images.map((image) => image.name)).toContain("accepted.png");
        expect(draft?.images.map((image) => image.name)).not.toContain("overflow.png");
        expect(draft?.images.filter((image) => image.name === "duplicate.png")).toHaveLength(1);
      });
    } finally {
      await mounted.cleanup();
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it("keeps the mobile run-context control non-interactive when the environment is locked", async () => {
    const mounted = await mountChatView({
      viewport: COMPACT_FOOTER_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-mobile-locked-workspace" as MessageId,
        targetText: "locked mobile workspace",
      }),
    });

    try {
      await expect.element(page.getByTestId("composer-editor")).toBeInTheDocument();
      expect(document.querySelector('button[aria-label="Run on"]')).toBeNull();
    } finally {
      await mounted.cleanup();
    }
  });

  it("shrinks the desktop composer at rest and while reading, expands only on focus, and keeps the draft", async () => {
    const mounted = await mountChatView({
      viewport: WIDE_FOOTER_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-compact-composer" as MessageId,
        targetText: "compact composer",
      }),
    });

    try {
      const editor = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-testid="composer-editor"]'),
        "Unable to find the composer editor.",
      );
      const surface = editor.closest<HTMLElement>("[data-chat-composer-compact]")!;
      // Startup can briefly focus the editor. A frame at one line can also be
      // the start of an expansion, so check the mode and the CSS transition.
      const expectCompact = () =>
        vi.waitFor(() => {
          expect(surface.dataset.chatComposerCompact).toBe("true");
          expect(
            editor
              .getAnimations()
              .some(
                (animation) =>
                  animation instanceof CSSTransition &&
                  animation.transitionProperty.endsWith("height") &&
                  animation.playState === "running",
              ),
          ).toBe(false);
          expect(editor.getBoundingClientRect().height).toBeCloseTo(33, 0);
        });
      await waitForLayout();
      (document.activeElement as HTMLElement | null)?.blur();
      await expectCompact();

      // Hover alone never expands it; only focusing the editor does.
      surface.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
      );
      await waitForLayout();
      expect(surface.dataset.chatComposerCompact).toBe("true");
      await expectCompact();

      editor.focus();
      await vi.waitFor(() => expect(surface.dataset.chatComposerCompact).toBe("false"));
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Keep this draft\nof three\nlines");
      await vi.waitFor(() => expect(editor.textContent).toContain("Keep this draft"));
      await vi.waitFor(() => expect(editor.getBoundingClientRect().height).toBeGreaterThan(60));
      const timelineRow = await waitForElement(
        () => document.querySelector<HTMLElement>("[data-message-id]"),
        "Unable to find a timeline message.",
      );
      const scrollContainer = findScrollableAncestor(timelineRow)!;
      scrollContainer.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
      await expectCompact();
      expect(document.activeElement).toBe(editor);
      expect(editor.textContent).toContain("Keep this draft");

      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      await vi.waitFor(() => expect(editor.getBoundingClientRect().height).toBeGreaterThan(60));
      expect(document.querySelector('[data-testid="composer-editor"]')).toBe(editor);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the active-thread composer on its stable outer width while phones remain full width", async () => {
    const mounted = await mountChatView({
      viewport: WIDE_FOOTER_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-composer-width" as MessageId,
        targetText: "composer width",
      }),
    });

    try {
      const composerForm = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-chat-composer-form="true"]'),
        "Unable to find the composer form.",
      );
      const composerContainer = composerForm.parentElement;
      expect(composerContainer).toBeTruthy();
      await waitForLayout();

      const desktopFormRect = composerForm.getBoundingClientRect();
      const desktopContainerRect = composerContainer!.getBoundingClientRect();
      expect(desktopFormRect.width).toBeCloseTo(52 * 16, 1);
      expect(desktopFormRect.left - desktopContainerRect.left).toBeCloseTo(
        (desktopContainerRect.width - desktopFormRect.width) / 2,
        1,
      );

      await mounted.setViewport(PHONE_VIEWPORT);
      await vi.waitFor(() => {
        expect(document.documentElement.getAttribute("data-tier")).toBe("phone");
      });
      await waitForLayout();

      const phoneFormRect = composerForm.getBoundingClientRect();
      const phoneContainerRect = composerContainer!.getBoundingClientRect();
      expect(phoneFormRect.width / phoneContainerRect.width).toBeCloseTo(1, 2);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the new-thread composer on the same stable content width", async () => {
    const draftId = DraftId.make("draft-composer-timeline-width");
    useComposerDraftStore.setState({
      draftThreadsByThreadKey: {
        [draftId]: {
          threadId: THREAD_ID,
          environmentId: LOCAL_ENVIRONMENT_ID,
          projectId: PROJECT_ID,
          logicalProjectKey: PROJECT_DRAFT_KEY,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          envMode: "local",
        },
      },
      logicalProjectDraftThreadKeyByLogicalProjectKey: {
        [PROJECT_DRAFT_KEY]: draftId,
      },
    });

    const newThreadMounted = await mountChatView({
      viewport: WIDE_FOOTER_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
      initialPath: `/draft/${draftId}`,
    });

    try {
      await waitForElement(
        () => document.querySelector<HTMLElement>('[data-testid="new-thread-hero"]'),
        "Unable to find the new-thread hero.",
      );
      const composerForm = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-chat-composer-form="true"]'),
        "Unable to find the new-thread composer form.",
      );
      const composerContainer = composerForm.parentElement;
      expect(composerContainer).toBeTruthy();
      await waitForLayout();

      const formRect = composerForm.getBoundingClientRect();
      const containerRect = composerContainer!.getBoundingClientRect();
      expect(formRect.width).toBeCloseTo(52 * 16, 1);
      expect(formRect.left - containerRect.left).toBeCloseTo(
        (containerRect.width - formRect.width) / 2,
        1,
      );
    } finally {
      await newThreadMounted.cleanup();
    }
  });

  it("widens the timeline and composer columns with the Chat width setting", async () => {
    const mounted = await mountChatView({
      viewport: WIDE_FOOTER_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-chat-width" as MessageId,
        targetText: "chat width",
      }),
    });
    const setChatWidth = (chatWidth: "comfortable" | "wide" | "full") =>
      replaceClientSettingsSnapshot({ ...getClientSettingsSnapshot(), chatWidth });

    try {
      const composerForm = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-chat-composer-form="true"]'),
        "Unable to find the composer form.",
      );
      const timelineRoot = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-timeline-root="true"]'),
        "Unable to find a timeline row.",
      );
      const contentWidth = (element: HTMLElement) => {
        const style = getComputedStyle(element);
        return (
          element.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight)
        );
      };
      const widths = () => ({
        composer: composerForm.getBoundingClientRect().width,
        timeline: timelineRoot.getBoundingClientRect().width,
      });

      await vi.waitFor(() =>
        expect(document.documentElement.dataset.chatWidth).toBe("comfortable"),
      );
      await waitForLayout();
      expect(widths().composer).toBeCloseTo(52 * 16, 1);
      expect(widths().timeline).toBeCloseTo(48 * 16, 1);

      setChatWidth("wide");
      await vi.waitFor(() => {
        expect(document.documentElement.dataset.chatWidth).toBe("wide");
        expect(widths().composer).toBeCloseTo(76 * 16, 1);
        expect(widths().timeline).toBeCloseTo(72 * 16, 1);
      });

      setChatWidth("full");
      await vi.waitFor(() => {
        expect(widths().composer).toBeCloseTo(contentWidth(composerForm.parentElement!), 1);
        expect(widths().timeline).toBeCloseTo(contentWidth(timelineRoot.parentElement!), 1);
      });
      expect(widths().timeline).toBeGreaterThan(72 * 16);

      // The frozen phone tier keeps the comfortable widths.
      useTierOverrideStore.setState({ override: "phone" });
      await vi.waitFor(() => {
        expect(document.documentElement.getAttribute("data-tier")).toBe("phone");
        const root = getComputedStyle(document.documentElement);
        expect(root.getPropertyValue("--chat-timeline-max-width").trim()).toBe("48rem");
      });
    } finally {
      useTierOverrideStore.setState({ override: null });
      delete document.documentElement.dataset.chatWidth;
      await mounted.cleanup();
    }
  });

  it("adds a line with Enter in a multiline prompt and sends it with Mod+Enter", async () => {
    localStorage.setItem(
      "ryco:client-settings:v1",
      JSON.stringify({ ...DEFAULT_CLIENT_SETTINGS, sendShortcut: "mod-enter-multiline" }),
    );
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-send-shortcut" as MessageId,
        targetText: "send shortcut",
      }),
      resolveRpc: (body) =>
        body._tag === ORCHESTRATION_WS_METHODS.dispatchCommand
          ? { sequence: fixture.snapshot.snapshotSequence + 1 }
          : undefined,
    });
    const turnStarts = () =>
      wsRequests.filter(
        (request) =>
          request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
          request.type === "thread.turn.start",
      );

    try {
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "First line\nSecond line");
      await waitForComposerText("First line\nSecond line");
      const editor = await waitForComposerEditor();
      editor.focus();
      pressComposerEnter(editor, { mod: false });
      await vi.waitFor(() =>
        expect(
          useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.prompt.split("\n"),
        ).toHaveLength(3),
      );
      await waitForLayout();
      expect(turnStarts()).toEqual([]);

      pressComposerEnter(editor, { mod: true });
      await vi.waitFor(() => expect(turnStarts()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
    } finally {
      localStorage.removeItem("ryco:client-settings:v1");
      await mounted.cleanup();
    }
  });

  it("sends with Mod+Enter in an idle thread, then opens a new thread after the list's last", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-send-and-next" as MessageId,
        targetText: "send and next",
      }),
      resolveRpc: (body) =>
        body._tag === ORCHESTRATION_WS_METHODS.dispatchCommand
          ? { sequence: fixture.snapshot.snapshotSequence + 1 }
          : undefined,
    });
    const turnStarts = () =>
      wsRequests.filter(
        (request) =>
          request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
          request.type === "thread.turn.start",
      );

    try {
      const threadPath = mounted.router.state.location.pathname;
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Reply and move on");
      await waitForComposerText("Reply and move on");
      const editor = await waitForComposerEditor();
      editor.focus();
      pressComposerEnter(editor, { mod: true });
      await vi.waitFor(() => expect(turnStarts()).toHaveLength(1), {
        timeout: 8_000,
        interval: 16,
      });
      // The thread is the sidebar's only one, so the move ends on a new thread.
      await vi.waitFor(() => expect(mounted.router.state.location.pathname).not.toBe(threadPath), {
        timeout: 8_000,
        interval: 16,
      });
      expect(mounted.router.state.location.pathname).toMatch(/^\/draft\//);
    } finally {
      await mounted.cleanup();
    }
  });

  it("contains the active chat and composer at 320 CSS pixels", async () => {
    const mounted = await mountChatView({
      viewport: NARROW_PHONE_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-narrow-mobile" as MessageId,
        targetText: "narrow mobile workspace",
      }),
    });

    try {
      const composer = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-testid="composer-editor"]'),
        "Unable to find the mobile composer.",
      );
      await waitForLayout();
      const rect = composer.getBoundingClientRect();
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
      expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps dismiss-only composer banners aligned on mobile", async () => {
    const mounted = await mountChatView({
      viewport: COMPACT_FOOTER_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-mobile-version-banner" as MessageId,
        targetText: "mobile version banner",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          environment: {
            ...nextFixture.serverConfig.environment,
            serverVersion: "9.9.9",
          },
        };
      },
    });

    try {
      const banner = await waitForElement(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="alert"]')).find(
            (element) => element.textContent?.includes("Client and server versions differ"),
          ) ?? null,
        "Unable to find version mismatch banner.",
      );
      const title = banner.querySelector<HTMLElement>('[data-slot="alert-title"]');
      const description = banner.querySelector<HTMLElement>('[data-slot="alert-description"]');
      const dismissButton = banner.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss version mismatch warning"]',
      );

      expect(title).toBeTruthy();
      expect(description).toBeTruthy();
      expect(dismissButton).toBeTruthy();
      expect(dismissButton!.getBoundingClientRect().top).toBeLessThan(
        description!.getBoundingClientRect().top,
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("toggles plan mode with Shift+Tab only while the composer is focused", async () => {
    useUiStateStore.getState().setAlwaysUseBuildMode(false);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-target-hotkey" as MessageId,
        targetText: "hotkey target",
      }),
    });

    try {
      const initialModeButton = await waitForInteractionModeButton("Build");
      expect(initialModeButton.title).toContain("Make changes and run commands.");

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await waitForLayout();

      expect((await waitForInteractionModeButton("Build")).title).toContain(
        "Make changes and run commands.",
      );

      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

      await vi.waitFor(
        async () => {
          expect((await waitForInteractionModeButton("Plan")).title).toContain(
            "Chat toward a plan before making changes.",
          );
        },
        { timeout: 8_000, interval: 16 },
      );

      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

      await vi.waitFor(
        async () => {
          expect((await waitForInteractionModeButton("Build")).title).toContain(
            "Make changes and run commands.",
          );
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("offers the predicted next prompt after a completed turn: Tab fills it, Escape hides it", async () => {
    const SUGGESTION = "now add a test for the empty case";
    const snapshotWithSuggestion = (): OrchestrationReadModel => {
      const snapshot = createLifecycleSnapshot();
      const thread = snapshot.threads[0]!;
      return {
        ...snapshot,
        threads: [
          {
            ...thread,
            activities: [
              {
                id: `prompt-suggestion:${THREAD_ID}:latest` as EventId,
                tone: "info",
                kind: "prompt.suggestion",
                summary: "Suggested next prompt",
                payload: { suggestion: SUGGESTION },
                turnId: thread.latestTurn!.turnId,
                createdAt: NOW_ISO,
              },
            ],
          },
        ],
      };
    };
    const enablePromptSuggestions = (
      nextFixture: Parameters<
        NonNullable<Parameters<typeof mountChatView>[0]["configureFixture"]>
      >[0],
    ) => {
      nextFixture.serverConfig = {
        ...nextFixture.serverConfig,
        settings: { ...nextFixture.serverConfig.settings, promptSuggestions: true },
      };
    };
    const placeholderShowsSuggestion = () =>
      vi.waitFor(
        () => {
          expect(document.body.textContent ?? "").toContain(SUGGESTION);
          expect(
            document.querySelector('[data-testid="composer-prompt-suggestion-hint"]'),
          ).not.toBeNull();
        },
        { timeout: 8_000, interval: 16 },
      );
    const pressKey = (editor: HTMLElement, key: string) =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

    let mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: snapshotWithSuggestion(),
      configureFixture: enablePromptSuggestions,
    });
    try {
      await placeholderShowsSuggestion();
      const editor = await waitForComposerEditor();
      editor.focus();
      pressKey(editor, "Tab");
      await waitForComposerText(SUGGESTION);
      await vi.waitFor(
        () => {
          expect(
            document.querySelector('[data-testid="composer-prompt-suggestion-hint"]'),
          ).toBeNull();
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }

    useComposerDraftStore.getState().setPrompt(THREAD_REF, "");
    mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: snapshotWithSuggestion(),
      configureFixture: enablePromptSuggestions,
    });
    try {
      await placeholderShowsSuggestion();
      const editor = await waitForComposerEditor();
      editor.focus();
      pressKey(editor, "Escape");
      await vi.waitFor(
        () => {
          expect(document.body.textContent ?? "").not.toContain(SUGGESTION);
        },
        { timeout: 8_000, interval: 16 },
      );
      // Dismissed: Tab no longer fills anything.
      pressKey(editor, "Tab");
      await waitForLayout();
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.prompt ?? "").toBe("");
    } finally {
      resetDismissedPromptSuggestionsForTests();
      await mounted.cleanup();
    }
  });

  it("surrounds selected plain text and preserves the inner selection for repeated wrapping", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-surround-basic" as MessageId,
        targetText: "surround basic",
      }),
    });

    try {
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "selected");
      await waitForComposerText("selected");
      await setComposerSelectionByTextOffsets({
        start: 0,
        end: "selected".length,
      });
      await pressComposerKey("(");
      await waitForComposerText("(selected)");

      await pressComposerKey("[");
      await waitForComposerText("([selected])");
    } finally {
      await mounted.cleanup();
    }
  });

  it("leaves collapsed-caret typing unchanged for surround symbols", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "selected");

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-surround-collapsed" as MessageId,
        targetText: "surround collapsed",
      }),
    });

    try {
      await waitForComposerText("selected");
      await setComposerSelectionByTextOffsets({
        start: "selected".length,
        end: "selected".length,
      });
      await pressComposerKey("(");
      await waitForComposerText("selected(");
    } finally {
      await mounted.cleanup();
    }
  });

  it("supports symmetric and backward-selection surrounds", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "backward");

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-surround-backward" as MessageId,
        targetText: "surround backward",
      }),
    });

    try {
      await waitForComposerText("backward");
      await setComposerSelectionByTextOffsets({
        start: 0,
        end: "backward".length,
        direction: "backward",
      });
      await pressComposerKey("*");
      await waitForComposerText("*backward*");
    } finally {
      await mounted.cleanup();
    }
  });

  it("supports option-produced surround symbols like guillemets", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "quoted");

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-surround-guillemet" as MessageId,
        targetText: "surround guillemet",
      }),
    });

    try {
      await waitForComposerText("quoted");
      await setComposerSelectionByTextOffsets({
        start: 0,
        end: "quoted".length,
      });
      await pressComposerKey("«");
      await waitForComposerText("«quoted»");
    } finally {
      await mounted.cleanup();
    }
  });

  it("supports dead-key composition that resolves to another surround symbol without an extra undo step", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "quoted");

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-surround-dead-quote" as MessageId,
        targetText: "surround dead quote",
      }),
    });

    try {
      await waitForComposerText("quoted");
      await setComposerSelectionByTextOffsets({
        start: 0,
        end: "quoted".length,
      });
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Dead",
          bubbles: true,
          cancelable: true,
        }),
      );
      composerEditor.dispatchEvent(
        new InputEvent("beforeinput", {
          data: "'",
          inputType: "insertCompositionText",
          bubbles: true,
          cancelable: true,
        }),
      );
      const resolvedInputEvent = new InputEvent("beforeinput", {
        data: "'",
        inputType: "insertText",
        bubbles: true,
        cancelable: true,
      });
      composerEditor.dispatchEvent(resolvedInputEvent);
      expect(resolvedInputEvent.defaultPrevented).toBe(true);
      await waitForComposerText("'quoted'");
      await pressComposerUndo();
      await waitForComposerText("quoted");
    } finally {
      await mounted.cleanup();
    }
  });

  it("never undoes another thread's prompt into the thread opened after it", async () => {
    const otherThreadId = ThreadId.make("thread-undo-other");
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(
        createSnapshotForTargetUser({
          targetMessageId: "msg-user-undo-switch" as MessageId,
          targetText: "undo across threads",
        }),
        otherThreadId,
      ),
    });

    try {
      await waitForComposerEditor();
      await page.getByTestId("composer-editor").fill("draft for thread A");
      await waitForComposerText("draft for thread A");

      // The view (and its editor) is reused for the next thread.
      await mounted.router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: LOCAL_ENVIRONMENT_ID, threadId: otherThreadId },
      });
      await waitForURL(
        mounted.router,
        (path) => path === serverThreadPath(otherThreadId),
        "The other thread should open.",
      );
      await vi.waitFor(async () =>
        expect((await waitForComposerEditor()).textContent ?? "").toBe(""),
      );

      await pressComposerUndo();
      await waitForLayout();
      const otherKey = threadKeyFor(otherThreadId);
      expect(useComposerDraftStore.getState().draftsByThreadKey[otherKey]?.prompt ?? "").toBe("");
      expect((await waitForComposerEditor()).textContent ?? "").toBe("");
      // Thread A's draft is untouched.
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.prompt).toBe(
        "draft for thread A",
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("surrounds text after a mention using the correct expanded offsets", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "hi @package.json there");

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-surround-after-mention" as MessageId,
        targetText: "surround after mention",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("package.json");
        },
        { timeout: 8_000, interval: 16 },
      );
      await waitForComposerText("hi @package.json there");
      await setComposerSelectionByTextOffsets({
        start: "hi package.json ".length,
        end: "hi package.json there".length,
      });
      await pressComposerKey("(");
      await waitForComposerText("hi @package.json (there)");
    } finally {
      await mounted.cleanup();
    }
  });

  it("falls back to normal replacement when the selection includes a mention token", async () => {
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "hi @package.json there ");

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-surround-token" as MessageId,
        targetText: "surround token",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("package.json");
        },
        { timeout: 8_000, interval: 16 },
      );
      await selectAllComposerContent();
      await pressComposerKey("(");
      await waitForComposerText("(");
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows runtime mode descriptions in the desktop composer access select", async () => {
    setDraftThreadWithoutWorktree();

    const mounted = await mountChatView({
      viewport: WIDE_FOOTER_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
    });

    try {
      const runtimeModeSelect = await waitForButtonByText("Full access");
      runtimeModeSelect.click();

      expect((await waitForSelectItemContainingText("Supervised")).textContent).toContain(
        "Ask before commands and file changes",
      );

      const autoAcceptItem = await waitForSelectItemContainingText("Auto-accept edits");
      expect(autoAcceptItem.textContent).toContain("Auto-approve edits");
      expect(
        (await waitForSelectItemContainingText("Routine actions proceed without you")).textContent,
      ).toContain("Auto");
      expect((await waitForSelectItemContainingText("Full access")).textContent).toContain(
        "Allow commands and edits without prompts",
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps removed terminal context pills removed when a new one is added", async () => {
    const removedLabel = "Terminal 1 lines 1-2";
    const addedLabel = "Terminal 2 lines 9-10";
    useComposerDraftStore.getState().addTerminalContext(
      THREAD_REF,
      createTerminalContext({
        id: "ctx-removed",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "bun i\nno changes",
      }),
    );

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-terminal-pill-backspace" as MessageId,
        targetText: "terminal pill backspace target",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      const store = useComposerDraftStore.getState();
      const currentPrompt = store.draftsByThreadKey[THREAD_KEY]?.prompt ?? "";
      const nextPrompt = removeInlineTerminalContextPlaceholder(currentPrompt, 0);
      store.setPrompt(THREAD_REF, nextPrompt.prompt);
      store.removeTerminalContext(THREAD_REF, "ctx-removed");

      await vi.waitFor(
        () => {
          expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]).toBeUndefined();
          expect(document.body.textContent).not.toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      useComposerDraftStore.getState().addTerminalContext(
        THREAD_REF,
        createTerminalContext({
          id: "ctx-added",
          terminalLabel: "Terminal 2",
          lineStart: 9,
          lineEnd: 10,
          text: "git status\nOn branch main",
        }),
      );

      await vi.waitFor(
        () => {
          const draft = useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY];
          expect(draft?.terminalContexts.map((context) => context.id)).toEqual(["ctx-added"]);
          expect(document.body.textContent).toContain(addedLabel);
          expect(document.body.textContent).not.toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("disables send when the composer only contains an expired terminal pill", async () => {
    const expiredLabel = "Terminal 1 line 4";
    useComposerDraftStore.getState().addTerminalContext(
      THREAD_REF,
      createTerminalContext({
        id: "ctx-expired-only",
        terminalLabel: "Terminal 1",
        lineStart: 4,
        lineEnd: 4,
        text: "",
      }),
    );

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-expired-pill-disabled" as MessageId,
        targetText: "expired pill disabled target",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(expiredLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(true);
    } finally {
      await mounted.cleanup();
    }
  });

  it("warns when sending text while omitting expired terminal pills", async () => {
    const expiredLabel = "Terminal 1 line 4";
    useComposerDraftStore.getState().addTerminalContext(
      THREAD_REF,
      createTerminalContext({
        id: "ctx-expired-send-warning",
        terminalLabel: "Terminal 1",
        lineStart: 4,
        lineEnd: 4,
        text: "",
      }),
    );
    useComposerDraftStore
      .getState()
      .setPrompt(THREAD_REF, `yoo${INLINE_TERMINAL_CONTEXT_PLACEHOLDER}waddup`);

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-expired-pill-warning" as MessageId,
        targetText: "expired pill warning target",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(expiredLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      sendButton.click();

      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(
            "Expired terminal context omitted from message",
          );
          expect(document.body.textContent).not.toContain(expiredLabel);
          expect(document.body.textContent).toContain("yoowaddup");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("submits pending user input after the final option selection resolves the draft answers", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithPendingUserInput(),
      resolveRpc: (body) => {
        if (body._tag === ORCHESTRATION_WS_METHODS.dispatchCommand) {
          return {
            sequence: fixture.snapshot.snapshotSequence + 1,
          };
        }
        return undefined;
      },
    });

    try {
      const firstOption = await waitForButtonContainingText("Tight");
      await askSettles();
      firstOption.click();

      const finalOption = await waitForButtonContainingText("Conservative");
      await askSettles();
      finalOption.click();

      await vi.waitFor(
        () => {
          const dispatchRequest = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              request.type === "thread.user-input.respond",
          ) as
            | {
                _tag: string;
                type?: string;
                requestId?: string;
                answers?: Record<string, unknown>;
              }
            | undefined;

          expect(dispatchRequest).toMatchObject({
            _tag: ORCHESTRATION_WS_METHODS.dispatchCommand,
            type: "thread.user-input.respond",
            requestId: "req-browser-user-input",
            answers: {
              scope: "Tight",
              risk: "Conservative",
            },
          });
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows a pile of optional questions one at a time and dismisses them all", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithOptionalQuestions(9),
      resolveRpc: (body) =>
        body._tag === ORCHESTRATION_WS_METHODS.dispatchCommand
          ? { sequence: fixture.snapshot.snapshotSequence + 1 }
          : undefined,
    });

    try {
      await expect.element(page.getByText("1 of 9")).toBeVisible();
      expect(
        document.querySelectorAll('.deck-layer[data-layer="shown"] [data-ask="optional"]'),
      ).toHaveLength(1);
      await askSettles();
      await page.getByRole("button", { name: "Dismiss all" }).click();
      await vi.waitFor(() => {
        const dismissals = wsRequests.filter(
          (request) =>
            request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
            request.type === "thread.user-input.respond",
        );
        expect(dismissals).toHaveLength(9);
        expect(dismissals[0]).toMatchObject({
          answers: {},
          userInputIdentity: { runtimeSessionId: "runtime-earlier" },
        });
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps plan follow-up footer actions together and aligned after a real resize", async () => {
    useUiStateStore.getState().setAlwaysUseBuildMode(false);
    const mounted = await mountChatView({
      viewport: WIDE_FOOTER_VIEWPORT,
      snapshot: createSnapshotWithPlanFollowUpPrompt(),
    });

    try {
      const footer = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-chat-composer-footer="true"]'),
        "Unable to find composer footer.",
      );
      const initialModelPicker = await waitForElement(
        findComposerProviderModelPicker,
        "Unable to find provider model picker.",
      );
      const initialModelPickerOffset =
        initialModelPicker.getBoundingClientRect().left - footer.getBoundingClientRect().left;
      const initialImplementButton = await waitForButtonByText("Implement");
      // The round button grows into it.
      await askSettles();
      const initialImplementWidth = initialImplementButton.getBoundingClientRect().width;

      await waitForElement(
        () =>
          document.querySelector<HTMLButtonElement>('button[aria-label="Implementation actions"]'),
        "Unable to find implementation actions trigger.",
      );

      await mounted.setViewport({
        ...WIDE_FOOTER_VIEWPORT,
        width: 1_024,
      });
      await expectComposerActionsContained();

      const implementButton = await waitForButtonByText("Implement");
      const implementActionsButton = await waitForElement(
        () =>
          document.querySelector<HTMLButtonElement>('button[aria-label="Implementation actions"]'),
        "Unable to find implementation actions trigger.",
      );

      await vi.waitFor(
        () => {
          const implementRect = implementButton.getBoundingClientRect();
          const implementActionsRect = implementActionsButton.getBoundingClientRect();
          const compactModelPicker = findComposerProviderModelPicker();
          expect(compactModelPicker).toBeTruthy();

          const compactModelPickerOffset =
            compactModelPicker!.getBoundingClientRect().left - footer.getBoundingClientRect().left;

          const middle = (rect: DOMRect) => rect.top + rect.height / 2;
          expect(implementRect.left - implementActionsRect.right).toBeGreaterThanOrEqual(0);
          expect(implementRect.left - implementActionsRect.right).toBeLessThanOrEqual(8);
          expect(
            Math.abs(middle(implementRect) - middle(implementActionsRect)),
          ).toBeLessThanOrEqual(1);
          expect(Math.abs(implementRect.width - initialImplementWidth)).toBeLessThanOrEqual(1);
          expect(Math.abs(compactModelPickerOffset - initialModelPickerOffset)).toBeLessThanOrEqual(
            1,
          );
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the wide desktop follow-up layout expanded when the footer still fits", async () => {
    useUiStateStore.getState().setAlwaysUseBuildMode(false);
    const mounted = await mountChatView({
      viewport: WIDE_FOOTER_VIEWPORT,
      snapshot: createSnapshotWithPlanFollowUpPrompt({
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.3-codex-spark",
        },
        planMarkdown:
          "# Imaginary Long-Range Plan: Ryco Adaptive Orchestration and Safe-Delay Execution Initiative",
      }),
    });

    try {
      await waitForButtonByText("Implement");

      await vi.waitFor(
        () => {
          const footer = document.querySelector<HTMLElement>('[data-chat-composer-footer="true"]');
          const actions = document.querySelector<HTMLElement>(
            '[data-chat-composer-actions="right"]',
          );

          expect(footer?.dataset.chatComposerFooterCompact).toBe("false");
          expect(actions?.dataset.chatComposerPrimaryActionsCompact).toBe("false");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("compacts the footer when a wide desktop follow-up layout starts overflowing", async () => {
    useUiStateStore.getState().setAlwaysUseBuildMode(false);
    const mounted = await mountChatView({
      viewport: WIDE_FOOTER_VIEWPORT,
      snapshot: createSnapshotWithPlanFollowUpPrompt({
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.3-codex-spark",
        },
        planMarkdown:
          "# Imaginary Long-Range Plan: Ryco Adaptive Orchestration and Safe-Delay Execution Initiative",
      }),
    });

    try {
      await waitForButtonByText("Implement");

      await mounted.setContainerSize({
        width: 804,
        height: WIDE_FOOTER_VIEWPORT.height,
      });

      await expectComposerActionsContained();

      await vi.waitFor(
        () => {
          const footer = document.querySelector<HTMLElement>('[data-chat-composer-footer="true"]');
          const actions = document.querySelector<HTMLElement>(
            '[data-chat-composer-actions="right"]',
          );

          expect(footer?.dataset.chatComposerFooterCompact).toBe("true");
          expect(actions?.dataset.chatComposerPrimaryActionsCompact).toBe("true");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the slash-command menu visible above the composer", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-command-menu-target" as MessageId,
        targetText: "command menu thread",
      }),
    });

    try {
      await waitForComposerEditor();
      await page.getByTestId("composer-editor").fill("/");

      const menuItem = await waitForComposerMenuItem("slash:model");
      const composerForm = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-chat-composer-form="true"]'),
        "Unable to find composer form.",
      );

      await vi.waitFor(
        () => {
          const menuRect = menuItem.getBoundingClientRect();
          const composerRect = composerForm.getBoundingClientRect();
          const hitTarget = document.elementFromPoint(
            menuRect.left + menuRect.width / 2,
            menuRect.top + menuRect.height / 2,
          );

          expect(menuRect.width).toBeGreaterThan(0);
          expect(menuRect.height).toBeGreaterThan(0);
          expect(menuRect.bottom).toBeLessThanOrEqual(composerRect.bottom);
          expect(hitTarget instanceof Element && menuItem.contains(hitTarget)).toBe(true);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  describe("bare @ workspace listing", () => {
    const searchQueries = () =>
      wsRequests
        .filter((request) => request._tag === WS_METHODS.projectsSearchEntries)
        .map((request) => request.query);
    const resolveSearch = (body: { readonly _tag: string }) =>
      body._tag === WS_METHODS.projectsSearchEntries
        ? { entries: [{ path: "src", kind: "directory" }], truncated: false }
        : undefined;

    it("waits for a typed character on servers that reject an empty query", async () => {
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: "msg-user-bare-mention-legacy" as MessageId,
          targetText: "bare mention legacy",
        }),
        resolveRpc: resolveSearch,
      });

      try {
        await waitForServerConfigToApply();
        await waitForComposerEditor();
        await page.getByTestId("composer-editor").fill("@");
        await waitForElement(
          () =>
            Array.from(document.querySelectorAll<HTMLElement>("p")).find(
              (element) => element.textContent === "Type to search files and folders.",
            ) ?? null,
          "Unable to find the bare @ prompt.",
        );
        expect(searchQueries()).not.toContain("");

        await page.getByTestId("composer-editor").fill("@sr");
        await waitForComposerMenuItem("path:directory:src");
        expect(searchQueries()).toContain("sr");
        expect(searchQueries()).not.toContain("");
      } finally {
        await mounted.cleanup();
      }
    });

    it("lists the workspace for a bare @ on servers that advertise it", async () => {
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: "msg-user-bare-mention-capable" as MessageId,
          targetText: "bare mention capable",
        }),
        configureFixture: (nextFixture) => {
          nextFixture.serverConfig = {
            ...nextFixture.serverConfig,
            environment: {
              ...nextFixture.serverConfig.environment,
              capabilities: {
                ...nextFixture.serverConfig.environment.capabilities,
                projectSearchEmptyQuery: true,
              },
            },
          };
        },
        resolveRpc: resolveSearch,
      });

      try {
        await waitForServerConfigToApply();
        await waitForComposerEditor();
        await page.getByTestId("composer-editor").fill("@");
        await waitForComposerMenuItem("path:directory:src");
        expect(searchQueries()).toContain("");
      } finally {
        await mounted.cleanup();
      }
    });

    it("drops the bare listing as soon as a character is typed", async () => {
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createSnapshotForTargetUser({
          targetMessageId: "msg-user-bare-mention-typed" as MessageId,
          targetText: "bare mention typed",
        }),
        configureFixture: (nextFixture) => {
          nextFixture.serverConfig = {
            ...nextFixture.serverConfig,
            environment: {
              ...nextFixture.serverConfig.environment,
              capabilities: {
                ...nextFixture.serverConfig.environment.capabilities,
                projectSearchEmptyQuery: true,
              },
            },
          };
        },
        // A truncated listing: typed queries cannot be narrowed from it locally.
        resolveRpc: (body) =>
          body._tag === WS_METHODS.projectsSearchEntries
            ? body.query === ""
              ? {
                  entries: [
                    { path: ".github", kind: "directory" },
                    { path: "src", kind: "directory" },
                  ],
                  truncated: true,
                }
              : { entries: [{ path: "src/index.ts", kind: "file" }], truncated: false }
            : undefined,
      });

      try {
        await waitForServerConfigToApply();
        await waitForComposerEditor();
        await page.getByTestId("composer-editor").fill("@");
        await waitForComposerMenuItem("path:directory:.github");

        await page.getByTestId("composer-editor").fill("@s");
        // Well inside the typed query's debounce: the unfiltered listing must not
        // stand in for it (Enter would insert `.github`).
        await vi.waitFor(
          () => {
            expect(
              document.querySelector('[data-composer-item-id="path:directory:.github"]'),
            ).toBeNull();
          },
          { timeout: 60, interval: 4 },
        );
        await waitForComposerMenuItem("path:file:src/index.ts");
        expect(searchQueries()).toContain("s");
      } finally {
        await mounted.cleanup();
      }
    });
  });

  it("stages an idle provider target locally and sends it without an unsafe model meta update", async () => {
    useUiStateStore.getState().setAlwaysUseBuildMode(false);
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-context-handoff-stage" as MessageId,
      targetText: "context handoff staging thread",
    });
    const thread = snapshot.threads.find((candidate) => candidate.id === THREAD_ID);
    if (!thread) throw new Error("Expected context handoff thread fixture.");
    Object.assign(thread, { interactionMode: "ask" as const });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot,
      configureFixture: configureContextHandoffProviders,
      resolveRpc: (body) => {
        if (body._tag === ORCHESTRATION_WS_METHODS.dispatchCommand) {
          return { sequence: fixture.snapshot.snapshotSequence + 1 };
        }
        return undefined;
      },
    });

    try {
      await waitForServerConfigToApply();
      const picker = await waitForElement(
        findComposerProviderModelPicker,
        "Unable to find provider/model picker for context handoff.",
      );
      await picker.click();
      await page.getByRole("button", { name: "Claude", exact: true }).click();
      await page.getByText("Sonnet 4.6", { exact: true }).click();
      await waitForLayout();

      const pendingHandoff = await waitForElement(
        () => document.querySelector<HTMLElement>('[data-pending-context-handoff="true"]'),
        "Unable to find the staged context-handoff chip.",
      );
      expect(pendingHandoff.textContent).toContain("Next message hands off context");
      expect(pendingHandoff.textContent).toContain("GPT-5");
      expect(pendingHandoff.textContent).toContain("Sonnet 4.6");
      expect(pendingHandoff.textContent).not.toContain("claude-sonnet-4-6");
      await expect
        .element(page.getByRole("button", { name: "Cancel handoff and keep GPT-5" }))
        .toBeVisible();
      expect(pendingHandoff.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        document
          .querySelector<HTMLElement>('[data-chat-composer-mobile-collapsed="false"]')!
          .getBoundingClientRect().top,
      );

      expect(
        wsRequests.some((request) => request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand),
      ).toBe(false);
      expect(useComposerDraftStore.getState().getComposerDraft(THREAD_REF)).toMatchObject({
        activeProvider: ProviderInstanceId.make("claudeAgent"),
        modelSelectionByProvider: {
          claudeAgent: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-sonnet-4-6",
          },
        },
        interactionMode: "default",
      });
      expect(useComposerDraftStore.getState().stickyActiveProvider).not.toBe(
        ProviderInstanceId.make("claudeAgent"),
      );

      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Continue on the staged target");
      const sendButton = await waitForSendButton();
      sendButton.click();

      await vi.waitFor(
        () => {
          const turnStart = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              request.type === "thread.turn.start",
          );
          expect(turnStart).toMatchObject({
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-sonnet-4-6",
            },
          });
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(document.querySelector('[data-pending-context-handoff="true"]')).toBeNull();
      expect(
        wsRequests.some(
          (request) =>
            request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
            request.type === "thread.meta.update" &&
            "modelSelection" in request,
        ),
      ).toBe(false);
    } finally {
      await mounted.cleanup();
    }
  });

  it("takes a staged handoff back: the model before it, its options and the mode it replaced", async () => {
    useUiStateStore.getState().setAlwaysUseBuildMode(false);
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-context-handoff-cancel" as MessageId,
      targetText: "context handoff cancel thread",
    });
    const thread = snapshot.threads.find((candidate) => candidate.id === THREAD_ID);
    if (!thread) throw new Error("Expected context handoff thread fixture.");
    Object.assign(thread, { interactionMode: "ask" as const });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot,
      configureFixture: configureContextHandoffProviders,
    });

    try {
      await waitForServerConfigToApply();
      const picker = await waitForElement(
        findComposerProviderModelPicker,
        "Unable to find provider/model picker for the handoff to take back.",
      );
      const before = picker.textContent;
      await picker.click();
      await page.getByRole("button", { name: "Claude", exact: true }).click();
      await page.getByText("Sonnet 4.6", { exact: true }).click();

      await page.getByRole("button", { name: /^Cancel handoff and keep GPT-5/u }).click();

      await vi.waitFor(() =>
        expect(document.querySelector('[data-pending-context-handoff="true"]')).toBeNull(),
      );
      await vi.waitFor(() => expect(findComposerProviderModelPicker()?.textContent).toBe(before));
      const draft = useComposerDraftStore.getState().getComposerDraft(THREAD_REF);
      expect(draft).toMatchObject({
        activeProvider: thread.modelSelection.instanceId,
        interactionMode: "ask",
      });
      expect(draft?.modelSelectionByProvider[thread.modelSelection.instanceId]).toEqual(
        thread.modelSelection,
      );
      expect(
        wsRequests.some((request) => request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand),
      ).toBe(false);
    } finally {
      await mounted.cleanup();
    }
  });

  it("changes models inside the active provider without presenting a context handoff", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-same-provider-model-stage" as MessageId,
        targetText: "same provider model staging thread",
      }),
      configureFixture: configureContextHandoffProviders,
      resolveRpc: (body) => {
        if (body._tag === ORCHESTRATION_WS_METHODS.dispatchCommand) {
          return { sequence: fixture.snapshot.snapshotSequence + 1 };
        }
        return undefined;
      },
    });

    try {
      await waitForServerConfigToApply();
      const picker = await waitForElement(
        findComposerProviderModelPicker,
        "Unable to find provider/model picker for same-provider model change.",
      );
      await picker.click();
      await page.getByRole("button", { name: "Codex", exact: true }).click();
      await page.getByText("GPT-5.1", { exact: true }).click();
      await waitForLayout();

      expect(document.querySelector('[data-pending-context-handoff="true"]')).toBeNull();
      expect(useComposerDraftStore.getState().getComposerDraft(THREAD_REF)).toMatchObject({
        activeProvider: ProviderInstanceId.make("codex"),
        modelSelectionByProvider: {
          codex: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.1",
          },
        },
      });

      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Continue with the new Codex model");
      const sendButton = await waitForSendButton();
      sendButton.click();

      await vi.waitFor(
        () => {
          const turnStart = wsRequests.find(
            (request) =>
              request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
              request.type === "thread.turn.start",
          );
          expect(turnStart).toMatchObject({
            modelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.1",
            },
          });
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(document.querySelector('[data-pending-context-handoff="true"]')).toBeNull();
    } finally {
      await mounted.cleanup();
    }
  });

  it("stores a model pick on the chat at once and shows a pick another client stored", async () => {
    const codex = ProviderInstanceId.make("codex");
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-live-model-pick" as MessageId,
        targetText: "live model pick thread",
      }),
      configureFixture: (nextFixture) => {
        configureContextHandoffProviders(nextFixture);
        enableLiveThreadModelSelection(nextFixture);
      },
      resolveRpc: (body) => {
        if (body._tag === ORCHESTRATION_WS_METHODS.dispatchCommand) {
          return { sequence: fixture.snapshot.snapshotSequence + 1 };
        }
        return undefined;
      },
    });
    const storedPicks = () =>
      wsRequests.filter(
        (request) =>
          request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
          request.type === "thread.meta.update" &&
          "modelSelection" in request,
      );

    try {
      await waitForServerConfigToApply();
      const picker = await waitForElement(
        findComposerProviderModelPicker,
        "Unable to find provider/model picker for a live model pick.",
      );
      await picker.click();
      await page.getByRole("button", { name: "Codex", exact: true }).click();
      await page.getByText("GPT-5.1", { exact: true }).click();

      // Stored on the thread without a send, so every client of the node shows it.
      await vi.waitFor(
        () => {
          expect(storedPicks()).toHaveLength(1);
          expect(storedPicks()[0]).toMatchObject({
            threadId: THREAD_ID,
            modelSelection: { instanceId: codex, model: "gpt-5.1" },
          });
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(
        wsRequests.some(
          (request) =>
            request._tag === ORCHESTRATION_WS_METHODS.dispatchCommand &&
            request.type === "thread.turn.start",
        ),
      ).toBe(false);
      pushThreadModelSelection(THREAD_ID, { instanceId: codex, model: "gpt-5.1" });

      // The phone picks GPT-5 again: this composer follows without writing anything back.
      pushThreadModelSelection(THREAD_ID, { instanceId: codex, model: "gpt-5" });
      await vi.waitFor(
        () => {
          expect(
            useComposerDraftStore.getState().getComposerDraft(THREAD_REF)?.modelSelectionByProvider[
              codex
            ],
          ).toMatchObject({ model: "gpt-5" });
          const trigger = findComposerProviderModelPicker();
          expect(trigger?.textContent).toContain("GPT-5");
          expect(trigger?.textContent).not.toContain("GPT-5.1");
        },
        { timeout: 8_000, interval: 16 },
      );
      expect(storedPicks()).toHaveLength(1);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the frozen web phone picker on the current provider", async () => {
    const mounted = await mountChatView({
      viewport: PHONE_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-context-handoff-phone" as MessageId,
        targetText: "frozen phone provider thread",
      }),
      configureFixture: configureContextHandoffProviders,
    });

    try {
      await waitForServerConfigToApply();
      await expandPhoneComposerIfCollapsed();
      const picker = await waitForElement(
        findComposerProviderModelPicker,
        "Unable to find frozen phone provider/model picker.",
      );
      await picker.click();
      await waitForElement(
        () => document.querySelector('[data-slot="mobile-select-sheet-list"]'),
        "Unable to find phone model sheet.",
      );

      expect(document.body.textContent).toContain("GPT-5");
      expect(document.body.textContent).not.toContain("Claude Sonnet 4.6");
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens the model picker when selecting /model", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-model-command-target" as MessageId,
        targetText: "model command thread",
      }),
    });

    try {
      await waitForComposerEditor();
      await page.getByTestId("composer-editor").fill("/mod");

      const menuItem = await waitForComposerMenuItem("slash:model");
      await menuItem.click();

      await vi.waitFor(() => {
        expect(document.querySelector(".model-picker-list")).not.toBeNull();
        expect(findComposerProviderModelPicker()?.textContent).not.toContain("/model");
      });

      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      });

      await vi.waitFor(() => {
        const searchInput = document.querySelector<HTMLInputElement>(
          'input[placeholder="Search models..."]',
        );
        expect(searchInput).not.toBeNull();
        expect(document.activeElement).toBe(searchInput);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("toggles the model picker and shows jump keys immediately from the shortcut", async () => {
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-model-picker-shortcut-target" as MessageId,
      targetText: "model picker shortcut thread",
    });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        projects: snapshot.projects.map((project) =>
          project.id === PROJECT_ID
            ? Object.assign({}, project, {
                defaultModelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "gpt-5.4",
                },
              })
            : project,
        ),
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID
            ? Object.assign({}, thread, {
                modelSelection: {
                  instanceId: ProviderInstanceId.make("codex"),
                  model: "gpt-5.4",
                },
              })
            : thread,
        ),
      },
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "modelPicker.toggle",
              shortcut: {
                key: "m",
                metaKey: false,
                ctrlKey: true,
                shiftKey: true,
                altKey: false,
                modKey: false,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
            {
              command: "thread.jump.1",
              shortcut: {
                key: "1",
                metaKey: false,
                ctrlKey: true,
                shiftKey: false,
                altKey: false,
                modKey: false,
              },
            },
            {
              command: "modelPicker.jump.1",
              shortcut: {
                key: "1",
                metaKey: false,
                ctrlKey: true,
                shiftKey: false,
                altKey: false,
                modKey: false,
              },
              whenAst: { type: "identifier", name: "modelPickerOpen" },
            },
          ],
          providers: [
            {
              ...nextFixture.serverConfig.providers[0]!,
              models: [
                {
                  slug: "gpt-5.1-codex-max",
                  name: "GPT-5.1 Codex Max",
                  isCustom: false,
                  capabilities: createModelCapabilities({
                    optionDescriptors: [
                      {
                        id: "fastMode",
                        label: "Fast Mode",
                        type: "boolean" as const,
                      },
                    ],
                  }),
                },
                {
                  slug: "gpt-5.3-codex",
                  name: "GPT-5.3 Codex",
                  isCustom: false,
                  capabilities: createModelCapabilities({
                    optionDescriptors: [
                      {
                        id: "fastMode",
                        label: "Fast Mode",
                        type: "boolean" as const,
                      },
                    ],
                  }),
                },
                {
                  slug: "gpt-5.4",
                  name: "GPT-5.4",
                  isCustom: false,
                  capabilities: createModelCapabilities({
                    optionDescriptors: [
                      {
                        id: "fastMode",
                        label: "Fast Mode",
                        type: "boolean" as const,
                      },
                    ],
                  }),
                },
              ],
            },
          ],
        };
      },
    });

    try {
      await waitForServerConfigToApply();
      await waitForComposerEditor();

      const initialPath = mounted.router.state.location.pathname;
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "m",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

      await vi.waitFor(() => {
        expect(document.querySelector(".model-picker-list")).not.toBeNull();
      });

      const jumpLabel = isMacPlatform(navigator.platform) ? "⌃1" : "Ctrl+1";
      await vi.waitFor(() => {
        expect(
          Array.from(
            document.querySelectorAll<HTMLElement>('.model-picker-list [data-slot="kbd"]'),
          ).some((element) => element.textContent?.trim() === jumpLabel),
        ).toBe(true);
      });
      expect(mounted.router.state.location.pathname).toBe(initialPath);

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "m",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

      await vi.waitFor(() => {
        expect(document.querySelector(".model-picker-list")).toBeNull();
      });
    } finally {
      releaseModShortcut("Control");
      await mounted.cleanup();
    }
  });

  it("shows a tooltip with the skill description when hovering a skill pill", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-skill-tooltip-target" as MessageId,
        targetText: "skill tooltip thread",
      }),
      configureFixture: (nextFixture) => {
        const provider = nextFixture.serverConfig.providers[0];
        if (!provider) {
          throw new Error("Expected default provider in test fixture.");
        }
        (
          provider as {
            skills: ServerConfig["providers"][number]["skills"];
          }
        ).skills = [
          {
            name: "agent-browser",
            displayName: "Agent Browser",
            description: "Open pages, click around, and inspect web apps.",
            path: "/Users/test/.agents/skills/agent-browser/SKILL.md",
            enabled: true,
          },
        ];
      },
    });

    try {
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "use the $agent-browser ");
      await waitForComposerText("use the $agent-browser ");

      await waitForElement(
        () => document.querySelector<HTMLElement>('[data-composer-skill-chip="true"]'),
        "Unable to find rendered composer skill chip.",
      );
      await page.getByText("Agent Browser").hover();

      await vi.waitFor(
        () => {
          const tooltip = document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]');
          expect(tooltip).not.toBeNull();
          expect(tooltip?.textContent).toContain("Open pages, click around, and inspect web apps.");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });
  it("queues a send into a thread shown from last-known state instead of dispatching it", async () => {
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-last-known-existing" as MessageId,
      targetText: "Existing conversation",
    });
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    const commands: Array<{ readonly type: string }> = [];
    const api = readEnvironmentApi(LOCAL_ENVIRONMENT_ID)!;
    __setEnvironmentApiOverrideForTests(LOCAL_ENVIRONMENT_ID, {
      ...api,
      orchestration: {
        ...api.orchestration,
        dispatchCommand: async (command) => {
          commands.push(command);
          return { sequence: snapshot.snapshotSequence + 1 };
        },
      },
    });
    try {
      await waitForComposerEditor();
      // The rows stay, but they are no longer live (a cached boot, a demotion).
      useStore.getState().demoteEnvironmentStateToCachedSnapshot(LOCAL_ENVIRONMENT_ID, Date.now());
      await waitForLayout();
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Sent before the shell is live");
      await waitForComposerText("Sent before the shell is live");
      const editor = await waitForComposerEditor();
      editor.focus();
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );

      await vi.waitFor(
        () => expect(useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY]).toHaveLength(1),
        { timeout: 8_000, interval: 16 },
      );
      expect(commands.filter((command) => command.type === "thread.turn.start")).toEqual([]);
    } finally {
      useMessageQueueStore.getState().clear(THREAD_KEY);
      __resetEnvironmentApiOverridesForTests();
      await mounted.cleanup();
    }
  });
  it("queues a send while the thread's hosted connection is being established, then sends it", async () => {
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-establishing-existing" as MessageId,
      targetText: "Existing conversation",
    });
    const mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    const commands: Array<{ readonly type: string }> = [];
    const api = readEnvironmentApi(LOCAL_ENVIRONMENT_ID)!;
    __setEnvironmentApiOverrideForTests(LOCAL_ENVIRONMENT_ID, {
      ...api,
      orchestration: {
        ...api.orchestration,
        dispatchCommand: async (command) => {
          commands.push(command);
          return { sequence: snapshot.snapshotSequence + 1 };
        },
      },
    });
    try {
      await waitForComposerEditor();
      // The rows are live; only the connection is still on its way.
      hostedEstablishing.set(true);
      await waitForLayout();
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "Sent while the node connects");
      await waitForComposerText("Sent while the node connects");
      const editor = await waitForComposerEditor();
      editor.focus();
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );

      await vi.waitFor(
        () => expect(useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY]).toHaveLength(1),
        { timeout: 8_000, interval: 16 },
      );
      expect(commands.filter((command) => command.type === "thread.turn.start")).toEqual([]);

      hostedEstablishing.set(false);
      await vi.waitFor(
        () => {
          expect(commands.filter((command) => command.type === "thread.turn.start")).toHaveLength(
            1,
          );
          expect(useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY] ?? []).toEqual([]);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      hostedEstablishing.set(false);
      useMessageQueueStore.getState().clear(THREAD_KEY);
      __resetEnvironmentApiOverridesForTests();
      await mounted.cleanup();
    }
  });

  describe("follow-up while a turn runs", () => {
    type RecordedCommand = { readonly type: string; readonly commandId?: string } & Record<
      string,
      unknown
    >;

    async function mountSteerableRunningThread(
      followUpBehavior: "queue" | "steer",
      sendShortcut: SendShortcut = "enter",
    ) {
      localStorage.setItem(
        "ryco:client-settings:v1",
        JSON.stringify({ ...DEFAULT_CLIENT_SETTINGS, followUpBehavior, sendShortcut }),
      );
      const base = createSnapshotForTargetUser({
        targetMessageId: "msg-follow-up-existing" as MessageId,
        targetText: "Existing turn",
        sessionStatus: "running",
      });
      const snapshot: OrchestrationReadModel = {
        ...base,
        threads: base.threads.map((thread) => ({
          ...thread,
          session: {
            ...thread.session!,
            providerInstanceId: ProviderInstanceId.make("codex"),
            activeTurnId: "follow-up-turn" as TurnId,
          },
        })),
      };
      const mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot,
        configureFixture: (value) => {
          value.serverConfig = {
            ...value.serverConfig,
            providers: value.serverConfig.providers.map((provider) => ({
              ...provider,
              supportsTurnSteering: true,
            })),
          };
        },
      });
      await waitForComposerEditor();
      const commands: RecordedCommand[] = [];
      const api = readEnvironmentApi(LOCAL_ENVIRONMENT_ID)!;
      const dispatchCommand: EnvironmentApi["orchestration"]["dispatchCommand"] = async (
        command,
      ) => {
        commands.push(command as unknown as RecordedCommand);
        return { sequence: snapshot.snapshotSequence + 1 };
      };
      __setEnvironmentApiOverrideForTests(LOCAL_ENVIRONMENT_ID, {
        ...api,
        orchestration: { ...api.orchestration, dispatchCommand },
      });
      return {
        snapshot,
        commands,
        steers: () => commands.filter((command) => command.type === "thread.turn.steer"),
        cleanup: async () => {
          useMessageQueueStore.getState().clear(THREAD_KEY);
          __resetEnvironmentApiOverridesForTests();
          localStorage.removeItem("ryco:client-settings:v1");
          await mounted.cleanup();
        },
      };
    }

    /** Sends `text` with Enter, holding the platform's mod key (Cmd / Ctrl) and Shift as asked. */
    async function submitFollowUp(
      text: string,
      keys: { readonly mod: boolean; readonly shift?: boolean },
    ) {
      useComposerDraftStore.getState().setPrompt(THREAD_REF, text);
      await waitForComposerText(text);
      const editor = await waitForComposerEditor();
      editor.focus();
      pressComposerEnter(editor, keys);
      await vi.waitFor(
        () => expect(useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY]).toHaveLength(1),
        { timeout: 8_000, interval: 16 },
      );
      await waitForLayout();
    }

    const queuedEntry = () => useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY]![0]!;
    const steerAttempt = () =>
      useMessageQueueStore.getState().steerAttemptsByThreadKey[THREAD_KEY]?.[queuedEntry().id];

    it("edits a queued message back into the composer and takes it out of the queue", async () => {
      const harness = await mountSteerableRunningThread("queue");
      try {
        await submitFollowUp("Fix the failing tests", { mod: false });
        await waitForComposerText("");
        await openDeckPanel("queue");
        const edit = page.getByRole("button", { name: /^Edit queued message/ });
        await expect.element(edit).toBeEnabled();
        await edit.click();
        await vi.waitFor(() =>
          expect(useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY] ?? []).toHaveLength(
            0,
          ),
        );
        await waitForComposerText("Fix the failing tests");
        expect(harness.steers()).toHaveLength(0);
      } finally {
        await harness.cleanup();
      }
    });

    it("keeps Edit unavailable while the composer already holds a draft", async () => {
      const harness = await mountSteerableRunningThread("queue");
      try {
        await submitFollowUp("Queued first", { mod: false });
        await waitForComposerText("");
        await openDeckPanel("queue");
        await expect
          .element(page.getByRole("button", { name: /^Edit queued message/ }))
          .toBeEnabled();
        useComposerDraftStore.getState().setPrompt(THREAD_REF, "Still typing");
        await waitForComposerText("Still typing");
        await expect
          .element(page.getByRole("button", { name: /^Edit queued message/ }))
          .toBeDisabled();
        expect(useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY]).toHaveLength(1);
      } finally {
        await harness.cleanup();
      }
    });

    it("steers with Enter in steer mode and shows the row as steering", async () => {
      const harness = await mountSteerableRunningThread("steer");
      try {
        const editor = await waitForComposerEditor();
        await vi.waitFor(() =>
          expect(editor.getAttribute("aria-placeholder") ?? editor.textContent).toContain(
            "Add something to this turn",
          ),
        );
        await submitFollowUp("Steer right now", { mod: false });
        await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
          timeout: 8_000,
          interval: 16,
        });
        expect(harness.steers()[0]).toMatchObject({
          expectedTurnId: "follow-up-turn",
          message: { messageId: queuedEntry().id, text: "Steer right now" },
        });
        expect(steerAttempt()).toMatchObject({
          commandId: harness.steers()[0]!.commandId,
          explicit: false,
        });
        const panel = await openDeckPanel("queue");
        expect(panel.textContent).toContain("Steering…");
        // On its way, so nothing can be done with it.
        expect(panel.querySelector('button[aria-label*="queued message"]')).toBeNull();
      } finally {
        await harness.cleanup();
      }
    });

    it("queues with Mod+Enter in steer mode", async () => {
      const harness = await mountSteerableRunningThread("steer");
      try {
        await submitFollowUp("Wait for the turn", { mod: true });
        await waitForLayout();
        expect(harness.steers()).toEqual([]);
        expect(steerAttempt()).toBeUndefined();
      } finally {
        await harness.cleanup();
      }
    });

    it("queues with Enter and steers explicitly with Mod+Enter in queue mode", async () => {
      const harness = await mountSteerableRunningThread("queue");
      try {
        await submitFollowUp("Queue this one", { mod: false });
        await waitForLayout();
        expect(harness.steers()).toEqual([]);
        useMessageQueueStore.getState().clear(THREAD_KEY);

        await submitFollowUp("Steer this one", { mod: true });
        await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
          timeout: 8_000,
          interval: 16,
        });
        expect(steerAttempt()).toMatchObject({ explicit: true });
      } finally {
        await harness.cleanup();
      }
    });

    it.each([
      ["mod-enter", "Not yet"],
      ["mod-enter-multiline", "Not\nyet"],
    ] as const)(
      "keeps Mod+Enter the send and Mod+Shift+Enter the opposite under %s",
      async (sendShortcut, draft) => {
        const harness = await mountSteerableRunningThread("queue", sendShortcut);
        try {
          const editor = await waitForComposerEditor();
          const escapeRegExp = (text: string) => text.replace(/\+/g, "\\+");
          const inversion = isMacPlatform(navigator.platform) ? "⇧⌘↵" : "Ctrl+Shift+Enter";
          // Enter adds a line instead of sending.
          useComposerDraftStore.getState().setPrompt(THREAD_REF, draft);
          await waitForComposerText(draft);
          editor.focus();
          pressComposerEnter(editor, { mod: false });
          await vi.waitFor(() =>
            expect(
              useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.prompt.split("\n"),
            ).toHaveLength(draft.split("\n").length + 1),
          );
          await waitForLayout();
          expect(useMessageQueueStore.getState().queuesByThreadKey[THREAD_KEY] ?? []).toEqual([]);
          await expect
            .element(
              page.getByRole("button", {
                name: new RegExp(`^Steer\\s*${escapeRegExp(inversion)}$`),
              }),
            )
            .toBeEnabled();

          // Mod+Enter sends as the setting says, a one-line prompt too, so the shortcuts on the
          // buttons stay right; Mod+Shift+Enter does the opposite.
          await submitFollowUp("Queue with the send shortcut", { mod: true });
          await waitForLayout();
          expect(harness.steers()).toEqual([]);
          useMessageQueueStore.getState().clear(THREAD_KEY);

          await submitFollowUp("Steer with the shortcut and Shift", { mod: true, shift: true });
          await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
            timeout: 8_000,
            interval: 16,
          });
          expect(steerAttempt()).toMatchObject({ explicit: true });
        } finally {
          await harness.cleanup();
        }
      },
    );

    it("steers a queued message whose send failed from its row", async () => {
      const harness = await mountSteerableRunningThread("queue");
      try {
        await submitFollowUp("Retry by steering", { mod: false });
        const messageId = queuedEntry().id;
        const queue = useMessageQueueStore.getState();
        expect(queue.beginSend(THREAD_KEY, messageId)).toBe(true);
        queue.finishSend(THREAD_KEY, messageId, false);
        await vi.waitFor(() => expect(queuedEntry().deliveryStatus).toBe("failed"));

        await openDeckPanel("queue");
        await page
          .getByRole("button", { name: /Steer queued message.*into the active turn/ })
          .click();
        await vi.waitFor(() => expect(harness.steers()).toHaveLength(1), {
          timeout: 8_000,
          interval: 16,
        });
        expect(harness.steers()[0]).toMatchObject({
          message: { messageId, text: "Retry by steering" },
        });
        expect(steerAttempt()).toMatchObject({
          commandId: harness.steers()[0]!.commandId,
          explicit: true,
        });
      } finally {
        await harness.cleanup();
      }
    });

    it("does not end a re-steer on a stale deferred rejection of an earlier attempt", async () => {
      const harness = await mountSteerableRunningThread("steer");
      try {
        await submitFollowUp("Steer twice", { mod: false });
        await vi.waitFor(() => expect(harness.steers()).toHaveLength(1));
        const first = harness.steers()[0]!;
        const messageId = queuedEntry().id;
        // The first attempt ended without an outcome reaching this client; steer again.
        useMessageQueueStore.getState().endSteer(THREAD_KEY, messageId, String(first.commandId));
        await openDeckPanel("queue");
        await page
          .getByRole("button", { name: /Steer queued message.*into the active turn/ })
          .click();
        await vi.waitFor(() => expect(harness.steers()).toHaveLength(2));
        const second = harness.steers()[1]!;
        expect(second.commandId).not.toBe(first.commandId);

        // Now the first attempt's deferred rejection arrives: it must not end the re-steer.
        const thread = harness.snapshot.threads.find((candidate) => candidate.id === THREAD_ID)!;
        rpcHarness.emitStreamValue(ORCHESTRATION_WS_METHODS.subscribeThreadWindow, {
          kind: "snapshot",
          snapshot: toThreadWindowSnapshot(harness.snapshot.snapshotSequence + 50, {
            ...thread,
            activities: [
              ...thread.activities,
              {
                id: `turn-steer-rejected:${String(first.commandId)}` as EventId,
                tone: "info",
                kind: "provider.turn.steer.failed",
                summary: "Steer deferred",
                payload: {
                  messageId,
                  expectedTurnId: "follow-up-turn",
                  error: "The turn finished before this message could be steered.",
                  reason: "deferred",
                },
                turnId: "follow-up-turn" as TurnId,
                createdAt: NOW_ISO,
              },
            ],
          }),
        });
        await vi.waitFor(() => {
          const activities = selectThreadByRef(useStore.getState(), THREAD_REF)?.activities ?? [];
          expect(
            activities.some(
              (activity) => activity.id === `turn-steer-rejected:${String(first.commandId)}`,
            ),
          ).toBe(true);
        });
        await waitForLayout();
        await waitForLayout();
        expect(steerAttempt()).toMatchObject({ commandId: second.commandId });
      } finally {
        await harness.cleanup();
      }
    });
  });
});
