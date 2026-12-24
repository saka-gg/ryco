import * as path from "node:path";

/** Shared by the build and Vitest, so tests run the modules the app runs. */
export const coreAlias = [
  { find: /^zustand$/, replacement: path.join(import.meta.dirname, "zustandVanilla.ts") },
];
