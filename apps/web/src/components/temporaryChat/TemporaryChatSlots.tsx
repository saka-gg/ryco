import type { EnvironmentId, ScopedThreadRef, ServerConfig } from "@ryco/contracts";
import { TEMPORARY_THREAD_TITLE } from "@ryco/shared/temporaryThreadTitle";
import { HatGlassesIcon } from "lucide-react";

import type { DraftId } from "../../composerDraftStore";
import { useEnvironmentServerConfigSelector } from "../../hooks/useChatsAvailability";
import { preloadableLazy, useLazyComponentReady } from "../../lib/preloadableLazy";
import { selectSidebarThreadSummaryByRef, useStore } from "../../store";

// One chunk for all of them; only an app with a temporary chat, or a new chat's page, loads it.
const surfaces = () => import("./temporaryChatSurfaces");
const LazyBadge = preloadableLazy(() => surfaces().then((module) => module.TemporaryChatBadge));
const LazyBar = preloadableLazy(() => surfaces().then((module) => module.TemporaryChatBar));
const LazyDraftPill = preloadableLazy(() => surfaces().then((module) => module.TemporaryDraftPill));

const LazyRowTime = preloadableLazy(() => surfaces().then((module) => module.TemporaryRowTime));
const LazyRowHint = preloadableLazy(() => surfaces().then((module) => module.TemporaryRowHint));

const supportsTemporaryChats = (config: ServerConfig | null) =>
  config?.environment.capabilities.temporaryThreads === true;

/** A temporary chat's badge in the header or its line over the composer; nothing for another. */
export function TemporaryChatSlot({
  threadRef,
  place,
}: {
  readonly threadRef: ScopedThreadRef | null | undefined;
  readonly place: "header" | "composer";
}) {
  const temporary = useStore(
    (state) =>
      threadRef != null &&
      selectSidebarThreadSummaryByRef(state, threadRef)?.temporary !== undefined,
  );
  const Surface = place === "header" ? LazyBadge : LazyBar;
  const ready = useLazyComponentReady(Surface, temporary);
  return temporary && ready && threadRef ? <Surface threadRef={threadRef} /> : null;
}

/** The button over a new chat's composer, on a node that has temporary chats. */
export function TemporaryDraftSlot(props: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onClosed?: (() => void) | undefined;
}) {
  const supported = useEnvironmentServerConfigSelector(props.environmentId, supportsTemporaryChats);
  const ready = useLazyComponentReady(LazyDraftPill, supported);
  return supported && ready ? <LazyDraftPill {...props} /> : null;
}

/** The mark of a temporary chat's row, with the time it has left once that is short. */
export function TemporaryRowMark({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const ready = useLazyComponentReady(LazyRowTime, true);
  return (
    <>
      <HatGlassesIcon aria-label={TEMPORARY_THREAD_TITLE} className="size-3 shrink-0" />
      {ready ? <LazyRowTime threadRef={threadRef} /> : null}
    </>
  );
}

/** What the mark says on hover. */
export function TemporaryRowHint({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const ready = useLazyComponentReady(LazyRowHint, true);
  return ready ? <LazyRowHint threadRef={threadRef} /> : TEMPORARY_THREAD_TITLE;
}
