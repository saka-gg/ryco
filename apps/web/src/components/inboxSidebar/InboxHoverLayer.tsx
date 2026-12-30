import { type ReactNode, useMemo, useState } from "react";

import {
  preloadableLazy,
  useLazyComponentReady,
  usePreloadWhenIdle,
} from "../../lib/preloadableLazy";
import { Tooltip, type TooltipCreateHandle, TooltipPopup } from "../ui/tooltip";
import {
  InboxHintContext,
  type InboxHintHandle,
  type InboxPullRequestListHandle,
} from "./InboxRowHint";
import type { InboxPreviewPayload } from "./InboxRowPreview";

// Keep the detailed card off the first thread's critical path. The row can
// still identify itself if the chunk is slow or the browser is offline.
const LazyInboxPreview = preloadableLazy(() =>
  import("./InboxRowPreview").then((module) => module.InboxPreview),
);

// The same chunk as the card: both open from a row, and it is loaded when idle.
const LazyInboxPullRequestList = preloadableLazy(() =>
  import("./InboxRowPreview").then((module) => module.InboxPullRequestList),
);

export type InboxPreviewHandle = ReturnType<typeof TooltipCreateHandle<InboxPreviewPayload>>;

/**
 * The inbox's hover surfaces: one card for every row and work group (it glides between
 * hovered rows and cross-fades its content) and one hint for every precise
 * target inside a row (glyph, change request, time, machine). The counts of a
 * thread with several change requests open a third: the list of them.
 *
 * Base UI closes a hover-opened tooltip when a nested trigger is hovered, and
 * keeps it shut while one is. That is right before the card opens: a hint says
 * exactly one thing. Once the card is open the pointer crosses hints on its way
 * into it, so hints are disabled and the card stays usable. Only hint elements
 * re-render on that switch; `children` (the list) keeps its identity.
 */
export function InboxHoverLayer(props: {
  readonly previewHandle: InboxPreviewHandle;
  readonly hintHandle: InboxHintHandle;
  readonly pullRequestsHandle: InboxPullRequestListHandle;
  readonly children: ReactNode;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  usePreloadWhenIdle(LazyInboxPreview, true);
  const ready = useLazyComponentReady(LazyInboxPreview, previewOpen, {
    onLoadError: (error) => console.warn("Inbox preview failed to load.", error),
  });
  const [listOpen, setListOpen] = useState(false);
  usePreloadWhenIdle(LazyInboxPullRequestList, true);
  const listReady = useLazyComponentReady(LazyInboxPullRequestList, listOpen, {
    onLoadError: (error) => console.warn("Inbox pull request list failed to load.", error),
  });
  const { hintHandle, previewHandle, pullRequestsHandle } = props;
  const context = useMemo(
    () => ({ handle: hintHandle, previewHandle, pullRequestsHandle, disabled: previewOpen }),
    [hintHandle, previewHandle, pullRequestsHandle, previewOpen],
  );
  return (
    <InboxHintContext value={context}>
      {props.children}
      <Tooltip handle={props.previewHandle} onOpenChange={(open) => setPreviewOpen(open)}>
        {({ payload }) => (
          <TooltipPopup align="start" side="right" sideOffset={10}>
            {payload && ready ? (
              <LazyInboxPreview payload={payload} />
            ) : payload && "group" in payload ? (
              payload.group.title
            ) : (
              payload?.row.title
            )}
          </TooltipPopup>
        )}
      </Tooltip>
      <Tooltip handle={props.hintHandle}>
        {({ payload }) => (
          <TooltipPopup side="top" sideOffset={6}>
            {payload}
          </TooltipPopup>
        )}
      </Tooltip>
      <Tooltip handle={pullRequestsHandle} onOpenChange={(open) => setListOpen(open)}>
        {({ payload }) => (
          <TooltipPopup align="end" side="bottom" sideOffset={6}>
            {payload && listReady ? (
              <LazyInboxPullRequestList payload={payload} />
            ) : payload ? (
              `${payload.requests.length} ${payload.shortName}s`
            ) : null}
          </TooltipPopup>
        )}
      </Tooltip>
    </InboxHintContext>
  );
}
