import { AntigravitySettings, ProviderDriverKind } from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import { ServerConfig } from "../../config.ts";
import { makeAntigravityTextGeneration } from "../../textGeneration/AntigravityTextGeneration.ts";
import { antigravityBinary } from "../acp/AntigravityAcpSupport.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makeAntigravityAdapter } from "../Layers/AntigravityAdapter.ts";
import {
  buildInitialAntigravityProviderSnapshot,
  checkAntigravityProviderStatus,
} from "../Layers/AntigravityProvider.ts";
import { readAntigravityUsage } from "../Layers/AntigravityUsage.ts";
import { AgentProcessPriority } from "../agentProcessPriority.ts";
import { ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "../ProviderDriver.ts";
import { withInstanceIdentity, withProviderRateLimits } from "../providerSnapshot.ts";
import { mergeProviderInstanceEnvironment } from "../ProviderInstanceEnvironment.ts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "../providerMaintenance.ts";
import { makeProviderProbeFingerprint } from "../providerProbeFingerprint.ts";

const decodeAntigravitySettings = Schema.decodeSync(AntigravitySettings);

const DRIVER_KIND = ProviderDriverKind.make("antigravity");

export type AntigravityDriverEnv =
  | AgentProcessPriority
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | ProviderEventLoggers
  | ServerConfig;

/**
 * Google Antigravity through its official ACP server (`agy acp`). The CLI installs, updates and
 * signs in on its own (`agy update`, `agy acp --login`); Ryco runs it as installed.
 */
export const AntigravityDriver: ProviderDriver<AntigravitySettings, AntigravityDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Antigravity",
    supportsMultipleInstances: true,
  },
  configSchema: AntigravitySettings,
  defaultConfig: (): AntigravitySettings => decodeAntigravitySettings({}),
  create: ({ instanceId, displayName, accentColor, environment, enabled, config }) =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const eventLoggers = yield* ProviderEventLoggers;
      const processPriority = yield* AgentProcessPriority;
      const processEnv = mergeProviderInstanceEnvironment(environment);
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: DRIVER_KIND,
        instanceId,
      });
      const stampIdentity = withInstanceIdentity({
        driver: DRIVER_KIND,
        instanceId,
        displayName,
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      });
      const effectiveConfig = { ...config, enabled } satisfies AntigravitySettings;
      const probeFingerprint = yield* makeProviderProbeFingerprint({
        driverKind: DRIVER_KIND,
        binaryPaths: [effectiveConfig.binaryPath],
        env: processEnv,
        settings: { instanceId, displayName, accentColor, environment, config: effectiveConfig },
      });

      const adapter = yield* makeAntigravityAdapter(effectiveConfig, {
        environment: processEnv,
        processPriority,
        ...(eventLoggers.native ? { nativeEventLogger: eventLoggers.native } : {}),
        instanceId,
      });
      const textGeneration = yield* makeAntigravityTextGeneration(effectiveConfig, processEnv, {
        processPriority,
      });

      const checkProvider = checkAntigravityProviderStatus(effectiveConfig, processEnv).pipe(
        Effect.map(stampIdentity),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );

      const snapshot = yield* makeManagedServerProvider<AntigravitySettings>({
        maintenanceCapabilities: Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: DRIVER_KIND,
            packageName: null,
          }),
        ),
        probeFingerprint,
        getSettings: Effect.succeed(effectiveConfig),
        streamSettings: Stream.never,
        haveSettingsChanged: () => false,
        initialSnapshot: (settings) =>
          stampIdentity(buildInitialAntigravityProviderSnapshot(settings)),
        checkProvider,
        // A ready snapshot's quota is re-read with `agy usage` alone, no ACP session.
        refreshUsage: (current) =>
          current.status === "ready"
            ? readAntigravityUsage(antigravityBinary(effectiveConfig), processEnv).pipe(
                Effect.map((rateLimits) =>
                  rateLimits ? withProviderRateLimits(current, rateLimits) : current,
                ),
                Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              )
            : Effect.succeed(current),
        refreshInterval: null,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: `Failed to build Antigravity snapshot: ${cause.message ?? String(cause)}`,
              cause,
            }),
        ),
      );

      return {
        instanceId,
        driverKind: DRIVER_KIND,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        adapter,
        textGeneration,
      } satisfies ProviderInstance;
    }),
};
