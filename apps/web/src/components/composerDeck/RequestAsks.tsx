// FILE: RequestAsks.tsx
// Purpose: What only the reader can do for the agent, on the deck: give it a secret, or finish
//          something in a browser tab or a terminal it handed over.
// Layer: Composer
// Exports: useThreadRequests, SecretAsk, HandoffAsk

import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import {
  SECRET_REQUEST_FIELD_PLACEHOLDER,
  secretRequestAnswerInput,
  secretRequestCards,
  secretRequestFailureText,
  secretRequestOutcomeText,
  secretRequestPrivacyNote,
  type SecretRequestView,
} from "@ryco/client-runtime/secretRequests";
import {
  USER_ACTION_DECLINE_LABEL,
  USER_ACTION_DONE_LABEL,
  USER_ACTION_OPEN_TAB_LABEL,
  USER_ACTION_REMOTE_VIEW_HINT,
  USER_ACTION_SHOW_LABEL,
  userActionAnswerInput,
  userActionContinueElsewhereHint,
  userActionDoneHint,
  userActionOffersRemoteView,
  userActionOutcomeLine,
  userActionRemoteViewTabId,
  userActionRequestCards,
  userActionRequestFailureText,
  userActionRequestLabel,
  type UserActionRequestView,
} from "@ryco/client-runtime/userActionRequests";
import {
  type EnvironmentId,
  type OrchestrationThreadActivity,
  type ServerConfig,
  type ThreadId,
  type UserActionOutcome,
  WS_METHODS,
} from "@ryco/contracts";
import {
  USER_ACTION_HINT_INTERNATIONAL_NOTE,
  userActionRequestHints,
  type UserActionHint,
} from "@ryco/shared/userActionHints";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  MessageCircleIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { NodeBrowserViewerClient } from "~/browser/useBrowserMode";
import { readEnvironmentApi } from "~/environmentApi";
import { readEnvironmentConnection } from "~/environments/runtime";
import { readHostedRpcCapability, useHostedRpcCapability } from "~/hostedHub/capabilities";
import { useEnvironmentServerConfigSelector } from "~/hooks/useChatsAvailability";
import { preloadableLazy, useLazyComponentReady } from "~/lib/preloadableLazy";
import type { UserActionShowHandler } from "./composerDeckContext";
import { Ask, AskTag, DeckButton, IconAct, stopEnter } from "./deckParts";

const selectAnswersSecrets = (config: ServerConfig | null) =>
  config?.environment.capabilities.secretRequests === true;
const selectAnswersUserActions = (config: ServerConfig | null) =>
  config?.environment.capabilities.userActionRequests === true;

/** Expiry is re-read this often, so a request left open past its time closes. */
const EXPIRY_RECHECK_MS = 15_000;

/** The thread's open requests, and why each kind cannot be answered here, when it cannot. */
export function useThreadRequests(input: {
  readonly environmentId: EnvironmentId;
  readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  readonly disabledReason: string | null;
}) {
  const { environmentId, activities, disabledReason } = input;
  const secretsSupported = useEnvironmentServerConfigSelector(environmentId, selectAnswersSecrets);
  const actionsSupported = useEnvironmentServerConfigSelector(
    environmentId,
    selectAnswersUserActions,
  );
  const mayAnswerSecrets = useHostedRpcCapability(WS_METHODS.secretsAnswerRequest, environmentId);
  const mayAnswerActions = useHostedRpcCapability(
    WS_METHODS.userActionsAnswerRequest,
    environmentId,
  );
  const [now, setNow] = useState(() => Date.now());
  // A request that arrives is measured against the time it arrives at, not the last tick's.
  const [seen, setSeen] = useState(activities);
  if (seen !== activities) {
    setSeen(activities);
    setNow(Date.now());
  }
  const secrets = useMemo(() => secretRequestCards(activities, now), [activities, now]);
  const handoffs = useMemo(() => userActionRequestCards(activities, now), [activities, now]);
  const waiting = secrets.length + handoffs.length > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), EXPIRY_RECHECK_MS);
    return () => clearInterval(timer);
  }, [waiting]);
  const reasonFor = (supported: boolean, capability: typeof mayAnswerSecrets, what: string) =>
    !supported
      ? `Update this node to answer ${what}.`
      : !capability.allowed
        ? (capability.reason ?? `Only the node's owner can answer ${what}.`)
        : disabledReason;
  return {
    secrets,
    handoffs,
    hints: useMemo(
      () => (handoffs.length > 0 ? userActionRequestHints(activities) : null),
      [activities, handoffs.length],
    ),
    secretsReason: reasonFor(secretsSupported, mayAnswerSecrets, "secret requests"),
    handoffsReason: reasonFor(actionsSupported, mayAnswerActions, "this request"),
  };
}

/**
 * A secret the agent asked for (`ryco_request_secret`). The typed value stays in this component's
 * own state, goes only into `secrets.answerRequest`, and is cleared once the node took it.
 */
