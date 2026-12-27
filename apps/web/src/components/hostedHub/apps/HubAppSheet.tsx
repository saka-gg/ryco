import type {
  HubAppAccess,
  HubAppActivityEntry,
  HubAppConnection,
  HubAppNode,
} from "@ryco/contracts/hub-apps";
import { HUB_APP_NAME_MAX_CHARS } from "@ryco/contracts/hub-apps";
import { UnplugIcon } from "lucide-react";
import { useCallback, useEffect, useId, useState, type RefCallback } from "react";

import { cn } from "~/lib/utils";
import { useRelativeTimeTick } from "../../../hooks/useRelativeTimeTick";
import { readMotionDurationMs } from "../../../lib/perf/motion";
import { hubAccountApi } from "../../../hostedHub/hubAccountApi";
import {
  disconnectHubApp,
  expireHubSessionIfUnauthorized,
  saveHubApp,
} from "../../../hostedHub/hubApps";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import {
  Sheet,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
} from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { formatEpoch, shortAge } from "../HostedNodeDisplay.logic";
import { HUB_GROUP_CLASS_NAME } from "../shell/HubSection";
import { HubAppAccessEditor } from "./HubAppAccessEditor";
import { HubAppAccountField, HubAppAccountReference } from "./HubAppAccount";
import { accountLabelChange } from "./hubAppAccount.logic";
import { PendingLabel } from "./HubAppDeviceStatus";
import { HubAppConnectionIcon } from "./HubAppIcon";
import { hubAppAccessIssue, sameHubAppAccess } from "./hubAppAccess.logic";
import {
  ACTIVITY_OUTCOME_LABELS,
  connectionOrigin,
  exactTime,
  expiredLabel,
  expiryLabel,
  lastUsedLabel,
  toolLabel,
} from "./hubAppDisplay.logic";

/**
 * One connected app: its name, everything it may do, what it did lately, and
 * the way out. Edits are a draft until Save, so half a change never applies to
 * an app that may be working right now.
 *
 * Keyed by the connection where it is mounted: another app starts its own draft.
 */
