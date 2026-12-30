import type { DiskUsageReading } from "@ryco/client-runtime/projectSettings/diskUsage";
import type { WorkspaceLifecycleSummary } from "@ryco/contracts";

export type ProjectWorkspaceInspection =
  | { readonly status: "unavailable" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "ready";
      readonly summaries: readonly WorkspaceLifecycleSummary[];
      /** A newer inspection is running; these are the previous results. */
      readonly refreshing: boolean;
    };

export type SettledInspection = Exclude<
  ProjectWorkspaceInspection,
  { status: "unavailable" | "loading" }
>;
export type SettledDisk = Exclude<DiskUsageReading, { status: "loading" }>;

/** The latest answer for this request, the previous one (refreshing) meanwhile, else loading. */
export function currentInspection(
  settled: { readonly requestKey: string; readonly value: SettledInspection } | null,
  requestKey: string,
): ProjectWorkspaceInspection {
  if (!settled) return { status: "loading" };
  if (settled.value.status !== "ready") {
    return settled.requestKey === requestKey ? settled.value : { status: "loading" };
  }
  return { ...settled.value, refreshing: settled.requestKey !== requestKey };
}

export function currentDisk(
  settled: { readonly requestKey: string; readonly value: SettledDisk } | null,
  requestKey: string,
): DiskUsageReading {
  if (!settled) return { status: "loading" };
  if (settled.requestKey === requestKey) return settled.value;
  return settled.value.status === "ready"
    ? { ...settled.value, refreshing: true }
    : { status: "loading" };
}
