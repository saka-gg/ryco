import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

import { CheckpointRevertChoiceDialog } from "./CheckpointRevertChoiceDialog";

describe("CheckpointRevertChoiceDialog", () => {
  it("animates in when it mounts already wanted open, as a dialog loaded on demand does", async () => {
    let started = false;
    const observer = new MutationObserver(() => {
      started ||= document.querySelector('[role="alertdialog"][data-starting-style]') !== null;
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    const onSettle = vi.fn();
    await render(
      <CheckpointRevertChoiceDialog
        request={{ kind: "edit-from-here", keepFilesAvailable: true, keptChangesTurnCount: null }}
        onSettle={onSettle}
      />,
    );

    await expect.element(page.getByText("Edit from here?")).toBeVisible();
    observer.disconnect();
    expect(started).toBe(true);
    expect(onSettle).not.toHaveBeenCalled();
  });
});
