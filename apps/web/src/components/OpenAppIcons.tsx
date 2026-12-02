import androidStudioIcon from "../assets/editor-icons/android-studio.png";
import explorerIcon from "../assets/editor-icons/explorer.svg";
import finderIcon from "../assets/editor-icons/finder.png";
import novaIcon from "../assets/editor-icons/nova.png";
import positronIcon from "../assets/editor-icons/positron.png";
import sublimeTextIcon from "../assets/editor-icons/sublime-text.png";
import windsurfIcon from "../assets/editor-icons/windsurf.png";
import terminalIcon from "../assets/editor-icons/terminal.png";
import windowsTerminalIcon from "../assets/editor-icons/windows-terminal.png";
import xcodeIcon from "../assets/editor-icons/xcode.png";
import type { Icon } from "./Icons";

function createOriginalAppIcon(source: string, title: string): Icon {
  const OriginalAppIcon: Icon = (props) => (
    <svg {...props} viewBox="0 0 24 24" fill="none">
      <title>{title}</title>
      <image href={source} width="24" height="24" preserveAspectRatio="xMidYMid meet" />
    </svg>
  );
  OriginalAppIcon.displayName = `${title.replaceAll(" ", "")}Icon`;
  return OriginalAppIcon;
}

export const AndroidStudioIcon = createOriginalAppIcon(androidStudioIcon, "Android Studio");
export const XcodeIcon = createOriginalAppIcon(xcodeIcon, "Xcode");
export const WindsurfIcon = createOriginalAppIcon(windsurfIcon, "Windsurf");
export const SublimeTextIcon = createOriginalAppIcon(sublimeTextIcon, "Sublime Text");
export const NovaIcon = createOriginalAppIcon(novaIcon, "Nova");
export const PositronIcon = createOriginalAppIcon(positronIcon, "Positron");
export const FinderIcon = createOriginalAppIcon(finderIcon, "Finder");
export const ExplorerIcon = createOriginalAppIcon(explorerIcon, "File Explorer");
export const TerminalAppIcon = createOriginalAppIcon(terminalIcon, "Terminal");
export const WindowsTerminalIcon = createOriginalAppIcon(windowsTerminalIcon, "Windows Terminal");

/** A blue console tile with a prompt, for PowerShell. */
export const PowerShellIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 24 24" fill="none">
    <title>PowerShell</title>
    <path
      d="M5.2 3h16.1c.9 0 1.5.8 1.3 1.7l-3.4 14.6a2.2 2.2 0 0 1-2.1 1.7H1.9c-.9 0-1.5-.8-1.3-1.7L4 4.7A2.2 2.2 0 0 1 6.1 3Z"
      fill="#2671BE"
    />
    <path
      d="m6.6 7.4 5 4.2-6.6 4.6"
      stroke="#fff"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M10.6 16.2h5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);
PowerShellIcon.displayName = "PowerShellIcon";

/** A black console window with a prompt, for the Command Prompt. */
export const CommandPromptIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 24 24" fill="none">
    <title>Command Prompt</title>
    <rect x="1.5" y="3" width="21" height="18" rx="2.5" fill="#1F1F1F" />
    <rect x="1.5" y="3" width="21" height="4" rx="2" fill="#3C3C3C" />
    <path
      d="m5.5 11 3 2.5-3 2.5"
      stroke="#E6E6E6"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M10.5 16.5h5" stroke="#E6E6E6" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
CommandPromptIcon.displayName = "CommandPromptIcon";
