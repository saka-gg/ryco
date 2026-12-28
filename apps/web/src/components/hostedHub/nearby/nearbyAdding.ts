import type {
  DesktopNearbyDevices,
  DesktopNearbyFailure,
} from "@ryco/contracts/desktop-nearby-devices";

import { expireHubAccountSession } from "../../../hostedHub/hubAccount";
import { hubAccountApi, HostedHubApiError } from "../../../hostedHub/hubAccountApi";
import { refreshHubDirectory } from "../../../hostedHub/hubDirectory";
import type { HostedNodeEnrollment } from "../../../hostedHub/types";

/**
 * One device being added: it is asked, a person there agrees, the Hub says what
 * it knows of the code the device gave, and the person here approves. Until that
 * last step nothing has changed on the account.
 */
export type NearbyAddingState =
  | { readonly phase: "asking" }
  | { readonly phase: "waiting"; readonly code: string }
  | {
      readonly phase: "confirm" | "approving";
      readonly code: string;
      readonly deviceCode: string;
      readonly enrollment: HostedNodeEnrollment;
    }
  | { readonly phase: "added"; readonly enrollment: HostedNodeEnrollment }
  /** The person saw another code on the device. */
  | { readonly phase: "refused" }
  | {
      readonly phase: "failed";
      readonly failure: DesktopNearbyFailure | "mismatch" | "unknown";
    };

export interface NearbyAdding {
  readonly approve: () => Promise<void>;
  readonly refuse: () => Promise<void>;
  /** Lets go of the device; after an approval it keeps what it was given. */
  readonly stop: () => void;
}

/** Added in this window: such a device may answer for a few seconds more, and is not offered again. */
const addedDevices = new Set<string>();
export const wasJustAdded = (deviceId: string): boolean => addedDevices.has(deviceId);

/** When the account's devices are read again after an approval, wherever the person is by then. */
const JOINING_READS_MS = [0, 1_500, 4_000, 7_000, 11_000, 16_000];

/** The device joins within seconds, and comes online a moment later. */
function watchItJoin(): void {
  for (const ms of JOINING_READS_MS) globalThis.setTimeout(() => void refreshHubDirectory(), ms);
}

async function hubFailed(error: unknown): Promise<void> {
  if (error instanceof HostedHubApiError && error.status === 401) await expireHubAccountSession();
}

export function addNearbyDevice(input: {
  readonly bridge: DesktopNearbyDevices;
  readonly deviceId: string;
  readonly onState: (state: NearbyAddingState) => void;
}): NearbyAdding {
  const { bridge } = input;
  const operation = new AbortController();
  let state: NearbyAddingState = { phase: "asking" };
  const show = (next: NearbyAddingState) => {
    if (operation.signal.aborted) return;
    state = next;
    input.onState(next);
  };
  const letGo = () => void bridge.cancel().catch(() => undefined);

  const run = async () => {
    const asked = await bridge.ask(input.deviceId);
    // Stopped meanwhile: `stop` called the question off, and another one may be under way.
    if (operation.signal.aborted) return;
    if (!asked.ok) {
      if (asked.failure !== "cancelled") show({ phase: "failed", failure: asked.failure });
      return;
    }
    show({ phase: "waiting", code: asked.code });
    const answer = await bridge.answer();
    if (operation.signal.aborted) return;
    if (!answer.ok) {
      if (answer.failure !== "cancelled") show({ phase: "failed", failure: answer.failure });
      return;
    }
    const { deviceCode, fingerprint } = answer;
    const enrollment = await hubAccountApi.lookupNodeEnrollment(deviceCode, operation.signal);
    // What the Hub is about to add must be the device that gave the code.
    if (enrollment.fingerprint !== fingerprint) {
      letGo();
      return show({ phase: "failed", failure: "mismatch" });
    }
    show({ phase: "confirm", code: asked.code, deviceCode, enrollment });
  };
  void run().catch(async (error: unknown) => {
    if (operation.signal.aborted) return;
    letGo();
    show({ phase: "failed", failure: "failed" });
    await hubFailed(error);
  });

  return {
    approve: async () => {
      if (state.phase !== "confirm") return;
      const { deviceCode, enrollment } = state;
      show({ ...state, phase: "approving" });
      try {
        await hubAccountApi.approveNodeEnrollment(deviceCode);
        addedDevices.add(input.deviceId);
        watchItJoin();
        show({ phase: "added", enrollment });
      } catch (error) {
        // It may have been added all the same, so the device keeps its code.
        show({ phase: "failed", failure: "unknown" });
        await hubFailed(error);
      }
    },
    refuse: async () => {
      if (state.phase !== "confirm" && state.phase !== "waiting") return;
      const deviceCode = state.phase === "confirm" ? state.deviceCode : null;
      show({ phase: "refused" });
      letGo();
      if (deviceCode !== null) {
        await hubAccountApi.denyNodeEnrollment(deviceCode).catch(() => undefined);
      }
    },
    stop: () => {
      if (operation.signal.aborted) return;
      operation.abort();
      if (state.phase === "asking" || state.phase === "waiting" || state.phase === "confirm") {
        letGo();
      }
    },
  };
}
