#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import {
  COMPUTER_USE_HELPER_CONTENTS_DIRECTORY,
  computerUseHelperAppIdentity,
  type ComputerUseHelperAppIdentity,
} from "@ryco/shared/computerUseHelperApp";
import { findLocalMacSigningIdentity } from "@ryco/shared/macLocalSigning";

import rootPackageJson from "../package.json" with { type: "json" };
import desktopPackageJson from "../apps/desktop/package.json" with { type: "json" };
import serverPackageJson from "../apps/server/package.json" with { type: "json" };

import {
  BRAND_ASSET_PATHS,
  resolveWebIconOverrides,
  type WebAssetBrand,
} from "./lib/brand-assets.ts";
import { getDefaultBuildArch } from "./lib/build-target-arch.ts";
import { resolveCatalogDependencies, resolveCatalogOverrides } from "./lib/resolve-catalog.ts";
import {
  validateStagedNativePayloads,
  validateStagedRuntimeDependencies,
} from "./lib/validate-runtime-dependencies.ts";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  isNightlyVersion,
  releaseChannelForVersion,
  RYCO_DESKTOP_FLAVOR_METADATA_KEY,
  type RycoDesktopFlavor,
  rycoDesktopFlavorIdentity,
} from "@ryco/shared/desktopFlavor";
import { readEnv } from "@ryco/shared/runtimeEnv";
import {
  Config,
  Data,
  Effect,
  FileSystem,
  Layer,
  Logger,
  Option,
  Path,
  Schema,
  Stream,
} from "effect";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export const LINUX_ICON_SIZES = [16, 22, 24, 32, 48, 64, 128, 256, 512] as const;

const BuildPlatform = Schema.Literals(["mac", "linux", "win"]);
const BuildArch = Schema.Literals(["arm64", "x64"]);

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("..", import.meta.url))),
);
const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

interface DesktopBuildIconAssets {
  readonly macIconPng: string;
  readonly macIconset: string | undefined;
  /**
   * An asset catalog holding the app icon as `MAC_APP_ICON_NAME`: macOS 11 and later draw it
   * (macOS 26 with Liquid Glass) instead of the `.icns`, which older systems keep using.
   */
  readonly macAssetCatalog: string | undefined;
  readonly linuxIconPng: string;
  readonly windowsIconIco: string;
}

interface MacUnsignedInstallAssetPaths {
  readonly installHelperFilePath: string;
  readonly readmeFilePath: string;
  readonly installHelperDmgPath: string;
  readonly readmeDmgPath: string;
}

interface PlatformConfig {
  readonly cliFlag: "--mac" | "--linux" | "--win";
  readonly defaultTarget: string;
  readonly archChoices: ReadonlyArray<typeof BuildArch.Type>;
}

const PLATFORM_CONFIG: Record<typeof BuildPlatform.Type, PlatformConfig> = {
  // The Mac app ships for Apple Silicon only; Intel and universal Mac builds are unsupported.
  mac: {
    cliFlag: "--mac",
    defaultTarget: "dmg",
    archChoices: ["arm64"],
  },
  linux: {
    cliFlag: "--linux",
    defaultTarget: "AppImage",
    archChoices: ["x64", "arm64"],
  },
  win: {
    cliFlag: "--win",
    defaultTarget: "nsis",
    archChoices: ["x64", "arm64"],
  },
};

interface BuildCliInput {
  readonly platform: Option.Option<typeof BuildPlatform.Type>;
  readonly target: Option.Option<string>;
  readonly arch: Option.Option<typeof BuildArch.Type>;
  readonly buildVersion: Option.Option<string>;
  readonly outputDir: Option.Option<string>;
  readonly skipBuild: Option.Option<boolean>;
  readonly prebuiltJs: Option.Option<boolean>;
  readonly keepStage: Option.Option<boolean>;
  readonly signed: Option.Option<boolean>;
  readonly verbose: Option.Option<boolean>;
  readonly mockUpdates: Option.Option<boolean>;
  readonly mockUpdateServerPort: Option.Option<number>;
}

function detectHostBuildPlatform(hostPlatform: string): typeof BuildPlatform.Type | undefined {
  if (hostPlatform === "darwin") return "mac";
  if (hostPlatform === "linux") return "linux";
  if (hostPlatform === "win32") return "win";
  return undefined;
}

function getDefaultArch(platform: typeof BuildPlatform.Type): typeof BuildArch.Type {
  const config = PLATFORM_CONFIG[platform];
  if (!config) {
    return "x64";
  }

  return getDefaultBuildArch(platform, process.arch, process.env, config);
}

class BuildScriptError extends Data.TaggedError("BuildScriptError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

const collectStreamAsString = <E>(stream: Stream.Stream<Uint8Array, E>): Effect.Effect<string, E> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (acc, chunk) => acc + chunk,
    ),
  );

export const COMMAND_OUTPUT_TAIL_LENGTH = 20_000;

export function appendOutputTail(acc: string, chunk: string): string {
  const next = acc + chunk;
  return next.length > COMMAND_OUTPUT_TAIL_LENGTH ? next.slice(-COMMAND_OUTPUT_TAIL_LENGTH) : next;
}

export function formatOutputSection(label: string, output: string): string | undefined {
  const trimmed = output.trim();
  if (!trimmed) return undefined;
  return `${label} tail:\n${trimmed}`;
}

export function formatCommandFailureMessage(
  exitCode: number,
  options: {
    readonly label?: string;
  },
  output: {
    readonly stdout: string;
    readonly stderr: string;
  },
): string {
  const outputSections = [
    options.label ? `Command: ${options.label}` : undefined,
    formatOutputSection("stdout", output.stdout),
    formatOutputSection("stderr", output.stderr),
  ].filter((section): section is string => section !== undefined);
  const outputSuffix = outputSections.length > 0 ? `\n\n${outputSections.join("\n\n")}` : "";
  return `Command exited with non-zero exit code (${exitCode})${outputSuffix}`;
}

export const collectCommandStream = <E>(
  stream: Stream.Stream<Uint8Array, E>,
  output: NodeJS.WriteStream,
  verbose: boolean,
): Effect.Effect<string, E> =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFoldEffect(
      () => "",
      (acc, chunk) =>
        Effect.as(
          verbose ? Effect.sync(() => output.write(chunk)) : Effect.void,
          appendOutputTail(acc, chunk),
        ),
    ),
  );

export function resolveElectronBuilderDebugEnv(
  currentDebug: string | undefined,
  verbose: boolean,
): string | undefined {
  if (!verbose) return currentDebug;
  // Code signing and notarization run inside electron-builder but log under
  // their own namespaces; with them a release log shows how long each takes
  // (on macOS they are most of the build).
  const namespaces = "electron-builder,electron-builder:*,electron-osx-sign*,electron-notarize*";
  return currentDebug === undefined || currentDebug === ""
    ? namespaces
    : `${currentDebug},${namespaces}`;
}

const spawnAndCollectOutput = Effect.fn("spawnAndCollectOutput")(function* (
  command: ChildProcess.Command,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(command);

  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      collectStreamAsString(child.stdout),
      collectStreamAsString(child.stderr),
      child.exitCode.pipe(Effect.map(Number)),
    ],
    { concurrency: "unbounded" },
  );

  return { stdout, stderr, exitCode } as const;
});

const resolveGitCommitHash = Effect.fn("resolveGitCommitHash")(function* (repoRoot: string) {
  const result = yield* spawnAndCollectOutput(
    ChildProcess.make("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: repoRoot,
    }),
  ).pipe(
    Effect.catch(() =>
      Effect.succeed({
        stdout: "",
        stderr: "",
        exitCode: 1,
      }),
    ),
  );

  if (result.exitCode !== 0) {
    return "unknown";
  }
  const hash = result.stdout.trim();
  if (!/^[0-9a-f]{7,40}$/i.test(hash)) {
    return "unknown";
  }
  return hash.toLowerCase();
});

const resolvePythonForNodeGyp = Effect.fn("resolvePythonForNodeGyp")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configured = process.env.npm_config_python ?? process.env.PYTHON;
  if (configured && (yield* fs.exists(configured))) {
    return configured;
  }

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      for (const version of ["Python313", "Python312", "Python311", "Python310"]) {
        const candidate = path.join(localAppData, "Programs", "Python", version, "python.exe");
        if (yield* fs.exists(candidate)) {
          return candidate;
        }
      }
    }
  }

  const probe = yield* spawnAndCollectOutput(
    ChildProcess.make("python", ["-c", "import sys;print(sys.executable)"]),
  ).pipe(
    Effect.catch(() =>
      Effect.succeed({
        stdout: "",
        stderr: "",
        exitCode: 1,
      }),
    ),
  );

  if (probe.exitCode !== 0) {
    return undefined;
  }

  const executable = probe.stdout.trim();
  if (!executable || !(yield* fs.exists(executable))) {
    return undefined;
  }

  return executable;
});

