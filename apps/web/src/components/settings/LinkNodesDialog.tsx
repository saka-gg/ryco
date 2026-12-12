// FILE: LinkNodesDialog.tsx
// Purpose: The "Link nodes" dialog: pick two nodes, the role each grants the other, whether
//          agents ask before acting, and both directions (default) or one; then hold both nodes,
//          link each direction (registering it with the Hub when this app is signed in to one)
//          and show how each went, with a retry of what failed.
// Layer: Web UI, in the Linked nodes chunk. Orchestration: `linkNodes`.

import {
  linkNodes,
  registerWithHub,
  type LinkDirectionKey,
  type LinkDirectionOutcome,
  type LinkNodeSide,
  type LinkNodesStep,
} from "@ryco/client-runtime/nodeLinks";
import type { NodePickerExtrasMap } from "@ryco/client-runtime/projectCopy/nodePicker";
import { settingsNodeLinksMessages } from "@ryco/client-runtime/i18n/messages/settingsNodeLinks";
import type { EnvironmentId } from "@ryco/contracts";
import type { NodeLinkRole } from "@ryco/contracts/node-links";
import { CheckIcon, CircleAlertIcon } from "lucide-react";
import { useMemo, useState } from "react";

import {
  holdNodeForLinks,
  readHubLinkRegistrar,
  readNodeAddresses,
  type HeldLinkNode,
} from "../../environments/nodeLinksAccess";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { errorMessage } from "../../lib/errorMessage";
import { NodePicker } from "../projectNodes/NodePicker";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import {
  directionLinked,
  extraEndpointsForLink,
  hubRegistrationNote,
  type HubRegistrationNote,
  type LinkableNode,
  type LinkRepair,
} from "./LinkedNodesSettings.logic";
import { hubRegistrationText, linkableNodeReason } from "./useLinkableNodes";

const ROLES: ReadonlyArray<NodeLinkRole> = ["operator", "viewer"];

/** One direction's settings: the role the target grants, and whether agents ask first. */
interface DirectionDraft {
  readonly role: NodeLinkRole;
  readonly ask: boolean;
}

const DEFAULT_DIRECTION: DirectionDraft = { role: "operator", ask: true };

const HUB_NOTE_TONE_CLASS: Record<HubRegistrationNote["tone"], string> = {
  muted: "text-muted-foreground",
  warning: "text-warning-foreground",
  error: "text-destructive-foreground",
};