export function SecretAsk(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly request: SecretRequestView;
  readonly reason: string | null;
}) {
  const { environmentId, request, reason } = props;
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [sending, setSending] = useState<"provide" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<"provided" | "declined" | null>(null);
  const locked = reason !== null || sending !== null || outcome !== null;

  const submit = (type: "provide" | "decline") => {
    if (locked) return;
    const input = secretRequestAnswerInput(
      props.threadId,
      request.requestId,
      type === "provide" ? { type, value } : { type },
    );
    if (input === null) return;
    // Re-read at click time, so a stale render cannot get past a role or connection change.
    const capability = readHostedRpcCapability(WS_METHODS.secretsAnswerRequest, environmentId);
    const answer = readEnvironmentApi(environmentId)?.threads?.answerSecretRequest;
    if (!capability.allowed || answer === undefined) {
      setError(capability.reason ?? "This node cannot answer secret requests.");
      return;
    }
    setSending(type);
    setError(null);
    // Promise callbacks rather than try/finally, which the React Compiler cannot lower.
    answer(input).then(
      (result) => {
        setValue("");
        setOutcome(result.status === "provided" ? "provided" : "declined");
        setSending(null);
      },
      (failure: unknown) => {
        setError(secretRequestFailureText(failure));
        setSending(null);
      },
    );
  };

  return (
    <Ask
      kind="secret"
      label={`Secret request for ${request.key}`}
      icon={<MessageCircleIcon aria-hidden />}
      who="This chat"
      state="is waiting"
      title={
        <span>
          The agent asks for <code className="font-mono text-[13.5px]">{request.key}</code>
        </span>
      }
    >
      <p className="deck-sub">{request.purpose}</p>
      {outcome !== null ? (
        <p role="status" className="deck-sub">
          {secretRequestOutcomeText(request, outcome)}
        </p>
      ) : (
        <>
          <div className="deck-buttons">
            <span className="relative flex min-w-40 flex-1">
              <input
                type={revealed ? "text" : "password"}
                aria-label={`Value for ${request.key}`}
                placeholder={SECRET_REQUEST_FIELD_PLACEHOLDER}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                data-bwignore
                disabled={locked}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => stopEnter(event, () => submit("provide"))}
                className="deck-field pr-9!"
              />
              <span className="absolute top-1 right-1">
                <IconAct
                  label={revealed ? "Hide value" : "Show value"}
                  aria-pressed={revealed}
                  onClick={() => setRevealed((current) => !current)}
                >
                  {revealed ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
                </IconAct>
              </span>
            </span>
            <DeckButton
              look="primary"
              disabled={locked || value.trim().length === 0}
              onClick={() => submit("provide")}
            >
              {sending === "provide" ? "Saving…" : "Save"}
            </DeckButton>
            <DeckButton look="quiet" disabled={locked} onClick={() => submit("decline")}>
              {sending === "decline" ? "Declining…" : "Decline"}
            </DeckButton>
          </div>
          <AskTag>{secretRequestPrivacyNote(request.file)}</AskTag>
          {reason !== null ? <AskTag role="status">{reason}</AskTag> : null}
        </>
      )}
      {error !== null ? (
        <AskTag tone="bad" role="alert">
          {error}
        </AskTag>
      ) : null}
    </Ask>
  );
}

/* ---- a tab or a terminal the agent handed over ---- */

/** The handed-off tab's viewer: loads on the first Open tab. */
const LazyHandoffTabViewer = preloadableLazy(() =>
  import("../chat/HandoffTabViewer").then((module) => module.HandoffTabViewer),
);

type NodeBrowserRpc = WsRpcClient["nodeBrowser"];

/** The connection's node-browser client, when it can stream a handed-off tab. */
function readHandoffNodeBrowser(environmentId: EnvironmentId): NodeBrowserRpc | null {
  const nodeBrowser: NodeBrowserRpc | undefined =
    readEnvironmentConnection(environmentId)?.client.nodeBrowser;
  return nodeBrowser?.openHandoffFrameSource !== undefined ? nodeBrowser : null;
}

