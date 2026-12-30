// FILE: progressView.ts
// Purpose: What a running or finished cross-node copy says about itself: the
//          progress toast's title, status line and percent, shared with the
//          copy dialog's progress view and the Projects page's Copies block so
//          every surface words a copy the same way.
// Layer: Pure web presentation over the coordinator's `ProjectCopyProgress`.

import type { ProjectToolsTranslator } from "../i18n/catalogs/en/mobileProjectTools.ts";
import type { ProjectCopyProgress } from "./run.ts";
import type { ProjectImportSnapshot, ProjectImportStepId } from "@ryco/contracts/project-copy";

/**
 * What the copy runtime runs: a copy from another node, a clone of a remote (the
 * add-project dialog, an agent's repository source) or the link of a checkout
 * that is already there. Only the wording differs.
 */
export type ProjectCopyAction = "copy" | "clone" | "link";

export interface ProjectCopyLabels {
  /** The project's name; null while a resumed copy has not heard from the target yet. */
  readonly title: string | null;
  readonly sourceLabel: string | null;
  readonly targetLabel: string | null;
  /** Defaults to `copy`. */
  readonly action?: ProjectCopyAction | undefined;
}

interface ProjectCopyActionWords {
  /** "Copying" */
  readonly doing: string;
  /** "copy" (verb and noun alike) */
  readonly word: string;
  /** The preposition before the target: "to", "on". */
  readonly toTarget: string;
}

const ACTION_WORDS: Readonly<Record<ProjectCopyAction, ProjectCopyActionWords>> = {
  copy: { doing: "Copying", word: "copy", toTarget: "to" },
  clone: { doing: "Cloning", word: "clone", toTarget: "to" },
  link: { doing: "Linking", word: "link", toTarget: "on" },
};

const capitalized = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export type ProjectCopyViewKind = "progress" | "done" | "failed" | "cancelled";

export interface ProjectCopyView {
  readonly kind: ProjectCopyViewKind;
  readonly title: string;
  /** The status line: what runs now, or how it ended. */
  readonly description: string;
  /** 0–100 for the part that runs now; null when there is nothing to measure. */
  readonly percent: number | null;
  /** The upload still needs this client (A22): closing Ryco would stop the copy. */
  readonly keepOpen: boolean;
  /** The retry a failure offers, worded for a button; null when it offers none. */
  readonly retryLabel: string | null;
}

const STEP_LABELS: Readonly<Record<ProjectImportStepId, string>> = {
  preflight: "Checking the destination",
  clone: "Cloning the repository",
  remotes: "Adding remotes",
  commits: "Adding unpushed commits",
  checkout: "Checking out the branch",
  changes: "Applying uncommitted changes",
  submodules: "Updating submodules",
  lfs: "Fetching large files",
  register: "Adding the project",
  settings: "Copying project settings",
  avatar: "Copying the avatar",
  setup: "Running the setup command",
  "follow-up": "Starting the setup thread",
};

export function projectImportStepLabel(step: ProjectImportStepId): string {
  return STEP_LABELS[step];
}

/** The last non-empty line of an import's output tail ("Receiving objects 45% (830/1844)"). */
export function lastOutputLine(outputTail: string): string | null {
  const lines = outputTail.split(/\r?\n|\r/u).map((line) => line.trim());
  return lines.findLast((line) => line.length > 0) ?? null;
}

const MEGABYTE = 1024 * 1024;

/** "12 of 38 MB"; one decimal under 10 MB so small uploads still move. */
export function formatCopyTransfer(
  uploadedBytes: number,
  totalBytes: number,
  t?: ProjectToolsTranslator,
): string {
  const format = (bytes: number) => {
    const megabytes = bytes / MEGABYTE;
    return megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes).toString();
  };
  const sent = format(uploadedBytes);
  const total = format(totalBytes);
  return (
    t?.("copy.transfer", { sent: Number(sent), total: Number(total) }) ?? `${sent} of ${total} MB`
  );
}

/* ───────── Upload speed ───────── */

/** How fast the upload goes and how long the rest takes at that speed. */
export interface ProjectCopyThroughput {
  readonly bytesPerSecond: number;
  /** Null while the speed says nothing useful (nothing moved yet). */
  readonly secondsLeft: number | null;
}

/** One reading of the uploaded bytes, for the speed over the last few seconds. */
export interface ProjectCopyByteSample {
  readonly at: number;
  readonly bytes: number;
}

/** The speed is measured over this much of the latest upload. */
export const COPY_THROUGHPUT_WINDOW_MS = 5_000;
/** A speed from less than this is too noisy to show. */
const COPY_THROUGHPUT_MIN_SPAN_MS = 1_000;

/**
 * Adds a reading and drops those older than the window (keeping one just
 * before it, so the span stays about the window). A count that went back (the
 * upload started over) starts the readings afresh.
 */
