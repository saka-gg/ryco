import {
  hostedDraftTargetController,
  useHostedDraftTargetSelection,
} from "../../hooks/useHostedDraftExecutionTarget";
import { DeviceIcon } from "../DeviceIcon";
import { useNavigate } from "@tanstack/react-router";
import {
  hostedBrowserRevalidated,
  hostedHubFailureExplanation,
} from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";
import type { ExternalIdentityPendingResponse } from "@ryco/contracts/hosted-identity";
import {
  ChevronRightIcon,
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  LayoutGridIcon,
  Loader2Icon,
  LogOutIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UserPlusIcon,
  UserRoundIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";

import {
  HostedRootAppShell as RootAppShell,
  HostedThreadAlerts,
  preloadHostedRootAppShell,
} from "./hostedRootAppShell";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Input, TOUCH_INPUT_CLASS_NAME } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { formatRecoveryCodesForClipboard } from "../settings/AccountSettings.logic";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  HOSTED_SESSION_SYNC_FAILURE_MESSAGE,
  hostedHubController,
  useHostedAccountStore,
  useHostedHubStore,
  useHostedRecoveryCodeDisplayStore,
} from "../../hostedHub/state";
import { hostedHubApi, HostedHubApiError } from "../../hostedHub/api";
import {
  consumeHostedIdentityLink,
  type HostedIdentityLink,
} from "../../hostedHub/hostedIdentityLinks";
import {
  hubRoutePathname,
  hubRouteTitle,
  navigateHub,
  navigateHubPathname,
  useHubRoute,
} from "../../hostedHub/hubRoutes";
import { hubPageTitle } from "../../hubBranding";
import {
  selectHostedNodeRoute,
  parseHostedScopedThreadPath,
  useHostedNodeRouteNotice,
  useRoutedHostedNode,
} from "../../hostedHub/nodeRouteOrchestrator";
import type { HostedHubNode } from "../../hostedHub/types";
import { useHostedWorkspaceOwners } from "../../hostedHub/hostedWorkspaceOwners";
import { hostedNodeRequiresNativeClient } from "../../hostedHub/hostedConnectionCoordinator";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import {
  selectEnvironmentState,
  selectThreadExistsByRef,
  useStore,
  type AppState,
} from "../../store";
import { PHONE_ANCHORED_ACTIONS_CLASS_NAME } from "../mobile/phoneAnchoredActions";
import { GitHubIcon } from "../Icons";
import {
  HostedConnectionControl,
  NodePresence,
  useHostedConnectionActions,
} from "./HostedConnectionControls";
import { HostedNodeDetail } from "./HostedNodeDetail";
import {
  clearHubNodeDetailRequest,
  peekHubNodeDetailRequest,
} from "../../hostedHub/hubNodeDetailRequest";
import { HubAccountPage } from "./HubAccountPage";
import { HubNavLinks, HubUserMenu } from "./shell/HubNav";
import {
  normalizeUsernameInput,
  useAccountIdentity,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from "../../hostedHub/accountProfile";
import { HubGateway } from "./shell/HubGateway";
import { HubPage, HubPanel } from "./shell/HubPage";
import { HubShell } from "./shell/HubShell";
import {
  directoryCountLine,
  lastSeenLabel,
  nodeMetaLine,
  nodeSelectionBlocked,
  sortNodes,
} from "./HostedNodeDisplay.logic";
import { HostedNodeEnrollmentFlow } from "./HostedNodeEnrollment";
import {
  hostedNodeRevokedNotice,
  HOSTED_NODE_REVOKE_REASON_CODE,
} from "@ryco/client-runtime/machineAccess/hostedNodeRevoke";
import { HostedPwaControls } from "./HostedPwaControls";
import {
  ExternalIdentitySignupFlow,
  PasswordLoginFlow,
  PasswordResetFlow,
  PublicSignupFlow,
  RecoveryCodeFlow,
  usePublicSignupConfiguration,
} from "./PublicAccountFlows";
import {
  beginGitHubAuthorization,
  externalIdentityPendingErrorMessage,
  githubProviderPolicy,
} from "./ExternalIdentityWeb.logic";
import { HostedRelayTrustNotice } from "./HostedRelayTrustNotice";
import { canShowHostedReadPreview, useHostedReadCache } from "../../hostedHub/readCache";

type EmailVerificationLink = Extract<
  HostedIdentityLink,
  { readonly kind: "email-verification" | "invalid-email-verification" }
>;

// React can evaluate a newly loaded root more than once before effects run. Scrubbing during the
// first evaluation must not make the second reinterpret the same navigation as an invalid link.
let pendingEmailVerificationLink: EmailVerificationLink | null | undefined;

function consumeInitialEmailVerificationLink(): EmailVerificationLink | null {
  if (window.location.pathname !== "/email-verification") return null;
  if (pendingEmailVerificationLink !== undefined) return pendingEmailVerificationLink;
  const consumed = consumeHostedIdentityLink({
    href: window.location.href,
    historyState: window.history.state,
    replaceState: (state, unused, url) => window.history.replaceState(state, unused, url),
  });
  pendingEmailVerificationLink =
    consumed?.kind === "email-verification" || consumed?.kind === "invalid-email-verification"
      ? consumed
      : null;
  return pendingEmailVerificationLink;
}

/*
 * `HostedEntryChrome` is gone, and with it the second `LazySettingsDialogMount`.
 *
 * It existed because a hosted user with zero, offline or revoked nodes never
 * reached `AppSidebarLayout` — the dialog's only other mount — and so could not
 * open account settings at all: `openSettings` is a global singleton and
 * flipped silently against no mount. Its toast providers were equally load
 * bearing, because the two sections a node-less session could reach both raise
 * toasts.
 *
 * Both needs are answered by construction now. Account and appearance are Hub
 * *pages* (`HubAccountPage`), so nothing on a node-less surface opens the node
 * app's settings dialog, and `HubShell` mounts the toast hosts for every
 * signed-in Hub page. The dialog keeps exactly one mount, in `AppSidebarLayout`,
 * reachable only from inside a node session where its node-scoped sections
 * mean something — which makes the old "never add a third mount" invariant
 * simply "there is one".
 */

/**
 * Names the page in the title bar, browser history and password-manager
 * prompts.
 *
 * The hosted build used to set one static title for the entire site, so every
 * Hub page appeared in history under the same name and a password manager had
 * no page to associate a credential with.
 */
function useHubDocumentTitle(): void {
  const route = useHubRoute();
  useEffect(() => {
    document.title = hubPageTitle(route === null ? undefined : hubRouteTitle(route));
  }, [route]);
}

/**
 * Whether the store holds a shell for the environment to show: a live snapshot,
 * or rows restored from a cache (which are presented as last-known state).
 */
function selectEnvironmentHasShell(state: AppState, environmentId: EnvironmentId | null): boolean {
  const environment = selectEnvironmentState(state, environmentId);
  return environment.bootstrapComplete || environment.hydratedFromCacheAt !== undefined;
}

export function HostedHubRoot() {
  const accountAuthenticated = useHostedHubStore(
    (state) => state.accountStatus === "authenticated",
  );
  return (
    <>
      {/* Above the choice of surface, so they keep running for the nodes that
          stay connected while a Hub page or a node switch replaces the shell. */}
      {accountAuthenticated ? <HostedThreadAlerts /> : null}
      <HostedHubSurface />
    </>
  );
}

/** Hub pages that only mean something without a session. */
const SIGNED_OUT_ROUTE_KINDS: ReadonlySet<string> = new Set([
  "sign-in",
  "sign-in-password",
  "sign-in-recovery-code",
  "sign-up",
  "invitation",
  "setup",
]);

function HostedHubSurface() {
  const readCache = useHostedReadCache();
  const directoryNodes = useHostedHubStore((state) => state.nodes);
  const directoryStatus = useHostedHubStore((state) => state.directoryStatus);
  const selectionStatus = useHostedHubStore((state) => state.selectionStatus);
  const [emailVerificationLink, setEmailVerificationLink] = useState<EmailVerificationLink | null>(
    consumeInitialEmailVerificationLink,
  );
  const accountStatus = useHostedHubStore((state) => state.accountStatus);
  const selectedNode = useHostedHubStore((state) => state.selectedNode);
  const recoveryCodes = useHostedHubStore((state) => state.recoveryCodes);
  const transportStatus = useHostedHubStore((state) => state.transportStatus);
  const sessionEstablished = useHostedHubStore((state) => state.sessionEstablished);
  const errorMessage = useHostedHubStore((state) => state.errorMessage);
  const recoveryCodesLeased = useHostedRecoveryCodeDisplayStore((state) => state.leased);
  const routedNode = useRoutedHostedNode();
  const draftTarget = useHostedDraftTargetSelection();
  const routedThreadRef = useMemo(
    () => parseHostedScopedThreadPath(routedNode.logicalPathname),
    [routedNode.logicalPathname],
  );
  const hasCachedRoutedThread = useStore(
    useMemo(() => (state) => selectThreadExistsByRef(state, routedThreadRef), [routedThreadRef]),
  );
  const browserStatus = useHostedHubStore((state) => state.browserStatus);
  const routedDirectoryNode = useMemo(
    () =>
      routedNode.nodeId === null
        ? null
        : (directoryNodes.find((node) => node.id === routedNode.nodeId) ?? null),
    [directoryNodes, routedNode.nodeId],
  );
  const routedEnvironmentHasShell = useStore(
    useMemo(
      () => (state) => selectEnvironmentHasShell(state, routedDirectoryNode?.environmentId ?? null),
      [routedDirectoryNode?.environmentId],
    ),
  );
  const routeNotice = useHostedNodeRouteNotice();
  // The routed-node orchestrator, the workspace coordinator and the single
  // browser lifecycle owner, above the presentation-tier seam: the tier shells
  // mount no lifecycle listeners of their own. The boot gate usually started
  // them already; holding them here keeps them running while the root is.
  useHostedWorkspaceOwners();
  useHubDocumentTitle();
  const hubRoute = useHubRoute();

  useEffect(() => {
    // The workspace shell is loaded on demand; fetch it as soon as this
    // account can reach it rather than when the first workspace route renders.
    if (accountStatus === "authenticated") void preloadHostedRootAppShell().catch(() => undefined);
  }, [accountStatus]);

  useEffect(() => {
    // GitHub authentication returns to account completion so an unlinked
    // identity can continue without another click. A linked identity establishes
    // a session instead, so replace that transient destination with the unified workspace.
    //
    // The same holds for every other signed-out page: once there is a session,
    // a sign-in or registration address names nothing, and leaving it in the
    // address bar makes a reload land on a form for an account already in use.
    if (
      accountStatus === "authenticated" &&
      hubRoute &&
      SIGNED_OUT_ROUTE_KINDS.has(hubRoute.kind)
    ) {
      navigateHubPathname("/", { replace: true });
    }
  }, [accountStatus, hubRoute]);

  if (
    emailVerificationLink?.kind === "email-verification" ||
    emailVerificationLink?.kind === "invalid-email-verification"
  ) {
    return (
      <HostedEmailVerificationSurface
        link={emailVerificationLink}
        onContinue={() => {
          window.history.replaceState(window.history.state, "", "/");
          setEmailVerificationLink(null);
        }}
      />
    );
  }

  // No shell: there is no account to configure yet.
  const routedSelectionTerminal =
    selectedNode?.id === routedNode.nodeId &&
    (selectionStatus === "revoked" ||
      selectionStatus === "authorization-removed" ||
      selectionStatus === "incompatible");
  // The directory lists the routed node as one this browser may open, and for a
  // thread route it owns the thread's environment.
  const routedNodeOpenable =
    routedDirectoryNode !== null &&
    !routedSelectionTerminal &&
    routedDirectoryNode.revokedAt === null &&
    !routedDirectoryNode.capabilities?.nativeClientRequired &&
    (routedThreadRef === null ||
      routedDirectoryNode.environmentId === routedThreadRef.environmentId);
  const cachedNodeMatchesRoute =
    routedThreadRef !== null &&
    !routedSelectionTerminal &&
    (routedNodeOpenable ||
      (directoryStatus !== "ready" &&
        canShowHostedReadPreview() &&
        readCache.nodes.some(
          (node) =>
            node.nodeId === routedNode.nodeId &&
            node.environmentId === routedThreadRef.environmentId,
        )));
  const canReadCachedRoute = hasCachedRoutedThread && cachedNodeMatchesRoute;
  // An in-app switch: access was already checked for this browser lifecycle
  // (`current`, or `synchronizing`, which the lifecycle owner publishes only
  // after the access check, while the selected node's own session is still
  // being established), so any route of a listed node can open on the shell
  // the store already holds for its environment meanwhile. That opens the
  // cached shell only: mutation still waits for the node's own session lease.
  // Cold boot and resume never qualify before that check completes.
  const accessChecked = hostedBrowserRevalidated(browserStatus);
  const canOpenRoutedNodeInShell = routedNodeOpenable && accessChecked && routedEnvironmentHasShell;
  const canReadPendingDraft =
    draftTarget !== null &&
    routedNode.logicalPathname === `/draft/${encodeURIComponent(draftTarget.draftId)}` &&
    directoryNodes.some(
      (node) =>
        node.id === routedNode.nodeId &&
        node.environmentId === draftTarget.environmentId &&
        node.revokedAt === null &&
        !node.capabilities?.nativeClientRequired,
    );
  if (accountStatus !== "authenticated") {
    if (
      canShowHostedReadPreview() &&
      !hubRoute &&
      (canReadCachedRoute || routedNode.nodeId === null)
    ) {
      return <RootAppShell authGateState={{ status: "hosted-cached" }} />;
    }
    return <HostedAuthenticationSurface />;
  }
  // The post-bootstrap "save your codes" step owns the viewport because at that
  // point there is no shell to show it inside. Once a surface within the running
  // app is displaying them — account settings regenerating them — taking the
  // viewport would tear that surface down mid-flow, so the lease wins.
  //
  // It is also the safety net for a set of codes whose display went away
  // without an acknowledgement: they stay in the runtime's slot, so this takes
  // over and puts them in front of the user rather than leaving the account
  // holding codes its owner never saw.
  //
  // Owns the viewport unwrapped by any shell: this is a one-shot secret
  // display and nothing may compete with its acknowledgement.
  if (recoveryCodes.length > 0 && !recoveryCodesLeased) return <RecoveryCodesSurface />;
  // Account management is a Hub page, above the node gates: it is about the
  // account rather than any node, so it is reachable with none selected, with
  // one connecting, and from inside a node session.
  if (hubRoute?.kind === "account") return <HubAccountPage section={hubRoute.section} />;
  if (hubRoute?.kind === "nodes" || hubRoute?.kind === "nodes-enroll") {
    return <HostedNodeDirectory />;
  }
  // Every page but a thread or a draft is node-less: home, settings, projects,
  // tasks and the rest render here whichever node the cursor is on, with no
  // node chrome and no full-page connection surface. Home paints cached rows
  // immediately. The workspace coordinator discovers missing lists in the
  // background through ordinary, disposable demand leases. Machine
  // administration remains the explicit `/nodes` route handled above.
  if (routedNode.nodeId === null) {
    if (routeNotice || routedNode.malformed) return <HostedNodeDirectory />;
    // An account with no machine has no workspace to open: home is the page
    // that says how to add the first one, not an empty project list.
    if (
      hubRoute === null &&
      routedNode.logicalPathname === "/" &&
      directoryStatus === "ready" &&
      directoryNodes.length === 0
    ) {
      return <HostedNodeDirectory />;
    }
    if (selectedNode && sessionEstablished) {
      return <RootAppShell authGateState={{ status: "hosted-hub" }} />;
    }
    return <RootAppShell authGateState={{ status: "hosted-cached" }} />;
  }
  // Keep the draft and its cached project picker mounted while the target's
  // relay connects. The controller still requires a fresh lease to commit it.
  if (canReadPendingDraft) return <RootAppShell authGateState={{ status: "hosted-cached" }} />;
  // A routed node segment is pending fail-closed validation/acquisition: a
  // thread's or a draft's, or one left on an older address of a page no node
  // owns, which the route orchestrator drops once it has moved the cursor.
  // Never render another environment merely because it remains the
  // compatibility `selectedNode` while the scoped coordinator switches targets.
  if (!selectedNode || selectedNode.id !== routedNode.nodeId) {
    if (canReadCachedRoute || canOpenRoutedNodeInShell) {
      return <RootAppShell authGateState={{ status: "hosted-cached" }} />;
    }
    // Access was checked and the node validated, so it only waits for its
    // session: name it instead of repeating the access-check copy.
    return (
      <HostedNodeRestoringSurface
        opening={accessChecked && routedNodeOpenable ? routedDirectoryNode : null}
      />
    );
  }
  if (transportStatus === "terminal-failure") {
    if (canReadCachedRoute) return <RootAppShell authGateState={{ status: "hosted-cached" }} />;
    return <HostedNodeFailureSurface node={selectedNode} message={errorMessage} />;
  }
  if (!sessionEstablished) {
    // The routed target has already passed the fail-closed node/environment
    // validation above. When its exact thread is cached, or the store already
    // holds a shell for its environment on an in-app switch, keep the workspace
    // mounted read-only while the fresh relay channel synchronizes instead of
    // replacing the whole route with a full-page connection surface.
    if (hasCachedRoutedThread || canOpenRoutedNodeInShell) {
      return <RootAppShell authGateState={{ status: "hosted-cached" }} />;
    }
    return <HostedNodeStartingSurface node={selectedNode} />;
  }

  // The hosted connection controls render inside the shell (workspace header
  // on desktop, app-bar pill on the phone tier) — never as a floating overlay.
  return <RootAppShell authGateState={{ status: "hosted-hub" }} />;
}

function HostedEmailVerificationSurface({
  link,
  onContinue,
}: {
  readonly link: Extract<
    HostedIdentityLink,
    { readonly kind: "email-verification" | "invalid-email-verification" }
  >;
  readonly onContinue: () => void;
}) {
  const [status, setStatus] = useState<"verifying" | "verified" | "invalid">(
    link.kind === "email-verification" ? "verifying" : "invalid",
  );

  useEffect(() => {
    if (link.kind !== "email-verification") return;
    const operation = new AbortController();
    void hostedHubApi
      .confirmEmailVerification(link.token, operation.signal)
      .then(() => setStatus("verified"))
      .catch(() => {
        if (!operation.signal.aborted) setStatus("invalid");
      })
      .finally(() => {
        pendingEmailVerificationLink = undefined;
      });
    return () => operation.abort();
  }, [link]);

  return (
    <HubGateway
      title={
        status === "verifying"
          ? "Verifying your email"
          : status === "verified"
            ? "Email verified"
            : "This verification link is unavailable"
      }
      description={
        status === "verifying"
          ? "This will only take a moment."
          : status === "verified"
            ? "Your address is now available for account recovery."
            : "The link is incomplete, expired, or has already been used. Request a new one from Account settings."
      }
      actions={
        status === "verifying" ? undefined : (
          <Button size="cta" className="mt-6 w-full" onClick={onContinue}>
            Continue
          </Button>
        )
      }
    >
      {status === "verifying" ? (
        <p role="status" aria-live="polite" className="text-muted-foreground text-sm">
          <InlineProgress />
          Confirming the link…
        </p>
      ) : null}
    </HubGateway>
  );
}

/**
 * The in-paragraph progress glyph for a surface that is waiting.
 *
 * Deliberately `Loader2Icon` rather than `ui/spinner.tsx`: `Spinner` hardcodes
 * `role="status"` and `aria-label="Loading"`, and these paragraphs are already
 * live regions — nesting one inside the other creates a second region and a
 * duplicate announcement of a state that is being announced properly.
 */
function InlineProgress() {
  return (
    <Loader2Icon
      aria-hidden
      className="mr-2 inline size-4 animate-spin align-[-0.15em] motion-reduce:animate-none"
    />
  );
}

function HostedNodeFailureSurface({
  node,
  message,
}: {
  readonly node: HostedHubNode;
  readonly message: string | null;
}) {
  const isPhoneTier = usePresentationTier() === "phone";
  const { returnToAllNodes } = useHostedConnectionActions();
  return (
    // The way out lives in the Hub bar, which is where page-level controls
    // belong. The phone tier's connection pill opens a sheet that already
    // carries "All nodes" and "Sign out". Desktop has no connection menu, so
    // the bar offers both itself, as the node directory's bar does.
    <HubShell
      measure="content"
      trailing={
        isPhoneTier ? (
          <HostedConnectionControl />
        ) : (
          <>
            <Button variant="ghost" onClick={() => void returnToAllNodes()}>
              <LayoutGridIcon aria-hidden /> Manage devices
            </Button>
            <Button variant="ghost" onClick={() => void hostedHubController.signOut()}>
              <LogOutIcon aria-hidden /> Sign out
            </Button>
          </>
        )
      }
    >
      <HubStatus
        tone="destructive"
        icon={<TriangleAlertIcon aria-hidden className="size-8 text-destructive" />}
        title={`Unable to connect to ${node.label}`}
      >
        <p role="alert" className="text-muted-foreground text-sm">
          {message ?? "The relay session could not be established. Choose another node or retry."}
        </p>
        {message === HOSTED_SESSION_SYNC_FAILURE_MESSAGE ? (
          <Button className="mt-5" onClick={() => void hostedHubController.retrySelectedNode()}>
            <RefreshCwIcon aria-hidden /> Retry
          </Button>
        ) : null}
        <HostedDraftSwitchCancel />
      </HubStatus>
    </HubShell>
  );
}

/**
 * A centred status page for the Hub's transitional and terminal states —
 * restoring, connecting, failed.
 *
 * These are not forms and not lists, so they take neither the gateway's panel
 * nor a page header: a glyph, a sentence about what is happening, and at most
 * one action, centred in the page's measure.
 */
function HubStatus({
  children,
  icon,
  title,
  tone = "default",
}: {
  readonly children: React.ReactNode;
  readonly icon: React.ReactNode;
  readonly title: string;
  readonly tone?: "default" | "destructive";
}) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center pt-10 text-center">
      {icon}
      <h1
        className={`mt-4 font-semibold text-2xl tracking-tight ${
          tone === "destructive" ? "text-foreground" : ""
        }`}
      >
        {title}
      </h1>
      <div className="mt-2">{children}</div>
    </div>
  );
}

