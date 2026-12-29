import type { EnvironmentId, SourceControlProviderInfo } from "@ryco/contracts";

import type { EnvironmentApis } from "../../connection/environmentApis.ts";
import { mobileHostedConnectionScopes } from "../../connection/hostedConnectionScopes.ts";
import {
  createMobileQueryReader,
  type MobileQueryReaderDeps,
} from "../../persistence/mobileQueryReader.ts";
import type { SourceControlReads } from "../sourceControl/sourceControlReads.ts";
import { sameSourceControlProvider } from "./pullRequestAnswers.ts";

/**
 * Follows a checkout's hosting provider: it decides which reads the host can
 * serve. The machine's git status summary says it (no fetch); until it does,
 * the last answer kept on this device stands in.
 */
export function followSourceControlProvider(
  deps: MobileQueryReaderDeps & {
    readonly apis: Pick<EnvironmentApis, "read">;
    readonly mirror: SourceControlReads["sourceControlProviderMirror"];
  },
) {
  const { apis, mirror, supervisor, onChange } = deps;
  const saved = createMobileQueryReader(mirror, deps);
  let checkout: { readonly environmentId: EnvironmentId; readonly cwd: string } | null = null;
  let live: { readonly provider: SourceControlProviderInfo | null } | null = null;
  let api: ReturnType<EnvironmentApis["read"]>;
  let stopStatus: () => void = () => undefined;
  let release: () => void = () => undefined;

  const follow = () => {
    const next = checkout === null ? undefined : apis.read(checkout.environmentId);
    if (next === api) return;
    api = next;
    stopStatus();
    stopStatus = () => undefined;
    if (next === undefined || checkout === null) return;
    const input = checkout;
    stopStatus = next.vcs.onStatus({ cwd: input.cwd, view: "summary" }, (status) => {
      const provider = status.sourceControlProvider ?? null;
      if (checkout !== input) return;
      if (live !== null && sameSourceControlProvider(live.provider, provider)) return;
      live = { provider };
      mirror.writeData(mirror.keyOf(input), () => ({ provider }), { live: true });
      onChange();
    });
  };
  const stopSupervisor = supervisor.subscribe(follow);

  return {
    show: (environmentId: EnvironmentId | null, cwd: string | null): void => {
      if (checkout?.environmentId === environmentId && checkout?.cwd === cwd) {
        follow();
        return;
      }
      if (checkout === null && (environmentId === null || cwd === null)) return;
      release();
      release = () => undefined;
      stopStatus();
      stopStatus = () => undefined;
      api = undefined;
      live = null;
      checkout = environmentId === null || cwd === null ? null : { environmentId, cwd };
      saved.show({ environmentId, cwd }, environmentId);
      if (checkout === null) return;
      release = mobileHostedConnectionScopes.retain(checkout.environmentId, {
        type: "vcs-status",
        cwd: checkout.cwd,
      });
      follow();
    },
    read: (): SourceControlProviderInfo | null =>
      live !== null ? live.provider : (saved.read().data?.provider ?? null),
    onFocus: saved.onFocus,
    stop: (): void => {
      stopSupervisor();
      stopStatus();
      release();
      saved.stop();
      checkout = null;
    },
  };
}
