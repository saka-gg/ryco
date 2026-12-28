import { settingsDevicesMessages } from "@ryco/client-runtime/i18n/messages/settingsDevices";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { isHostedHubMode } from "../../env";
import { type Translator, useTranslation } from "../../i18n";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { preloadableLazy, useLazyComponentReady } from "../../lib/preloadableLazy";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { AddDeviceDialogProps } from "./AddDeviceDialog.logic";
import { useLocalSessionAccess } from "./localSessionAccess";
import { errorMessage } from "~/lib/errorMessage";

// The dialog and its view logic load on the first click, not with Connections.
const LazyAddDeviceDialog = preloadableLazy(() =>
  import("./AddDeviceDialog").then((module) => module.AddDeviceDialog),
);
// Settings → Add a device: this computer's access state with the dialog, on the first click.
const LazyAddDeviceFlow = preloadableLazy(() =>
  import("./ConnectionsSettings").then((module) => module.AddDeviceFlow),
);

function reportLoadError(error: unknown, t: Translator<typeof settingsDevicesMessages.source>) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: t("addDevice.loadFailed"),
      description: errorMessage(error, t("addDevice.loadFailedRetry")),
    }),
  );
}

/**
 * "Add a device", for owners. Hidden on the phone tier: the native app is the
 * phone experience, and the frozen web phone tier gains nothing new.
 */
export function AddDeviceButton({ onClick }: { readonly onClick: () => void }) {
  const t = useTranslation(settingsDevicesMessages);
  const tier = usePresentationTier();
  if (tier === "phone") return null;
  return (
    <Button size="xs" variant="default" onClick={onClick}>
      <PlusIcon className="size-3" />
      {t("addDevice.title.default")}
    </Button>
  );
}

/**
 * Mounts the dialog once it was first opened (`opening` > 0) and its chunk is
 * in, so it never shows a loading fallback. A failed load closes it again; the
 * next click retries.
 */
export function AddDeviceDialogHost(props: AddDeviceDialogProps) {
  const t = useTranslation(settingsDevicesMessages);
  const ready = useLazyComponentReady(LazyAddDeviceDialog, props.open, {
    onLoadError: (error) => {
      props.onOpenChange(false);
      reportLoadError(error, t);
    },
  });
  return ready && props.opening > 0 ? <LazyAddDeviceDialog {...props} /> : null;
}

/**
 * Pairing a device with this computer through the same dialog as Access, for
 * Settings → Add a device: whether this person may, and the dialog to open.
 * Only this computer's owner may, never in hosted mode (a hosted browser runs
 * no backend of its own) or on the phone tier. Nothing about this computer's
 * access loads until the first click.
 */
export function useAddDeviceFlow(): {
  readonly available: boolean;
  readonly open: () => void;
  readonly preload: () => void;
  readonly dialog: ReactNode;
} {
  const t = useTranslation(settingsDevicesMessages);
  const tier = usePresentationTier();
  const { role } = useLocalSessionAccess();
  const [opening, setOpening] = useState(0);
  const [wanted, setWanted] = useState(false);
  const ready = useLazyComponentReady(LazyAddDeviceFlow, wanted, {
    onLoadError: (error) => {
      setWanted(false);
      reportLoadError(error, t);
    },
  });
  return {
    available: !isHostedHubMode() && tier !== "phone" && role === "owner",
    open: () => {
      setWanted(true);
      setOpening((current) => current + 1);
    },
    preload: () => void LazyAddDeviceFlow.preload(),
    dialog: ready && opening > 0 ? <LazyAddDeviceFlow opening={opening} /> : null,
  };
}
