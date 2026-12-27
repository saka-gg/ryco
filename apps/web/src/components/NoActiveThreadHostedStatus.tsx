import { HostedRelayTrustDisclosure } from "./hostedHub/HostedRelayTrustNotice";
import { Button } from "./ui/button";
import { openHostedHome } from "../hostedHub/nodeRouteOrchestrator";

/**
 * The hosted-hub part of the empty thread surface, for a thread address with
 * nothing to show: the way back to the Hub's home, and the relay trust
 * disclosure. Its own module so standard builds resolve it to the null
 * `NoActiveThreadHostedStatus.standard` sibling (see `src/clientModeSeams.ts`).
 */
export function NoActiveThreadHostedStatus() {
  return (
    <div className="mt-5 space-y-4 text-left">
      <Button variant="outline" onClick={openHostedHome}>
        Go to home
      </Button>
      <HostedRelayTrustDisclosure />
    </div>
  );
}
