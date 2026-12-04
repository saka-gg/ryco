import type {
  CliProxyQuotaWindow,
  ServerProviderRateLimits,
  ServerProviderRateLimitWindow,
} from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import { extractJsonObject } from "../../textGeneration/TextGenerationUtils.ts";
import { spawnAndCollect } from "../providerSnapshot.ts";

/**
 * Antigravity's quota, read with the CLI's own `agy usage --json`: the command a person runs to
 * see it, reading the same login. Each group of models shares a weekly and a five-hour limit.
 */
const AntigravityUsageBucket = Schema.Struct({
  id: Schema.String,
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  reset_time: Schema.optional(Schema.String),
});

const AntigravityUsageOutput = Schema.Struct({
  command: Schema.Struct({
    data: Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          buckets: Schema.Array(AntigravityUsageBucket),
        }),
      ),
    }),
  }),
});
type AntigravityUsageOutput = typeof AntigravityUsageOutput.Type;

const decodeUsageOutput = Schema.decodeUnknownOption(Schema.fromJsonString(AntigravityUsageOutput));

const USAGE_TIMEOUT_MS = 10_000;

const WINDOW_MINUTES: Readonly<Record<string, number>> = {
  "5h": 5 * 60,
  weekly: 7 * 24 * 60,
};

/** Epoch seconds; absent for the epoch itself, which the CLI reports for an unused window. */
function resetSeconds(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : undefined;
}

export function parseAntigravityUsage(
  output: string,
  nowMs: number = Date.now(),
): ServerProviderRateLimits | undefined {
  const decoded: Option.Option<AntigravityUsageOutput> = decodeUsageOutput(
    extractJsonObject(output.trim()),
  );
  if (Option.isNone(decoded)) return undefined;
  const windows: CliProxyQuotaWindow[] = [];
  let primary: ServerProviderRateLimitWindow | undefined;
  let secondary: ServerProviderRateLimitWindow | undefined;
  for (const [groupIndex, group] of decoded.value.command.data.groups.entries()) {
    for (const bucket of group.buckets) {
      if (typeof bucket.remaining_fraction !== "number") continue;
      const id = bucket.id.trim();
      const scope = group.name.trim();
      if (!id) continue;
      const windowDurationMins = bucket.window ? WINDOW_MINUTES[bucket.window] : undefined;
      const resetsAt = resetSeconds(bucket.reset_time);
      const usedPercent = Math.min(Math.max((1 - bucket.remaining_fraction) * 100, 0), 100);
      windows.push({
        id,
        ...(scope ? { scope } : {}),
        usedPercent,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
      });
      // Older clients render only the slots: the first group's (Gemini's) two windows.
      if (groupIndex === 0) {
        const slot: ServerProviderRateLimitWindow = {
          usedPercent,
          ...(resetsAt !== undefined ? { resetsAt } : {}),
          ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
        };
        if (bucket.window === "5h") primary = slot;
        else if (bucket.window === "weekly") secondary = slot;
      }
    }
  }
  if (windows.length === 0) return undefined;
  return {
    limitId: "antigravity",
    ...(primary ? { primary } : {}),
    ...(secondary ? { secondary } : {}),
    windows,
    observedAt: new Date(nowMs).toISOString(),
  };
}

/** The quota of the CLI's login, or undefined when it cannot be read (an API-key login, say). */
export const readAntigravityUsage = (
  command: string,
  environment: NodeJS.ProcessEnv,
): Effect.Effect<
  ServerProviderRateLimits | undefined,
  never,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  spawnAndCollect(
    command,
    ChildProcess.make(command, ["usage", "--json"], {
      env: environment,
      shell: process.platform === "win32",
    }),
  ).pipe(
    Effect.timeoutOption(USAGE_TIMEOUT_MS),
    Effect.map((result) =>
      Option.isSome(result) && result.value.code === 0
        ? parseAntigravityUsage(result.value.stdout)
        : undefined,
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Antigravity usage read failed", { cause }).pipe(Effect.as(undefined)),
    ),
  );