export function HubAppSheet({
  connection,
  nodes,
  fromTop = null,
  open,
  onOpenChange,
}: {
  readonly connection: HubAppConnection;
  readonly nodes: ReadonlyArray<HubAppNode>;
  /** Where the row that opened it was: the app's mark and name come from there. */
  readonly fromTop?: number | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const nameId = useId();
  const accountId = useId();
  const openRef = useOpenFromRow(fromTop);
  const nowMs = useRelativeTimeTick(60_000);
  const [name, setName] = useState(connection.name);
  const savedAccount = connection.account?.label ?? null;
  const [account, setAccount] = useState(savedAccount ?? "");
  const [access, setAccess] = useState<HubAppAccess>(connection.access);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const trimmedName = name.trim();
  const nameChanged = trimmedName !== connection.name;
  const accessChanged = !sameHubAppAccess(access, connection.access);
  const issue = trimmedName.length === 0 ? "Give this app a name." : hubAppAccessIssue(access);
  const accountChange = connection.account ? accountLabelChange(account, savedAccount) : {};
  const dirty = nameChanged || accessChanged || accountChange.accountLabel !== undefined;
  const expiry = expiryLabel(connection, nowMs);
  const signInEnded = connection.kind === "oauth" && expiredLabel(connection, nowMs) !== null;

  const save = async () => {
    if (saving || issue !== null) return;
    setSaving(true);
    setError(null);
    const result = await saveHubApp(connection.connectionId, {
      ...(nameChanged ? { name: trimmedName } : {}),
      ...accountChange,
      ...(accessChanged ? { access } : {}),
    });
    setSaving(false);
    if (result.ok) onOpenChange(false);
    else setError(result.message);
  };

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          // The confirmation on top is a sibling dialog root, so one Escape
          // reaches both; it owns the dismissal while it is up.
          if (!next && (confirming || saving)) return;
          onOpenChange(next);
        }}
      >
        <SheetPopup side="right" className="w-full sm:max-w-xl">
          <SheetHeader>
            <div ref={openRef} className="flex min-w-0 items-center gap-3">
              <HubAppConnectionIcon connection={connection} />
              <div className="min-w-0 pr-8">
                <SheetTitle className="truncate text-lg leading-tight">
                  {connection.name}
                </SheetTitle>
                <SheetDescription className="mt-0.5 truncate text-xs">
                  {[connectionOrigin(connection), lastUsedLabel(connection, nowMs), expiry?.text]
                    .filter(Boolean)
                    .join(" · ")}
                </SheetDescription>
              </div>
            </div>
          </SheetHeader>
          <SheetPanel>
            <div ref={openRef} className="space-y-7">
              {signInEnded ? (
                <p className={cn(HUB_GROUP_CLASS_NAME, "px-4 py-3 text-sm leading-relaxed")}>
                  This app was not used for a long time, so its sign-in ended. Connect it again from{" "}
                  {connection.name} to go on with the access below.
                </p>
              ) : null}
              <div className="grid items-start gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <Label htmlFor={nameId} className="flex">
                    Name
                  </Label>
                  <Input
                    id={nameId}
                    className="mt-1.5"
                    value={name}
                    maxLength={HUB_APP_NAME_MAX_CHARS}
                    disabled={saving}
                    autoComplete="off"
                    onChange={(event) => setName(event.currentTarget.value)}
                  />
                </div>
                {connection.account ? (
                  <HubAppAccountField
                    id={accountId}
                    appName={connection.name}
                    saved={savedAccount}
                    value={account}
                    hint="To tell your accounts apart. Only you see it."
                    disabled={saving}
                    onChange={setAccount}
                  />
                ) : null}
                {connection.account?.reference ? (
                  <div className="sm:col-span-2">
                    <HubAppAccountReference reference={connection.account.reference} />
                  </div>
                ) : null}
              </div>
              <HubAppAccessEditor
                access={access}
                nodes={nodes}
                disabled={saving}
                onChange={setAccess}
              />
              <RecentActivity connection={connection} nodes={nodes} nowMs={nowMs} />
              <p className="text-muted-foreground text-xs">
                Connected {formatEpoch(connection.createdAt)}
              </p>
            </div>
          </SheetPanel>
          <SheetFooter className="items-center">
            <Button
              variant="destructive-outline"
              className="sm:mr-auto"
              disabled={saving}
              onClick={() => setConfirming(true)}
            >
              <UnplugIcon aria-hidden /> Disconnect
            </Button>
            <p role="status" className="text-destructive-foreground text-xs empty:hidden">
              {error ?? (dirty ? issue : null)}
            </p>
            <Button
              disabled={!dirty || issue !== null || saving}
              aria-label={saving ? "Saving" : undefined}
              onClick={() => void save()}
            >
              <PendingLabel pending={saving}>Save</PendingLabel>
            </Button>
          </SheetFooter>
        </SheetPopup>
      </Sheet>
      <DisconnectDialog
        connection={connection}
        open={confirming}
        onOpenChange={setConfirming}
        onDisconnected={() => onOpenChange(false)}
      />
    </>
  );
}

/** The farthest what is in the sheet travels, for a row at the bottom of the window. */
const OPEN_RISE_MAX_PX = 40;

/**
 * What is in the sheet settles upward from the side of the row that was pressed,
 * farther for a lower row, while the sheet itself slides in as every sheet does.
 * Header and body go as one, so nothing passes over anything else.
 */
function useOpenFromRow(fromTop: number | null): RefCallback<HTMLElement> {
  return useCallback(
    (element: HTMLElement | null) => {
      if (element === null || fromTop === null) return;
      const duration = readMotionDurationMs("--app-motion-duration-pane", 360);
      if (duration === 0) return;
      const rise = OPEN_RISE_MAX_PX * Math.min(1, Math.max(0, fromTop / window.innerHeight));
      element.animate([{ opacity: 0.4, transform: `translateY(${String(rise)}px)` }, {}], {
        duration,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });
    },
    [fromTop],
  );
}

