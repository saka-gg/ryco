import { WORK_GROUP_TITLE_MAX_LENGTH } from "@ryco/contracts/thread-work-group";
import { useState } from "react";

import { renameWorkGroup, type WorkGroupRenameTarget } from "../workGroupTitle";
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

export function openWorkGroupRenameDialog(group: WorkGroupRenameTarget): void {
  mountDialog((close) => <WorkGroupRenameDialog group={group} onClose={close} />);
}

export function WorkGroupRenameDialog(props: {
  readonly group: WorkGroupRenameTarget;
  readonly onClose: () => void;
}) {
  const { group } = props;
  const [title, setTitle] = useState(group.currentTitle);
  const [saving, setSaving] = useState(false);
  const next = title.trim();
  const run = async (saves: ReadonlyArray<Promise<boolean>>) => {
    setSaving(true);
    const saved = await Promise.all(saves);
    setSaving(false);
    if (saved.every(Boolean)) props.onClose();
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
            if (next && !saving) void run([renameWorkGroup(group.target, next)]);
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
            {group.titled.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                className="sm:mr-auto"
                disabled={saving}
                onClick={() => void run(group.titled.map((ref) => renameWorkGroup(ref, null)))}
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
