import { getRouteApi } from "@tanstack/react-router";
import { Suspense } from "react";

import { AppBootLoadingSurface } from "../AppBootLoadingSurface";
import { preloadWorkspaceHome, WorkspaceHome } from "../hostedHub/home/WorkspaceHome";
import { NoActiveThreadState } from "../NoActiveThreadState";
import { isHostedHubMode } from "../../env";
import { useSavedEnvironmentRegistryStore } from "../../environments/runtime";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { preloadableLazy } from "../../lib/preloadableLazy";

// The frozen phone tier's Home. The route loader preloads it on that tier so
// it renders on the first pass; the Suspense boundary below only covers a
// rotation into the phone tier after the route already loaded.
const PhoneHome = preloadableLazy(() =>
  import("../shell/phone/PhoneHome").then((module) => module.PhoneHome),
);

// A first visit to the static client is the only route that needs the
// connection instructions. Keep them out of every other app's boot.
const HostedStaticOnboardingState = preloadableLazy(() =>
  import("./HostedStaticOnboardingState").then((module) => module.HostedStaticOnboardingState),
);

/** The website, and a desktop app that can hold a Hub account. */
const hasWorkspaceHome = () => isHostedHubMode() || window.desktopBridge?.hubAccount !== undefined;

export function preloadChatIndexSurface(
  hostedStatic: boolean,
  phone: boolean,
): Promise<void> | undefined {
  if (hostedStatic && Object.keys(useSavedEnvironmentRegistryStore.getState().byId).length === 0) {
    return HostedStaticOnboardingState.preload();
  }
  if (phone) return PhoneHome.preload();
  return hasWorkspaceHome() ? preloadWorkspaceHome() : undefined;
}

const chatIndexRouteApi = getRouteApi("/_chat/");

export function ChatIndexRoute() {
  const { authGateState } = chatIndexRouteApi.useRouteContext();
  const presentationTier = usePresentationTier();
  const savedEnvironmentCount = useSavedEnvironmentRegistryStore(
    (state) => Object.keys(state.byId).length,
  );

  if (authGateState.status === "hosted-static" && savedEnvironmentCount === 0) {
    return (
      <Suspense fallback={<AppBootLoadingSurface />}>
        <HostedStaticOnboardingState />
      </Suspense>
    );
  }

  // The phone tier lands on Home (the project-grouped thread list); desktop
  // keeps the empty no-active-thread surface.
  if (presentationTier === "phone") {
    return (
      <Suspense fallback={null}>
        <PhoneHome />
      </Suspense>
    );
  }

  // The Hub's own home: devices, threads to continue, connected apps.
  if (hasWorkspaceHome()) return <WorkspaceHome />;

  return <NoActiveThreadState />;
}