function HostedNodeRestoringSurface({ opening }: { readonly opening: HostedHubNode | null }) {
  // Validation stays fail-closed. A pending draft switch can return to its
  // source through the same route orchestrator that owns the reconcile.
  return (
    <HubShell measure="content">
      <HubStatus
        icon={<ServerIcon aria-hidden className="size-8 text-primary" />}
        title="Restoring your node"
      >
        <p role="status" aria-live="polite" className="text-muted-foreground text-sm">
          <InlineProgress />
          {opening ? `Opening ${opening.label}…` : "Checking your access before reconnecting…"}
        </p>
        <HostedDraftSwitchCancel />
      </HubStatus>
    </HubShell>
  );
}

function HostedNodeStartingSurface({ node }: { readonly node: HostedHubNode }) {
  const { returnToAllNodes } = useHostedConnectionActions();
  return (
    <HubShell measure="content">
      <HubStatus
        icon={<ServerIcon aria-hidden className="size-8 text-primary" />}
        title={`Connecting to ${node.label}`}
      >
        <p role="status" aria-live="polite" className="text-muted-foreground text-sm">
          <InlineProgress />
          Preparing a private relay session and synchronizing Ryco state…
        </p>
        {/* Until this existed the only way out of "Connecting to X" was to wait
            or reload. It uses the same history-back-equivalent teardown the
            connection controls already use. */}
        <Button
          variant="outline"
          className="mt-5 phone:min-h-11"
          onClick={() => void returnToAllNodes()}
        >
          Back to nodes
        </Button>
        <HostedDraftSwitchCancel />
      </HubStatus>
    </HubShell>
  );
}

