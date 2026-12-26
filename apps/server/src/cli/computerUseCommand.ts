import { Console, Effect, Option } from "effect";
// oxlint-disable-next-line no-unused-vars -- TS needs the symbol in scope to name exported CLI types.
import type { NodeInspectSymbol } from "effect/Inspectable";
import { Command } from "effect/cli";
import packageJson from "../../package.json" with { type: "json" };
import { resolveRycoBaseDir } from "../os-jank.ts";
import { baseDirFlag, emitJson, jsonFlag } from "./flags.ts";

const status = Command.make("status", { baseDir: baseDirFlag, json: jsonFlag }).pipe(
  Command.withDescription(
    "Report local native Computer Use readiness without starting a helper or checking permissions.",
  ),
  Command.withHandler(({ baseDir, json }) =>
    Effect.gen(function* () {
      const { inspectReadiness, formatReadiness } = yield* Effect.promise(
        () => import("./computerUseReadiness.ts"),
      );
      const report = yield* Effect.promise(() =>
        inspectReadiness({
          baseDir: resolveRycoBaseDir(Option.getOrUndefined(baseDir) ?? process.env.RYCO_HOME),
          platform: process.platform,
          arch: process.arch,
          version: packageJson.version,
        }),
      );
      yield* Console.log(json ? emitJson(report) : formatReadiness(report));
    }),
  ),
);

export const computerUseCommand = Command.make("computer-use").pipe(
  Command.withDescription("Inspect local Computer Use support."),
  Command.withSubcommands([status]),
);
