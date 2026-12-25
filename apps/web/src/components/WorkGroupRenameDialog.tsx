import { WORK_GROUP_TITLE_MAX_LENGTH } from "@ryco/contracts/thread-work-group";
import type { ScopedThreadRef } from "@ryco/contracts";
import { useState } from "react";

import { selectSidebarThreadSummaryByRef, useStore } from "../store";
import { renameWorkGroup } from "../workGroupTitle";
import { mountDialog } from "./chat/mountDialog";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

export function openWorkGroupRenameDialog(target: ScopedThreadRef, currentTitle: string): void {
  mountDialog((close) => (
    <WorkGroupRenameDialog target={target} currentTitle={currentTitle} onClose={close} />
  ));
}

/** Renames a work group; its first thread keeps the title. */
export function WorkGroupRenameDialog(props: {
  readonly target: ScopedThreadRef;
  readonly currentTitle: string;
  readonly onClose: () => void;
}) {
  const [title, setTitle] = useState(props.currentTitle);
  const [saving, setSaving] = useState(false);
  const renamed = useStore(
    (state) =>
      selectSidebarThreadSummaryByRef(state, props.target)?.workGroup?.customTitle !== undefined,
  );
  const next = title.trim();
  const save = async (value: string | null) => {
    setSaving(true);
    const ok = await renameWorkGroup(props.target, value);
    setSaving(false);
    if (ok) props.onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-sm" bottomStickOnMobile={false}>
        <form
          noValidate
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (next && !saving) void save(next);
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename group</DialogTitle>
            <DialogDescription>The threads in it keep their own titles.</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Input
              nativeInput
              aria-label="Group title"
              autoFocus
              autoComplete="off"
              maxLength={WORK_GROUP_TITLE_MAX_LENGTH}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              onFocus={(event) => event.target.select()}
            />
          </DialogPanel>
          <DialogFooter>
            {renamed ? (
              <Button
                type="button"
                variant="ghost"
                className="sm:mr-auto"
                disabled={saving}
                onClick={() => void save(null)}
              >
                Use generated title
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!next || saving}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