interface DirectionView {
  readonly step: LinkNodesStep | "waiting";
  readonly outcome: LinkDirectionOutcome | null;
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

function isRole(value: unknown): value is NodeLinkRole {
  return value === "viewer" || value === "operator";
}

export function LinkNodesDialog(props: {
  readonly repair: LinkRepair | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly nodes: ReadonlyArray<LinkableNode>;
  readonly onLinked: () => void;
}) {
  const { nodes, repair } = props;
  const t = useTranslation(settingsNodeLinksMessages);
  const formatters = useLocaleFormatters();
  const linkable = nodes.filter((node) => node.unavailable === null);
  // Keep the identity the user chose even if a reconnect changes the server
  // behind this route while the dialog is open. An idle Hub route has none yet.
  const selection = (key: EnvironmentId | null) => {
    const node = nodes.find((entry) => entry.key === key);
    return { key, own: node?.needsConnection ? null : (node?.environmentId ?? null) };
  };
  const [firstSelection, setFirstSelection] = useState(() =>
    selection(repair?.source ?? linkable[0]?.key ?? null),
  );
  const [secondSelection, setSecondSelection] = useState(() =>
    selection(repair?.target ?? linkable[1]?.key ?? null),
  );
  const firstKey = firstSelection.key;
  const secondKey = secondSelection.key;
  // `onSecond`: the first node acting on the second (what the second grants it).
  const [onSecond, setOnSecond] = useState<DirectionDraft>(
    repair ? { role: repair.role, ask: repair.ask } : DEFAULT_DIRECTION,
  );
  const [onFirst, setOnFirst] = useState<DirectionDraft>(DEFAULT_DIRECTION);
  const [twoWay, setTwoWay] = useState(!repair);
  const [running, setRunning] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [views, setViews] = useState<Partial<Record<LinkDirectionKey, DirectionView>>>({});

  const first = nodes.find((node) => node.key === firstKey) ?? null;
  const second = nodes.find((node) => node.key === secondKey) ?? null;
  const started = Object.keys(views).length > 0;

  const firstExtras = useMemo<NodePickerExtrasMap>(
    () =>
      Object.fromEntries(
        nodes.map((node) => [node.key, { disabledReason: linkableNodeReason(t, node) }]),
      ),
    [nodes, t],
  );
  const secondExtras = useMemo<NodePickerExtrasMap>(
    () =>
      Object.fromEntries(
        nodes.map((node) => [
          node.key,
          {
            disabledReason:
              node.key === firstKey ? t("dialog.pickedFirst") : linkableNodeReason(t, node),
          },
        ]),
      ),
    [firstKey, nodes, t],
  );

  const sideOf = (node: LinkableNode, other: LinkableNode, held: HeldLinkNode): LinkNodeSide => ({
    environmentId: held.environmentId,
    label: node.label,
    api: held.api,
    ...(node.hubEnvironmentId === null ? {} : { hubEnvironmentId: node.hubEnvironmentId }),
    extraEndpoints: extraEndpointsForLink({
      targetAddresses: readNodeAddresses(node.key),
      actingIsThisDevice: other.entry.isThisDevice,
    }),
  });

  /** Links the directions not linked yet: both at first, only the failed one on a retry. */
  const run = async () => {
    if (!first || !second || running) return;
    const pending: Array<LinkDirectionKey> = (
      twoWay ? (["aToB", "bToA"] as const) : (["aToB"] as const)
    ).filter((direction) => !directionLinked(views[direction]?.outcome));
    if (pending.length === 0) return;
    setRunning(true);
    setConnectError(null);
    setConnecting(true);
    const holds = await Promise.allSettled([
      holdNodeForLinks(first.key),
      holdNodeForLinks(second.key),
    ]);
    setConnecting(false);
    const [heldFirst, heldSecond] = holds;
    if (heldFirst.status === "rejected" || heldSecond.status === "rejected") {
      for (const hold of holds) if (hold.status === "fulfilled") hold.value.release();
      const failed = heldFirst.status === "rejected" ? first : second;
      const reason =
        heldFirst.status === "rejected"
          ? heldFirst.reason
          : (heldSecond as PromiseRejectedResult).reason;
      setConnectError(
        t("dialog.connectFailed", { node: failed.label, message: errorMessage(reason, "") }),
      );
      setRunning(false);
      return;
    }
    const firstId = heldFirst.value.environmentId;
    const secondId = heldSecond.value.environmentId;
    if (
      (firstSelection.own !== null && firstId !== firstSelection.own) ||
      (!first.needsConnection && firstId !== first.environmentId) ||
      (secondSelection.own !== null && secondId !== secondSelection.own) ||
      (!second.needsConnection && secondId !== second.environmentId)
    ) {
      heldFirst.value.release();
      heldSecond.value.release();
      setConnectError(t("dialog.identityChanged"));
      setRunning(false);
      return;
    }
    // A retry must reach the same peers even if a cold route has gone idle again.
    setFirstSelection({ key: firstKey, own: firstId });
    setSecondSelection({ key: secondKey, own: secondId });
    setViews((current) => {
      const next = { ...current };
      for (const direction of pending) next[direction] = { step: "waiting", outcome: null };
      return next;
    });
    const registrar = readHubLinkRegistrar();
    const firstSide = sideOf(first, second, heldFirst.value);
    const secondSide = sideOf(second, first, heldSecond.value);
    const progress =
      (key: LinkDirectionKey) => (_direction: LinkDirectionKey, step: LinkNodesStep) =>
        setViews((current) => {
          return { ...current, [key]: { step, outcome: current[key]?.outcome ?? null } };
        });
    const settle = (key: LinkDirectionKey, outcome: LinkDirectionOutcome | null) => {
      if (!outcome) return;
      setViews((current) => ({ ...current, [key]: { step: outcome.status, outcome } }));
    };
    const linkPending = async () => {
      for (const direction of pending) {
        const [acting, target, draft] =
          direction === "aToB"
            ? [firstSide, secondSide, onSecond]
            : [secondSide, firstSide, onFirst];
        const previous = views[direction]?.outcome;
        if (previous?.status === "linked") {
          // The two nodes have already committed the link. Retrying just
          // registration preserves its key and creates no second invitation.
          if (
            previous.actingEnvironmentId !== acting.environmentId ||
            previous.targetEnvironmentId !== target.environmentId
          ) {
            settle(direction, previous);
            continue;
          }
          const hub = await registerWithHub(registrar, {
            linkId: previous.linkId,
            sourceEnvironmentId: acting.hubEnvironmentId,
            targetEnvironmentId: target.hubEnvironmentId,
            role: previous.link.role,
          });
          settle(direction, { ...previous, hub });
          continue;
        }
        const result = await linkNodes({
          a: acting,
          b: target,
          roleOnB: draft.role,
          agentWritesOnB: draft.ask ? "ask" : "auto",
          roleOnA: draft.role,
          agentWritesOnA: draft.ask ? "ask" : "auto",
          twoWay: false,
          randomBytes,
          registerWithHub: registrar,
          onProgress: progress(direction),
        });
        settle(direction, result.aToB);
      }
    };
    // `.finally` rather than `try`/`finally`, which the React Compiler does not support.
    await linkPending().finally(() => {
      heldFirst.value.release();
      heldSecond.value.release();
      setRunning(false);
      props.onLinked();
    });
  };

  const directions: ReadonlyArray<{
    readonly key: LinkDirectionKey;
    readonly acting: LinkableNode;
    readonly target: LinkableNode;
  }> =
    first && second
      ? [
          { key: "aToB", acting: first, target: second },
          ...(twoWay ? [{ key: "bToA" as const, acting: second, target: first }] : []),
        ]
      : [];
  const outcomes = directions.map((direction) => views[direction.key]?.outcome ?? null);
  const finished = started && !running && outcomes.every((outcome) => outcome !== null);
  const linkedCount = outcomes.filter(directionLinked).length;
  const allLinked = finished && linkedCount === directions.length;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        // A run holds both nodes and sends credentials: it finishes before the dialog closes.
        if (!open && running) return;
        props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-h-[calc(100dvh-2rem)] sm:max-w-2xl" showCloseButton={!running}>
        <DialogHeader>
          <DialogTitle>{t("dialog.title")}</DialogTitle>
          <DialogDescription>{t("dialog.description")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            {started ? null : (
              <>
                <fieldset className="space-y-2">
                  <legend className="mb-2 text-xs font-medium text-foreground">
                    {t("dialog.first")}
                  </legend>
                  <NodePicker
                    aria-label={t("dialog.first")}
                    nodes={nodes.map((node) => node.entry)}
                    extras={firstExtras}
                    requirements={{ requireMutate: false, allowOffline: true }}
                    value={firstKey}
                    onValueChange={(key) => {
                      setFirstSelection(selection(key));
                      if (key === secondKey) {
                        setSecondSelection(
                          selection(linkable.find((node) => node.key !== key)?.key ?? null),
                        );
                      }
                    }}
                  />
                </fieldset>
                <fieldset className="space-y-2">
                  <legend className="mb-2 text-xs font-medium text-foreground">
                    {t("dialog.second")}
                  </legend>
                  <NodePicker
                    aria-label={t("dialog.second")}
                    nodes={nodes.map((node) => node.entry)}
                    extras={secondExtras}
                    requirements={{ requireMutate: false, allowOffline: true }}
                    value={secondKey}
                    onValueChange={(key) => setSecondSelection(selection(key))}
                  />
                </fieldset>
              </>
            )}
            {first && second ? (
              <div className="space-y-3">
                <DirectionCard
                  acting={first}
                  target={second}
                  draft={onSecond}
                  onDraftChange={setOnSecond}
                  editable={!started}
                  view={views.aToB}
                />
                {twoWay ? (
                  <DirectionCard
                    acting={second}
                    target={first}
                    draft={onFirst}
                    onDraftChange={setOnFirst}
                    editable={!started}
                    view={views.bToA}
                  />
                ) : null}
                {started ? null : (
                  <label className="flex items-start justify-between gap-4 rounded-lg border border-border/70 px-3.5 py-3">
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-foreground">
                        {t("dialog.bothDirections")}
                      </span>
                      <span className="block text-[11.5px] text-muted-foreground">
                        {t("dialog.bothDirectionsDescription", {
                          first: first.label,
                          second: second.label,
                        })}
                      </span>
                    </span>
                    <Switch
                      checked={twoWay}
                      onCheckedChange={setTwoWay}
                      aria-label={t("dialog.bothDirections")}
                    />
                  </label>
                )}
              </div>
            ) : null}
            {connecting && first && second ? (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
                <Spinner className="size-3" />
                {t("dialog.connecting", { node: formatters.list([first.label, second.label]) })}
              </p>
            ) : null}
            {connectError ? (
              <p className="text-xs text-destructive-foreground" role="alert">
                {connectError}
              </p>
            ) : null}
            {finished ? (
              <p
                className={
                  allLinked ? "text-xs text-foreground" : "text-xs text-destructive-foreground"
                }
                role="status"
              >
                {allLinked
                  ? t("outcome.linked")
                  : linkedCount > 0
                    ? t("outcome.partial")
                    : t("outcome.failed")}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          {allLinked ? (
            <Button onClick={() => props.onOpenChange(false)}>{t("dialog.close")}</Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={running}
                onClick={() => props.onOpenChange(false)}
              >
                {finished ? t("dialog.close") : t("dialog.cancel")}
              </Button>
              <Button
                disabled={
                  running ||
                  !first ||
                  !second ||
                  first.unavailable !== null ||
                  second.unavailable !== null
                }
                onClick={() => void run()}
              >
                {running ? <Spinner className="size-3.5" /> : null}
                {running
                  ? t("dialog.submitting")
                  : finished || connectError
                    ? t("dialog.tryAgain")
                    : t("dialog.submit")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function DirectionCard(props: {
  readonly acting: LinkableNode;
  readonly target: LinkableNode;
  readonly draft: DirectionDraft;
  readonly onDraftChange: (draft: DirectionDraft) => void;
  readonly editable: boolean;
  readonly view: DirectionView | undefined;
}) {
  const { acting, target, draft, view } = props;
  const t = useTranslation(settingsNodeLinksMessages);
  const names = { node: acting.label, peer: target.label };
  const hubNote = hubRegistrationNote(view?.outcome);
  return (
    <div className="space-y-3 rounded-lg border border-border/70 px-3.5 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-xs font-medium text-foreground">
          {t("dialog.direction", names)}
        </p>
        {view ? <DirectionStatus view={view} acting={acting} target={target} /> : null}
      </div>
      {hubNote ? (
        <p className={`text-[11.5px] ${HUB_NOTE_TONE_CLASS[hubNote.tone]}`}>
          {hubRegistrationText(t, hubNote, names)}
        </p>
      ) : null}
      {props.editable ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <span className="text-[11.5px] text-muted-foreground">
              {t("dialog.role", { peer: target.label })}
            </span>
            <Select
              value={draft.role}
              onValueChange={(value) => {
                if (isRole(value)) props.onDraftChange({ ...draft, role: value });
              }}
            >
              <SelectTrigger size="sm" aria-label={t("dialog.role", { peer: target.label })}>
                <SelectValue>{t(`role.${draft.role}`)}</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {ROLES.map((role) => (
                  <SelectItem key={role} value={role}>
                    <span className="flex flex-col">
                      <span>{t(`role.${role}`)}</span>
                      <span className="text-[11px] text-muted-foreground">
                        {t(`role.${role}Description`)}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <label className="flex items-start justify-between gap-3">
            <span className="min-w-0">
              <span className="block text-[11.5px] text-foreground">{t("dialog.ask")}</span>
              <span className="block text-[11px] text-muted-foreground">
                {t("dialog.askDescription", names)}
              </span>
            </span>
            <Switch
              checked={draft.ask}
              onCheckedChange={(ask) => props.onDraftChange({ ...draft, ask })}
              aria-label={t("outbound.askLabel", names)}
            />
          </label>
        </div>
      ) : null}
    </div>
  );
}

function DirectionStatus(props: {
  readonly view: DirectionView;
  readonly acting: LinkableNode;
  readonly target: LinkableNode;
}) {
  const { view } = props;
  const t = useTranslation(settingsNodeLinksMessages);
  const names = { node: props.acting.label, peer: props.target.label };
  if (directionLinked(view.outcome)) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-xs text-success-foreground dark:text-success">
        <CheckIcon className="size-3.5" />
        {t("step.linked")}
      </span>
    );
  }
  if (view.outcome?.status === "linked") {
    return <CircleAlertIcon aria-hidden="true" className="size-3.5 text-destructive-foreground" />;
  }
  if (view.outcome?.status === "failed") {
    return (
      <span className="flex min-w-0 items-start gap-1 text-xs text-destructive-foreground">
        <CircleAlertIcon className="mt-px size-3.5 shrink-0" />
        <span className="min-w-0">{t("step.failed", { message: view.outcome.message })}</span>
      </span>
    );
  }
  const text =
    view.step === "preparing"
      ? t("step.preparing", names)
      : view.step === "redeeming"
        ? t("step.redeeming", names)
        : t("step.waiting");
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      {view.step === "waiting" ? null : <Spinner className="size-3" />}
      {text}
    </span>
  );
}