interface ResolvedBuildOptions {
  readonly platform: typeof BuildPlatform.Type;
  readonly target: string;
  readonly arch: typeof BuildArch.Type;
  readonly version: string | undefined;
  readonly outputDir: string;
  readonly skipBuild: boolean;
  readonly prebuiltJs: boolean;
  readonly keepStage: boolean;
  readonly signed: boolean;
  readonly verbose: boolean;
  readonly mockUpdates: boolean;
  readonly mockUpdateServerPort: number | undefined;
}

interface StagePackageJson {
  readonly name: string;
  readonly version: string;
  readonly buildVersion: string;
  readonly rycoCommitHash: string;
  readonly private: true;
  readonly description: string;
  readonly author: string;
  readonly main: string;
  readonly build: Record<string, unknown>;
  readonly dependencies: Record<string, unknown>;
  readonly devDependencies: {
    readonly electron: string;
  };
  readonly overrides: Record<string, unknown>;
  readonly patchedDependencies?: Record<string, string>;
}

export function createStagePatchedDependencies(
  patchedDependencies: Record<string, string>,
  dependencies: Record<string, unknown>,
): StagePackageJson["patchedDependencies"] {
  const stagePatchedDependencies = Object.fromEntries(
    Object.entries(patchedDependencies).filter(([patchKey]) =>
      Object.hasOwn(dependencies, getPatchedDependencyPackageName(patchKey)),
    ),
  );

  return Object.keys(stagePatchedDependencies).length > 0 ? stagePatchedDependencies : undefined;
}

function getPatchedDependencyPackageName(patchKey: string): string {
  const versionSeparator = patchKey.lastIndexOf("@");
  return versionSeparator > 0 ? patchKey.slice(0, versionSeparator) : patchKey;
}

const AzureTrustedSigningOptionsConfig = Config.all({
  publisherName: Config.NonEmptyString("AZURE_TRUSTED_SIGNING_PUBLISHER_NAME"),
  endpoint: Config.NonEmptyString("AZURE_TRUSTED_SIGNING_ENDPOINT"),
  certificateProfileName: Config.NonEmptyString("AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME"),
  codeSigningAccountName: Config.NonEmptyString("AZURE_TRUSTED_SIGNING_ACCOUNT_NAME"),
  fileDigest: Config.String("AZURE_TRUSTED_SIGNING_FILE_DIGEST").pipe(Config.withDefault("SHA256")),
  timestampDigest: Config.String("AZURE_TRUSTED_SIGNING_TIMESTAMP_DIGEST").pipe(
    Config.withDefault("SHA256"),
  ),
  timestampRfc3161: Config.String("AZURE_TRUSTED_SIGNING_TIMESTAMP_RFC3161").pipe(
    Config.withDefault("http://timestamp.acs.microsoft.com"),
  ),
});

const BuildEnvConfig = Config.all({
  platform: Config.schema(BuildPlatform, "RYCO_DESKTOP_PLATFORM").pipe(Config.option),
  target: Config.String("RYCO_DESKTOP_TARGET").pipe(Config.option),
  arch: Config.schema(BuildArch, "RYCO_DESKTOP_ARCH").pipe(Config.option),
  version: Config.String("RYCO_DESKTOP_VERSION").pipe(Config.option),
  outputDir: Config.String("RYCO_DESKTOP_OUTPUT_DIR").pipe(Config.option),
  skipBuild: Config.Boolean("RYCO_DESKTOP_SKIP_BUILD").pipe(Config.withDefault(false)),
  prebuiltJs: Config.Boolean("RYCO_DESKTOP_PREBUILT_JS").pipe(Config.withDefault(false)),
  keepStage: Config.Boolean("RYCO_DESKTOP_KEEP_STAGE").pipe(Config.withDefault(false)),
  signed: Config.Boolean("RYCO_DESKTOP_SIGNED").pipe(Config.withDefault(false)),
  verbose: Config.Boolean("RYCO_DESKTOP_VERBOSE").pipe(Config.withDefault(false)),
  mockUpdates: Config.Boolean("RYCO_DESKTOP_MOCK_UPDATES").pipe(Config.withDefault(false)),
  mockUpdateServerPort: Config.String("RYCO_DESKTOP_MOCK_UPDATE_SERVER_PORT").pipe(Config.option),
});

const MockUpdateServerPortSchema = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 65535 }),
);
const decodeMockUpdateServerPort = Schema.decodeUnknownEffect(MockUpdateServerPortSchema);

const resolveBooleanFlag = (flag: Option.Option<boolean>, envValue: boolean) =>
  Option.getOrElse(flag, () => envValue);
const mergeOptions = <A>(a: Option.Option<A>, b: Option.Option<A>, defaultValue: A) =>
  Option.getOrElse(a, () => Option.getOrElse(b, () => defaultValue));

export const resolveMockUpdateServerPort = Effect.fn("resolveMockUpdateServerPort")(function* (
  mockUpdateServerPort: string | undefined,
) {
  const port = mockUpdateServerPort?.trim();
  if (!port) {
    return undefined;
  }

  return yield* decodeMockUpdateServerPort(port);
});

export const resolveBuildOptions = Effect.fn("resolveBuildOptions")(function* (
  input: BuildCliInput,
) {
  const path = yield* Path.Path;
  const repoRoot = yield* RepoRoot;
  const env = yield* BuildEnvConfig;

  const platform = mergeOptions(
    input.platform,
    env.platform,
    detectHostBuildPlatform(process.platform),
  );

  if (!platform) {
    return yield* new BuildScriptError({
      message: `Unsupported host platform '${process.platform}'.`,
    });
  }

  const target = mergeOptions(input.target, env.target, PLATFORM_CONFIG[platform].defaultTarget);
  const arch = mergeOptions(input.arch, env.arch, getDefaultArch(platform));
  const { archChoices } = PLATFORM_CONFIG[platform];
  if (!archChoices.includes(arch)) {
    return yield* new BuildScriptError({
      message:
        platform === "mac"
          ? `Unsupported macOS desktop arch '${arch}': the Mac app is built for Apple Silicon (arm64) only; Intel (x64) and universal Mac builds are not supported.`
          : `Unsupported ${platform} desktop arch '${arch}'; choose ${archChoices.join(" or ")}.`,
    });
  }
  const version = mergeOptions(input.buildVersion, env.version, undefined);
  const releaseDir = resolveBooleanFlag(input.mockUpdates, env.mockUpdates)
    ? "release-mock"
    : "release";
  const outputDir = path.resolve(
    repoRoot,
    mergeOptions(input.outputDir, env.outputDir, releaseDir),
  );

  const skipBuild = resolveBooleanFlag(input.skipBuild, env.skipBuild);
  const prebuiltJs = resolveBooleanFlag(input.prebuiltJs, env.prebuiltJs);
  const keepStage = resolveBooleanFlag(input.keepStage, env.keepStage);
  const signed = resolveBooleanFlag(input.signed, env.signed);
  const verbose = resolveBooleanFlag(input.verbose, env.verbose);

  const mockUpdates = resolveBooleanFlag(input.mockUpdates, env.mockUpdates);
  const mockUpdateServerPort =
    Option.getOrUndefined(input.mockUpdateServerPort) ??
    (yield* resolveMockUpdateServerPort(Option.getOrUndefined(env.mockUpdateServerPort)).pipe(
      Effect.mapError(
        (cause) =>
          new BuildScriptError({
            message: "Invalid mock update server port.",
            cause,
          }),
      ),
    ));

  return {
    platform,
    target,
    arch,
    version,
    outputDir,
    skipBuild,
    prebuiltJs,
    keepStage,
    signed,
    verbose,
    mockUpdates,
    mockUpdateServerPort,
  } satisfies ResolvedBuildOptions;
});

const runCommand = Effect.fn("runCommand")(function* (
  command: ChildProcess.Command,
  options: {
    readonly label?: string;
    readonly verbose: boolean;
  },
) {
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* commandSpawner.spawn(command);
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      collectCommandStream(child.stdout, process.stdout, options.verbose),
      collectCommandStream(child.stderr, process.stderr, options.verbose),
      child.exitCode.pipe(Effect.map(Number)),
    ],
    { concurrency: "unbounded" },
  );

  if (exitCode !== 0) {
    return yield* new BuildScriptError({
      message: formatCommandFailureMessage(exitCode, options, { stdout, stderr }),
    });
  }
});

interface ElectronBuilderInvocation {
  readonly cwd: string;
  readonly command: "bun";
  readonly args: ReadonlyArray<string>;
  readonly label: string;
}

