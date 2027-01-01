// FILE: ViewerSheet.tsx
// Purpose: What an opened page, image or table shares: it covers the chat, growing out of what
//          was pressed, under one line with its name and what to do.
// Layer: Web chat surface (lazy)
// Exports: ViewerSheet, ViewerBarButton

import { XIcon } from "lucide-react";
import type { ComponentProps, ReactNode, RefObject } from "react";

import { hasNoShortcutModifiers } from "../../keybindings";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { usePaneEffect } from "./PaneFocus";
import { VIEWER_ICON_BUTTON_CLASS_NAME, VIEWER_ICON_CLASS_NAME } from "./viewerBar";

export function ViewerSheet(props: {
  /** With `onClose`, from `useGrowingView`. */
  readonly viewRef: RefObject<HTMLDivElement | null>;
  readonly onClose: () => void;
  readonly label: string;
  readonly closeLabel: string;
  readonly title: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  const { viewRef, onClose } = props;
  usePaneEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !hasNoShortcutModifiers(event) || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  // Starts right under the chat's bar, whose published clearance has an 8px gap on it.
  return (
    <div
      ref={viewRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={props.label}
      className="absolute inset-x-0 top-[max(0px,calc(var(--chat-header-clearance,0px)-8px))] bottom-0 z-50 flex flex-col overflow-hidden outline-none"
    >
      <div aria-hidden data-view-ground="" className="absolute inset-0 -z-10 bg-background" />
      <div
        data-view-chrome=""
        className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border pr-2 pl-4 text-[13px]"
      >
        {props.title}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {props.actions}
          <ViewerBarButton aria-label={props.closeLabel} onClick={onClose}>
            <XIcon className={VIEWER_ICON_CLASS_NAME} />
          </ViewerBarButton>
        </div>
      </div>
      {props.children}
    </div>
  );
}

export function ViewerBarButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      className={cn(VIEWER_ICON_BUTTON_CLASS_NAME, className)}
      {...props}
    />
  );
}
