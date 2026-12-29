import type { ChangelogRelease } from "./changelog";

/**
 * The newest release's version and date, inlined at build time from the shared
 * release notes (`define` in vite.config.ts), so the homepage never loads the
 * release history. Only the changelog route imports `./changelog` at runtime.
 */
declare const __LATEST_RELEASE__: Pick<ChangelogRelease, "version" | "date">;

export const LATEST_RELEASE = __LATEST_RELEASE__;