function DisconnectDialog({
  connection,
  open,
  onOpenChange,
  onDisconnected,
}: {
  readonly connection: HubAppConnection;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDisconnected: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disconnect = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await disconnectHubApp(connection.connectionId);
    setPending(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onOpenChange(false);
    onDisconnected();
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && pending) return;
        onOpenChange(next);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect {connection.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            It loses access to every device at once. Threads it started keep running, and you can
            connect it again later.
          </AlertDialogDescription>
          {error ? (
            <p role="alert" className="text-destructive-foreground text-sm">
              {error}
            </p>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" disabled={pending} />}>
            Cancel
          </AlertDialogClose>
          <Button variant="destructive" disabled={pending} onClick={() => void disconnect()}>
            {pending ? "Disconnecting…" : "Disconnect"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

const ACTIVITY_ROWS = 20;

type ActivityRead =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly entries: ReadonlyArray<HubAppActivityEntry> };

function RecentActivity({
  connection,
  nodes,
  nowMs,
}: {
  readonly connection: HubAppConnection;
  readonly nodes: ReadonlyArray<HubAppNode>;
  readonly nowMs: number;
}) {
  const [read, setRead] = useState<ActivityRead>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    const operation = new AbortController();
    setRead({ status: "loading" });
    hubAccountApi.listHubAppActivity(connection.connectionId, operation.signal).then(
      (entries) => setRead({ status: "ready", entries }),
      (error: unknown) => {
        if (operation.signal.aborted) return;
        void expireHubSessionIfUnauthorized(error);
        setRead({ status: "error" });
      },
    );
    return () => operation.abort();
  }, [attempt, connection.connectionId]);

  return (
    <section>
      <h3 className="font-medium text-sm">Recent activity</h3>
      <p className="mt-0.5 text-muted-foreground text-xs">
        What it asked for in the last 30 days. Never what was in it.
      </p>
      {read.status === "loading" ? (
        <Skeleton className="mt-2.5 h-24 w-full rounded-xl" />
      ) : read.status === "error" ? (
        <p role="status" className="mt-2.5 text-muted-foreground text-sm">
          The activity could not be loaded.{" "}
          <Button size="xs" variant="outline" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </Button>
        </p>
      ) : read.entries.length === 0 ? (
        <p className="mt-2.5 text-muted-foreground text-sm">Nothing yet.</p>
      ) : (
        <>
          <ul role="list" className={cn(HUB_GROUP_CLASS_NAME, "mt-2.5 divide-y divide-border/50")}>
            {(showAll ? read.entries : read.entries.slice(0, ACTIVITY_ROWS)).map((entry, index) => (
              <li
                key={`${String(entry.at)}:${entry.tool}:${String(index)}`}
                // The device gives way on a phone, where the tool and how it went matter more.
                className="grid grid-cols-[minmax(0,1fr)_5.25rem_4.75rem] items-baseline gap-3 px-4 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,9rem)_5.25rem_4.75rem]"
              >
                <span className="truncate">{toolLabel(entry.tool)}</span>
                <span className="hidden truncate text-muted-foreground text-xs sm:block">
                  {entry.nodeId === null
                    ? null
                    : (nodes.find((node) => node.nodeId === entry.nodeId)?.label ??
                      "Removed device")}
                </span>
                <span
                  className={cn(
                    "text-xs",
                    entry.outcome === "ok"
                      ? "text-muted-foreground"
                      : entry.outcome === "waiting"
                        ? "text-warning-foreground"
                        : "text-destructive-foreground",
                  )}
                >
                  {ACTIVITY_OUTCOME_LABELS[entry.outcome]}
                </span>
                <time
                  dateTime={new Date(entry.at).toISOString()}
                  title={exactTime(entry.at)}
                  className="whitespace-nowrap text-right text-muted-foreground text-xs tabular-nums"
                >
                  {shortAge(entry.at, nowMs)}
                </time>
              </li>
            ))}
          </ul>
          {!showAll && read.entries.length > ACTIVITY_ROWS ? (
            <Button
              size="xs"
              variant="ghost"
              className="mt-2 text-muted-foreground"
              onClick={() => setShowAll(true)}
            >
              Show all {read.entries.length}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
