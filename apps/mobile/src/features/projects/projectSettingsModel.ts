import type { ProjectScriptIcon } from "@ryco/contracts";
import type { SFSymbol } from "expo-symbols";

export * from "@ryco/mobile-core/features/projects/sections";
export {
  checkProjectRoot,
  instructionsDraftView,
  INSTRUCTIONS_MAX_CHARS,
  projectSettingsAccess,
  type ProjectSettingsAccess,
  type ProjectRootChange,
  type InstructionsDraftView,
} from "@ryco/mobile-core/features/projects/settingsModel";

// ---------------------------------------------------------------------------
// Actions (scripts)

/** The SF Symbol each action icon shows as. */
export const PROJECT_SCRIPT_SYMBOLS: Readonly<Record<ProjectScriptIcon, SFSymbol>> = {
  play: "play",
  test: "checkmark.circle",
  lint: "list.clipboard",
  configure: "gearshape",
  build: "hammer",
  debug: "ladybug",
};
