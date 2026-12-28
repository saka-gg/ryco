import { HostedPwaControls } from "../HostedPwaControls";
import { HostedRelayTrustDisclosure } from "../HostedRelayTrustNotice";

/** What only the website has to say below its home: the relay's trust, and installing the site. */
export function HubHomeFooter() {
  return (
    <footer className="mt-12 border-border/50 border-t pt-5">
      <HostedRelayTrustDisclosure />
      <HostedPwaControls />
    </footer>
  );
}
