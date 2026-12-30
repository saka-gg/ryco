/**
 * Loaded into every Node process of a scratch node (`NODE_OPTIONS`). The node runs its agent, Grok
 * Build, in a worker of its own that needs an account and a model; here `scratchAgent.ts` is started
 * in the worker's place.
 */
import { registerHooks } from "node:module";

const WORKER = /\/grokBuildWorker\.(?:ts|mjs)$/;

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(
      WORKER.test(specifier) ? new URL("./scratchAgent.ts", import.meta.url).href : specifier,
      context,
    ),
});
