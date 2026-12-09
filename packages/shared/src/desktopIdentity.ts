// Adapted from Synara v0.9.1; see docs/licenses/synara-computer-use.txt.
// FILE: desktopIdentity.ts
// Purpose: The Synara desktop identifiers Ryco's Computer Use code still reads.

const SYNARA_PRODUCTION_BUNDLE_ID = "com.emanueledipietro.synara";
export const SYNARA_DEVELOPMENT_BUNDLE_ID = `${SYNARA_PRODUCTION_BUNDLE_ID}.dev`;
/** Display/setup identity of the GUI host; this value does not confer native authority. */
export const SYNARA_DESKTOP_BUNDLE_ID_ENV = "SYNARA_DESKTOP_BUNDLE_ID";
