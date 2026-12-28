import { ServerIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../../ui/empty";
import { HostedNodeDetail } from "../HostedNodeDetail";
import { HUB_SURFACE_CLASS_NAME } from "../shell/HubSection";
import type { HostedDirectory } from "./useHostedDirectory";

/** What the device list has to say for itself: stale data, a revocation, one error. */
export function HostedDirectoryNotices({ directory }: { readonly directory: HostedDirectory }) {
  const { status, revokedNotice } = directory;
  return (
    <>
      {/* Advisory, and it explains why the rows are disabled — so `status`,
          not the `Alert` default `alert`, which would interrupt. */}
      {status === "stale" ? (
        <div className="mt-4">
          <Alert variant="warning" role="status">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>
              {/* Names the action it actually describes. `nodeSelectionBlocked`
                  gates CONNECTING and nothing else — details, Rename and Revoke
                  are all live in this state, deliberately: a directory whose
                  poll is failing is not the same thing as a Hub that cannot take
                  an owner's revocation, and gating the one irreversible control
                  on a stale read would disable it during exactly the incident it
                  exists for. What could not stand was the banner saying
                  otherwise directly above it. */}
              Directory data is stale. Connecting is unavailable until it refreshes.
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      {revokedNotice ? (
        <div className="mt-4">
          {/* `status`, not `alert`: the revocation succeeded, and an assertive
              live region would interrupt a screen reader mid-sentence to say so.
              It is not auto-dismissed — the next poll may not remove the row, and
              a receipt that outlives the thing it is evidence for is the point. */}
          <Alert variant="warning" role="status">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>{revokedNotice}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {/* One error region, first match wins. Three simultaneous red paragraphs
          above a list of disabled rows read as breakage, and only the first is
          ever actionable. The `status !== "stale"` suppression on the store's
          own message is preserved exactly. */}
      <DirectoryError
        selection={directory.selection}
        routeNotice={directory.routeNotice}
        error={status === "stale" ? null : directory.error}
      />
    </>
  );
}

function DirectoryError({
  selection,
  routeNotice,
  error,
}: {
  readonly selection: string;
  readonly routeNotice: string | null;
  readonly error: string | null;
}) {
  const selectionMessage =
    selection === "authorization-removed"
      ? "Authorization for the previous node was removed."
      : selection === "revoked"
        ? "The previous node or grant was revoked."
        : selection === "incompatible"
          ? "The previous node uses an incompatible relay version."
          : null;
  const message = selectionMessage ?? routeNotice ?? error;
  if (!message) return null;
  return (
    <div className="mt-4">
      <Alert variant="error">
        <TriangleAlertIcon aria-hidden />
        <AlertDescription>{message}</AlertDescription>
      </Alert>
    </div>
  );
}

const FIRST_DEVICE_STEPS: readonly { readonly title: string; readonly detail: string }[] = [
  {
    title: "Install Ryco on a computer",
    detail: "The desktop app, or the CLI on a server you reach over SSH.",
  },
  {
    title: "Link it to this account",
    detail: "It shows a short code. Enter the code here and confirm the computer is yours.",
  },
  {
    title: "Open it from any browser",
    detail: "Its projects and agents appear here, wherever you sign in.",
  },
];

/** An account without devices: how to add the first one, or that an owner has to. */
export function HostedDirectoryEmptyState({
  isOwner,
  onEnroll,
}: {
  readonly isOwner: boolean;
  readonly onEnroll: () => void;
}) {
  if (!isOwner) {
    return (
      <Empty className="min-h-64">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ShieldCheckIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>No devices yet</EmptyTitle>
          <EmptyDescription>
            A device appears here once an owner of this Hub authorizes your account for it.
          </EmptyDescription>
        </EmptyHeader>
        {/* No disabled Add device button for a non-owner: a greyed control implies
            the capability is coming. */}
      </Empty>
    );
  }
  return (
    <section className={cn(HUB_SURFACE_CLASS_NAME, "mt-2 px-4 py-6 sm:px-6")}>
      <div className="flex flex-col gap-8 sm:flex-row sm:items-center sm:gap-12">
        <div className="min-w-0 flex-1">
          <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-foreground">
            <ServerIcon aria-hidden className="size-5" />
          </span>
          <h2 className="mt-4 font-semibold text-lg tracking-tight">Add your first device</h2>
          <p className="mt-1.5 max-w-md text-muted-foreground text-sm leading-relaxed">
            A device is a computer running Ryco. Link one and its projects and coding agents are
            reachable from here.
          </p>
          <Button className="mt-5 phone:min-h-11" onClick={onEnroll}>
            <ServerIcon aria-hidden /> Add device
          </Button>
        </div>
        <ol className="min-w-0 flex-1 space-y-5">
          {FIRST_DEVICE_STEPS.map((step, index) => (
            <li key={step.title} className="flex gap-3">
              <span
                aria-hidden
                className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-[11px] text-muted-foreground tabular-nums"
              >
                {index + 1}
              </span>
              <div className="min-w-0">
                <p className="font-medium text-sm">{step.title}</p>
                <p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">
                  {step.detail}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/** The detail sheet over the directory's own state, with rename and revoke for owners. */
export function HostedDirectoryDetail({ directory }: { readonly directory: HostedDirectory }) {
  return (
    <HostedNodeDetail
      node={directory.detailNode}
      directoryStatus={directory.status}
      browserStatus={directory.browserStatus}
      canRename={directory.isOwner}
      canRevoke={directory.isOwner}
      onOpenChange={(open) => {
        if (!open) directory.openDetail(null);
      }}
      onConnect={(node) => void directory.select(node)}
      onRename={directory.rename}
      onRevoke={directory.revoke}
    />
  );
}
