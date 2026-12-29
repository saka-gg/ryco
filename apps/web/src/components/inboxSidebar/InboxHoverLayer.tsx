import { type ReactNode, useMemo, useState } from "react";

import {
  preloadableLazy,
  useLazyComponentReady,
  usePreloadWhenIdle,
} from "../../lib/preloadableLazy";
import { Tooltip, type TooltipCreateHandle, TooltipPopup } from "../ui/tooltip";
import { InboxHintContext, type InboxHintHandle } from "./InboxRowHint";
import type { InboxPreviewPayload } from "./InboxRowPreview";

// Keep the detailed card off the first thread's critical path. The row can
// still identify itself if the chunk is slow or the browser is offline.
const LazyInboxPreview = preloadableLazy(() =>
  import("./InboxRowPreview").then((module) => module.InboxPreview),
);

export type InboxPreviewHandle = ReturnType<typeof TooltipCreateHandle<InboxPreviewPayload>>;

/**
 * The inbox's two hover surfaces: one card for every row and work group (it glides between
 * hovered rows and cross-fades its content) and one hint for every precise
 * target inside a row (glyph, change request, time, machine).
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
  readonly children: ReactNode;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);
  usePreloadWhenIdle(LazyInboxPreview, true);
  const ready = useLazyComponentReady(LazyInboxPreview, previewOpen, {
    onLoadError: (error) => console.warn("Inbox preview failed to load.", error),
  });
  const context = useMemo(
    () => ({ handle: props.hintHandle, disabled: previewOpen }),
    [props.hintHandle, previewOpen],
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
    </InboxHintContext>
  );
}