export function HandoffAsk(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly request: UserActionRequestView;
  readonly reason: string | null;
  readonly showHandler: UserActionShowHandler;
  /** Sign-in links and codes the surface found (a terminal's device code). */
  readonly hint: UserActionHint | undefined;
}) {
  const { environmentId, request, reason, hint } = props;
  const [sending, setSending] = useState<"done" | "declined" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<UserActionOutcome | null>(null);
  const [viewing, setViewing] = useState(false);
  const locked = reason !== null || sending !== null || outcome !== null;
  const label = userActionRequestLabel(request);
  const show = props.showHandler(request);
  // Read per render, as the Browser panel reads it: the connection's own object.
  const nodeBrowser = readHandoffNodeBrowser(environmentId);
  // Open tab: a client that cannot show the tab itself views it through the node, owner only.
  const viewerClient = useMemo<NodeBrowserViewerClient | null>(() => {
    const openFrameSource = nodeBrowser?.openHandoffFrameSource;
    return nodeBrowser && openFrameSource ? { ...nodeBrowser, openFrameSource } : null;
  }, [nodeBrowser]);
  const openTab =
    show === null &&
    viewerClient !== null &&
    userActionOffersRemoteView(request, { canAnswer: reason === null });
  // Once open it stays open through a brief disconnect (Done and Won't do lock meanwhile); an
  // answer here or elsewhere closes it.
  const viewerOpen =
    viewing && show === null && viewerClient !== null && request.remoteView && outcome === null;
  const viewerReady = useLazyComponentReady(LazyHandoffTabViewer, viewerOpen, {
    onLoadError: () => {
      setViewing(false);
      setError("Could not open the tab. Try again.");
    },
  });

  const submit = (answer: "done" | "declined") => {
    if (locked) return;
    // Re-read at click time, so a stale render cannot get past a role or connection change.
    const capability = readHostedRpcCapability(WS_METHODS.userActionsAnswerRequest, environmentId);
    const send = readEnvironmentApi(environmentId)?.threads?.answerUserActionRequest;
    if (!capability.allowed || send === undefined) {
      setError(capability.reason ?? "This node cannot answer this request.");
      return;
    }
    setSending(answer);
    setError(null);
    send(userActionAnswerInput(props.threadId, request.requestId, answer)).then(
      (result) => {
        setOutcome(result.outcome);
        setSending(null);
      },
      (failure: unknown) => {
        setError(userActionRequestFailureText(failure));
        setSending(null);
      },
    );
  };

  const opener = openTab
    ? {
        label: USER_ACTION_OPEN_TAB_LABEL,
        open: () => {
          setError(null);
          setViewing(true);
        },
      }
    : show !== null
      ? { label: USER_ACTION_SHOW_LABEL, open: show }
      : null;
  return (
    <Ask
      kind="handoff"
      label={label}
      icon={<MessageCircleIcon aria-hidden />}
      who="This chat"
      state="is waiting"
      title={request.message}
    >
      <p className="sr-only">{label}</p>
      {outcome !== null ? (
        <p role="status" className="deck-sub">
          {userActionOutcomeLine(outcome)}
        </p>
      ) : (
        <>
          {hint !== undefined ? <HandoffHints hint={hint} /> : null}
          <p className="deck-tag">
            {show !== null
              ? userActionDoneHint(request.surface)
              : openTab
                ? USER_ACTION_REMOTE_VIEW_HINT
                : userActionContinueElsewhereHint(request.surface)}
          </p>
          <div className="deck-buttons">
            {opener ? (
              <DeckButton look="primary" onClick={opener.open}>
                {opener.label}
                <ExternalLinkIcon aria-hidden />
              </DeckButton>
            ) : null}
            <DeckButton
              {...(opener ? {} : { look: "primary" as const })}
              disabled={locked}
              onClick={() => submit("done")}
            >
              {sending === "done" ? "Finishing…" : USER_ACTION_DONE_LABEL}
            </DeckButton>
            <DeckButton look="quiet" disabled={locked} onClick={() => submit("declined")}>
              {sending === "declined" ? "Declining…" : USER_ACTION_DECLINE_LABEL}
            </DeckButton>
            {reason !== null ? <AskTag role="status">{reason}</AskTag> : null}
          </div>
        </>
      )}
      {error !== null ? (
        <AskTag tone="bad" role="alert">
          {error}
        </AskTag>
      ) : null}
      {viewerOpen && viewerReady && viewerClient !== null ? (
        <LazyHandoffTabViewer
          client={viewerClient}
          tabId={userActionRemoteViewTabId(request.requestId)}
          label={label}
          onClose={() => setViewing(false)}
          locked={locked}
          sending={sending}
          onAnswer={submit}
          error={error}
        />
      ) : null}
    </Ask>
  );
}

/** The links and codes a terminal printed for a sign-in: Open and Copy, so nothing is retyped. */
function HandoffHints({ hint }: { readonly hint: UserActionHint }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (code: string) => {
    void navigator.clipboard?.writeText(code).then(
      () => setCopied(code),
      () => setCopied(null),
    );
  };
  return (
    <div className="grid gap-1.5" role="group" aria-label="From the terminal">
      {hint.codes.map((code) => (
        <div key={code} className="deck-code">
          <b>{code}</b>
          <IconAct label={copied === code ? "Copied" : "Copy code"} onClick={() => copy(code)}>
            {copied === code ? (
              <CheckIcon aria-hidden className="deck-appear" />
            ) : (
              <CopyIcon aria-hidden />
            )}
          </IconAct>
        </div>
      ))}
      {hint.links.map((link) => (
        // The real host first and plain (as the node parsed it): the printed link can dress
        // another host up.
        <div key={link.url} className="grid min-w-0 gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="text-muted-foreground">Link to</span>
            <b className="font-medium">{link.host}</b>
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-(--chat-link) underline-offset-2 hover:underline"
            >
              Open
            </a>
          </span>
          {link.international ? (
            <span role="note" className="deck-tag" data-tone="am">
              {USER_ACTION_HINT_INTERNATIONAL_NOTE}
            </span>
          ) : null}
          <span className="trunc font-mono text-xs text-muted-foreground" title={link.url}>
            {link.url}
          </span>
        </div>
      ))}
    </div>
  );
}
