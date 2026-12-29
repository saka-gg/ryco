import { hubEnrollmentMessages } from "@ryco/client-runtime/i18n/messages/hubEnrollment";
import { AlertTriangleIcon, CheckCircle2Icon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { expireHubAccountSession, useHubOrigin } from "../../hostedHub/hubAccount";
import { hubAccountApi, HostedHubApiError } from "../../hostedHub/hubAccountApi";
import { refreshHubDirectory } from "../../hostedHub/hubDirectory";
import type { HostedNodeEnrollment } from "../../hostedHub/types";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { Button } from "../ui/button";
import { DataList, DataListItem } from "../ui/data-list";
import { Input, TOUCH_INPUT_CLASS_NAME } from "../ui/input";
import { Label } from "../ui/label";
import { SlidingTabs } from "../ui/sliding-tabs";
import { enrollmentFailureText } from "./HostedNodeEnrollment.logic";
import { HubCommandLine } from "./HubCommandLine";
import { HubStepIndicator } from "./shell/HubStepIndicator";

export function HostedNodeEnrollmentFlow({
  onClose,
  onCancel = onClose,
}: {
  readonly onClose: () => void;
  /** Leaves it before a device was added or denied; like `onClose` without one. */
  readonly onCancel?: () => void;
}) {
  const t = useTranslation(hubEnrollmentMessages);
  const formatters = useLocaleFormatters();
  const [input, setInput] = useState("");
  const [enrollment, setEnrollment] = useState<HostedNodeEnrollment | null>(null);
  const [status, setStatus] = useState<
    "input" | "review" | "confirm-denial" | "approved" | "denied"
  >("input");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [source, setSource] = useState<EnrollmentSource>("desktop");
  const hubOrigin = useHubOrigin();
  const codeRef = useRef("");
  const operationRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      operationRef.current?.abort();
      operationRef.current = null;
      codeRef.current = "";
    },
    [],
  );

  const startOperation = () => {
    operationRef.current?.abort();
    const operation = new AbortController();
    operationRef.current = operation;
    setPending(true);
    setMessage(null);
    return operation;
  };

  const finishOperation = (operation: AbortController) => {
    if (operationRef.current !== operation) return;
    operationRef.current = null;
    setPending(false);
  };

  const handleFailure = async (error: unknown, fallback?: string) => {
    if (error instanceof DOMException && error.name === "AbortError") return;
    if (error instanceof HostedHubApiError && error.status === 401) {
      codeRef.current = "";
      setInput("");
      setEnrollment(null);
      await expireHubAccountSession();
      return;
    }
    setMessage(fallback ?? enrollmentFailureText(t, error));
  };

  const lookup = async (event: FormEvent) => {
    event.preventDefault();
    const deviceCode = input.trim();
    setInput("");
    codeRef.current = "";
    const operation = startOperation();
    try {
      const result = await hubAccountApi.lookupNodeEnrollment(deviceCode, operation.signal);
      if (operation.signal.aborted) return;
      codeRef.current = deviceCode;
      setEnrollment(result);
      setStatus("review");
    } catch (error) {
      await handleFailure(error);
    } finally {
      finishOperation(operation);
    }
  };

  const approve = async () => {
    const deviceCode = codeRef.current;
    if (!deviceCode || !enrollment) return;
    const operation = startOperation();
    try {
      await hubAccountApi.approveNodeEnrollment(deviceCode, operation.signal);
      if (operation.signal.aborted) return;
      codeRef.current = "";
      setEnrollment(null);
      setStatus("approved");
      await refreshHubDirectory();
    } catch (error) {
      codeRef.current = "";
      setEnrollment(null);
      setStatus("input");
      await handleFailure(error, t("failure.approvalUnknown"));
    } finally {
      finishOperation(operation);
    }
  };

  const deny = async () => {
    const deviceCode = codeRef.current;
    if (!deviceCode || !enrollment) return;
    const operation = startOperation();
    try {
      await hubAccountApi.denyNodeEnrollment(deviceCode, operation.signal);
      if (operation.signal.aborted) return;
      codeRef.current = "";
      setEnrollment(null);
      setStatus("denied");
    } catch (error) {
      await handleFailure(error);
    } finally {
      finishOperation(operation);
    }
  };

  const close = (leave: () => void) => {
    operationRef.current?.abort();
    codeRef.current = "";
    setInput("");
    setEnrollment(null);
    leave();
  };

  if (status === "approved" || status === "denied") {
    return (
      <div>
        <CheckCircle2Icon aria-hidden className="size-8 text-primary" />
        <h1 className="mt-4 text-2xl font-semibold">
          {t(status === "approved" ? "done.approvedTitle" : "done.deniedTitle")}
        </h1>
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {t(status === "approved" ? "done.approved" : "done.denied")}
        </p>
        <Button className="mt-5" onClick={() => close(onClose)}>
          {t("done.back")}
        </Button>
      </div>
    );
  }

  if (enrollment) {
    return (
      <div>
        <HubStepIndicator
          step={2}
          total={2}
          label={t("review.step")}
          position={t("step", { step: 2, total: 2 })}
        />
        <h1 className="text-2xl font-semibold tracking-tight">{t("review.title")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("review.description")}</p>
        {/* The same primitive the node detail sheet uses. The fingerprint is
            the security-critical comparison, and one shared identifier
            treatment is what keeps it from wrapping differently on the two
            screens a reviewer holds side by side. */}
        <DataList className="mt-5 rounded-xl border border-border bg-background p-4">
          <DataListItem term={t("review.label")}>
            <span className="font-medium break-words">{enrollment.label}</span>
          </DataListItem>
          <DataListItem term={t("review.platform")}>
            {`${enrollment.platformOs} · ${enrollment.platformArch}`}
          </DataListItem>
          <DataListItem term={t("review.version")} mono>
            {enrollment.clientVersion}
          </DataListItem>
          <DataListItem term={t("review.algorithm")}>{enrollment.algorithm}</DataListItem>
          <DataListItem term={t("review.fingerprint")} mono>
            {enrollment.fingerprint}
          </DataListItem>
          <DataListItem term={t("review.expires")}>
            {formatters.date(enrollment.expiresAt)}
          </DataListItem>
        </DataList>
        {message ? (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {message}
          </p>
        ) : null}
        {status === "confirm-denial" ? (
          <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
            <p className="flex gap-2 text-sm">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />{" "}
              {t("review.denyWarning")}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="destructive" disabled={pending} onClick={() => void deny()}>
                {t("review.denyConfirm")}
              </Button>
              <Button variant="outline" disabled={pending} onClick={() => setStatus("review")}>
                {t("review.denyCancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-5 flex flex-wrap gap-2">
            <Button disabled={pending} onClick={() => void approve()}>
              {t(pending ? "review.approving" : "review.approve")}
            </Button>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setStatus("confirm-denial")}
            >
              {t("review.deny")}
            </Button>
            <Button variant="ghost" disabled={pending} onClick={() => close(onCancel)}>
              {t("cancel")}
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <HubStepIndicator
        step={1}
        total={2}
        label={t("enter.step")}
        position={t("step", { step: 1, total: 2 })}
      />
      <h1 className="text-2xl font-semibold tracking-tight">{t("enter.title")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("enter.description")}</p>

      <ol className="mt-6 space-y-3">
        <EnrollmentStep index={1} title={t("start.title")}>
          <SlidingTabs
            tabs={ENROLLMENT_SOURCES.map((id) => ({ id, label: t(`start.source.${id}`) }))}
            activeId={source}
            onSelect={setSource}
            density="compact"
            aria-label={t("start.source")}
          />
          {source === "desktop" ? (
            <div className="mt-3 space-y-2 text-sm text-muted-foreground">
              <p>
                {t.rich("start.desktop", {
                  path: (chunks) => (
                    <span key="path" className="text-foreground">
                      {chunks}
                    </span>
                  ),
                  action: (chunks) => (
                    <span key="action" className="text-foreground">
                      {chunks}
                    </span>
                  ),
                })}
              </p>
              <p>
                {t.rich("start.otherHub", {
                  hub: hubOrigin,
                  address: (chunks) => (
                    <code
                      key="address"
                      className="rounded bg-muted px-1 py-0.5 font-mono text-foreground text-xs"
                    >
                      {chunks}
                    </code>
                  ),
                })}
              </p>
            </div>
          ) : (
            <div className="mt-3 space-y-2">
              <HubCommandLine
                command={
                  hubOrigin === DEFAULT_HUB_ORIGIN
                    ? "ryco serve --hub"
                    : `ryco serve --hub --hub-origin ${hubOrigin}`
                }
              />
              <HubCommandLine command="ryco hub enroll" />
              <p className="text-muted-foreground text-xs">
                {t.rich("start.install", { command: inlineCommand })}
              </p>
            </div>
          )}
        </EnrollmentStep>

        <EnrollmentStep index={2} title={t("code.title")}>
          {message ? (
            <p role="alert" className="mb-3 text-sm text-destructive">
              {message}
            </p>
          ) : null}
          <form autoComplete="off" onSubmit={(event) => void lookup(event)}>
            <Label htmlFor="hub-node-device-code">{t("code.label")}</Label>
            <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
              <Input
                id="hub-node-device-code"
                required
                autoFocus
                maxLength={16}
                value={input}
                // oxlint-disable-next-line ryco/no-untranslated-text -- the shape of a code
                placeholder="XXXX-XXXX"
                className={`font-mono text-base tracking-[0.2em] uppercase sm:max-w-64 ${TOUCH_INPUT_CLASS_NAME}`}
                onChange={(event) => setInput(event.currentTarget.value)}
              />
              <div className="flex shrink-0 gap-2">
                <Button type="submit" disabled={pending}>
                  {t(pending ? "code.submitting" : "code.submit")}
                </Button>
                <Button type="button" variant="outline" onClick={() => close(onCancel)}>
                  {t("cancel")}
                </Button>
              </div>
            </div>
            <p className="mt-2 text-muted-foreground text-xs">{t("code.hint")}</p>
          </form>
        </EnrollmentStep>
      </ol>

      <p className="mt-5 text-muted-foreground text-xs">
        {t.rich("code.login", { command: inlineCommand })}
      </p>
    </div>
  );
}

const ENROLLMENT_SOURCES = ["desktop", "terminal"] as const;
type EnrollmentSource = (typeof ENROLLMENT_SOURCES)[number];

const inlineCommand = (command: string) => (
  <code key="command" className="font-mono text-foreground">
    {command}
  </code>
);

/** The Hub a bare `--hub` already points at, so the command needs no origin. */
export const DEFAULT_HUB_ORIGIN = "https://app.ryco.space";

function EnrollmentStep({
  index,
  title,
  children,
}: {
  readonly index: number;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <li className="app-surface rounded-2xl border p-4 sm:p-5">
      <h2 className="flex items-center gap-2.5 font-medium text-sm">
        <span
          aria-hidden
          className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/12 font-semibold text-primary text-xs"
        >
          {index}
        </span>
        {title}
      </h2>
      <div className="mt-3 sm:pl-8.5">{children}</div>
    </li>
  );
}
