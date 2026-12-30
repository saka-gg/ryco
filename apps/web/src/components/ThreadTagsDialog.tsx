import { isArchivedThreadStub, isFullThreadEntry } from "@ryco/client-runtime/state/threads";
import { THREAD_TAG_MAX_LENGTH, THREAD_TAGS_MAX_PER_THREAD } from "@ryco/contracts/thread-tags";
import type { ScopedThreadRef } from "@ryco/contracts";
import {
  collectThreadTags,
  hasThreadTag,
  parseThreadTagInput,
  threadTagInputMessage,
  threadTagKey,
} from "@ryco/shared/threadTags";
import { CheckIcon, PlusIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { shownThreadTitle } from "../sharingMode";
import {
  selectSidebarThreadsAcrossEnvironments,
  selectSidebarThreadSummaryByRef,
  useStore,
} from "../store";
import { setThreadTagged } from "../threadTags";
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
import { Toggle } from "./ui/toggle";

const NO_TAGS: ReadonlyArray<string> = [];

/**
 * Edits a thread's tags: every tag in use as a toggle, and a field that adds a new one. Each
 * change is sent at once and shows when the node's update arrives. Loaded on demand through
 * `openThreadTagEditor`.
 */
export function openThreadTagsDialog(target: ScopedThreadRef): void {
  mountDialog((close) => <ThreadTagsDialog target={target} onClose={close} />);
}

export function ThreadTagsDialog(props: {
  readonly target: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const id = useId();
  const summary = useStore((state) => selectSidebarThreadSummaryByRef(state, props.target));
  const threads = useStore(selectSidebarThreadsAcrossEnvironments);
  const tags = summary && !isArchivedThreadStub(summary) ? (summary.tags ?? NO_TAGS) : NO_TAGS;
  // The thread's own tags first (as it spells them), then the others in use, most used first.
  const options = useMemo(() => {
    const own = tags.map((tag) => ({ tag, applied: true }));
    const others = collectThreadTags(threads.filter(isFullThreadEntry))
      .filter((usage) => !hasThreadTag(tags, usage.tag))
      .map((usage) => ({ tag: usage.tag, applied: false }));
    return [...own, ...others];
  }, [tags, threads]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Tags sent and not yet confirmed by the node: their toggles wait.
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const full = tags.length >= THREAD_TAGS_MAX_PER_THREAD;

  const send = async (tag: string, tagged: boolean) => {
    const key = threadTagKey(tag);
    setPendingKeys((current) => new Set(current).add(key));
    await setThreadTagged(props.target, tag, tagged);
    setPendingKeys((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  };

  const addDraft = () => {
    const parsed = parseThreadTagInput(draft);
    if (!parsed.ok) {
      setError(threadTagInputMessage(parsed.reason));
      return;
    }
    setDraft("");
    setError(null);
    if (hasThreadTag(tags, parsed.tag)) return;
    if (full) {
      setError(`A thread carries at most ${THREAD_TAGS_MAX_PER_THREAD} tags.`);
      return;
    }
    void send(parsed.tag, true);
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
            addDraft();
          }}
        >
          <DialogHeader>
            <DialogTitle>Tags</DialogTitle>
            <DialogDescription>
              {summary
                ? `Group “${shownThreadTitle(summary)}” with other threads.`
                : "This thread is gone."}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              {options.length > 0 ? (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tags">
                  {options.map((option) => {
                    const pending = pendingKeys.has(threadTagKey(option.tag));
                    return (
                      <Toggle
                        key={threadTagKey(option.tag)}
                        size="xs"
                        variant="outline"
                        className="max-w-full px-2 text-xs"
                        pressed={option.applied}
                        disabled={!summary || pending || (!option.applied && full)}
                        onPressedChange={(pressed) => void send(option.tag, pressed)}
                      >
                        {option.applied ? <CheckIcon aria-hidden className="size-3" /> : null}
                        <span className="truncate">{option.tag}</span>
                      </Toggle>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No tags yet.</p>
              )}
              <div className="flex gap-2">
                <Input
                  nativeInput
                  id={`${id}-new`}
                  aria-label="New tag"
                  placeholder="New tag"
                  autoFocus
                  autoComplete="off"
                  maxLength={THREAD_TAG_MAX_LENGTH}
                  disabled={!summary}
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setError(null);
                  }}
                />
                <Button
                  type="submit"
                  variant="outline"
                  disabled={!summary || draft.trim().length === 0}
                >
                  <PlusIcon aria-hidden />
                  Add
                </Button>
              </div>
              {error ? (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {error}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" onClick={props.onClose}>
              Done
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
