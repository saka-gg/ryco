import { getRouteApi } from "@tanstack/react-router";
import { Suspense } from "react";

import { AppBootLoadingSurface } from "../AppBootLoadingSurface";
import { NoActiveThreadState } from "../NoActiveThreadState";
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

export function preloadChatIndexSurface(
  hostedStatic: boolean,
  phone: boolean,
): Promise<void> | undefined {
  if (hostedStatic && Object.keys(useSavedEnvironmentRegistryStore.getState().byId).length === 0) {
    return HostedStaticOnboardingState.preload();
  }
  return phone ? PhoneHome.preload() : undefined;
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
  // keeps the empty no-active-thread surface and its last-thread redirect.
  if (presentationTier === "phone") {
    return (
      <Suspense fallback={null}>
        <PhoneHome />
      </Suspense>
    );
  }

  return <NoActiveThreadState />;
}
