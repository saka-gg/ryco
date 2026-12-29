import { hubNearbyMessages } from "@ryco/client-runtime/i18n/messages/hubNearby";
import type {
  DesktopNearbyDevices,
  DesktopNearbyNetworkDevice,
} from "@ryco/contracts/desktop-nearby-devices";
import { CheckIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { refreshHubDirectory, useHubDirectoryState } from "../../../hostedHub/hubDirectory";
import { hubAccountApi } from "../../../hostedHub/hubAccountApi";
import type { HostedHubNode, HostedNodeEnrollment } from "../../../hostedHub/types";
import { useTranslation } from "../../../i18n";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Spinner } from "../../ui/spinner";
import { platformLabel } from "../HostedNodeDisplay.logic";
import { HubChangingText } from "../shell/HubMotion";
import { HubPage } from "../shell/HubPage";
import { HUB_SURFACE_CLASS_NAME } from "../shell/HubSection";
import { addNearbyDevice, type NearbyAdding, type NearbyAddingState } from "./nearbyAdding";
import { spacedCode } from "./nearbyDevices.logic";

const NAME_MAX_LENGTH = 100;
/** The device asks the Hub every few seconds whether it was added. */
const ARRIVAL_MS = 20_000;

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
  const t = useTranslation(hubNearbyMessages);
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
          title={t("add.refusedTitle")}
          text={t("add.refused", { device: device.name })}
          onBack={onBack}
        />
      );
    case "failed":
      return (
        <Ended
          title={t("add.failedTitle", { device: device.name })}
          text={t(`add.failed.${state.failure}`, { device: device.name })}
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
  const t = useTranslation(hubNearbyMessages);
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
      title={t("add.title", { device: device.name })}
      description={t("add.description")}
    >
      <section className={`${HUB_SURFACE_CLASS_NAME} settings-subsections-enter`}>
        <div className="flex flex-col items-center px-4 pt-9 pb-8 text-center">
          <p
            aria-label={
              code === null ? t("add.noCode") : t("add.code", { code: code.split("").join(" ") })
            }
            className="font-mono font-medium text-4xl tabular-nums tracking-[0.12em]"
          >
            {code === null ? (
              <span className="text-muted-foreground/40">··· ···</span>
            ) : (
              <HubChangingText text={spacedCode(code)} />
            )}
          </p>
          <p className="mt-4 max-w-md text-muted-foreground text-sm leading-relaxed">
            {agreed
              ? t("add.agreed", { device: device.name })
              : device.kind === "server"
                ? t.rich("add.compareServer", {
                    device: device.name,
                    command: (chunks) => (
                      <code key="command" className="whitespace-nowrap font-mono text-foreground">
                        {chunks}
                      </code>
                    ),
                  })
                : t("add.compareApp", { device: device.name })}
          </p>
        </div>
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 border-border/60 border-t px-4 py-3">
          <p role="status" className="flex items-center gap-2 text-muted-foreground text-xs">
            {agreed ? (
              [
                state.enrollment.platformOs === "unknown"
                  ? t("add.unknownPlatform")
                  : platformLabel(state.enrollment.platformOs),
                state.enrollment.platformArch,
                `Ryco ${state.enrollment.clientVersion}`,
                device.address,
              ].join(" · ")
            ) : (
              <>
                <Spinner aria-hidden className="size-3.5" />
                {t(code === null ? "add.asking" : "add.waiting", { device: device.name })}
              </>
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {agreed ? (
              <>
                <Button variant="ghost" disabled={state.phase === "approving"} onClick={onRefuse}>
                  {t("add.otherCode")}
                </Button>
                <Button ref={confirmRef} disabled={state.phase === "approving"} onClick={onApprove}>
                  {t(state.phase === "approving" ? "add.adding" : "add.confirm")}
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={onBack}>
                {t("add.cancel")}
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
  const t = useTranslation(hubNearbyMessages);
  const titleRef = useFocusedHeading();
  return (
    <HubPage titleRef={titleRef} title={title} description={<p role="alert">{text}</p>}>
      <div className="flex flex-wrap gap-2">
        {onAgain === null ? null : <Button onClick={onAgain}>{t("add.tryAgain")}</Button>}
        <Button variant={onAgain === null ? "default" : "ghost"} onClick={onBack}>
          {t("add.back")}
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
  const [gaveUp, setGaveUp] = useState(false);
  const node =
    nodes.find(
      (candidate) =>
        candidate.label === enrollment.label &&
        candidate.revokedAt === null &&
        candidate.createdAt >= enrollment.createdAt,
    ) ?? null;
  useEffect(() => {
    const timer = globalThis.setTimeout(() => setGaveUp(true), ARRIVAL_MS);
    return () => globalThis.clearTimeout(timer);
  }, []);
  return { node, gaveUp: node === null && gaveUp };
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
  const t = useTranslation(hubNearbyMessages);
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
          {t("added.title", { device: device.name })}
        </span>
      }
      description={t("added.description")}
    >
      <form onSubmit={submit} className={`${HUB_SURFACE_CLASS_NAME} settings-subsections-enter`}>
        <div className="px-4 py-4">
          <Label htmlFor="nearby-device-name">{t("added.name")}</Label>
          <Input
            id="nearby-device-name"
            className="mt-1.5 flex max-w-sm"
            maxLength={NAME_MAX_LENGTH}
            value={name}
            disabled={saving}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <p role="status" className="mt-2 text-muted-foreground text-xs">
            {failed ? (
              <span className="text-destructive-foreground">{t("added.nameFailed")}</span>
            ) : node !== null ? (
              t("added.nameHint")
            ) : gaveUp ? (
              t("added.notJoined")
            ) : (
              t("added.joining", { device: device.name })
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
            {t("added.another")}
          </Button>
          <Button type="submit" disabled={saving || (node === null && !gaveUp)}>
            {t(saving ? "added.saving" : "added.done")}
          </Button>
        </div>
      </form>
    </HubPage>
  );
}
