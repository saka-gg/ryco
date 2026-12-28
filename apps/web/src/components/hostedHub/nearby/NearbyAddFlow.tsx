import type {
  DesktopNearbyDevices,
  DesktopNearbyNetworkDevice,
} from "@ryco/contracts/desktop-nearby-devices";
import { CheckIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { refreshHubDirectory, useHubDirectoryState } from "../../../hostedHub/hubDirectory";
import { hubAccountApi } from "../../../hostedHub/hubAccountApi";
import type { HostedHubNode, HostedNodeEnrollment } from "../../../hostedHub/types";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Spinner } from "../../ui/spinner";
import { platformLabel } from "../HostedNodeDisplay.logic";
import { HubChangingText } from "../shell/HubMotion";
import { HubPage } from "../shell/HubPage";
import { HUB_SURFACE_CLASS_NAME } from "../shell/HubSection";
import { addNearbyDevice, type NearbyAdding, type NearbyAddingState } from "./nearbyAdding";
import { nearbyFailureText, spacedCode } from "./nearbyDevices.logic";

const NAME_MAX_LENGTH = 100;
/** The device asks the Hub every few seconds whether it was added. */
const ARRIVAL_POLL_MS = 2_000;
const ARRIVAL_POLLS = 25;

/** Adding one device that was found on the network, from the press to its name. */
export function NearbyAddFlow({
  bridge,
  device,
  onBack,
  onDone,
}: {
  readonly bridge: DesktopNearbyDevices;
  readonly device: DesktopNearbyNetworkDevice;
  /** To the list again. */
  readonly onBack: () => void;
  readonly onDone: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  return (
    <Attempt
      key={attempt}
      bridge={bridge}
      device={device}
      onAgain={() => setAttempt((value) => value + 1)}
      onBack={onBack}
      onDone={onDone}
    />
  );
}

function Attempt({
  bridge,
  device,
  onAgain,
  onBack,
  onDone,
}: {
  readonly bridge: DesktopNearbyDevices;
  readonly device: DesktopNearbyNetworkDevice;
  readonly onAgain: () => void;
  readonly onBack: () => void;
  readonly onDone: () => void;
}) {
  const [state, setState] = useState<NearbyAddingState>({ phase: "asking" });
  const addingRef = useRef<NearbyAdding | null>(null);
  useEffect(() => {
    const adding = addNearbyDevice({ bridge, deviceId: device.id, onState: setState });
    addingRef.current = adding;
    return () => adding.stop();
  }, [bridge, device.id]);

  switch (state.phase) {
    case "asking":
    case "waiting":
    case "confirm":
    case "approving":
      return (
        <Compare
          device={device}
          state={state}
          onApprove={() => void addingRef.current?.approve()}
          onRefuse={() => void addingRef.current?.refuse()}
          onBack={onBack}
        />
      );
    case "added":
      return (
        <Added device={device} enrollment={state.enrollment} onAnother={onBack} onDone={onDone} />
      );
    case "refused":
      return (
        <Ended
          title="Nothing was added"
          text={`Another code means that something else on this network answered in ${device.name}’s name. Look for it again, or enter the code it shows after “ryco hub enroll”.`}
          onBack={onBack}
        />
      );
    case "failed":
      return (
        <Ended
          title={`${device.name} was not added`}
          text={nearbyFailureText(state.failure, device.name)}
          onAgain={state.failure === "declined" || state.failure === "added" ? null : onAgain}
          onBack={onBack}
        />
      );
  }
}

/** Focus follows the page, so a screen reader starts at what is new. */
function useFocusedHeading() {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return ref;
}

function Compare({
  device,
  state,
  onApprove,
  onRefuse,
  onBack,
}: {
  readonly device: DesktopNearbyNetworkDevice;
  readonly state: Extract<
    NearbyAddingState,
    { readonly phase: "asking" | "waiting" | "confirm" | "approving" }
  >;
  readonly onApprove: () => void;
  readonly onRefuse: () => void;
  readonly onBack: () => void;
}) {
  const titleRef = useFocusedHeading();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const agreed = state.phase === "confirm" || state.phase === "approving";
  useEffect(() => {
    if (agreed) confirmRef.current?.focus({ preventScroll: true });
  }, [agreed]);
  const code = state.phase === "asking" ? null : state.code;
  return (
    <HubPage
      titleRef={titleRef}
      title={`Is this ${device.name}?`}
      description="Both show the same code, so you know that this computer talks to that one and to nobody in between."
    >
      <section className={`${HUB_SURFACE_CLASS_NAME} settings-subsections-enter`}>
        <div className="flex flex-col items-center px-4 pt-9 pb-8 text-center">
          <p
            aria-label={code === null ? "Asking for a code" : `Code ${code.split("").join(" ")}`}
            className="font-mono font-medium text-4xl tabular-nums tracking-[0.12em]"
          >
            {code === null ? (
              <span className="text-muted-foreground/40">··· ···</span>
            ) : (
              <HubChangingText text={spacedCode(code)} />
            )}
          </p>
          <p className="mt-4 max-w-md text-muted-foreground text-sm leading-relaxed">
            {agreed ? (
              <>
                {device.name} agreed. Add it if it showed this code. Your account can then use its
                files, terminals and agents.
              </>
            ) : device.kind === "server" ? (
              <>
                In a terminal on {device.name} run{" "}
                <code className="whitespace-nowrap font-mono text-foreground">ryco hub nearby</code>
                , compare the code and agree there.
              </>
            ) : (
              <>Ryco on {device.name} shows a code now. Compare it and agree there.</>
            )}
          </p>
        </div>
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-border/60 border-t px-4 py-3">
          <p role="status" className="flex items-center gap-2 text-muted-foreground text-xs">
            {agreed ? (
              `${platformLabel(state.enrollment.platformOs)} · ${state.enrollment.platformArch} · Ryco ${state.enrollment.clientVersion} · ${device.address}`
            ) : (
              <>
                <Spinner aria-hidden className="size-3.5" />
                {code === null ? `Asking ${device.name}…` : `Waiting for ${device.name}…`}
              </>
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {agreed ? (
              <>
                <Button variant="ghost" disabled={state.phase === "approving"} onClick={onRefuse}>
                  It showed another code
                </Button>
                <Button ref={confirmRef} disabled={state.phase === "approving"} onClick={onApprove}>
                  {state.phase === "approving" ? "Adding…" : "Add device"}
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={onBack}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      </section>
    </HubPage>
  );
}

function Ended({
  title,
  text,
  onAgain = null,
  onBack,
}: {
  readonly title: string;
  readonly text: ReactNode;
  readonly onAgain?: (() => void) | null;
  readonly onBack: () => void;
}) {
  const titleRef = useFocusedHeading();
  return (
    <HubPage titleRef={titleRef} title={title} description={<p role="alert">{text}</p>}>
      <div className="flex flex-wrap gap-2">
        {onAgain === null ? null : <Button onClick={onAgain}>Try again</Button>}
        <Button variant={onAgain === null ? "default" : "ghost"} onClick={onBack}>
          Back to found devices
        </Button>
      </div>
    </HubPage>
  );
}

/** The account's entry of the device that was just added, once the device has joined. */
function useArrivedNode(enrollment: HostedNodeEnrollment): {
  readonly node: HostedHubNode | null;
  readonly gaveUp: boolean;
} {
  const { nodes } = useHubDirectoryState();
  const [polls, setPolls] = useState(0);
  const node =
    nodes.find(
      (candidate) =>
        candidate.label === enrollment.label &&
        candidate.revokedAt === null &&
        candidate.createdAt >= enrollment.createdAt,
    ) ?? null;
  const waiting = node === null && polls < ARRIVAL_POLLS;
  useEffect(() => {
    if (!waiting) return;
    const timer = globalThis.setTimeout(() => {
      void refreshHubDirectory().finally(() => setPolls((count) => count + 1));
    }, ARRIVAL_POLL_MS);
    return () => globalThis.clearTimeout(timer);
  }, [polls, waiting]);
  return { node, gaveUp: node === null && !waiting };
}

/** Its name, while it is on the person's mind: the Hub's own is the machine's and a tag. */
function Added({
  device,
  enrollment,
  onAnother,
  onDone,
}: {
  readonly device: DesktopNearbyNetworkDevice;
  readonly enrollment: HostedNodeEnrollment;
  readonly onAnother: () => void;
  readonly onDone: () => void;
}) {
  const titleRef = useFocusedHeading();
  const { node, gaveUp } = useArrivedNode(enrollment);
  const [name, setName] = useState(device.name);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = name.trim();
  const finish = async (next: () => void) => {
    if (node === null || label === "" || label === node.label) return next();
    setSaving(true);
    setFailed(false);
    try {
      await hubAccountApi.renameNode(node.id, label);
      await refreshHubDirectory();
      next();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void finish(onDone);
  };
  return (
    <HubPage
      titleRef={titleRef}
      title={
        <span className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-success/12 text-success-foreground"
          >
            <CheckIcon className="size-3.5" />
          </span>
          {device.name} is on your account
        </span>
      }
      description="Its projects and agents are on your home page, here and wherever you sign in."
    >
      <form onSubmit={submit} className={`${HUB_SURFACE_CLASS_NAME} settings-subsections-enter`}>
        <div className="px-4 py-4">
          <Label htmlFor="nearby-device-name">Name</Label>
          <Input
            id="nearby-device-name"
            className="mt-1.5 max-w-sm"
            maxLength={NAME_MAX_LENGTH}
            value={name}
            disabled={saving}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <p role="status" className="mt-2 text-muted-foreground text-xs">
            {failed ? (
              <span className="text-destructive-foreground">
                The name was not saved. Try again, or rename it on your home page.
              </span>
            ) : node === null ? (
              gaveUp ? (
                "It has not joined yet. You can name it on your home page once it has."
              ) : (
                `${device.name} is joining…`
              )
            ) : (
              "How everybody who uses this device sees it."
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-border/60 border-t px-4 py-3">
          <Button
            type="button"
            variant="ghost"
            disabled={saving || (node === null && !gaveUp)}
            onClick={() => void finish(onAnother)}
          >
            Add another device
          </Button>
          <Button type="submit" disabled={saving || (node === null && !gaveUp)}>
            {saving ? "Saving…" : "Done"}
          </Button>
        </div>
      </form>
    </HubPage>
  );
}