export function createElectronBuilderInvocation(input: {
  readonly desktopWorkspaceDir: string;
  readonly stageAppDir: string;
  readonly platformFlag: PlatformConfig["cliFlag"];
  readonly arch: typeof BuildArch.Type;
}): ElectronBuilderInvocation {
  const args = [
    "x",
    "--no-install",
    "electron-builder",
    "--projectDir",
    input.stageAppDir,
    input.platformFlag,
    `--${input.arch}`,
    "--publish",
    "never",
  ];

  return {
    cwd: input.desktopWorkspaceDir,
    command: "bun",
    args,
    label: `bun ${args.join(" ")}`,
  };
}

function generateMacIconSetFromSourcePng(
  sourcePng: string,
  targetIcns: string,
  tmpRoot: string,
  path: Path.Path,
  verbose: boolean,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const iconsetDir = path.join(tmpRoot, "icon.iconset");
    yield* fs.makeDirectory(iconsetDir, { recursive: true });

    const iconSizes = [16, 32, 128, 256, 512] as const;
    for (const size of iconSizes) {
      yield* runCommand(
        ChildProcess.make(
          {},
        )`sips -z ${size} ${size} ${sourcePng} --out ${path.join(iconsetDir, `icon_${size}x${size}.png`)}`,
        { label: `sips icon ${size}x${size}`, verbose },
      );

      const retinaSize = size * 2;
      yield* runCommand(
        ChildProcess.make(
          {},
        )`sips -z ${retinaSize} ${retinaSize} ${sourcePng} --out ${path.join(iconsetDir, `icon_${size}x${size}@2x.png`)}`,
        { label: `sips icon ${size}x${size}@2x`, verbose },
      );
    }

    yield* runCommand(ChildProcess.make({})`iconutil -c icns ${iconsetDir} -o ${targetIcns}`, {
      label: "iconutil icns",
      verbose,
    });
  });
}

function generateMacIcnsFromIconset(iconsetDir: string, targetIcns: string, verbose: boolean) {
  return runCommand(ChildProcess.make({})`iconutil -c icns ${iconsetDir} -o ${targetIcns}`, {
    label: "iconutil icns",
    verbose,
  });
}

function stageMacIcons(
  stageResourcesDir: string,
  sourcePng: string,
  sourceIconset: string | undefined,
  sourceAssetCatalog: string | undefined,
  verbose: boolean,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!(yield* fs.exists(sourcePng))) {
      return yield* new BuildScriptError({
        message: `Desktop macOS icon source is missing at ${sourcePng}`,
      });
    }
    if (sourceAssetCatalog) {
      if (!(yield* fs.exists(sourceAssetCatalog))) {
        return yield* new BuildScriptError({
          message: `Desktop macOS icon asset catalog is missing at ${sourceAssetCatalog}`,
        });
      }
      yield* fs.copyFile(sourceAssetCatalog, path.join(stageResourcesDir, MAC_ASSET_CATALOG_NAME));
    }

    const iconPngPath = path.join(stageResourcesDir, "icon.png");
    const iconIcnsPath = path.join(stageResourcesDir, "icon.icns");

    yield* runCommand(ChildProcess.make({})`sips -z 512 512 ${sourcePng} --out ${iconPngPath}`, {
      label: "sips mac icon",
      verbose,
    });

    if (sourceIconset && (yield* fs.exists(sourceIconset))) {
      yield* generateMacIcnsFromIconset(sourceIconset, iconIcnsPath, verbose);
      return;
    }

    const tmpRoot = yield* fs.makeTempDirectoryScoped({
      prefix: "ryco-icon-build-",
    });
    yield* generateMacIconSetFromSourcePng(sourcePng, iconIcnsPath, tmpRoot, path, verbose);
  });
}

export function stageLinuxIcons(stageResourcesDir: string, sourcePng: string, verbose: boolean) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!(yield* fs.exists(sourcePng))) {
      return yield* new BuildScriptError({
        message: `Desktop Linux icon source is missing at ${sourcePng}`,
      });
    }

    const iconPath = path.join(stageResourcesDir, "icon.png");
    yield* fs.copyFile(sourcePng, iconPath);

    const iconsDir = path.join(stageResourcesDir, "icons");
    yield* fs.makeDirectory(iconsDir, { recursive: true });
    for (const iconSize of LINUX_ICON_SIZES) {
      yield* stageLinuxIconSize(
        sourcePng,
        path.join(iconsDir, `${iconSize}x${iconSize}.png`),
        iconSize,
        verbose,
      );
    }
  });
}

function stageLinuxIconSize(
  sourcePng: string,
  targetPng: string,
  iconSize: number,
  verbose: boolean,
) {
  const resize = (command: "magick" | "convert") =>
    runCommand(
      ChildProcess.make(command, [sourcePng, "-resize", `${iconSize}x${iconSize}`, targetPng]),
      { label: `${command} linux icon ${iconSize}x${iconSize}`, verbose },
    );

  return resize("magick").pipe(
    Effect.catch(() =>
      resize("convert").pipe(
        Effect.mapError(
          (cause) =>
            new BuildScriptError({
              message:
                "ImageMagick is required to generate Linux desktop icon sizes. Install ImageMagick so either `magick` or `convert` is available.",
              cause,
            }),
        ),
      ),
    ),
  );
}

const APP_ICON_VARIANT_SUFFIX: Readonly<Record<typeof BuildPlatform.Type, string>> = {
  mac: "-macos.png",
  linux: "-linux.png",
  win: "-windows.ico",
};

/**
 * Drops the other platforms' alternate app icons (`resources/app-icons`, see
 * `apps/desktop/src/appIcon.ts`): each package switches only between its own.
 */
export function pruneForeignAppIconVariants(
  stageResourcesDir: string,
  platform: typeof BuildPlatform.Type,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const iconsDir = path.join(stageResourcesDir, "app-icons");
    if (!(yield* fs.exists(iconsDir))) return;
    const suffix = APP_ICON_VARIANT_SUFFIX[platform];
    for (const entry of yield* fs.readDirectory(iconsDir)) {
      if (!entry.endsWith(suffix)) yield* fs.remove(path.join(iconsDir, entry));
    }
  });
}

function stageWindowsIcons(stageResourcesDir: string, sourceIco: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!(yield* fs.exists(sourceIco))) {
      return yield* new BuildScriptError({
        message: `Desktop Windows icon source is missing at ${sourceIco}`,
      });
    }

    const iconPath = path.join(stageResourcesDir, "icon.ico");
    yield* fs.copyFile(sourceIco, iconPath);
  });
}

function validateBundledClientAssets(clientDir: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const indexPath = path.join(clientDir, "index.html");
    const indexHtml = yield* fs.readFileString(indexPath);
    const refs = [...indexHtml.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)]
      .map((match) => match[1])
      .filter((value): value is string => value !== undefined);
    const missing: string[] = [];

    for (const ref of refs) {
      const normalizedRef = ref.split("#")[0]?.split("?")[0] ?? "";
      if (!normalizedRef) continue;
      if (normalizedRef.startsWith("http://") || normalizedRef.startsWith("https://")) continue;
      if (normalizedRef.startsWith("data:") || normalizedRef.startsWith("mailto:")) continue;

      const ext = path.extname(normalizedRef);
      if (!ext) continue;

      const relativePath = normalizedRef.replace(/^\/+/, "");
      const assetPath = path.join(clientDir, relativePath);
      if (!(yield* fs.exists(assetPath))) {
        missing.push(normalizedRef);
      }
    }

    if (missing.length > 0) {
      const preview = missing.slice(0, 6).join(", ");
      const suffix = missing.length > 6 ? ` (+${missing.length - 6} more)` : "";
      return yield* new BuildScriptError({
        message: `Bundled client references missing files in ${indexPath}: ${preview}${suffix}. Rebuild web/server artifacts.`,
      });
    }
  });
}

function resolveDesktopRuntimeDependencies(
  dependencies: Record<string, string> | undefined,
  catalog: Record<string, string>,
): Record<string, string> {
  if (!dependencies || Object.keys(dependencies).length === 0) {
    return {};
  }

  const runtimeDependencies = Object.fromEntries(
    Object.entries(dependencies).filter(([dependencyName]) => dependencyName !== "electron"),
  );

  return resolveCatalogDependencies(runtimeDependencies, catalog, "apps/desktop");
}

