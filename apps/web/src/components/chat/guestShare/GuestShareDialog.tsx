import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import {
  GUEST_SHARE_DEFAULT_TTL_MINUTES,
  type GuestShareProposal,
  type GuestShareView,
} from "@ryco/contracts/guest-share";
import { isLoopbackHostname } from "@ryco/shared/loopbackHost";
import { CheckIcon, CopyIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { getEnvironmentHttpBaseUrl, readEnvironmentConnection } from "~/environments/runtime";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { errorMessage } from "~/lib/errorMessage";

import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { toastManager } from "../../ui/toast";
import {
  GUEST_SHARE_TTL_OPTIONS,
  guestShareLink,
  guestShareLinkDetail,
} from "./guestShareDialog.logic";
import type { GuestShareStateResult } from "./useGuestShareState";

/** Runs one owner action, marking it busy and toasting a failure. */
async function runGuestShareAction(
  setBusy: (key: string | null) => void,
  key: string,
  failureTitle: string,
  action: () => Promise<unknown>,
): Promise<void> {
  setBusy(key);
  try {
    await action();
  } catch (error) {
    toastManager.add({
      type: "error",
      title: failureTitle,
      description: errorMessage(error, "The node did not answer. Try again."),
    });
  } finally {
    setBusy(null);
  }
}

interface CreatedLink {
  readonly shareId: string;
  readonly url: string;
}

/**
 * The owner's guest-sharing controls for one thread: create a link (shown once:
 * the node keeps only its hash), see who joined and who is watching, approve
 * or reject what guests propose, remove a guest, revoke a link. Every action is
 * enforced by the node; this dialog only asks.
 */
export function GuestShareDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly shareState: GuestShareStateResult;
}) {
  const { open, onOpenChange, environmentId, threadId, shareState } = props;
  const [ttlMinutes, setTtlMinutes] = useState(GUEST_SHARE_DEFAULT_TTL_MINUTES);
  const [busy, setBusy] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedLink | null>(null);
  const baseUrl = getEnvironmentHttpBaseUrl(environmentId);
  const loopback = baseUrl !== null && isLoopbackHostname(new URL(baseUrl).hostname);

  const run = (key: string, failureTitle: string, action: () => Promise<unknown>) =>
    runGuestShareAction(setBusy, key, failureTitle, action);

  const guestShare = () => {
    const client = readEnvironmentConnection(environmentId)?.client;
    if (!client) throw new Error("This thread's node is not connected.");
    return client.guestShare;
  };

  const createLink = () =>
    run("create", "Could not create a guest link", async () => {
      if (baseUrl === null) return;
      const result = await guestShare().create({ threadId, expiresInMinutes: ttlMinutes });
      setCreated({ shareId: result.share.shareId, url: guestShareLink(baseUrl, result.token) });
    });

  const shares = shareState.state?.shares ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setCreated(null);
        onOpenChange(next);
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UsersIcon className="size-4" />
            Share with a guest
          </DialogTitle>
          <DialogDescription>
            A guest sees this thread's conversation and can propose messages. Nothing a guest sends
            reaches the agent until you approve it. Guests never see files, diffs, terminal output,
            tool details or other threads.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-5">
          {shareState.status === "unavailable" ? (
            <p className="text-muted-foreground text-sm">
              Guest sharing is not available for this thread: only the owner of a node that supports
              it can share.
            </p>
          ) : (
            <>
              <section className="space-y-2">
                {baseUrl === null ? (
                  <p className="text-muted-foreground text-xs">
                    Guest links open this node's own address, so they can be created only on a
                    direct connection to the node. You can still manage existing links here.
                  </p>
                ) : (
                  <div className="flex items-center gap-2">
                    <Select
                      value={String(ttlMinutes)}
                      onValueChange={(value) => {
                        const minutes = Number(value);
                        if (GUEST_SHARE_TTL_OPTIONS.some((option) => option.minutes === minutes))
                          setTtlMinutes(minutes);
                      }}
                    >
                      <SelectTrigger size="sm" className="w-36" aria-label="Link expires after">
                        <SelectValue>
                          {GUEST_SHARE_TTL_OPTIONS.find((option) => option.minutes === ttlMinutes)
                            ?.label ?? ""}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup alignItemWithTrigger={false}>
                        {GUEST_SHARE_TTL_OPTIONS.map((option) => (
                          <SelectItem
                            key={option.minutes}
                            hideIndicator
                            value={String(option.minutes)}
                          >
                            Expires in {option.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                    <Button
                      size="sm"
                      disabled={busy !== null || shareState.status !== "ready"}
                      onClick={() => void createLink()}
                    >
                      Create link
                    </Button>
                  </div>
                )}
                {created ? <CreatedLinkField link={created} loopback={loopback} /> : null}
              </section>
              {shares.length === 0 ? (
                shareState.status === "ready" ? (
                  <p className="text-muted-foreground text-sm">No guest links yet.</p>
                ) : null
              ) : (
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="font-medium text-sm">
                      {shares.length === 1 ? "1 active link" : `${shares.length} active links`}
                    </h3>
                    {shares.length > 1 ? (
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        disabled={busy !== null}
                        onClick={() =>
                          run("revoke-all", "Could not revoke the links", async () => {
                            await guestShare().revokeAll({ threadId });
                            setCreated(null);
                          })
                        }
                      >
                        Revoke all
                      </Button>
                    ) : null}
                  </div>
                  <ul className="space-y-3">
                    {shares.map((share) => (
                      <ShareRow
                        key={share.shareId}
                        share={share}
                        busy={busy}
                        onRevoke={() =>
                          run(`revoke:${share.shareId}`, "Could not revoke the link", async () => {
                            await guestShare().revoke({ shareId: share.shareId });
                            setCreated((current) =>
                              current?.shareId === share.shareId ? null : current,
                            );
                          })
                        }
                        onRemoveGuest={(guestId) =>
                          run(`guest:${guestId}`, "Could not remove the guest", () =>
                            guestShare().removeGuest({ shareId: share.shareId, guestId }),
                          )
                        }
                        onDecide={(proposal, decision) =>
                          run(
                            `proposal:${proposal.proposalId}`,
                            decision === "approve"
                              ? "Could not send the guest's message"
                              : "Could not reject the guest's message",
                            () =>
                              guestShare().decideMessage({
                                shareId: share.shareId,
                                proposalId: proposal.proposalId,
                                decision,
                              }),
                          )
                        }
                      />
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function CreatedLinkField(props: { readonly link: CreatedLink; readonly loopback: boolean }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () =>
      toastManager.add({ type: "error", title: "Could not copy the link. Copy it by hand." }),
  });
  return (
    <div className="space-y-1.5 rounded-xl border border-border/70 bg-muted/24 p-3">
      <div className="flex items-center gap-2">
        <Input
          readOnly
          size="sm"
          value={props.link.url}
          aria-label="Guest link"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          size="sm"
          variant="outline"
          aria-label="Copy guest link"
          onClick={() => copyToClipboard(props.link.url)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        Copy it now: it is shown only once. Anyone with the link can watch until it expires or you
        revoke it, and it keeps working when the node restarts.
        {props.loopback
          ? " This address works only on this computer; share the node's network address instead."
          : ""}
      </p>
    </div>
  );
}

function ShareRow(props: {
  readonly share: GuestShareView;
  readonly busy: string | null;
  readonly onRevoke: () => void;
  readonly onRemoveGuest: (guestId: string) => void;
  readonly onDecide: (proposal: GuestShareProposal, decision: "approve" | "reject") => void;
}) {
  const { share, busy } = props;
  const pending = share.proposals.filter((proposal) => proposal.status === "pending");
  const decided = share.proposals.filter((proposal) => proposal.status !== "pending").slice(0, 5);
  return (
    <li className="space-y-2 rounded-xl border border-border/70 p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground text-xs">{guestShareLinkDetail(share)}</span>
        <Button
          size="xs"
          variant="destructive-outline"
          disabled={busy !== null}
          onClick={props.onRevoke}
        >
          Revoke
        </Button>
      </div>
      {share.guests.length === 0 ? (
        <p className="text-muted-foreground text-xs">Nobody has joined yet.</p>
      ) : (
        <ul className="space-y-1">
          {share.guests.map((guest) => (
            <li key={guest.guestId} className="flex items-center justify-between gap-3 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden
                  className={
                    guest.connections > 0
                      ? "size-2 shrink-0 rounded-full bg-success"
                      : "size-2 shrink-0 rounded-full bg-muted-foreground/40"
                  }
                />
                <span className="truncate">{guest.name}</span>
                <span className="shrink-0 text-muted-foreground text-xs">
                  {guest.connections > 0 ? "watching" : "away"}
                </span>
              </span>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => props.onRemoveGuest(guest.guestId)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {pending.length > 0 ? (
        <ul className="space-y-2">
          {pending.map((proposal) => (
            <li key={proposal.proposalId} className="space-y-2 rounded-lg bg-muted/40 p-2.5">
              <p className="text-muted-foreground text-xs">{proposal.guestName} proposes:</p>
              <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm">
                {proposal.text}
              </p>
              <div className="flex justify-end gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => props.onDecide(proposal, "reject")}
                >
                  Reject
                </Button>
                <Button
                  size="xs"
                  disabled={busy !== null}
                  onClick={() => props.onDecide(proposal, "approve")}
                >
                  Approve and send
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {decided.length > 0 ? (
        <ul className="space-y-0.5">
          {decided.map((proposal) => (
            <li key={proposal.proposalId} className="truncate text-muted-foreground text-xs">
              {proposal.status === "approved" ? "Sent" : "Rejected"}: {proposal.guestName}: "
              {proposal.text}"
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
