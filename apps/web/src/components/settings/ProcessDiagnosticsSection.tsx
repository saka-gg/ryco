import { settingsDiagnosticsMessages } from "@ryco/client-runtime/i18n/messages/settingsDiagnostics";
import {
  WS_METHODS,
  type DiagnosticsProcessEntry,
  type DiagnosticsSnapshot,
} from "@ryco/contracts";
import { useEffect, useMemo, useRef, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { useTranslation } from "../../i18n";
import { useLocaleFormatters } from "../../i18n/formatters";
import { useDiagnosticsCapability } from "./useDiagnosticsCapability";
import { ensureLocalApi } from "../../localApi";
import { useSettingsTarget } from "../../settingsTarget";
import { Button } from "../ui/button";
import { SettingsSection } from "./settingsLayout";
import { diagnosticsFormat } from "./DiagnosticsSettings.logic";
import { errorMessage } from "~/lib/errorMessage";

export function ProcessDiagnosticsSection({
  snapshot,
  refresh,
}: {
  readonly snapshot: DiagnosticsSnapshot | null;
  readonly refresh: () => Promise<void>;
}) {
  const t = useTranslation(settingsDiagnosticsMessages);
  const formatters = useLocaleFormatters();
  const format = useMemo(() => diagnosticsFormat(t, formatters), [t, formatters]);
  const target = useSettingsTarget();
  const capability = useDiagnosticsCapability(WS_METHODS.serverSignalDiagnosticProcess);
  const [pending, setPending] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const currentRef = useRef({ target, snapshot, allowed: false });
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const allowed = capability.allowed;
  currentRef.current = { target, snapshot, allowed };
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function signal(process: DiagnosticsProcessEntry, action: "SIGINT" | "SIGKILL") {
    if (busyRef.current || !currentRef.current.allowed) return;
    const environmentId = currentRef.current.target?.environmentId;
    busyRef.current = true;
    setPending(process.pid);
    setMessage(null);
    try {
      const confirmed = await ensureLocalApi().dialogs.confirm(
        t(action === "SIGKILL" ? "process.confirmKill" : "process.confirmInterrupt", {
          pid: process.pid,
          command: process.command,
        }),
      );
      if (
        !confirmed ||
        !mountedRef.current ||
        !currentRef.current.allowed ||
        currentRef.current.target?.environmentId !== environmentId
      )
        return;
      const currentProcess = currentRef.current.snapshot?.processTree?.processes.find(
        (entry) => entry.pid === process.pid && entry.startTimeMs === process.startTimeMs,
      );
      if (!currentProcess) {
        setMessage(t("process.changed"));
        return;
      }
      const server = environmentId
        ? readEnvironmentApi(environmentId)?.server
        : ensureLocalApi().server;
      if (!server?.signalDiagnosticProcess) throw new Error(t("process.controlsUnavailable"));
      const result = await server.signalDiagnosticProcess({
        pid: process.pid,
        startTimeMs: process.startTimeMs,
        signal: action,
      });
      if (!mountedRef.current || currentRef.current.target?.environmentId !== environmentId) return;
      setMessage(
        result.signaled
          ? t("process.signalSent", { signal: action, pid: process.pid })
          : (result.message ?? t("process.notChild")),
      );
      await refresh();
    } catch (error) {
      if (mountedRef.current && currentRef.current.target?.environmentId === environmentId)
        setMessage(errorMessage(error, t("process.signalFailed")));
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setPending(null);
    }
  }
  const tree = snapshot?.processTree;
  return (
    <SettingsSection title={t("process.title")}>
      <div className="grid grid-cols-2 gap-4 px-4 sm:px-5 py-4 text-xs lg:grid-cols-4">
        <div>
          {t("process.children")}
          <div className="mt-1 font-mono">{tree?.processes.length ?? t("common.unavailable")}</div>
        </div>
        <div>
          {t("process.childCpu")}
          <div className="mt-1 font-mono">{format.percent(tree?.totalCpuPercent)}</div>
        </div>
        <div>
          {t("process.childRss")}
          <div className="mt-1 font-mono">
            {tree ? format.bytes(tree.totalRssBytes) : t("common.unavailable")}
          </div>
        </div>
        <div>
          {t("process.serverPid")}
          <div className="mt-1 font-mono">
            {tree?.serverPid ?? snapshot?.liveProcesses.server.pid ?? t("common.unavailable")}
          </div>
        </div>
      </div>
      <p className="px-4 sm:px-5 pb-3 text-xs text-muted-foreground">
        {t("process.intro")}{" "}
        {tree ? t("process.checked", { time: format.relative(tree.readAt) }) : t("process.noData")}
      </p>
      {tree?.error ? (
        <p role="alert" className="px-4 sm:px-5 pb-3 text-xs text-destructive">
          {tree.error}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="px-4 sm:px-5 pb-3 text-xs">
          {message}
        </p>
      ) : null}
      {!allowed ? (
        <p className="px-4 sm:px-5 pb-3 text-xs text-muted-foreground">
          {capability.reason ?? t("process.ownerRequired")}
        </p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-xs [&_td]:px-4 [&_td]:py-3 [&_td]:align-top">
          <thead className="border-y text-muted-foreground">
            <tr>
              {(
                [
                  "process.col.process",
                  "process.col.pid",
                  "process.col.cpu",
                  "process.col.rss",
                  "process.col.status",
                  "process.col.actions",
                ] as const
              ).map((key) => (
                <th key={key} className="px-4 sm:px-5 py-2 font-medium">
                  {t(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {tree?.processes.map((process) => (
              <tr key={`${process.pid}:${process.startTimeMs}`}>
                <td className="max-w-96">
                  <details style={{ marginLeft: Math.min(process.depth, 8) * 10 }}>
                    <summary className="cursor-pointer break-all">
                      {process.command.split(/[\\/]/).at(-1) || t("process.fallbackName")}
                    </summary>
                    <div className="mt-2 break-all font-mono">{process.command}</div>
                    <div className="mt-1 text-muted-foreground">
                      {t("process.childrenStarted", {
                        count: process.childPids.length,
                        date: format.formatters.date(process.startTimeMs, "dateTime"),
                      })}
                    </div>
                  </details>
                </td>
                <td className="font-mono">
                  {process.pid} / {process.ppid}
                </td>
                <td>{format.percent(process.cpuPercent)}</td>
                <td>{format.bytes(process.rssBytes)}</td>
                <td>
                  {process.status}
                  <div className="mt-1 text-muted-foreground">{process.elapsed}</div>
                </td>
                <td>
                  <div className="flex gap-1">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!allowed || pending !== null}
                      onClick={() => void signal(process, "SIGINT")}
                    >
                      {t("process.interrupt")}
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!allowed || pending !== null}
                      onClick={() => void signal(process, "SIGKILL")}
                    >
                      {t("process.forceKill")}
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {tree?.processes.length === 0 ? (
        <p className="px-4 sm:px-5 py-4 text-sm text-muted-foreground">{t("process.none")}</p>
      ) : null}
    </SettingsSection>
  );
}