function resolveGitHubPublishConfig(updateChannel: "latest" | "nightly"):
  | {
      readonly provider: "github";
      readonly owner: string;
      readonly repo: string;
      readonly releaseType: "release" | "prerelease";
      readonly channel?: "nightly";
    }
  | undefined {
  const rawRepo =
    readEnv("RYCO_DESKTOP_UPDATE_REPOSITORY")?.trim() ||
    process.env.GITHUB_REPOSITORY?.trim() ||
    "";
  if (!rawRepo) return undefined;

  const [owner, repo, ...rest] = rawRepo.split("/");
  if (!owner || !repo || rest.length > 0) return undefined;

  return {
    provider: "github",
    owner,
    repo,
    releaseType: updateChannel === "nightly" ? "prerelease" : "release",
    ...(updateChannel === "nightly" ? { channel: "nightly" as const } : {}),
  };
}

export function resolveDesktopUpdateChannel(version: string): "latest" | "nightly" {
  return releaseChannelForVersion(version);
}

/**
 * How a nightly version is packaged. `legacy` keeps the stable app's identity (bundle id, data
 * home, profile), as every nightly before Ryco Nightly did; `separate` builds Ryco Nightly, the
 * side-by-side app. The first nightly after the split ships `legacy` (the bridge: it carries the
 * new runtime code, which moves in-place nightly installs back to stable releases), then the
 * release workflow's `RYCO_DESKTOP_NIGHTLY_IDENTITY` variable flips to `separate`.
 */
export type DesktopNightlyIdentityMode = "legacy" | "separate";

export function resolveDesktopNightlyIdentityMode(
  value: string | undefined,
): DesktopNightlyIdentityMode {
  const mode = value?.trim() || "legacy";
  if (mode !== "legacy" && mode !== "separate") {
    throw new Error(
      `RYCO_DESKTOP_NIGHTLY_IDENTITY must be "legacy" or "separate", not ${JSON.stringify(mode)}.`,
    );
  }
  return mode;
}

/** The app a build makes: Ryco Nightly only for a nightly version built with `separate`. */
export function resolveDesktopBuildFlavor(
  version: string,
  nightlyIdentity: DesktopNightlyIdentityMode,
): RycoDesktopFlavor {
  return isNightlyVersion(version) && nightlyIdentity === "separate" ? "nightly" : "stable";
}

export function resolveDesktopBuildIconAssets(version: string): DesktopBuildIconAssets {
  if (resolveDesktopUpdateChannel(version) === "nightly") {
    return {
      macIconPng: BRAND_ASSET_PATHS.nightlyMacIconPng,
      macIconset: BRAND_ASSET_PATHS.nightlyMacIconset,
      macAssetCatalog: undefined,
      linuxIconPng: BRAND_ASSET_PATHS.nightlyLinuxIconPng,
      windowsIconIco: BRAND_ASSET_PATHS.nightlyWindowsIconIco,
    };
  }

  return {
    macIconPng: BRAND_ASSET_PATHS.productionMacIconPng,
    macIconset: BRAND_ASSET_PATHS.productionMacIconset,
    macAssetCatalog: BRAND_ASSET_PATHS.productionMacAssetCatalog,
    linuxIconPng: BRAND_ASSET_PATHS.productionLinuxIconPng,
    windowsIconIco: BRAND_ASSET_PATHS.productionWindowsIconIco,
  };
}

export function resolveDesktopWebAssetBrand(version: string): WebAssetBrand {
  return resolveDesktopUpdateChannel(version) === "nightly" ? "nightly" : "production";
}

export function resolveMockUpdateServerUrl(mockUpdateServerPort: number | undefined): string {
  return `http://localhost:${mockUpdateServerPort ?? 3000}`;
}

export function resolveDesktopProductName(
  version: string,
  nightlyIdentity: DesktopNightlyIdentityMode = "legacy",
): string {
  if (resolveDesktopBuildFlavor(version, nightlyIdentity) === "nightly") {
    return rycoDesktopFlavorIdentity("nightly").productName;
  }
  return resolveDesktopUpdateChannel(version) === "nightly"
    ? "Ryco (Nightly)"
    : (desktopPackageJson.productName ?? "Ryco");
}

/** Ryco Computer Use for this build: the helper app macOS gives Computer Use's grants to. */
export function resolveComputerUseHelperIdentity(
  version: string,
  nightlyIdentity: DesktopNightlyIdentityMode = "legacy",
): ComputerUseHelperAppIdentity {
  return computerUseHelperAppIdentity({
    bundleId: rycoDesktopFlavorIdentity(resolveDesktopBuildFlavor(version, nightlyIdentity)).appId,
    productName: resolveDesktopProductName(version, nightlyIdentity),
  });
}

/** Where the stage keeps the assembled helper bundle before electron-builder copies it. */
export const COMPUTER_USE_HELPER_STAGE_DIR = "apps/desktop/computer-use-app";

/** The app icon's asset catalog in the bundle's Resources, and the icon's name in it. */
const MAC_ASSET_CATALOG_NAME = "Assets.car";
const MAC_APP_ICON_NAME = "AppIcon";
/**
 * The Mac app's entitlements. electron-builder signs the app with the file of
 * this name in buildResources (nested code keeps its default): its defaults
 * plus microphone access, which the hardened runtime otherwise refuses.
 */
export const MAC_ENTITLEMENTS_FILE_NAME = "entitlements.mac.plist";
/** Shown when macOS asks whether the app may use the microphone. */
export const MAC_MICROPHONE_USAGE_DESCRIPTION =
  "Ryco uses the microphone when you dictate into a message.";

/** Shown once, when macOS asks whether the app may use the local network. */
export const MAC_LOCAL_NETWORK_USAGE_DESCRIPTION =
  "Ryco finds your other computers on this network and connects to them directly.";

/** The hub account's TPM keys, and the firewall rules (apps/desktop/native). */
const WINDOWS_HELPERS = ["ryco-desktop-security-helper.exe", "ryco-windows-firewall.exe"] as const;
const WINDOWS_INSTALLER_SCRIPT = "windows-installer.nsh";

export const DESKTOP_BUILD_FILES = [
  "**/*",
  // Ryco Computer Use ships as its own bundle in Contents/Helpers (extraFiles).
  `!${COMPUTER_USE_HELPER_STAGE_DIR}/**`,
  "!apps/desktop/resources/ryco-computer-use-app",
  "!apps/desktop/prod-resources/ryco-computer-use-app",
  "!apps/desktop/resources/ryco-desktop-security-helper",
  "!apps/desktop/prod-resources/ryco-desktop-security-helper",
  ...WINDOWS_HELPERS.flatMap((helper) => [
    `!apps/desktop/resources/${helper}`,
    `!apps/desktop/prod-resources/${helper}`,
  ]),
  // Read by electron-builder from buildResources when it writes the installer.
  `!apps/desktop/resources/${WINDOWS_INSTALLER_SCRIPT}`,
  `!apps/desktop/prod-resources/${WINDOWS_INSTALLER_SCRIPT}`,
  "!apps/desktop/resources/ryco-desktop-speech-helper",
  "!apps/desktop/prod-resources/ryco-desktop-speech-helper",
  // Read by electron-builder from buildResources when it signs the Mac app.
  `!apps/desktop/resources/${MAC_ENTITLEMENTS_FILE_NAME}`,
  `!apps/desktop/prod-resources/${MAC_ENTITLEMENTS_FILE_NAME}`,
  "!apps/desktop/resources/ryco-window-material.node",
  // The app icon's asset catalog belongs in Contents/Resources (extraResources), not app.asar.
  `!apps/desktop/resources/${MAC_ASSET_CATALOG_NAME}`,
  `!apps/desktop/prod-resources/${MAC_ASSET_CATALOG_NAME}`,
  // Shipped as extraResources and run from there; binaries inside app.asar
  // cannot execute. prod-resources only needs to carry the icons.
  "!apps/desktop/prod-resources/cua-driver/**",
  "!apps/desktop/prod-resources/ryco-computer-use-helper",
  "!apps/desktop/prod-resources/ryco-computer-use-helper.exe",
  "!apps/desktop/prod-resources/ryco-computer-ui-helper",
  "!node_modules/@github/copilot/**",
  "!node_modules/@github/copilot-darwin-arm64/**",
  "!node_modules/@github/copilot-darwin-x64/**",
  "!node_modules/@github/copilot-linux-arm64/**",
  "!node_modules/@github/copilot-linux-x64/**",
  "!node_modules/@github/copilot-win32-arm64/**",
  "!node_modules/@github/copilot-win32-x64/**",
  "!node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/**",
  "!node_modules/@anthropic-ai/claude-agent-sdk-darwin-x64/**",
  "!node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64/**",
  "!node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64-musl/**",
  "!node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/**",
  "!node_modules/@anthropic-ai/claude-agent-sdk-linux-x64-musl/**",
  "!node_modules/@anthropic-ai/claude-agent-sdk-win32-arm64/**",
  "!node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/**",
] as const;

