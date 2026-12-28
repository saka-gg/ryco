import {
  DESKTOP_NATIVE_NODE_CLAIM_COMMIT_PATH,
  DESKTOP_NATIVE_NODE_CLAIM_DESCRIPTOR_PATH,
  DESKTOP_NATIVE_NODE_CLAIM_RESET_PATH,
  DESKTOP_NATIVE_NODE_CLAIM_SIGN_PATH,
} from "@ryco/contracts/desktop-native-node-claim";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";

// Native enrollment is explicitly requested; keep its handlers and request schemas off boot.
const loadNativeClaim = () => Effect.promise(() => import("./desktopNativeNodeClaimRequest.ts"));

export const desktopNativeNodeClaimDescriptorRouteLayer = HttpRouter.add(
  "POST",
  DESKTOP_NATIVE_NODE_CLAIM_DESCRIPTOR_PATH,
  Effect.flatMap(loadNativeClaim(), (request) => request.handleNativeNodeClaimDescriptor),
);

export const desktopNativeNodeClaimSignRouteLayer = HttpRouter.add(
  "POST",
  DESKTOP_NATIVE_NODE_CLAIM_SIGN_PATH,
  Effect.flatMap(loadNativeClaim(), (request) => request.handleNativeNodeClaimSign),
);

export const desktopNativeNodeClaimCommitRouteLayer = HttpRouter.add(
  "POST",
  DESKTOP_NATIVE_NODE_CLAIM_COMMIT_PATH,
  Effect.flatMap(loadNativeClaim(), (request) => request.handleNativeNodeClaimCommit),
);

export const desktopNativeNodeClaimResetRouteLayer = HttpRouter.add(
  "POST",
  DESKTOP_NATIVE_NODE_CLAIM_RESET_PATH,
  Effect.flatMap(loadNativeClaim(), (request) => request.handleNativeNodeClaimReset),
);

export const desktopNativeNodeClaimRoutesLayer = Layer.mergeAll(
  desktopNativeNodeClaimDescriptorRouteLayer,
  desktopNativeNodeClaimSignRouteLayer,
  desktopNativeNodeClaimCommitRouteLayer,
  desktopNativeNodeClaimResetRouteLayer,
);