export function nextCopyByteSamples(
  samples: ReadonlyArray<ProjectCopyByteSample>,
  sample: ProjectCopyByteSample,
  windowMs: number = COPY_THROUGHPUT_WINDOW_MS,
): ReadonlyArray<ProjectCopyByteSample> {
  const last = samples.at(-1);
  if (last !== undefined && (sample.bytes < last.bytes || sample.at < last.at)) return [sample];
  const next = [...samples, sample];
  const cutoff = sample.at - windowMs;
  let first = 0;
  while (first + 1 < next.length - 1 && next[first + 1]!.at <= cutoff) first += 1;
  return first === 0 ? next : next.slice(first);
}

/** The upload's speed and time left from its readings; null until about a second was measured. */
export function copyThroughput(
  samples: ReadonlyArray<ProjectCopyByteSample>,
  totalBytes: number,
): ProjectCopyThroughput | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined) return null;
  const spanMs = last.at - first.at;
  if (spanMs < COPY_THROUGHPUT_MIN_SPAN_MS) return null;
  const bytesPerSecond = ((last.bytes - first.bytes) * 1000) / spanMs;
  const remaining = Math.max(0, totalBytes - last.bytes);
  return {
    bytesPerSecond,
    secondsLeft: bytesPerSecond > 0 ? Math.ceil(remaining / bytesPerSecond) : null,
  };
}

/** "3.2 MB/s", "640 KB/s"; one decimal under 10 MB/s. */
export function formatCopySpeed(bytesPerSecond: number, t?: ProjectToolsTranslator): string {
  if (bytesPerSecond < MEGABYTE) {
    const rate = Math.max(0, Math.round(bytesPerSecond / 1024));
    return t?.("copy.speedKB", { rate }) ?? `${rate} KB/s`;
  }
  const megabytes = bytesPerSecond / MEGABYTE;
  const rate = megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes);
  return t?.("copy.speedMB", { rate: Number(rate) }) ?? `${rate} MB/s`;
}