export const EXTERNALIZED_DESKTOP_DEPENDENCY_PATHS = [
  "node_modules/@github/copilot",
  "node_modules/@github/copilot-darwin-arm64",
  "node_modules/@github/copilot-darwin-x64",
  "node_modules/@github/copilot-linux-arm64",
  "node_modules/@github/copilot-linux-x64",
  "node_modules/@github/copilot-win32-arm64",
  "node_modules/@github/copilot-win32-x64",
] as const;

export const ANTHROPIC_CLAUDE_AGENT_SDK_NATIVE_PACKAGE_PATHS = [
  "node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64",
  "node_modules/@anthropic-ai/claude-agent-sdk-darwin-x64",
  "node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64",
  "node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64-musl",
  "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64",
  "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64-musl",
  "node_modules/@anthropic-ai/claude-agent-sdk-win32-arm64",
  "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64",
] as const;

export const PRUNED_DESKTOP_DEPENDENCY_PATHS = [
  ...EXTERNALIZED_DESKTOP_DEPENDENCY_PATHS,
  ...ANTHROPIC_CLAUDE_AGENT_SDK_NATIVE_PACKAGE_PATHS,
] as const;

export const COPILOT_SDK_PACKAGE_JSON_PATH = "node_modules/@github/copilot-sdk/package.json";
export const DESKTOP_BUILD_RESOURCES_RELATIVE_DIR = "apps/desktop/resources";
export const MAC_UNSIGNED_INSTALL_HELPER_NAME = "Install Ryco.command";
export const MAC_UNSIGNED_README_NAME = "README-macOS.txt";

function toShellSingleQuoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function createMacUnsignedInstallScript(productName: string): string {
  return `#!/bin/zsh
set -euo pipefail

APP_LABEL=${toShellSingleQuoted(productName)}
APP_NAME=${toShellSingleQuoted(`${productName}.app`)}
SOURCE_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
SOURCE_APP="$SOURCE_DIR/$APP_NAME"
TARGET_APP="/Applications/$APP_NAME"

if [[ ! -d "$SOURCE_APP" ]]; then
  echo "Could not find $APP_NAME next to this installer."
  echo "Open the Ryco DMG and run this file from the mounted disk image."
  exit 1
fi

echo "Installing $APP_LABEL to /Applications..."
rm -rf "$TARGET_APP"
ditto "$SOURCE_APP" "$TARGET_APP"

echo "Removing the macOS quarantine flag for this unsigned build..."
xattr -dr com.apple.quarantine "$TARGET_APP" || true

echo "Opening $APP_LABEL..."
open "$TARGET_APP"

echo "Done."
`;
}

export function createMacUnsignedInstallReadme(productName: string): string {
  const appName = `${productName}.app`;
  return `Ryco unsigned macOS install
============================

This macOS build is unsigned and not notarized because Developer ID signing was disabled for this build. macOS may say the app is damaged even when the download is valid.

For a build you trust, use Install Ryco.command from this DMG. It copies ${appName} to /Applications, removes the com.apple.quarantine flag from that installed app, and opens it.

Only use this workaround for builds downloaded from:
https://github.com/sak0a/ryco/releases
`;
}

export function resolveMacUnsignedInstallAssetPaths(
  stageResourcesDir: string,
  path: Pick<Path.Path, "join">,
): MacUnsignedInstallAssetPaths {
  const installHelperFilePath = path.join(stageResourcesDir, MAC_UNSIGNED_INSTALL_HELPER_NAME);
  const readmeFilePath = path.join(stageResourcesDir, MAC_UNSIGNED_README_NAME);

  return {
    installHelperFilePath,
    readmeFilePath,
    // dmgbuild resolves custom DMG content paths from electron-builder's cwd, not
    // from the staged projectDir, so generated stage-only assets must be absolute.
    installHelperDmgPath: installHelperFilePath,
    readmeDmgPath: readmeFilePath,
  };
}

const stageMacUnsignedInstallAssets = Effect.fn("stageMacUnsignedInstallAssets")(function* (
  assetPaths: MacUnsignedInstallAssetPaths,
  productName: string,
) {
  const fs = yield* FileSystem.FileSystem;

  yield* fs.writeFileString(
    assetPaths.installHelperFilePath,
    createMacUnsignedInstallScript(productName),
  );
  yield* fs.chmod(assetPaths.installHelperFilePath, 0o755);
  yield* fs.writeFileString(assetPaths.readmeFilePath, createMacUnsignedInstallReadme(productName));
});

