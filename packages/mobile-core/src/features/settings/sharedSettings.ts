import { hostedHubStore } from "@ryco/client-runtime/authorization";
import type { KVService } from "@ryco/client-runtime/platform";
import type { NodeSettingsTarget } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import {
  settingsSharingNamespaceKey,
  settingsSharingStorageKeys,
} from "@ryco/client-runtime/state/settings/settingsSharingClock";
import { createSettingsSharingRuntime } from "@ryco/client-runtime/state/settings/settingsSharingRuntime";

import { createCell, subscribeAll } from "../../bridge/source.ts";
import {
  readCachedMobileHubProfile,
  subscribeMobileHubProfile,
} from "../../hostedHub/hubProfile.ts";
import { mobileSettingsSharingNamespace } from "./model/settingsSharingNamespace.ts";

/**
 * This phone's shared-device-settings runtime (docs/shared-device-settings.md): its client id,
 * clock and cache under the Expo app's keys, one set per account.
 *
 * The runtime reads its storage at once and the host's answers later, so an account counts as
 * absent until its values are here: a client id made up meanwhile would replace the stored one.
 */
export function createSharedSettings(options: {
  readonly kv: KVService;
  readonly generateId: () => string;
  readonly readTargets: () => ReadonlyArray<NodeSettingsTarget>;
  readonly subscribeTargets: (listener: () => void) => () => void;
}) {
  const { kv } = options;
  const values = new Map<string, string>();
  /** The accounts whose values were read. */
  const readable = createCell<ReadonlySet<string>>(new Set());
  const reading = new Set<string>();

  const current = () =>
    mobileSettingsSharingNamespace(hostedHubStore.getState(), readCachedMobileHubProfile()?.origin);

  /** Reads the account's values unless they are here. One that fails is read again next time. */
  const load = async () => {
    const namespace = current();
    const key = settingsSharingNamespaceKey(namespace);
    if (readable.read().has(key) || reading.has(key)) return;
    reading.add(key);
    try {
      const keys = Object.values(settingsSharingStorageKeys(namespace));
      const stored = await Promise.all(keys.map((name) => kv.getItem(name)));
      for (const [index, value] of stored.entries()) {
        if (value !== null) values.set(keys[index]!, value);
      }
      readable.write(new Set([...readable.read(), key]));
    } catch (error) {
      console.warn("The shared settings could not be read.", error);
    } finally {
      reading.delete(key);
    }
  };

  const runtime = createSettingsSharingRuntime({
    readNamespace: () => {
      const namespace = current();
      return readable.read().has(settingsSharingNamespaceKey(namespace)) ? namespace : null;
    },
    subscribeNamespace: (listener) =>
      subscribeAll(
        [
          (changed) => hostedHubStore.subscribe(changed),
          subscribeMobileHubProfile,
          readable.subscribe,
        ],
        () => {
          void load();
          listener();
        },
      ),
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
        void kv.setItem(key, value).catch(() => {
          // The value holds until the app ends; the next write saves it.
        });
      },
    },
    generateId: options.generateId,
    readTargets: options.readTargets,
    subscribeTargets: options.subscribeTargets,
  });

  return { runtime, load };
}
