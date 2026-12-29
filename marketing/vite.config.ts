import { defineConfig, type Plugin } from "vite";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { CHANGELOG_RELEASES } from "../packages/shared/src/releaseNotes.ts";

// Publish a real directory index so a static host can serve a direct visit
// or reload without a global SPA rewrite (missing assets still return 404).
function changelogEntry(): Plugin {
  return {
    name: "ryco-changelog-entry",
    apply: "build",
    async writeBundle({ dir }) {
      if (!dir) throw new Error("The marketing site requires a directory build output.");
      const changelogDir = join(dir, "changelog");
      await mkdir(changelogDir, { recursive: true });
      await copyFile(join(dir, "index.html"), join(changelogDir, "index.html"));
    },
  };
}

// The homepage shows only the newest release's version and date. Inlining them
// keeps the full history on the lazy changelog route (src/data/latestRelease.ts).
function latestRelease() {
  const latest = CHANGELOG_RELEASES[0];
  if (!latest) throw new Error("The release notes have no entries.");
  return { version: latest.version, date: latest.date };
}

// Standalone marketing app. Kept outside the monorepo workspace globs so its
// dependency tree (gsap / anime.js v4 / react-router) never disturbs the
// pinned Effect/Bun catalog used by apps/web.
export default defineConfig({
  plugins: [react(), tailwindcss(), changelogEntry()],
  define: {
    __LATEST_RELEASE__: JSON.stringify(latestRelease()),
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5174,
    host: true,
  },
  build: {
    target: "es2022",
    outDir: "dist",
    sourcemap: false,
  },
});