export const pruneExternalizedDesktopDependencies = Effect.fn(
  "pruneExternalizedDesktopDependencies",
)(function* (stageAppDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sdkPackageJsonPath = path.join(stageAppDir, COPILOT_SDK_PACKAGE_JSON_PATH);

  if (yield* fs.exists(sdkPackageJsonPath)) {
    const rawPackageJson = yield* fs.readFileString(sdkPackageJsonPath);
    const packageJson = JSON.parse(rawPackageJson) as {
      dependencies?: Record<string, string>;
    };
    if (packageJson.dependencies) {
      delete packageJson.dependencies["@github/copilot"];
      yield* fs.writeFileString(sdkPackageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
    }
  }

  for (const dependencyPath of PRUNED_DESKTOP_DEPENDENCY_PATHS) {
    yield* fs.remove(path.join(stageAppDir, dependencyPath), { recursive: true, force: true });
  }
});

export const createBuildConfig = Effect.fn("createBuildConfig")(function* (
  platform: typeof BuildPlatform.Type,
  target: string,
  version: string,
  signed: boolean,
  mockUpdates: boolean,
  mockUpdateServerPort: number | undefined,
  macUnsignedInstallAssets: MacUnsignedInstallAssetPaths | undefined,
  localSigningIdentity?: string,
  nightlyIdentity: DesktopNightlyIdentityMode = "legacy",
) {
  const flavor = rycoDesktopFlavorIdentity(resolveDesktopBuildFlavor(version, nightlyIdentity));
  // Staged beside the other resources by stageMacIcons when this build's artwork has one.
  const macAssetCatalog = resolveDesktopBuildIconAssets(version).macAssetCatalog !== undefined;
  const buildConfig: Record<string, unknown> = {
    // NSIS derives the installer GUID from the appId, so Ryco Nightly gets its own entry.
    appId: flavor.appId,
    productName: resolveDesktopProductName(version, nightlyIdentity),
    // Read at runtime (RYCO_DESKTOP_FLAVOR_METADATA_KEY): the packaged app cannot lose its flavor.
    extraMetadata: { [RYCO_DESKTOP_FLAVOR_METADATA_KEY]: flavor.flavor },
    // The updater accepts only its own app's files (updateFilesBelongToFlavor).
    artifactName: `${flavor.artifactPrefix}\${version}-\${arch}.\${ext}`,
    directories: {
      buildResources: "apps/desktop/resources",
    },
    files: DESKTOP_BUILD_FILES,
    asarUnpack: ["apps/server/dist/resource-monitor/**"],
    extraResources: [
      {
        from: `apps/desktop/resources/ryco-computer-use-helper${platform === "win" ? ".exe" : ""}`,
        to: `ryco-computer-use-helper${platform === "win" ? ".exe" : ""}`,
      },
      { from: "apps/desktop/resources/browser-extension", to: "browser-extension" },
      { from: "apps/desktop/resources/computer-use-licenses", to: "computer-use-licenses" },
    ],
  };
  if (signed || localSigningIdentity) buildConfig.forceCodeSigning = true;
  const updateChannel = resolveDesktopUpdateChannel(version);
  const publishConfig = resolveGitHubPublishConfig(updateChannel);
  if (publishConfig) {
    buildConfig.publish = [publishConfig];
  } else if (mockUpdates) {
    buildConfig.publish = [
      {
        provider: "generic",
        url: resolveMockUpdateServerUrl(mockUpdateServerPort),
      },
    ];
  }

  if (platform === "mac") {
    buildConfig.protocols = [
      {
        name: "Ryco Hosted Authorization",
        schemes: [updateChannel === "nightly" ? "ryco-preview" : "ryco"],
      },
    ];
    buildConfig.extraResources = [
      ...(buildConfig.extraResources as ReadonlyArray<unknown>),
      { from: "apps/desktop/resources/ryco-computer-ui-helper", to: "ryco-computer-ui-helper" },
      { from: "apps/desktop/resources/cua-driver", to: "cua-driver" },
      { from: "docs/licenses/synara-computer-use.txt", to: "computer-use-licenses/synara.txt" },
      {
        from: "apps/desktop/resources/ryco-desktop-security-helper",
        to: "ryco-desktop-security-helper",
      },
      {
        from: "apps/desktop/resources/ryco-desktop-speech-helper",
        to: "ryco-desktop-speech-helper",
      },
      { from: "apps/desktop/resources/ryco-window-material.node", to: "ryco-window-material.node" },
      ...(macAssetCatalog
        ? [{ from: `apps/desktop/resources/${MAC_ASSET_CATALOG_NAME}`, to: MAC_ASSET_CATALOG_NAME }]
        : []),
      {
        from: "apps/server/dist/device-helper",
        to: "device-helper",
      },
    ];
    const computerUseHelper = resolveComputerUseHelperIdentity(version, nightlyIdentity);
    // Its own signed bundle: osx-sign signs nested apps inside out with Ryco's identity, so the
    // helper keeps a stable Developer ID identity (and its macOS grants) across updates.
    buildConfig.extraFiles = [
      {
        from: `${COMPUTER_USE_HELPER_STAGE_DIR}/${computerUseHelper.name}.app`,
        to: `${COMPUTER_USE_HELPER_CONTENTS_DIRECTORY}/${computerUseHelper.name}.app`,
      },
    ];
    buildConfig.mac = {
      target: target === "dmg" ? [target, "zip"] : [target],
      minimumSystemVersion: "13.0",
      icon: "icon.icns",
      extendInfo: {
        // The asset catalog's icon wins over icon.icns wherever macOS reads catalogs.
        ...(macAssetCatalog ? { CFBundleIconName: MAC_APP_ICON_NAME } : {}),
        NSMicrophoneUsageDescription: MAC_MICROPHONE_USAGE_DESCRIPTION,
        NSLocalNetworkUsageDescription: MAC_LOCAL_NETWORK_USAGE_DESCRIPTION,
        NSBonjourServices: ["_ryco._tcp"],
      },
      category: "public.app-category.developer-tools",
      // A renamed Electron bundle's linker signature does not bind Ryco's Info.plist.
      // Even non-notarized builds need a complete signature for macOS TCC attribution.
      ...(!signed
        ? {
            identity: localSigningIdentity ?? "-",
            hardenedRuntime: false,
            ...(localSigningIdentity
              ? {
                  type: "development",
                  notarize: false,
                  timestamp: "none",
                  sign: fileURLToPath(
                    new URL("../apps/desktop/scripts/mac-local-sign.cjs", import.meta.url),
                  ),
                }
              : {}),
          }
        : {}),
      strictVerify: true,
      // @electron/osx-sign runs codesign on every file that looks binary, and
      // Chromium's .pak resources (one locale.pak per language and gender
      // variant, each reached again through the framework's Versions/Current
      // symlinks) were 669 of 771 codesign calls, about 2.5 minutes of a
      // release. They are data, not code: the framework's own signature seals
      // them through its CodeResources, so they need no signature of their own.
      signIgnore: ["\\.pak$"],
      binaries: [
        "Contents/Resources/ryco-computer-ui-helper",
        "Contents/Resources/cua-driver/cua-driver",
        "Contents/Resources/cua-driver/cua-observer",
        "Contents/Resources/ryco-computer-use-helper",
        "Contents/Resources/ryco-desktop-security-helper",
        "Contents/Resources/ryco-desktop-speech-helper",
        "Contents/Resources/ryco-window-material.node",
      ],
    };
    if (macUnsignedInstallAssets) {
      buildConfig.dmg = {
        window: {
          width: 560,
          height: 430,
        },
        contents: [
          {
            x: 140,
            y: 155,
            type: "file",
          },
          {
            x: 420,
            y: 155,
            type: "link",
            path: "/Applications",
          },
          {
            x: 140,
            y: 320,
            type: "file",
            path: macUnsignedInstallAssets.installHelperDmgPath,
            name: MAC_UNSIGNED_INSTALL_HELPER_NAME,
          },
          {
            x: 420,
            y: 320,
            type: "file",
            path: macUnsignedInstallAssets.readmeDmgPath,
            name: MAC_UNSIGNED_README_NAME,
          },
        ],
        iconSize: 80,
        iconTextSize: 12,
      };
    }
  }

  if (platform === "linux") {
    buildConfig.linux = {
      target: [target],
      executableName: flavor.linuxName,
      icon: "icons",
      category: "Development",
      desktop: {
        entry: {
          StartupWMClass: flavor.linuxName,
        },
      },
    };
  }

  if (platform === "win") {
    buildConfig.npmRebuild = false;
    buildConfig.extraResources = [
      ...(buildConfig.extraResources as ReadonlyArray<unknown>),
      ...WINDOWS_HELPERS.map((helper) => ({
        from: `apps/desktop/resources/${helper}`,
        to: helper,
      })),
    ];
    buildConfig.nsis = { include: `apps/desktop/resources/${WINDOWS_INSTALLER_SCRIPT}` };
    const winConfig: Record<string, unknown> = {
      target: [target],
      icon: "icon.ico",
    };
    if (signed) {
      // Prefer Azure Trusted Signing when its credentials are present. Otherwise
      // fall back to a traditional certificate that electron-builder signs with
      // natively via CSC_LINK/CSC_KEY_PASSWORD (for example a self-signed .pfx).
      // Signing inside electron-builder keeps the NSIS installer, the inner
      // executables, and the electron-updater blockmap/latest.yml mutually
      // consistent, which a post-build signtool step would not.
      // Effect.option (not Config.option) so that both "env unset" and
      // "env set but empty" are treated as absent. Config.option only maps
      // missing-env failures; SchemaError from Config.NonEmptyString still
      // propagates and would abort the build.
      const azureSignOptions = yield* Effect.option(AzureTrustedSigningOptionsConfig);
      if (Option.isSome(azureSignOptions)) {
        winConfig.azureSignOptions = azureSignOptions.value;
        yield* Effect.log("[desktop-artifact] Windows signing: Azure Trusted Signing.");
      } else {
        // Force /fd sha256 (and /td sha256) on signtool. The Windows 11 SDK
        // 10.0.26100 signtool.exe rejects invocations without an explicit
        // /fd flag, so leaving this at electron-builder's default causes
        // "SignTool Error: No file digest algorithm specified" on modern
        // runners. SHA-1 signing is deprecated, so single-signing SHA-256
        // is both correct and required. electron-builder 26 moved these
        // options under win.signtoolOptions (not on win directly) and they
        // cannot be combined with azureSignOptions.
        winConfig.signtoolOptions = {
          signingHashAlgorithms: ["sha256"],
        };
        yield* Effect.log(
          "[desktop-artifact] Windows signing: certificate from CSC_LINK/CSC_KEY_PASSWORD.",
        );
      }
    } else {
      winConfig.signAndEditExecutable = false;
    }
    buildConfig.win = winConfig;
  }

  return buildConfig;
});

const assertPlatformBuildResources = Effect.fn("assertPlatformBuildResources")(function* (
  platform: typeof BuildPlatform.Type,
  stageResourcesDir: string,
  iconAssets: DesktopBuildIconAssets,
  verbose: boolean,
) {
  yield* pruneForeignAppIconVariants(stageResourcesDir, platform);
  if (platform === "mac") {
    yield* stageMacIcons(
      stageResourcesDir,
      iconAssets.macIconPng,
      iconAssets.macIconset,
      iconAssets.macAssetCatalog,
      verbose,
    );
    return;
  }

  if (platform === "linux") {
    yield* stageLinuxIcons(stageResourcesDir, iconAssets.linuxIconPng, verbose);
    return;
  }

  if (platform === "win") {
    yield* stageWindowsIcons(stageResourcesDir, iconAssets.windowsIconIco);
  }
});

const stageWebBrandAssets = Effect.fn("stageWebBrandAssets")(function* (input: {
  readonly repoRoot: string;
  readonly stageServerDir: string;
  readonly brand: WebAssetBrand;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* Effect.forEach(
    resolveWebIconOverrides(input.brand, "dist/client"),
    (override) =>
      fs.copyFile(
        path.join(input.repoRoot, override.sourceRelativePath),
        path.join(input.stageServerDir, override.targetRelativePath),
      ),
    { concurrency: "unbounded", discard: true },
  );
});

const buildDesktopArtifact = Effect.fn("buildDesktopArtifact")(function* (
  options: ResolvedBuildOptions,
) {
  const repoRoot = yield* RepoRoot;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;

  const platformConfig = PLATFORM_CONFIG[options.platform];
  if (!platformConfig) {
    return yield* new BuildScriptError({
      message: `Unsupported platform '${options.platform}'.`,
    });
  }

  const electronVersion = desktopPackageJson.dependencies.electron;

  const serverDependencies = serverPackageJson.dependencies;
  if (!serverDependencies || Object.keys(serverDependencies).length === 0) {
    return yield* new BuildScriptError({
      message: "Could not resolve production dependencies from apps/server/package.json.",
    });
  }

  const resolvedOverrides = yield* Effect.try({
    try: () =>
      resolveCatalogOverrides(
        rootPackageJson.overrides,
        rootPackageJson.workspaces.catalog,
        "apps/desktop",
      ),
    catch: (cause) =>
      new BuildScriptError({
        message: "Could not resolve overrides from package.json.",
        cause,
      }),
  });

  const resolvedServerDependencies = yield* Effect.try({
    try: () =>
      resolveCatalogDependencies(
        serverDependencies,
        rootPackageJson.workspaces.catalog,
        "apps/server",
      ),
    catch: (cause) =>
      new BuildScriptError({
        message: "Could not resolve production dependencies from apps/server/package.json.",
        cause,
      }),
  });
  const resolvedDesktopRuntimeDependencies = yield* Effect.try({
    try: () =>
      resolveDesktopRuntimeDependencies(
        desktopPackageJson.dependencies,
        rootPackageJson.workspaces.catalog,
      ),
    catch: (cause) =>
      new BuildScriptError({
        message: "Could not resolve desktop runtime dependencies from apps/desktop/package.json.",
        cause,
      }),
  });
  const stageDependencies = {
    ...resolvedServerDependencies,
    ...resolvedDesktopRuntimeDependencies,
  };
  const stagePatchedDependencies = createStagePatchedDependencies(
    rootPackageJson.patchedDependencies ?? {},
    stageDependencies,
  );

  const appVersion = options.version ?? serverPackageJson.version;
  // Read only for a nightly: a stray value never fails a stable release.
  const nightlyIdentity = isNightlyVersion(appVersion)
    ? resolveDesktopNightlyIdentityMode(readEnv("RYCO_DESKTOP_NIGHTLY_IDENTITY"))
    : "legacy";
  const buildFlavor = resolveDesktopBuildFlavor(appVersion, nightlyIdentity);
  const iconAssets = resolveDesktopBuildIconAssets(appVersion);
  const webAssetBrand = resolveDesktopWebAssetBrand(appVersion);
  const productName = resolveDesktopProductName(appVersion, nightlyIdentity);
  const commitHash = yield* resolveGitCommitHash(repoRoot);
  const mkdir = options.keepStage ? fs.makeTempDirectory : fs.makeTempDirectoryScoped;
  const stageRoot = yield* mkdir({
    prefix: `ryco-desktop-${options.platform}-stage-`,
  });

  const stageAppDir = path.join(stageRoot, "app");
  const stageResourcesDir = path.join(stageAppDir, "apps/desktop/resources");
  const distDirs = {
    desktopDist: path.join(repoRoot, "apps/desktop/dist-electron"),
    desktopResources: path.join(repoRoot, "apps/desktop/resources"),
    serverDist: path.join(repoRoot, "apps/server/dist"),
  };
  const bundledClientEntry = path.join(distDirs.serverDist, "client/index.html");

  if (!options.skipBuild && !options.prebuiltJs) {
    yield* Effect.log("[desktop-artifact] Building desktop/server/web artifacts...");
    yield* runCommand(
      ChildProcess.make({
        cwd: repoRoot,
        env: { ...process.env, RYCO_DESKTOP_ARCH: options.arch },
        // Windows needs shell mode to resolve .cmd shims (e.g. bun.cmd).
        shell: process.platform === "win32",
      })`bun run build:desktop`,
      { label: "bun run build:desktop", verbose: options.verbose },
    );
  } else if (!options.skipBuild) {
    // The JS bundles (web client, server, Electron main) are platform-independent
    // and were built once elsewhere; the native helpers are not, so build those
    // here exactly as `@ryco/desktop#build` would before tsdown.
    yield* Effect.log(
      "[desktop-artifact] Using prebuilt desktop/server/web bundles; building native helpers...",
    );
    yield* runCommand(
      ChildProcess.make({
        cwd: path.join(repoRoot, "apps/desktop"),
        env: { ...process.env, RYCO_DESKTOP_ARCH: options.arch },
        // Windows needs shell mode to resolve .cmd shims (e.g. bun.cmd).
        shell: process.platform === "win32",
      })`bun run build:native`,
      { label: "bun run build:native", verbose: options.verbose },
    );
  }

  if (!options.skipBuild) {
    const monitorPlatform =
      options.platform === "mac" ? "darwin" : options.platform === "win" ? "win32" : "linux";
    yield* runCommand(
      ChildProcess.make(
        process.execPath,
        [path.join(repoRoot, "scripts/build-resource-monitor.ts"), options.arch, monitorPlatform],
        { cwd: repoRoot, stdout: "inherit", stderr: "inherit" },
      ),
      { label: "Build target resource monitor", verbose: options.verbose },
    );
  }

  for (const [label, dir] of Object.entries(distDirs)) {
    if (!(yield* fs.exists(dir))) {
      return yield* new BuildScriptError({
        message: `Missing ${label} at ${dir}. Run 'bun run build:desktop' first.`,
      });
    }
  }

  if (!(yield* fs.exists(bundledClientEntry))) {
    return yield* new BuildScriptError({
      message: `Missing bundled server client at ${bundledClientEntry}. Run 'bun run build:desktop' first.`,
    });
  }

  yield* validateBundledClientAssets(path.dirname(bundledClientEntry));

  yield* fs.makeDirectory(path.join(stageAppDir, "apps/desktop"), { recursive: true });
  yield* fs.makeDirectory(path.join(stageAppDir, "apps/server"), { recursive: true });

  yield* Effect.log("[desktop-artifact] Staging release app...");
  yield* fs.copy(distDirs.desktopDist, path.join(stageAppDir, "apps/desktop/dist-electron"));
  yield* fs.copy(distDirs.desktopResources, stageResourcesDir);
  const stageServerDir = path.join(stageAppDir, "apps/server");
  const stageServerDistDir = path.join(stageServerDir, "dist");
  yield* fs.copy(distDirs.serverDist, stageServerDistDir);
  yield* stageWebBrandAssets({
    repoRoot,
    stageServerDir,
    brand: webAssetBrand,
  });
  yield* validateBundledClientAssets(path.join(stageServerDistDir, "client"));

  yield* assertPlatformBuildResources(
    options.platform,
    stageResourcesDir,
    {
      macIconPng: path.join(repoRoot, iconAssets.macIconPng),
      macIconset: iconAssets.macIconset ? path.join(repoRoot, iconAssets.macIconset) : undefined,
      macAssetCatalog: iconAssets.macAssetCatalog
        ? path.join(repoRoot, iconAssets.macAssetCatalog)
        : undefined,
      linuxIconPng: path.join(repoRoot, iconAssets.linuxIconPng),
      windowsIconIco: path.join(repoRoot, iconAssets.windowsIconIco),
    },
    options.verbose,
  );
  if (options.platform === "mac") {
    const helper = resolveComputerUseHelperIdentity(appVersion, nightlyIdentity);
    const helperExecutable = path.join(stageResourcesDir, "ryco-computer-use-app");
    if (!(yield* fs.exists(helperExecutable))) {
      return yield* new BuildScriptError({
        message: `Missing Ryco Computer Use at ${helperExecutable}. Run 'bun run build:desktop' first.`,
      });
    }
    yield* runCommand(
      ChildProcess.make(
        process.execPath,
        [
          path.join(repoRoot, "apps/desktop/scripts/build-computer-use-app.mjs"),
          "assemble",
          "--executable",
          helperExecutable,
          "--output-directory",
          path.join(stageAppDir, COMPUTER_USE_HELPER_STAGE_DIR),
          "--name",
          helper.name,
          "--bundle-id",
          helper.bundleId,
          "--version",
          appVersion,
          "--icon",
          path.join(stageResourcesDir, "icon.icns"),
          // electron-builder signs it with the release identity.
          "--no-sign",
        ],
        { cwd: repoRoot, stdout: "inherit", stderr: "inherit" },
      ),
      { label: "Assemble Ryco Computer Use", verbose: options.verbose },
    );
  }
  const macUnsignedInstallAssets =
    options.platform === "mac" && !options.signed
      ? resolveMacUnsignedInstallAssetPaths(stageResourcesDir, path)
      : undefined;
  if (macUnsignedInstallAssets) {
    yield* stageMacUnsignedInstallAssets(macUnsignedInstallAssets, productName);
  }

  // electron-builder is filtering out stageResourcesDir directory in the AppImage for production
  yield* fs.copy(stageResourcesDir, path.join(stageAppDir, "apps/desktop/prod-resources"));

  const localSigningIdentity =
    options.platform === "mac" && !options.signed ? findLocalMacSigningIdentity() : undefined;
  if (localSigningIdentity)
    yield* Effect.log(
      "[desktop-artifact] Using the existing local development identity; notarization is not requested.",
    );
  const stagePackageJson: StagePackageJson = {
    // Also names electron-updater's cache directory (`<name>-updater`), one per app.
    name: buildFlavor === "nightly" ? "ryco-nightly" : "ryco",
    version: appVersion,
    buildVersion: appVersion,
    rycoCommitHash: commitHash,
    private: true,
    description: "Ryco desktop build",
    author: "Ryco",
    main: "apps/desktop/dist-electron/main.cjs",
    build: yield* createBuildConfig(
      options.platform,
      options.target,
      appVersion,
      options.signed,
      options.mockUpdates,
      options.mockUpdateServerPort,
      macUnsignedInstallAssets,
      localSigningIdentity,
      nightlyIdentity,
    ),
    dependencies: stageDependencies,
    devDependencies: {
      electron: electronVersion,
    },
    overrides: resolvedOverrides,
    ...(stagePatchedDependencies ? { patchedDependencies: stagePatchedDependencies } : {}),
  };

  const stagePackageJsonString = yield* encodeJsonString(stagePackageJson);
  yield* fs.writeFileString(path.join(stageAppDir, "package.json"), `${stagePackageJsonString}\n`);

  if (stagePatchedDependencies) {
    yield* fs.copy(path.join(repoRoot, "patches"), path.join(stageAppDir, "patches"));
  }

  yield* Effect.log("[desktop-artifact] Installing staged production dependencies...");
  yield* runCommand(
    ChildProcess.make({
      cwd: stageAppDir,
      // Windows needs shell mode to resolve .cmd shims (e.g. bun.cmd).
      shell: process.platform === "win32",
    })`bun install --production`,
    { label: "bun install --production", verbose: options.verbose },
  );
  yield* pruneExternalizedDesktopDependencies(stageAppDir);
  const runtimeImportCount = yield* Effect.try({
    try: () => validateStagedRuntimeDependencies(stageAppDir),
    catch: (cause) =>
      new BuildScriptError({ message: "Staged runtime dependency validation failed.", cause }),
  });
  yield* Effect.log(
    `[desktop-artifact] Validated ${runtimeImportCount} staged runtime import references.`,
  );

  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
  };
  for (const [key, value] of Object.entries(buildEnv)) {
    if (value === "") {
      delete buildEnv[key];
    }
  }
  if (!options.signed) {
    buildEnv.CSC_IDENTITY_AUTO_DISCOVERY = "false";
    delete buildEnv.CSC_LINK;
    delete buildEnv.CSC_KEY_PASSWORD;
    delete buildEnv.APPLE_API_KEY;
    delete buildEnv.APPLE_API_KEY_ID;
    delete buildEnv.APPLE_API_ISSUER;
  }

  if (process.platform === "win32") {
    const python = yield* resolvePythonForNodeGyp();
    if (python) {
      buildEnv.PYTHON = python;
      buildEnv.npm_config_python = python;
    }
    buildEnv.npm_config_msvs_version = buildEnv.npm_config_msvs_version ?? "2022";
    buildEnv.GYP_MSVS_VERSION = buildEnv.GYP_MSVS_VERSION ?? "2022";
  }
  buildEnv.DEBUG = resolveElectronBuilderDebugEnv(buildEnv.DEBUG, options.verbose);

  yield* Effect.log(
    `[desktop-artifact] Building ${options.platform}/${options.target} (arch=${options.arch}, version=${appVersion})...`,
  );
  const electronBuilderInvocation = createElectronBuilderInvocation({
    desktopWorkspaceDir: path.join(repoRoot, "apps/desktop"),
    stageAppDir,
    platformFlag: platformConfig.cliFlag,
    arch: options.arch,
  });
  yield* runCommand(
    ChildProcess.make(electronBuilderInvocation.command, electronBuilderInvocation.args, {
      cwd: electronBuilderInvocation.cwd,
      env: buildEnv,
      // Windows needs shell mode to resolve .cmd shims.
      shell: process.platform === "win32",
    }),
    {
      label: electronBuilderInvocation.label,
      verbose: options.verbose,
    },
  );

  const stageDistDir = path.join(stageAppDir, "dist");
  // Native addons may only become available after electron-builder's rebuild step.
  // Presence is distinct from loading them under the target Electron ABI.
  yield* Effect.try({
    try: () =>
      validateStagedNativePayloads(
        stageAppDir,
        options.platform === "mac" ? "darwin" : options.platform === "win" ? "win32" : "linux",
        options.arch,
      ),
    catch: (cause) =>
      new BuildScriptError({ message: "Staged native payload validation failed.", cause }),
  });
  yield* Effect.log(
    "[desktop-artifact] Staged native payload presence validated; target runtime loadability is not asserted.",
  );
  if (!(yield* fs.exists(stageDistDir))) {
    return yield* new BuildScriptError({
      message: `Build completed but dist directory was not found at ${stageDistDir}`,
    });
  }

  const stageEntries = yield* fs.readDirectory(stageDistDir);
  yield* fs.makeDirectory(options.outputDir, { recursive: true });

  const copiedArtifacts: string[] = [];
  for (const entry of stageEntries) {
    const from = path.join(stageDistDir, entry);
    const stat = yield* fs.stat(from).pipe(Effect.catch(() => Effect.succeed(null)));
    if (!stat || stat.type !== "File") continue;

    const to = path.join(options.outputDir, entry);
    yield* fs.copyFile(from, to);
    copiedArtifacts.push(to);
  }

  if (copiedArtifacts.length === 0) {
    return yield* new BuildScriptError({
      message: `Build completed but no files were produced in ${stageDistDir}`,
    });
  }

  yield* Effect.log("[desktop-artifact] Done. Artifacts:").pipe(
    Effect.annotateLogs({ artifacts: copiedArtifacts }),
  );
});

const buildDesktopArtifactCli = Command.make("build-desktop-artifact", {
  platform: Flag.Literals("platform", BuildPlatform.literals).pipe(
    Flag.withDescription("Build platform (env: RYCO_DESKTOP_PLATFORM)."),
    Flag.optional,
  ),
  target: Flag.String("target").pipe(
    Flag.withDescription(
      "Artifact target, for example dmg/AppImage/nsis (env: RYCO_DESKTOP_TARGET).",
    ),
    Flag.optional,
  ),
  arch: Flag.Literals("arch", BuildArch.literals).pipe(
    Flag.withDescription(
      "Build arch: arm64 or x64 for Linux/Windows, arm64 only for macOS (env: RYCO_DESKTOP_ARCH).",
    ),
    Flag.optional,
  ),
  buildVersion: Flag.String("build-version").pipe(
    Flag.withDescription("Artifact version metadata (env: RYCO_DESKTOP_VERSION)."),
    Flag.optional,
  ),
  outputDir: Flag.String("output-dir").pipe(
    Flag.withDescription("Output directory for artifacts (env: RYCO_DESKTOP_OUTPUT_DIR)."),
    Flag.optional,
  ),
  skipBuild: Flag.Boolean("skip-build").pipe(
    Flag.withDescription(
      "Skip `bun run build:desktop` and use existing dist artifacts (env: RYCO_DESKTOP_SKIP_BUILD).",
    ),
    Flag.optional,
  ),
  prebuiltJs: Flag.Boolean("prebuilt-js").pipe(
    Flag.withDescription(
      "Use existing dist bundles but still build the native helpers and target resource monitor (env: RYCO_DESKTOP_PREBUILT_JS).",
    ),
    Flag.optional,
  ),
  keepStage: Flag.Boolean("keep-stage").pipe(
    Flag.withDescription("Keep temporary staging files (env: RYCO_DESKTOP_KEEP_STAGE)."),
    Flag.optional,
  ),
  signed: Flag.Boolean("signed").pipe(
    Flag.withDescription(
      "Enable signing/notarization discovery; Windows uses Azure Trusted Signing (env: RYCO_DESKTOP_SIGNED).",
    ),
    Flag.optional,
  ),
  verbose: Flag.Boolean("verbose").pipe(
    Flag.withDescription("Stream subprocess stdout (env: RYCO_DESKTOP_VERBOSE)."),
    Flag.optional,
  ),
  mockUpdates: Flag.Boolean("mock-updates").pipe(
    Flag.withDescription("Enable mock updates (env: RYCO_DESKTOP_MOCK_UPDATES)."),
    Flag.optional,
  ),
  mockUpdateServerPort: Flag.Int("mock-update-server-port").pipe(
    Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
    Flag.withDescription("Mock update server port (env: RYCO_DESKTOP_MOCK_UPDATE_SERVER_PORT)."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("Build a desktop artifact for Ryco."),
  Command.withHandler((input) => Effect.flatMap(resolveBuildOptions(input), buildDesktopArtifact)),
);

const cliRuntimeLayer = Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer);

if (import.meta.main) {
  Command.run(buildDesktopArtifactCli, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(cliRuntimeLayer),
    NodeRuntime.runMain,
  );
}
