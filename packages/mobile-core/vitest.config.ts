import { defineConfig, mergeConfig } from "vite-plus/test/config";

import baseConfig from "../../vitest.config.ts";
import { coreAlias } from "./scripts/alias.ts";

export default mergeConfig(baseConfig, defineConfig({ resolve: { alias: coreAlias } }));