/**
 * The ways in for someone who has no account yet, grouped under one quiet
 * divider so the returning user — who is nearly everyone, nearly every time —
 * reads past a single line to reach the sign-in action they came for.
 *
 * Each path carries its own one-line reason instead of sitting behind a
 * disclosure: a cold visitor should not have to open a panel to learn which of
 * three equally weighted buttons is theirs.
 */
function NewToThisHubOptions({
  bootstrapAvailable,
  publicSignupEnabled,
  onCreateAccount,
  onRedeemInvitation,
  onSetUpFirstOwner,
}: {
  readonly bootstrapAvailable: boolean;
  readonly publicSignupEnabled: boolean;
  readonly onCreateAccount: () => void;
  readonly onRedeemInvitation: () => void;
  readonly onSetUpFirstOwner: () => void;
}) {
  return (
    <div className="mt-6">
      <div
        aria-hidden
        className="flex items-center gap-3 text-muted-foreground text-xs before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
      >
        New to this Hub?
      </div>
      <h2 className="sr-only">New to this Hub?</h2>
      <div className="mt-4 flex flex-col gap-2">
        {/* With open signup, Create account is the one path a newcomer needs;
            invitation holders find their code entry on that page instead. */}
        {publicSignupEnabled ? (
          <Button variant="outline" size="lg" className="phone:min-h-11" onClick={onCreateAccount}>
            <UserPlusIcon aria-hidden />
            Create account
          </Button>
        ) : (
          <HubInlineChoice
            hint="Accounts here are invite-only."
            label="Redeem invitation"
            onClick={onRedeemInvitation}
          />
        )}
        {bootstrapAvailable ? (
          <HubInlineChoice
            hint="Setting up a brand-new Hub?"
            label="Set up first owner"
            onClick={onSetUpFirstOwner}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * A one-line "question → action" row: muted context, then a link-weight
 * button. The button's accessible name is its label alone, so the hint never
 * leaks into what a screen reader or a test calls the control.
 */
function HubInlineChoice({
  hint,
  label,
  onClick,
}: {
  readonly hint: string;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-1 text-center text-muted-foreground text-sm">
      <span>{hint}</span>
      <Button
        variant="link"
        size="sm"
        className="h-auto min-h-8 max-w-full whitespace-normal px-1 font-medium text-foreground underline-offset-4 hover:underline phone:min-h-11"
        onClick={onClick}
      >
        {label}
      </Button>
    </p>
  );
}

export function HostedAuthenticationSurface({
  context = "hub",
  autoExternalProvider = null,
}: {
  readonly context?: "hub" | "native-authorization";
  readonly autoExternalProvider?: "github" | null;
} = {}) {
  // Uncompiled on purpose: Babel's React Compiler never compiled this function
  // (it bails on value blocks inside try/catch). Oxc can, but its render reads
  // have not been audited for purity yet. Remove after that audit.
  "use no memo";
  const status = useHostedHubStore((state) => state.accountStatus);
  const error = useHostedHubStore((state) => state.errorMessage);
  const errorReason = useHostedHubStore((state) => state.errorReason ?? null);
  const bootstrapAvailable = useHostedHubStore((state) => state.bootstrapAvailable);
  const [identityLink, setIdentityLink] = useState<HostedIdentityLink | null>(() =>
    consumeHostedIdentityLink({
      href: window.location.href,
      historyState: window.history.state,
      replaceState: (state, unused, url) => window.history.replaceState(state, unused, url),
    }),
  );
  const clearIdentityLink = useCallback(() => setIdentityLink(null), []);
  const { config: publicSignupConfig } = usePublicSignupConfiguration();
  // Password sign-in and reset learn the anti-bot provider from the same
  // advertisement as signup; none advertised sends no assertion.
  const publicAntiBot =
    publicSignupConfig?.status === "enabled" ? publicSignupConfig.antiBot : null;
  const externalIdentityConfiguration = useHostedAccountStore(
    (state) => state.externalIdentityConfiguration,
  );
  const githubIdentityPolicy = githubProviderPolicy(externalIdentityConfiguration);
  const [externalAuthorizationPending, setExternalAuthorizationPending] = useState(false);
  const [externalAuthorizationError, setExternalAuthorizationError] = useState<string | null>(null);
  const autoExternalAuthorizationStartedRef = useRef(false);
  const [externalPending, setExternalPending] = useState<
    ExternalIdentityPendingResponse | undefined
  >(undefined);
  // Which ceremony is on screen comes from the URL, not from local state.
  //
  // These were two `useState` discriminators, so every signed-out screen lived
  // at `/` with no address: a refresh dropped you back to sign-in, Back left the
  // Hub instead of stepping out of the flow, and nothing could be linked. The
  // mailed-link arrivals are the same routes — `/public-signup/verify` and
  // `/password-reset` are the Hub server's own mail pathnames — so a reload of
  // one now lands on the page that ceremony belongs to rather than reporting an
  // expired link.
  const isPhoneTier = usePresentationTier() === "phone";
  const hubRoute = useHubRoute();
  const registrationMode =
    hubRoute?.kind === "sign-up" || hubRoute?.kind === "sign-up-verify"
      ? "public"
      : hubRoute?.kind === "invitation"
        ? "invitation"
        : hubRoute?.kind === "setup"
          ? "bootstrap"
          : null;
  const fallbackMode =
    hubRoute?.kind === "sign-in-password"
      ? "password"
      : hubRoute?.kind === "sign-in-recovery-code"
        ? "recovery-code"
        : hubRoute?.kind === "reset-password"
          ? "password-reset"
          : null;
  const setRegistrationMode = (mode: "public" | "invitation" | "bootstrap" | null) => {
    navigateHub(
      mode === "public"
        ? { kind: "sign-up" }
        : mode === "invitation"
          ? { kind: "invitation" }
          : mode === "bootstrap"
            ? { kind: "setup" }
            : { kind: "sign-in" },
    );
  };
  const setFallbackMode = (mode: "password" | "recovery-code" | "password-reset" | null) => {
    navigateHub(
      mode === "password"
        ? { kind: "sign-in-password" }
        : mode === "recovery-code"
          ? { kind: "sign-in-recovery-code" }
          : mode === "password-reset"
            ? { kind: "reset-password" }
            : { kind: "sign-in" },
    );
  };
  const headingRef = useRef<HTMLHeadingElement>(null);
  const registrationInputRef = useRef<HTMLInputElement>(null);
  const surfaceScrollRef = useRef<HTMLElement>(null);

  useEffect(() => {
    void hostedHubController.refreshExternalIdentityConfiguration();
  }, []);

  useEffect(() => {
    if (registrationMode !== "public" && context !== "native-authorization") {
      setExternalPending(undefined);
      return;
    }
    const operation = new AbortController();
    setExternalPending(undefined);
    void hostedHubApi
      .getPendingExternalIdentity(operation.signal)
      .then((pending) => {
        if (!operation.signal.aborted) setExternalPending(pending);
      })
      .catch(() => {
        if (!operation.signal.aborted) setExternalPending({ status: "none" });
      });
    return () => operation.abort();
  }, [context, registrationMode]);

  const startGitHubSignIn = useCallback(async () => {
    if (externalAuthorizationPending) return;
    setExternalAuthorizationPending(true);
    setExternalAuthorizationError(null);
    try {
      await beginGitHubAuthorization({
        intent: "authenticate",
        returnTo:
          context === "native-authorization"
            ? window.location.pathname
            : hubRoutePathname({ kind: "sign-up" }),
        start: (request) => hostedHubApi.startExternalIdentityAuthorization(request),
        navigate: (authorizationUrl) => window.location.assign(authorizationUrl),
      });
    } catch (cause) {
      setExternalAuthorizationError(
        cause instanceof HostedHubApiError
          ? cause.message
          : "GitHub sign-in is temporarily unavailable.",
      );
      setExternalAuthorizationPending(false);
    }
  }, [context, externalAuthorizationPending]);

  useEffect(() => {
    if (
      context !== "native-authorization" ||
      autoExternalProvider !== "github" ||
      status !== "signed-out" ||
      githubIdentityPolicy?.login !== true ||
      externalPending?.status !== "none" ||
      autoExternalAuthorizationStartedRef.current
    ) {
      return;
    }
    autoExternalAuthorizationStartedRef.current = true;
    void startGitHubSignIn();
  }, [
    autoExternalProvider,
    context,
    externalPending?.status,
    githubIdentityPolicy?.login,
    startGitHubSignIn,
    status,
  ]);

  useEffect(() => {
    // `preventScroll`: both targets sit at the top of a surface that owns its
    // own scroller, and a focus-driven scroll would move the anchored action
    // group's content out from under the user before they have touched it.
    if (registrationMode === "invitation" || registrationMode === "bootstrap") {
      registrationInputRef.current?.focus({ preventScroll: true });
    } else {
      // Every ceremony is now its own page with its own heading, so a mode
      // change lands on that page's title rather than leaving focus wherever
      // the previous page left it. Previously the fallback modes were appended
      // to the landing page and had no heading of their own to move to.
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [fallbackMode, registrationMode]);

  useEffect(() => {
    surfaceScrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [fallbackMode, registrationMode]);

  // The action group keeps the exact DOM order and desktop styling it had —
  // the primary stack, then the Hub retry, then the polite announcement — so
  // the desktop card is unchanged. Only the outer wrapper is phone-gated.
  //
  // The stack itself is the only part gated on registration mode: while the
  // registration form is open it owns the primary action. The Hub retry and
  // the polite announcement are NOT part of this group — see `signInTrailing`.
  // The registration action group lives here rather than inside the `<form>`,
  // and reaches its submit through the `form` attribute.
  //
  // This is not tidying. `position: sticky` can never lift a box above the top
  // of its containing block, so while the group was the form's last child the
  // anchoring silently stopped working as soon as the copy above the form grew
  // enough to push the form's top below the pinned position — measured at
  // 320x568, the group clamped to the form's top edge and its primary action
  // landed 2.5px under the fold. As a sibling of the form its containing block
  // is the surface's own content column, exactly like the sign-in group's.
  const registrationActions =
    registrationMode === "invitation" || registrationMode === "bootstrap" ? (
      <div
        className={`mt-6 flex flex-wrap gap-2 phone:mt-auto ${PHONE_ANCHORED_ACTIONS_CLASS_NAME}`}
      >
        <Button
          type="submit"
          form={REGISTRATION_FORM_ID}
          className="phone:min-h-11"
          disabled={status === "authenticating"}
        >
          {registrationMode === "invitation"
            ? "Create account and passkey"
            : "Create owner and passkey"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="phone:min-h-11"
          onClick={
            status === "authenticating"
              ? () => hostedHubController.cancelAuthentication()
              : () => setRegistrationMode(null)
          }
        >
          {status === "authenticating" ? "Cancel" : "Back"}
        </Button>
      </div>
    ) : null;

  // The landing page's actions: the primary sign-in stack, which is the only
  // part that bottom-anchors on the phone tier, and the quieter secondary paths.
  // Passkey leads because it is the one credential this Hub treats as strong;
  // GitHub follows at outline weight so two filled buttons never compete for
  // the same click.
  //
  // Where the secondary paths go is a tier fork, made once here. On desktop
  // they read after the action they support. On the frozen phone tier the
  // primary stack is pinned to the bottom of the viewport, so anything after it
  // in the DOM would sit below the pinned group — out of view at rest and out
  // of step with focus order — and they go above it instead.
  // Keep the usual large-button density at each width. A scaled label
  // needs room for a second line without widening the surrounding page.
  const signInButtonClass =
    "h-auto min-h-10 max-w-full whitespace-normal sm:h-auto sm:min-h-9 phone:min-h-11";
  const signInPrimaryActions =
    registrationMode || fallbackMode ? null : (
      <div className={`phone:mt-auto ${PHONE_ANCHORED_ACTIONS_CLASS_NAME}`}>
        <div className="flex flex-col gap-2.5">
          <Button
            size="lg"
            className={signInButtonClass}
            disabled={status === "authenticating" || status === "signing-out"}
            onClick={() => void hostedHubController.signIn()}
          >
            {status === "authenticating" ? (
              <Loader2Icon aria-hidden className="animate-spin motion-reduce:animate-none" />
            ) : (
              <KeyRoundIcon aria-hidden />
            )}
            {status === "authenticating" ? "Waiting for passkey…" : "Sign in with passkey"}
          </Button>
          {status === "authenticating" ? (
            <Button
              variant="outline"
              size="lg"
              className="phone:min-h-11"
              onClick={() => hostedHubController.cancelAuthentication()}
            >
              Cancel
            </Button>
          ) : githubIdentityPolicy?.login ? (
            <Button
              variant="outline"
              size="lg"
              className={signInButtonClass}
              disabled={externalAuthorizationPending || status === "signing-out"}
              onClick={() => void startGitHubSignIn()}
            >
              {externalAuthorizationPending ? (
                <Loader2Icon aria-hidden className="animate-spin motion-reduce:animate-none" />
              ) : (
                <GitHubIcon aria-hidden />
              )}
              {externalAuthorizationPending ? "Opening GitHub…" : "Continue with GitHub"}
            </Button>
          ) : null}
        </div>
      </div>
    );
  const signInSecondaryActions =
    registrationMode || fallbackMode || status === "authenticating" ? null : (
      <div className="phone:mb-6">
        <div className="mt-3 flex justify-center phone:mt-0">
          <Button
            variant="ghost"
            size="sm"
            className="h-auto min-h-8 max-w-full whitespace-normal text-muted-foreground hover:text-foreground phone:min-h-11"
            onClick={() => setFallbackMode("password")}
          >
            Other ways to sign in
          </Button>
        </div>
        <NewToThisHubOptions
          bootstrapAvailable={bootstrapAvailable}
          publicSignupEnabled={publicSignupConfig?.status === "enabled"}
          onCreateAccount={() => setRegistrationMode("public")}
          onRedeemInvitation={() => setRegistrationMode("invitation")}
          onSetUpFirstOwner={() => setRegistrationMode("bootstrap")}
        />
      </div>
    );
  const signInActions = isPhoneTier ? (
    signInPrimaryActions
  ) : (
    <>
      {signInPrimaryActions}
      {signInSecondaryActions}
    </>
  );

  // Both of these must mount in EVERY account state, including while the
  // registration form is open. Redeeming an invitation and bootstrapping the
  // first owner both drive `accountStatus` to `authenticating` exactly as
  // sign-in does, and the WebAuthn ceremony then runs for seconds: without a
  // mounted polite region a screen-reader user is told nothing at all, and the
  // form's `role="alert"` only speaks on failure. `Retry Hub` is the recovery
  // path out of an unavailable Hub and must not disappear either. They live in
  // `trailing` rather than inside the action group so no future conditional on
  // the group can take them out of the DOM again.
  const signInTrailing = (
    <>
      {status === "unavailable" ? (
        <Button
          className="mt-3 phone:min-h-11"
          variant="ghost"
          onClick={() => void hostedHubController.bootstrap()}
        >
          <RefreshCwIcon aria-hidden /> Retry Hub
        </Button>
      ) : null}
      <p className="sr-only" aria-live="polite">
        {status === "authenticating" ? "Passkey authentication is in progress." : ""}
      </p>
    </>
  );

  // Mounted on every page of the gateway, not only the landing one. An
  // authentication error is a property of the account state, and each ceremony
  // below can produce one.
  const runtimeFailure = errorReason ? hostedHubFailureExplanation(errorReason) : null;
  const visibleAuthenticationError = externalAuthorizationError ?? error ?? runtimeFailure?.message;
  const authenticationErrorTitle =
    externalAuthorizationError === null && runtimeFailure !== null
      ? runtimeFailure.title
      : "Sign-in did not complete";
  const authError = visibleAuthenticationError ? (
    <div className="mt-4">
      <Alert variant="error">
        <TriangleAlertIcon aria-hidden />
        <AlertTitle>{authenticationErrorTitle}</AlertTitle>
        <AlertDescription>{visibleAuthenticationError}</AlertDescription>
      </Alert>
    </div>
  ) : null;

  // One page per ceremony.
  //
  // These used to be modes appended *below* the landing page's content inside a
  // single card, so opening password sign-in left "Connect to your Ryco nodes",
  // the relay-trust notice, the "New to this Hub?" disclosure and the PWA
  // install buttons stacked above the fields — a form under someone else's
  // headline. Each ceremony now owns the column and states its own purpose.
  //
  // `signInTrailing` rides every page for the reason its own comment gives: the
  // polite live region must be mounted while a WebAuthn ceremony runs, and
  // invitation and bootstrap drive `accountStatus` to `authenticating` exactly
  // as sign-in does.
  const externalSignup = externalPending?.status === "signup" ? externalPending : null;
  const externalFailure = externalPending?.status === "error" ? externalPending : null;
  const nativeExternalSignup = context === "native-authorization" && registrationMode !== "public";
  if (
    registrationMode === "public" ||
    (nativeExternalSignup && (externalSignup !== null || externalFailure !== null))
  ) {
    const cancelExternalFlow = () => {
      if (nativeExternalSignup) setExternalPending({ status: "none" });
      else setRegistrationMode(null);
    };
    return (
      <HubGateway
        title="Create your account"
        description={
          nativeExternalSignup
            ? "Choose your Ryco username, then return to approving this device."
            : "Pick a username and confirm your email. You choose a passkey or a password at the end."
        }
        trailing={signInTrailing}
        scrollRef={surfaceScrollRef}
        titleRef={headingRef}
      >
        {authError}
        {externalPending === undefined ? (
          <Skeleton className="h-64 w-full rounded-2xl" />
        ) : externalSignup ? (
          <ExternalIdentitySignupFlow
            pendingSignup={externalSignup}
            config={publicSignupConfig?.status === "enabled" ? publicSignupConfig : null}
            onCancel={cancelExternalFlow}
          />
        ) : externalFailure ? (
          <div className="space-y-4">
            <Alert variant="warning">
              <TriangleAlertIcon aria-hidden />
              <AlertTitle>GitHub signup did not continue</AlertTitle>
              <AlertDescription>
                {externalIdentityPendingErrorMessage(externalFailure.code)}
              </AlertDescription>
            </Alert>
            <Button variant="outline" onClick={cancelExternalFlow}>
              Back to sign in
            </Button>
          </div>
        ) : (
          <PublicSignupFlow
            config={publicSignupConfig?.status === "enabled" ? publicSignupConfig : null}
            initialLink={identityLink}
            onConsumeLink={clearIdentityLink}
            onCancel={() => {
              clearIdentityLink();
              setRegistrationMode(null);
            }}
            detailsFooter={
              <HubInlineChoice
                hint="Have an invitation code?"
                label="Redeem invitation"
                onClick={() => {
                  clearIdentityLink();
                  setRegistrationMode("invitation");
                }}
              />
            }
          />
        )}
      </HubGateway>
    );
  }

  if (registrationMode === "invitation" || registrationMode === "bootstrap") {
    return (
      <HubGateway
        title={registrationMode === "invitation" ? "Redeem your invitation" : "Claim this Hub"}
        description={
          registrationMode === "invitation"
            ? "Enter the invitation code an owner sent you. Your browser creates a passkey at the same time."
            : "No owner exists yet. The bootstrap credential from whoever deployed this Hub makes you its first owner."
        }
        actions={registrationActions}
        trailing={signInTrailing}
        scrollRef={surfaceScrollRef}
        titleRef={headingRef}
      >
        {authError}
        <RegistrationForm mode={registrationMode} credentialRef={registrationInputRef} />
      </HubGateway>
    );
  }

  if (fallbackMode !== null) {
    const fallbackPage = {
      password: {
        title: "Sign in with a password",
        description:
          "Password sign-in always asks for a second factor — an authenticator code, or a code sent to your verified email.",
      },
      "recovery-code": {
        title: "Use a recovery code",
        description:
          "One of the single-use codes you saved when your account was created. Each code works once.",
      },
      "password-reset": {
        title: "Reset your password",
        description:
          "We email a single-use link. Setting a new password signs out every device, including this one.",
      },
    }[fallbackMode];

    return (
      <HubGateway
        title={fallbackPage.title}
        description={fallbackPage.description}
        trailing={signInTrailing}
        scrollRef={surfaceScrollRef}
        titleRef={headingRef}
      >
        {authError}
        {fallbackMode === "password" ? (
          <PasswordLoginFlow
            antiBot={publicAntiBot}
            onCancel={() => setFallbackMode(null)}
            onUseRecoveryCode={() => setFallbackMode("recovery-code")}
            onResetPassword={() => setFallbackMode("password-reset")}
          />
        ) : fallbackMode === "recovery-code" ? (
          <RecoveryCodeFlow onCancel={() => setFallbackMode(null)} />
        ) : (
          <PasswordResetFlow
            antiBot={publicAntiBot}
            initialLink={identityLink}
            onConsumeLink={clearIdentityLink}
            onCancel={() => {
              clearIdentityLink();
              setFallbackMode(null);
            }}
          />
        )}
      </HubGateway>
    );
  }

  return (
    <HubGateway
      title={
        context === "native-authorization"
          ? "Sign in to continue on your device"
          : status === "session-expired"
            ? "Your session expired"
            : "Connect to your Ryco nodes"
      }
      description={
        context === "native-authorization"
          ? "Authenticate in this browser first. Ryco will ask again before it authorizes the mobile app."
          : status === "session-expired"
            ? "Sign in again to pick up where you left off."
            : "Sign in to reach the machines shared with your account."
      }
      actions={signInActions}
      trailing={signInTrailing}
      scrollRef={surfaceScrollRef}
      titleRef={headingRef}
    >
      {/* The error sits between the heading and the action that produced it,
          with its own bottom spacing because the action group follows it
          directly. */}
      {authError ? <div className="mb-6 *:mt-0">{authError}</div> : null}
      {isPhoneTier ? signInSecondaryActions : null}
    </HubGateway>
  );
}

/** The id the out-of-form submit control points at. */
const REGISTRATION_FORM_ID = "hub-registration-form";

function RegistrationForm({
  mode,
  credentialRef,
}: {
  readonly mode: "invitation" | "bootstrap";
  readonly credentialRef: RefObject<HTMLInputElement | null>;
}) {
  const [credential, setCredential] = useState("");
  const [username, setUsername] = useState("");
  const [passkeyLabel, setPasskeyLabel] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const registrationCredential = credential;
    setCredential("");
    // The username is the account's name. `displayName` still travels for a Hub
    // that predates usernames at registration and names the account by it.
    const registrationInput = {
      username,
      displayName: username,
      passkeyLabel: passkeyLabel.trim() || null,
    };
    if (mode === "invitation") {
      await hostedHubController.redeemInvitation({
        secret: registrationCredential,
        ...registrationInput,
      });
    } else {
      await hostedHubController.bootstrapOwner({
        credential: registrationCredential,
        ...registrationInput,
      });
    }
  };

  return (
    <form
      id={REGISTRATION_FORM_ID}
      className="mt-6 space-y-4"
      onSubmit={(event) => void submit(event)}
      autoComplete="off"
    >
      <div className="space-y-1.5">
        <Label htmlFor="hub-registration-credential">
          {mode === "invitation" ? "Invitation code" : "Bootstrap credential"}
        </Label>
        <Input
          ref={credentialRef}
          id="hub-registration-credential"
          type="password"
          required
          maxLength={128}
          value={credential}
          className={TOUCH_INPUT_CLASS_NAME}
          onChange={(event) => setCredential(event.currentTarget.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="hub-username">Username</Label>
        <Input
          id="hub-username"
          required
          minLength={USERNAME_MIN_LENGTH}
          maxLength={USERNAME_MAX_LENGTH}
          value={username}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby="hub-username-hint"
          className={TOUCH_INPUT_CLASS_NAME}
          onChange={(event) => setUsername(normalizeUsernameInput(event.currentTarget.value))}
        />
        <p id="hub-username-hint" className="text-muted-foreground text-xs">
          Lowercase letters, numbers and underscores.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="hub-passkey-label">
          Passkey label <span className="text-muted-foreground">(optional)</span>
        </Label>
        <Input
          id="hub-passkey-label"
          maxLength={100}
          value={passkeyLabel}
          className={TOUCH_INPUT_CLASS_NAME}
          onChange={(event) => setPasskeyLabel(event.currentTarget.value)}
        />
      </div>
    </form>
  );
}

function RecoveryCodesSurface() {
  const recoveryCodes = useHostedHubStore((state) => state.recoveryCodes);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    // Keeps owning the viewport, unwrapped by any shell: this is a one-shot
    // secret display and nothing may compete with its acknowledgement.
    <HubGateway
      title="Save your recovery codes"
      description={
        // The count comes from the set. The Hub validates 1..256 codes, so copy
        // or a two-column-of-five layout that assumes a number is wrong the day
        // an operator changes it — and "Save your 1 recovery codes" is what
        // putting it in the heading produces.
        `Save all ${String(recoveryCodes.length)} codes — they are shown once and cannot be retrieved later. Ryco does not save them in browser storage.`
      }
      actions={
        <div className={`phone:mt-auto ${PHONE_ANCHORED_ACTIONS_CLASS_NAME}`}>
          {/* Above the acknowledgement, so the acknowledgement stays the
              group's last child and its fold geometry is unchanged. The
              settings twin has had a copy control since it shipped; the same
              secret at the moment the user needs it most had none. */}
          <Button
            variant="outline"
            className="mt-5 w-full phone:min-h-11"
            onClick={() =>
              copyToClipboard(formatRecoveryCodesForClipboard(recoveryCodes), undefined)
            }
          >
            {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {isCopied ? "Copied" : "Copy codes"}
          </Button>
          <Button
            size="cta"
            className="mt-3 w-full"
            onClick={() => hostedHubController.dismissRecoveryCodes()}
          >
            I saved the codes
          </Button>
        </div>
      }
    >
      <ul
        aria-label="Recovery codes"
        className="grid gap-2 rounded-xl border border-border bg-background p-4 font-mono text-sm break-all sm:grid-cols-2"
      >
        {recoveryCodes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
    </HubGateway>
  );
}

function NodeRow({
  node,
  nowMs,
  disabled,
  onConnect,
  onOpenDetail,
}: {
  readonly node: HostedHubNode;
  /**
   * One ticking snapshot for the whole list rather than a timer per row: at
   * twenty nodes the per-row hook was twenty intervals for a label that only
   * changes once a minute.
   */
  readonly nowMs: number;
  readonly disabled: boolean;
  readonly onConnect: () => void;
  readonly onOpenDetail: () => void;
}) {
  const lastSeen = lastSeenLabel(node, nowMs);
  const nativeOnly = hostedNodeRequiresNativeClient(node);

  return (
    // Two sibling controls with a full-height divider — never a button inside a
    // button, never an `absolute inset-0` overlay.
    //
    // `overflow-hidden` is what keeps the divider and the hover fill inside the
    // radius, and it is also a clip on both children: an OUTSET ring is drawn
    // outside the border box, so on a control that fills its parent's padding
    // box three of its four sides land in the clipped region. Every focus
    // indicator inside this row is therefore inset — the same rule the phone
    // home's identical two-control rows follow.
    <li className="flex items-stretch overflow-hidden rounded-xl border border-border bg-background">
      <button
        type="button"
        disabled={disabled || nativeOnly}
        onClick={onConnect}
        className="flex min-h-16 min-w-0 flex-1 flex-wrap items-center gap-3 px-4 py-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-60 disabled:hover:bg-transparent phone:min-h-18"
      >
        <span className="flex size-[36px] shrink-0 items-center justify-center rounded-lg bg-muted">
          <DeviceIcon
            environmentId={node.environmentId}
            label={node.label}
            platformOs={node.platformOs}
            className="size-4"
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{node.label}</span>
          <span className="block truncate text-xs text-muted-foreground">{nodeMetaLine(node)}</span>
          {nativeOnly ? (
            <span className="block truncate text-xs font-medium text-muted-foreground">
              Open in Desktop/Mobile
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5">
          {/* Revocation is stated exactly once, here, by the unmodified
              presence component; the reason is folded into the meta line. */}
          <NodePresence node={node} />
          {lastSeen ? (
            <span className="whitespace-nowrap text-[11px] text-muted-foreground max-sm:hidden phone:hidden">
              {lastSeen}
            </span>
          ) : null}
        </span>
      </button>
      <span aria-hidden className="w-px shrink-0 bg-border/60" />
      {/* Never disabled — not for a revoked node, not while the directory is
          stale. Being unable to connect is exactly when the metadata is needed;
          disabling this would hide the explanation behind the symptom.

          Node identity is in the NAME, not in an `aria-describedby`
          description. A description is supplementary and is not what a
          name-based interface addresses: with every row named "Node details",
          "click Node details" was ambiguous on every directory with more than
          one node, and voice control had no way to say which. The action leads
          so a reader still hears what the control does first, and putting the
          label after a prefix — rather than "Studio details" — keeps the row's
          connect control the only accessible name that *starts* with the node's
          own label. */}
      <button
        type="button"
        aria-label={`Node details: ${node.label}`}
        onClick={onOpenDetail}
        className="flex w-[44px] shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ChevronRightIcon aria-hidden className="size-4" />
      </button>
    </li>
  );
}

function HostedNodeDirectory() {
  const nodes = useHostedHubStore((state) => state.nodes);
  const status = useHostedHubStore((state) => state.directoryStatus);
  const browserStatus = useHostedHubStore((state) => state.browserStatus);
  const error = useHostedHubStore((state) => state.errorMessage);
  const account = useHostedHubStore((state) => state.account);
  const identity = useAccountIdentity();
  const selection = useHostedHubStore((state) => state.selectionStatus);
  const routeNotice = useHostedNodeRouteNotice();
  const navigate = useNavigate();
  const isPhoneTier = usePresentationTier() === "phone";
  // Enrollment is a page, not a flag: `/nodes/enroll` survives a refresh and
  // Back steps out of the wizard instead of leaving the Hub.
  const enrolling = useHubRoute()?.kind === "nodes-enroll";
  const setEnrolling = (next: boolean) =>
    navigateHub(next ? { kind: "nodes-enroll" } : { kind: "nodes" });
  // The *id*, never the node object. `listNodes` polls every 20 seconds and
  // replaces every row, so a captured `HostedHubNode` is a snapshot of the
  // moment the sheet was opened and stops tracking the machine it describes: a
  // revocation that lands while the sheet is up would leave `Connect` enabled
  // against a `revokedAt` the poll had already set, and the sheet would keep
  // printing an "Online" status, a superseded client version, and a heartbeat
  // age that grows for a node that is heartbeating the whole time.
  const [detailNodeId, setDetailNodeId] = useState<string | null>(peekHubNodeDetailRequest);
  // A device's Access tab in settings opened this list for its node: shown once.
  useEffect(() => clearHubNodeDetailRequest(), []);
  // Set when `revokeNode` RESOLVES, not when a row stops being rendered.
  //
  // A revocation is the one action here that cannot be taken back, and the only
  // evidence it happened used to be the row disappearing — which is evidence the
  // client is not entitled to. The re-read that removes the row settles its own
  // failures into `directoryStatus` and leaves `nodes` exactly as it found them,
  // so a Hub restart or a blip in the second after the commit leaves an
  // unchanged list, a closed dialog, and nothing said: indistinguishable from
  // having cancelled.
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const nowMs = useRelativeTimeTick(60_000);

  useEffect(() => {
    // Returning from a node used to land focus at the document root. The
    // heading, not the list: moving initial focus into the rows drops a screen
    // reader user past the surface's own title.
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const select = async (node: HostedHubNode) => {
    // With the hosted node history installed, selection opens home with the
    // cursor on the node; home names no node, so the address carries none.
    if (selectHostedNodeRoute(node.id)) return;
    await navigate({ to: "/", replace: true });
    await hostedHubController.selectNode(node.id);
  };

  if (enrolling) {
    return (
      <HubShell measure="content" nav={<HubNavLinks current="nodes" />} trailing={<HubUserMenu />}>
        <HostedNodeEnrollmentFlow onClose={() => setEnrolling(false)} />
      </HubShell>
    );
  }

  const ordered = sortNodes(nodes);
  // Re-resolved on every render, so the sheet reads the same store the rows
  // under it read. A node that leaves the directory entirely closes the sheet
  // rather than stranding it on a machine this account can no longer see.
  const detailNode =
    detailNodeId === null
      ? null
      : (nodes.find((candidate) => candidate.id === detailNodeId) ?? null);
  const isOwner = account?.role === "owner";
  const showEmptyState = status === "ready" && nodes.length === 0;
  // Exactly one enroll control exists at all times: when the empty state owns
  // it, the anchored group drops it.
  const enrollInActions = isOwner && !showEmptyState;

  const accountButton = (
    <Button
      variant="ghost"
      className="min-h-11 flex-1"
      onClick={() => {
        navigateHub({ kind: "account", section: "security" });
      }}
    >
      <UserRoundIcon aria-hidden /> Account
    </Button>
  );
  const signOutButton = (
    <Button
      variant="ghost"
      className="min-h-11 flex-1"
      onClick={() => void hostedHubController.signOut()}
    >
      <LogOutIcon aria-hidden /> Sign out
    </Button>
  );
  // `phone:w-full` is what makes the anchored group three stacked rows rather
  // than inline-flex buttons flowing onto one line at 390px.
  const enrollButton = (
    <Button
      className={isPhoneTier ? "mt-3 phone:min-h-11 phone:w-full" : undefined}
      onClick={() => setEnrolling(true)}
    >
      <ServerIcon aria-hidden /> Enroll node
    </Button>
  );
  const refreshButton = (
    <Button
      className={isPhoneTier ? "mt-3 phone:min-h-11 phone:w-full" : undefined}
      variant="outline"
      disabled={status === "loading"}
      onClick={() => void hostedHubController.refreshDirectory()}
    >
      {status === "loading" ? (
        // Not `ui/spinner.tsx`: its hardcoded `role="status"` would add a live
        // region to a surface whose stale/loading announcements are already
        // deliberate and singular. The label is retained either way.
        <Loader2Icon aria-hidden className="animate-spin motion-reduce:animate-none" />
      ) : (
        <RefreshCwIcon aria-hidden />
      )}
      Refresh nodes
    </Button>
  );

  return (
    // The account and signing out belong to the Hub, not to the node list, so on
    // desktop they live in the Hub bar's account menu. The phone tier has no bar
    // and keeps them in the anchored action group below.
    <HubShell nav={<HubNavLinks current="nodes" />} trailing={<HubUserMenu />}>
      <HubPage
        titleRef={headingRef}
        title={nodes.length === 1 ? "Your node" : "Your nodes"}
        description={
          <>
            {/* The Hub bar names the account on desktop; the phone tier has no
                bar, so the page says it. */}
            <p className="truncate">
              {isPhoneTier
                ? `Signed in as ${identity.handle}${
                    account
                      ? ` · ${account.role.charAt(0).toUpperCase()}${account.role.slice(1)}`
                      : ""
                  }`
                : "The machines linked to your account."}
            </p>
            {nodes.length > 1 ? (
              <p className="mt-0.5 truncate text-xs">{directoryCountLine(nodes)}</p>
            ) : null}
          </>
        }
        actions={
          // Page-level actions sit with the page title on desktop. On the phone
          // tier the page header carries none and they stay in the anchored
          // group, which is what the fold assertions measure.
          isPhoneTier ? undefined : (
            <>
              {refreshButton}
              {enrollInActions ? enrollButton : null}
            </>
          )
        }
      >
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
          selection={selection}
          routeNotice={routeNotice}
          error={status === "stale" ? null : error}
        />
        {showEmptyState ? (
          <DirectoryEmptyState isOwner={isOwner} onEnroll={() => setEnrolling(true)} />
        ) : (
          <>
            <ul role="list" className="mt-5 space-y-2" aria-busy={status === "loading"}>
              {ordered.map((node) => (
                <NodeRow
                  key={`${node.id}:${node.environmentId}`}
                  node={node}
                  nowMs={nowMs}
                  disabled={nodeSelectionBlocked({ directoryStatus: status, browserStatus, node })}
                  onConnect={() => void select(node)}
                  onOpenDetail={() => setDetailNodeId(node.id)}
                />
              ))}
              {status === "loading" && nodes.length === 0 ? (
                <>
                  {/* Skeletons only when there is nothing to keep: a refresh over
                    a live list keeps the rows and reports itself on the control
                    that was pressed. Skeletons carry no operable element. */}
                  {[0, 1, 2].map((index) => (
                    <li key={index}>
                      <Skeleton className="h-16 w-full rounded-xl" />
                    </li>
                  ))}
                </>
              ) : null}
            </ul>
            {status === "loading" && nodes.length === 0 ? (
              <p role="status" aria-live="polite" className="sr-only">
                Loading authorized nodes…
              </p>
            ) : null}
            {nodes.length > 0 ? (
              // The honest counterweight to a green pill that can be 20 seconds
              // stale — longer while the tab is backgrounded.
              <p className="mt-2 px-1 text-[11px] text-muted-foreground">
                Presence refreshes about every 20 seconds.
              </p>
            ) : null}
          </>
        )}
        <div className="mt-5">
          <HostedRelayTrustNotice />
        </div>
        <HostedPwaControls />
        <HostedNodeDetail
          node={detailNode}
          directoryStatus={status}
          browserStatus={browserStatus}
          canRename={isOwner}
          canRevoke={isOwner}
          onOpenChange={(open) => {
            if (!open) setDetailNodeId(null);
          }}
          onConnect={(node) => void select(node)}
          onRename={async (node, label) => {
            await hostedHubApi.renameNode(node.id, label);
            await hostedHubController.refreshDirectory();
          }}
          onRevoke={async (node) => {
            // The Hub answers first, and only then is the list re-read. Nothing
            // here removes the row ahead of that answer: an optimistic removal
            // that has to be undone is a worse report of a refused revocation than
            // a control that stayed busy, and this is the one action in the
            // directory that cannot be taken back if it did land.
            //
            // The row goes away because the node stops being in the directory at
            // all — `authorizedDirectoryEntry` resolves to nothing once `revokedAt`
            // is set — so this needs no removal of its own. `refreshDirectory`
            // settles its own failures into `directoryStatus`, so only the
            // mutation above can reject here, and only its failure reaches the
            // confirmation.
            //
            // WHICH IS ALSO WHY THE ROW IS NOT THE RECEIPT. That same swallowed
            // failure leaves `nodes` untouched, so the re-read below is allowed to
            // return a list that still has this node on it. The acknowledgement is
            // therefore taken from `revokeNode` resolving — the one fact the
            // client actually has — and is set before the re-read is even
            // attempted.
            await hostedHubApi.revokeNode(node.id, HOSTED_NODE_REVOKE_REASON_CODE);
            setRevokedNotice(hostedNodeRevokedNotice(node.label));
            await hostedHubController.refreshDirectory();
            // Load-bearing exactly when the refresh above failed or came back
            // stale: `detailNode` is re-resolved from `nodes` every render, so on
            // the happy path the sheet closes itself. On the unhappy one this is
            // the only thing standing between the owner and a live Revoke button
            // on a machine that has just been revoked.
            setDetailNodeId(null);
          }}
        />
      </HubPage>
      {isPhoneTier ? (
        // The phone tier's action group, unchanged in composition and order:
        // three rows at most, primary last. That is what makes the fold
        // assertion hold by construction rather than by a 15-pixel margin, and
        // it puts the most-used control nearest the thumb. The group carries no
        // margin of its own — all spacing lives on the children.
        <div className={`mt-auto ${PHONE_ANCHORED_ACTIONS_CLASS_NAME}`}>
          <div className="mt-5 flex flex-wrap gap-2">
            {accountButton}
            {signOutButton}
          </div>
          {enrollInActions ? enrollButton : null}
          {refreshButton}
        </div>
      ) : null}
    </HubShell>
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

const FIRST_NODE_STEPS: readonly { readonly title: string; readonly detail: string }[] = [
  {
    title: "Install Ryco on a machine",
    detail: "The desktop app, or the CLI on a server you reach over SSH.",
  },
  {
    title: "Link it to this account",
    detail: "It shows a short code. Enter the code here and confirm the machine is yours.",
  },
  {
    title: "Open it from any browser",
    detail: "Its projects and agents appear here, wherever you sign in.",
  },
];

function DirectoryEmptyState({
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
          <EmptyTitle>No nodes yet</EmptyTitle>
          <EmptyDescription>
            A node appears here once an owner of this Hub authorizes your account for it.
          </EmptyDescription>
        </EmptyHeader>
        {/* No disabled Enroll button for a non-owner: a greyed control implies
            the capability is coming. */}
      </Empty>
    );
  }
  return (
    <HubPanel className="mt-2">
      <div className="flex flex-col gap-6 py-2 sm:flex-row sm:items-center sm:gap-10">
        <div className="min-w-0 flex-1">
          <span className="flex size-10 items-center justify-center rounded-xl bg-primary/12 text-primary">
            <ServerIcon aria-hidden className="size-5" />
          </span>
          <h2 className="mt-4 font-semibold text-lg tracking-tight">Add your first machine</h2>
          <p className="mt-1.5 max-w-md text-muted-foreground text-sm">
            A node is a computer running Ryco. Link one and its projects and coding agents are
            reachable from here.
          </p>
          <Button className="mt-5 phone:min-h-11" onClick={onEnroll}>
            <ServerIcon aria-hidden /> Enroll node
          </Button>
        </div>
        <ol className="min-w-0 flex-1 space-y-4">
          {FIRST_NODE_STEPS.map((step, index) => (
            <li key={step.title} className="flex gap-3">
              <span
                aria-hidden
                className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border font-medium text-muted-foreground text-xs"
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
    </HubPanel>
  );
}

function HostedDraftSwitchCancel() {
  const selection = useHostedDraftTargetSelection();
  if (!selection) return null;
  return (
    <Button variant="ghost" className="mt-3" onClick={() => hostedDraftTargetController.cancel()}>
      Cancel device switch
    </Button>
  );
}