/** "8 s left", "3 min left", "1 h 5 min left". */
export function formatCopyTimeLeft(seconds: number, t?: ProjectToolsTranslator): string {
  const whole = Math.max(1, Math.ceil(seconds));
  if (whole < 60) return t?.("copy.leftSeconds", { seconds: whole }) ?? `${whole} s left`;
  const minutes = Math.ceil(whole / 60);
  if (minutes < 60) return t?.("copy.leftMinutes", { minutes }) ?? `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (t)
    return rest === 0
      ? t("copy.leftHours", { hours })
      : t("copy.leftTime", { hours, minutes: rest });
  return rest === 0 ? `${hours} h left` : `${hours} h ${rest} min left`;
}

/** "3.2 MB/s · 8 s left", or only the speed while the time left is unknown. */
export function formatCopyThroughput(
  throughput: ProjectCopyThroughput,
  t?: ProjectToolsTranslator,
): string {
  const speed = formatCopySpeed(throughput.bytesPerSecond, t);
  return throughput.secondsLeft === null
    ? speed
    : `${speed} · ${formatCopyTimeLeft(throughput.secondsLeft, t)}`;
}

/** "12 of 38 MB · 3.2 MB/s · 8 s left" while the speed is known, else "12 of 38 MB". */
export function formatCopyUpload(
  uploadedBytes: number,
  totalBytes: number,
  throughput: ProjectCopyThroughput | null | undefined,
  t?: ProjectToolsTranslator,
): string {
  const transfer = formatCopyTransfer(uploadedBytes, totalBytes, t);
  return throughput ? `${transfer} · ${formatCopyThroughput(throughput, t)}` : transfer;
}

const clampPercent = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

/** The step that runs now on the target, else the last one that finished. */
export function currentImportStep(
  snapshot: ProjectImportSnapshot,
): ProjectImportSnapshot["steps"][number] | null {
  return (
    snapshot.steps.find((step) => step.status === "running") ??
    snapshot.steps.findLast((step) => step.status === "done" || step.status === "failed") ??
    null
  );
}

/** The percent of the part that runs now: the upload's bytes, or the import's step. */
export function projectCopyPercent(progress: ProjectCopyProgress): number | null {
  switch (progress.phase) {
    case "upload":
      return progress.totalBytes > 0
        ? clampPercent((progress.uploadedBytes / progress.totalBytes) * 100)
        : null;
    case "import": {
      const snapshot = progress.importSnapshot;
      if (snapshot === null) return null;
      const running = snapshot.steps.find((step) => step.status === "running");
      if (running?.progressPercent != null) return clampPercent(running.progressPercent);
      const counted = snapshot.steps.filter((step) => step.status !== "skipped");
      if (counted.length === 0) return null;
      const finished = counted.filter((step) => step.status === "done" || step.status === "failed");
      return clampPercent((finished.length / counted.length) * 100);
    }
    case "done":
      return 100;
    default:
      return null;
  }
}

function progressLine(
  progress: ProjectCopyProgress,
  labels: ProjectCopyLabels,
  throughput: ProjectCopyThroughput | null,
  t?: ProjectToolsTranslator,
): string {
  const target = labels.targetLabel ?? t?.("copy.destination") ?? "the destination";
  switch (progress.phase) {
    case "acquire":
      return progress.uploadedBytes > 0 || progress.canCloseClient
        ? (t?.("copy.reconnecting", { machine: target }) ?? `Reconnecting to ${target}…`)
        : (t?.("copy.connect", { machine: target }) ?? `Connecting to ${target}…`);
    case "export": {
      const source = labels.sourceLabel ?? t?.("copy.source") ?? "the source";
      return t?.("copy.preparing", { machine: source }) ?? `Preparing the files on ${source}…`;
    }
    case "upload": {
      if (progress.totalBytes <= 0)
        return t?.("copy.upload") ?? "Keep Ryco open until the upload finishes.";
      const status = formatCopyUpload(progress.uploadedBytes, progress.totalBytes, throughput, t);
      return (
        t?.("copy.sending", { status }) ??
        `Sending ${status}. Keep Ryco open until the upload finishes.`
      );
    }
    case "import": {
      const step = progress.importSnapshot ? currentImportStep(progress.importSnapshot) : null;
      if (t) {
        const name = step ? t(`copy.phase.${step.id}`) : t(`copy.begin.${labels.action ?? "copy"}`);
        return progress.canCloseClient
          ? t("copy.onMachine", { machine: target, step: name })
          : t("copy.inApp", { step: name });
      }
      const doing = step
        ? projectImportStepLabel(step.id)
        : `Starting the ${ACTION_WORDS[labels.action ?? "copy"].word}`;
      return progress.canCloseClient
        ? `${doing}. Runs on ${target}; you can close Ryco.`
        : `${doing}…`;
    }
    default:
      return "";
  }
}

/**
 * The whole view of one copy, for its toast, the dialog and the Copies block;
 * a running upload also says its speed and time left when `throughput` knows them.
 */
export function projectCopyView(
  progress: ProjectCopyProgress,
  labels: ProjectCopyLabels,
  throughput: ProjectCopyThroughput | null = null,
  t?: ProjectToolsTranslator,
): ProjectCopyView {
  const title = labels.title ?? progress.importSnapshot?.title ?? null;
  const target = labels.targetLabel ?? t?.("copy.destination") ?? "the destination";
  const name = title ?? t?.("copy.thisProject") ?? "The project";
  const action = labels.action ?? "copy";
  const words = ACTION_WORDS[action];
  const values = { project: name, machine: target };
  const onTarget = `${words.toTarget} ${target}`;
  switch (progress.phase) {
    case "done":
      return {
        kind: "done",
        title: t?.("copy.ready", values) ?? `${name} is ready on ${target}`,
        description:
          progress.importSnapshot && progress.importSnapshot.warnings.length > 0
            ? progress.importSnapshot.warnings[0]!
            : (progress.importSnapshot?.destinationPath ?? ""),
        percent: 100,
        keepOpen: false,
        retryLabel: null,
      };
    case "failed":
      return {
        kind: "failed",
        title:
          t?.(`copy.fail.${action}`, values) ??
          (title
            ? `Couldn't ${words.word} ${title} ${onTarget}`
            : `Couldn't ${words.word} ${onTarget}`),
        description:
          progress.error?.message ?? t?.(`copy.error.${action}`) ?? `The ${words.word} failed.`,
        percent: null,
        keepOpen: false,
        retryLabel:
          progress.error?.retry === "send-files"
            ? (t?.("copy.sendInstead") ?? "Send files instead")
            : progress.error?.retry === "resume"
              ? (t?.("copy.resume") ?? "Resume")
              : null,
      };
    case "cancelled":
      return {
        kind: "cancelled",
        title:
          t?.(`copy.stopped.${action}`, { project: name }) ??
          (title
            ? `Stopped ${words.doing.toLowerCase()} ${title}`
            : `${capitalized(words.word)} stopped`),
        description: progress.canCloseClient
          ? (t?.(`copy.cancelled.${action}`, { machine: target }) ??
            `${target} cancelled the ${words.word}.`)
          : (t?.("copy.nothingLeft") ?? "Nothing was left behind."),
        percent: null,
        keepOpen: false,
        retryLabel: null,
      };
    default:
      return {
        kind: "progress",
        title:
          t?.(`copy.running.${action}`, values) ??
          (title ? `${words.doing} ${title} ${onTarget}` : `${words.doing} ${onTarget}`),
        description: progressLine(progress, labels, throughput, t),
        percent: projectCopyPercent(progress),
        keepOpen: !progress.canCloseClient,
        retryLabel: null,
      };
  }
}
