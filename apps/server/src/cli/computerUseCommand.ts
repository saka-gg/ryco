import { Console, Data, Effect, Option } from "effect";
// oxlint-disable-next-line no-unused-vars -- TS needs the symbol in scope to name exported CLI types.
import type { NodeInspectSymbol } from "effect/Inspectable";
import { Argument, Command, Prompt } from "effect/cli";
import packageJson from "../../package.json" with { type: "json" };
import { isInteractiveTerminal } from "../cliSetup/ui.ts";
import { resolveRycoBaseDir } from "../os-jank.ts";
import { baseDirFlag, emitJson, jsonFlag } from "./flags.ts";

const home = (baseDir: Option.Option<string>) =>
  resolveRycoBaseDir(Option.getOrUndefined(baseDir) ?? process.env.RYCO_HOME);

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
          baseDir: home(baseDir),
          platform: process.platform,
          arch: process.arch,
          version: packageJson.version,
        }),
      );
      yield* Console.log(json ? emitJson(report) : formatReadiness(report));
    }),
  ),
);

export class PreviewError extends Data.TaggedError("PreviewError")<{ readonly message: string }> {}
const previewError = (cause: unknown) =>
  new PreviewError({
    message:
      cause instanceof Error && !("code" in cause)
        ? cause.message
        : "Cannot access the Mac companion. Check the app and Ryco home.",
  });

function localAction(baseDir: Option.Option<string>, source?: string) {
  return Effect.gen(function* () {
    const mac = yield* Effect.promise(() => import("./macPreview.ts"));
    const { approvedRelease } = yield* Effect.promise(() => import("./computerUsePackage.ts"));
    const pin = yield* Effect.try({
      try: () => {
        mac.requireLocalMac(isInteractiveTerminal());
        const release = approvedRelease(packageJson.version);
        if (!release) throw new Error("No approved Mac preview companion for this CLI version.");
        return release;
      },
      catch: previewError,
    });
    const message =
      source === undefined
        ? "Open a local view-only window picker for up to 60 seconds?"
        : `Install Ryco CLI Computer Use ${pin.version} (Apple team ${pin.teamId}) from this local app?`;
    const confirmed = yield* Prompt.run(Prompt.Confirm({ message, initial: false })).pipe(
      Effect.catch(() => Effect.succeed(false)),
    );
    if (!confirmed) return;
    yield* Effect.tryPromise({
      try: (signal) =>
        source === undefined
          ? mac.runPreview(home(baseDir), pin, signal)
          : mac.installPreview(home(baseDir), source, pin),
      catch: previewError,
    });
    yield* Console.log(
      source === undefined
        ? "Local preview closed."
        : "Installed. Run ryco computer-use preview separately to choose a window.",
    );
  });
}

const install = Command.make("install", {
  baseDir: baseDirFlag,
  app: Argument.String("app").pipe(
    Argument.withDescription("Path to the approved, notarized Mac companion .app."),
  ),
}).pipe(
  Command.withDescription("Install a local signed Mac preview app without starting it."),
  Command.withHandler(({ baseDir, app }) => localAction(baseDir, app)),
);

const preview = Command.make("preview", { baseDir: baseDirFlag }).pipe(
  Command.withDescription("Start one attended, view-only preview on this Mac."),
  Command.withHandler(({ baseDir }) => localAction(baseDir)),
);

export const computerUseCommand = Command.make("computer-use").pipe(
  Command.withDescription("Inspect local Computer Use support or manage the Mac preview."),
  Command.withSubcommands([status, install, preview]),
);
