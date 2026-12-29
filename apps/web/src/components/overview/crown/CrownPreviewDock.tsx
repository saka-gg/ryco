import type { ReactNode } from "react";

/**
 * Picture-in-picture slot under the rail for the background browser.
 * The preview renders nothing while
 * idle; the dock's material then collapses away via `:empty`.
 */
export function CrownPreviewDock(props: { readonly children: ReactNode }) {
  return (
    <div className="crown-preview-dock crown-mat" data-slot="crown-preview-dock">
      {props.children}
    </div>
  );
}
