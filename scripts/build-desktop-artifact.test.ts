import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ConfigProvider, Effect, Option, Stream } from "effect";

import {
  ANTHROPIC_CLAUDE_AGENT_SDK_NATIVE_PACKAGE_PATHS,
  COMMAND_OUTPUT_TAIL_LENGTH,
  COPILOT_SDK_PACKAGE_JSON_PATH,
  DESKTOP_BUILD_FILES,
  DESKTOP_BUILD_RESOURCES_RELATIVE_DIR,
  EXTERNALIZED_DESKTOP_DEPENDENCY_PATHS,
  LINUX_ICON_SIZES,
  MAC_ENTITLEMENTS_FILE_NAME,
  MAC_UNSIGNED_INSTALL_HELPER_NAME,
  MAC_UNSIGNED_README_NAME,
  PRUNED_DESKTOP_DEPENDENCY_PATHS,
  appendOutputTail,
  collectCommandStream,
  createMacUnsignedInstallReadme,
  createMacUnsignedInstallScript,
  createBuildConfig,
  resolveComputerUseHelperIdentity,
  createElectronBuilderInvocation,
  createStagePatchedDependencies,
  formatCommandFailureMessage,
  formatOutputSection,
  pruneExternalizedDesktopDependencies,
  resolveElectronBuilderDebugEnv,
  resolveBuildOptions,
  resolveDesktopBuildIconAssets,
  resolveDesktopBuildFlavor,
  resolveDesktopNightlyIdentityMode,
  resolveDesktopProductName,
  resolveDesktopUpdateChannel,
  resolveDesktopWebAssetBrand,
  resolveMacUnsignedInstallAssetPaths,
  resolveMockUpdateServerPort,
  resolveMockUpdateServerUrl,
  pruneForeignAppIconVariants,
  stageLinuxIcons,
} from "./build-desktop-artifact.ts";
import { BRAND_ASSET_PATHS } from "./lib/brand-assets.ts";

interface TurboDryRunTask {
  readonly taskId: string;
  readonly dependencies: ReadonlyArray<string>;
  readonly resolvedTaskDefinition: {
    readonly cache?: boolean;
    readonly dependsOn?: ReadonlyArray<string>;
  };
}

interface TurboDryRun {
  readonly tasks: ReadonlyArray<TurboDryRunTask>;
}

const repoRoot = path.resolve(import.meta.dirname, "..");
const encoder = new TextEncoder();

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function writeFakeImageMagickCommand(binDir: string, commandName: string, logPath: string): void {
  const commandPath = path.join(binDir, commandName);
  writeFileSync(
    commandPath,
    [
      "#!/bin/sh",
      `printf '${commandName}|%s|%s|%s|%s\\n' "$1" "$2" "$3" "$4" >> ${shellSingleQuote(logPath)}`,
      'printf "generated %s\\n" "$3" > "$4"',
      "",
    ].join("\n"),
  );
  chmodSync(commandPath, 0o755);
}

const parseTurboDryRun = (output: string): TurboDryRun => {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");

  assert.ok(start >= 0 && end > start, `Expected Turbo dry-run JSON output, received:\n${output}`);
  return JSON.parse(output.slice(start, end + 1)) as TurboDryRun;
};

const getTask = (dryRun: TurboDryRun, taskId: string): TurboDryRunTask => {
  const task = dryRun.tasks.find((candidate) => candidate.taskId === taskId);
  assert.ok(
    task,
    `Expected Turbo dry-run task ${taskId}; tasks were: ${dryRun.tasks
      .map((candidate) => candidate.taskId)
      .join(", ")}`,
  );
  return task;
};

it.layer(NodeServices.layer)("build-desktop-artifact", (it) => {
  it("keeps a bounded tail of command output", () => {
    const oversized = "a".repeat(COMMAND_OUTPUT_TAIL_LENGTH + 5);
    const tail = appendOutputTail("", oversized);

    assert.equal(tail.length, COMMAND_OUTPUT_TAIL_LENGTH);
    assert.equal(tail, oversized.slice(-COMMAND_OUTPUT_TAIL_LENGTH));
    assert.equal(appendOutputTail("old", "new"), "oldnew");
  });

  it("formats labeled command output tails for failures", () => {
    assert.equal(formatOutputSection("stdout", " \n ok \n "), "stdout tail:\nok");
    assert.equal(formatOutputSection("stderr", " \n "), undefined);

    assert.equal(
      formatCommandFailureMessage(
        1,
        {
          label:
            "bun x --no-install electron-builder --projectDir /tmp/ryco-stage/app --win --x64 --publish never",
        },
        { stdout: "stdout detail\n", stderr: "stderr detail\n" },
      ),
      [
        "Command exited with non-zero exit code (1)",
        "",
        "Command: bun x --no-install electron-builder --projectDir /tmp/ryco-stage/app --win --x64 --publish never",
        "",
        "stdout tail:",
        "stdout detail",
        "",
        "stderr tail:",
        "stderr detail",
      ].join("\n"),
    );
    assert.equal(
      formatCommandFailureMessage(2, {}, { stdout: "", stderr: "" }),
      "Command exited with non-zero exit code (2)",
    );
  });

  it.effect("captures command streams and writes through only in verbose mode", () =>
    Effect.gen(function* () {
      let written = "";
      const output = {
        write(chunk: string) {
          written += chunk;
          return true;
        },
      } as NodeJS.WriteStream;

      const nonVerbose = yield* collectCommandStream(
        Stream.make(encoder.encode("first"), encoder.encode("second")),
        output,
        false,
      );
      assert.equal(nonVerbose, "firstsecond");
      assert.equal(written, "");

      const verbose = yield* collectCommandStream(
        Stream.make(encoder.encode("third"), encoder.encode("fourth")),
        output,
        true,
      );
      assert.equal(verbose, "thirdfourth");
      assert.equal(written, "thirdfourth");
    }),
  );

  it("adds electron-builder debug namespaces only for verbose artifact builds", () => {
    assert.equal(resolveElectronBuilderDebugEnv(undefined, false), undefined);
    assert.equal(resolveElectronBuilderDebugEnv("existing", false), "existing");
    assert.equal(
      resolveElectronBuilderDebugEnv(undefined, true),
      "electron-builder,electron-builder:*,electron-osx-sign*,electron-notarize*",
    );
    assert.equal(
      resolveElectronBuilderDebugEnv("", true),
      "electron-builder,electron-builder:*,electron-osx-sign*,electron-notarize*",
    );
    assert.equal(
      resolveElectronBuilderDebugEnv("existing", true),
      "existing,electron-builder,electron-builder:*,electron-osx-sign*,electron-notarize*",
    );
  });

  it("runs electron-builder from the desktop workspace against the staged app", () => {
    const desktopWorkspaceDir = path.join(repoRoot, "apps/desktop");
    const stageAppDir = path.join(repoRoot, ".tmp", "ryco-stage", "app");
    const invocation = createElectronBuilderInvocation({
      desktopWorkspaceDir,
      stageAppDir,
      platformFlag: "--win",
      arch: "x64",
    });

    assert.equal(invocation.cwd, desktopWorkspaceDir);
    assert.equal(invocation.command, "bun");
    assert.deepStrictEqual(invocation.args, [
      "x",
      "--no-install",
      "electron-builder",
      "--projectDir",
      stageAppDir,
      "--win",
      "--x64",
      "--publish",
      "never",
    ]);
    assert.equal(
      invocation.label,
      `bun x --no-install electron-builder --projectDir ${stageAppDir} --win --x64 --publish never`,
    );
  });

  it("resolves electron-builder from the desktop workspace without installing it", () => {
    const result = spawnSync("bun", ["x", "--no-install", "electron-builder", "--version"], {
      cwd: path.join(repoRoot, "apps/desktop"),
      encoding: "utf8",
      shell: process.platform === "win32",
    });

    assert.equal(
      result.status,
      0,
      `Expected desktop electron-builder binary to resolve without install.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
    assert.equal(result.stdout.trim(), "26.15.3");
  });

  it("builds the web app before bundling it into the desktop server", () => {
    const result = spawnSync("bun", ["run", "build:desktop", "--dry=json"], {
      cwd: repoRoot,
      encoding: "utf8",
      shell: process.platform === "win32",
    });

    assert.equal(
      result.status,
      0,
      `Expected build:desktop dry-run to pass.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );

    const dryRun = parseTurboDryRun(`${result.stdout}\n${result.stderr}`);
    getTask(dryRun, "@ryco/web#build");
    getTask(dryRun, "@ryco/desktop#build");

    const serverTask = getTask(dryRun, "ryco-cli#build");
    assert.ok(serverTask.dependencies.includes("@ryco/web#build"));
    assert.ok(serverTask.resolvedTaskDefinition.dependsOn?.includes("@ryco/web#build"));
    assert.equal(serverTask.resolvedTaskDefinition.cache, false);
  });

  it("resolves the dedicated nightly updater channel from nightly versions", () => {
    assert.equal(resolveDesktopUpdateChannel("0.0.17-nightly.20260413.42"), "nightly");
    assert.equal(resolveDesktopUpdateChannel("0.0.17"), "latest");
  });

  it("switches desktop packaging product names to nightly for nightly builds", () => {
    assert.equal(resolveDesktopProductName("0.0.17"), "Ryco");
    assert.equal(resolveDesktopProductName("0.0.17-nightly.20260413.42"), "Ryco (Nightly)");
  });

  it("switches desktop packaging icons to the nightly artwork for nightly versions", () => {
    assert.deepStrictEqual(resolveDesktopBuildIconAssets("0.0.17"), {
      macIconPng: BRAND_ASSET_PATHS.productionMacIconPng,
      macIconset: BRAND_ASSET_PATHS.productionMacIconset,
      macAssetCatalog: BRAND_ASSET_PATHS.productionMacAssetCatalog,
      linuxIconPng: BRAND_ASSET_PATHS.productionLinuxIconPng,
      windowsIconIco: BRAND_ASSET_PATHS.productionWindowsIconIco,
    });

    assert.deepStrictEqual(resolveDesktopBuildIconAssets("0.0.17-nightly.20260413.42"), {
      macIconPng: BRAND_ASSET_PATHS.nightlyMacIconPng,
      macIconset: BRAND_ASSET_PATHS.nightlyMacIconset,
      macAssetCatalog: undefined,
      linuxIconPng: BRAND_ASSET_PATHS.nightlyLinuxIconPng,
      windowsIconIco: BRAND_ASSET_PATHS.nightlyWindowsIconIco,
    });
  });

  it("switches packaged web assets to nightly artwork for nightly versions", () => {
    assert.equal(resolveDesktopWebAssetBrand("0.0.17"), "production");
    assert.equal(resolveDesktopWebAssetBrand("0.0.17-nightly.20260413.42"), "nightly");
  });

  it("carries only staged dependency patch metadata into staged Bun installs", () => {
    assert.deepStrictEqual(
      createStagePatchedDependencies(
        {
          "@expo/metro-config@56.0.13": "patches/@expo%2Fmetro-config@56.0.13.patch",
          "@pierre/diffs@1.1.20": "patches/@pierre%2Fdiffs@1.1.20.patch",
          "alchemy@2.0.0-beta.49": "patches/alchemy@2.0.0-beta.49.patch",
          "effect@4.0.0-beta.106": "patches/effect@4.0.0-beta.106.patch",
        },
        {
          "@pierre/diffs": "1.1.20",
          effect: "4.0.0-beta.106",
        },
      ),
      {
        "@pierre/diffs@1.1.20": "patches/@pierre%2Fdiffs@1.1.20.patch",
        "effect@4.0.0-beta.106": "patches/effect@4.0.0-beta.106.patch",
      },
    );

    assert.equal(
      createStagePatchedDependencies(
        {
          "@expo/metro-config@56.0.13": "patches/@expo%2Fmetro-config@56.0.13.patch",
        },
        { effect: "4.0.0-beta.106" },
      ),
      undefined,
    );
  });

  it.effect("keeps only the packaged platform's alternate app icons", () =>
    Effect.gen(function* () {
      const tempRoot = mkdtempSync(path.join(tmpdir(), "ryco-app-icons-"));
      try {
        const iconsDir = path.join(tempRoot, "app-icons");
        mkdirSync(iconsDir, { recursive: true });
        const files = ["dark-macos.png", "dark-linux.png", "dark-windows.ico"];
        for (const file of files) writeFileSync(path.join(iconsDir, file), file);

        yield* pruneForeignAppIconVariants(tempRoot, "win");

        assert.deepStrictEqual(readdirSync(iconsDir), ["dark-windows.ico"]);
      } finally {
        rmSync(tempRoot, { recursive: true, force: true });
      }
    }),
  );

  it.effect("stages standard Linux AppImage icon sizes with ImageMagick", () =>
    Effect.gen(function* () {
      const tempRoot = mkdtempSync(path.join(tmpdir(), "ryco-linux-icons-"));
      const previousPath = process.env.PATH;
      try {
        const stageResourcesDir = path.join(tempRoot, "resources");
        const binDir = path.join(tempRoot, "bin");
        const sourcePng = path.join(tempRoot, "source.png");
        const logPath = path.join(tempRoot, "magick.log");
        mkdirSync(stageResourcesDir, { recursive: true });
        mkdirSync(binDir, { recursive: true });
        writeFileSync(sourcePng, "source icon\n");
        writeFakeImageMagickCommand(binDir, "magick", logPath);

        process.env.PATH = binDir;

        yield* stageLinuxIcons(stageResourcesDir, sourcePng, false);

        assert.equal(
          readFileSync(path.join(stageResourcesDir, "icon.png"), "utf8"),
          "source icon\n",
        );
        assert.deepStrictEqual(LINUX_ICON_SIZES, [16, 22, 24, 32, 48, 64, 128, 256, 512]);
        for (const iconSize of LINUX_ICON_SIZES) {
          assert.equal(
            readFileSync(
              path.join(stageResourcesDir, "icons", `${iconSize}x${iconSize}.png`),
              "utf8",
            ),
            `generated ${iconSize}x${iconSize}\n`,
          );
        }
        assert.deepStrictEqual(
          readFileSync(logPath, "utf8").trim().split("\n"),
          LINUX_ICON_SIZES.map(
            (iconSize) =>
              `magick|${sourcePng}|-resize|${iconSize}x${iconSize}|${path.join(
                stageResourcesDir,
                "icons",
                `${iconSize}x${iconSize}.png`,
              )}`,
          ),
        );
      } finally {
        process.env.PATH = previousPath;
        rmSync(tempRoot, { recursive: true, force: true });
      }
    }),
  );

  it.effect("falls back to convert when magick is unavailable for Linux icons", () =>
    Effect.gen(function* () {
      const tempRoot = mkdtempSync(path.join(tmpdir(), "ryco-linux-icons-convert-"));
      const previousPath = process.env.PATH;
      try {
        const stageResourcesDir = path.join(tempRoot, "resources");
        const binDir = path.join(tempRoot, "bin");
        const sourcePng = path.join(tempRoot, "source.png");
        const logPath = path.join(tempRoot, "convert.log");
        mkdirSync(stageResourcesDir, { recursive: true });
        mkdirSync(binDir, { recursive: true });
        writeFileSync(sourcePng, "source icon\n");
        writeFakeImageMagickCommand(binDir, "convert", logPath);

        process.env.PATH = binDir;

        yield* stageLinuxIcons(stageResourcesDir, sourcePng, false);

        assert.ok(existsSync(path.join(stageResourcesDir, "icons", "512x512.png")));
        assert.deepStrictEqual(
          readFileSync(logPath, "utf8").trim().split("\n"),
          LINUX_ICON_SIZES.map(
            (iconSize) =>
              `convert|${sourcePng}|-resize|${iconSize}x${iconSize}|${path.join(
                stageResourcesDir,
                "icons",
                `${iconSize}x${iconSize}.png`,
              )}`,
          ),
        );
      } finally {
        process.env.PATH = previousPath;
        rmSync(tempRoot, { recursive: true, force: true });
      }
    }),
  );

  it("builds Ryco Nightly only for a nightly version packaged with the separate identity", () => {
    assert.equal(resolveDesktopNightlyIdentityMode(undefined), "legacy");
    assert.equal(resolveDesktopNightlyIdentityMode(" separate "), "separate");
    assert.throws(() => resolveDesktopNightlyIdentityMode("beta"), /legacy" or "separate/);
    assert.equal(resolveDesktopBuildFlavor("0.1.37", "separate"), "stable");
    assert.equal(resolveDesktopBuildFlavor("0.1.38-nightly.20261101.4", "legacy"), "stable");
    assert.equal(resolveDesktopBuildFlavor("0.1.38-nightly.20261101.4", "separate"), "nightly");
    assert.equal(
      resolveDesktopProductName("0.1.38-nightly.20261101.4", "separate"),
      "Ryco Nightly",
    );
  });

  it.effect("gives Ryco Nightly its own app id, name, Linux identity and flavor field", () =>
    Effect.gen(function* () {
      const nightly = "0.1.38-nightly.20261101.4";
      for (const platform of ["mac", "linux", "win"] as const) {
        const config = yield* createBuildConfig(
          platform,
          platform === "mac" ? "dmg" : platform === "linux" ? "AppImage" : "nsis",
          nightly,
          false,
          false,
          undefined,
          undefined,
          undefined,
          "separate",
        );
        assert.equal(config.appId, "com.laurinfrank.ryco.nightly");
        assert.equal(config.artifactName, "Ryco-Nightly-${version}-${arch}.${ext}");
        assert.equal(config.productName, "Ryco Nightly");
        assert.deepStrictEqual(config.extraMetadata, { rycoDesktopFlavor: "nightly" });
        if (platform === "mac") {
          // Never the stable `ryco://` scheme.
          assert.deepStrictEqual(config.protocols, [
            { name: "Ryco Hosted Authorization", schemes: ["ryco-preview"] },
          ]);
        }
        if (platform === "linux") {
          const linux = config.linux as { executableName: string; desktop: unknown };
          assert.equal(linux.executableName, "ryco-nightly");
          assert.deepStrictEqual(linux.desktop, { entry: { StartupWMClass: "ryco-nightly" } });
        }
      }

      // The bridge release: a nightly version with the stable app's identity, as before the split.
      const bridge = yield* createBuildConfig(
        "mac",
        "dmg",
        nightly,
        false,
        false,
        undefined,
        undefined,
      );
      assert.equal(bridge.appId, "com.laurinfrank.ryco");
      assert.equal(bridge.productName, "Ryco (Nightly)");
      assert.deepStrictEqual(bridge.extraMetadata, { rycoDesktopFlavor: "stable" });
      assert.deepStrictEqual(bridge.protocols, [
        { name: "Ryco Hosted Authorization", schemes: ["ryco-preview"] },
      ]);

      const stable = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.1.37",
        false,
        false,
        undefined,
        undefined,
      );
      assert.equal(stable.appId, "com.laurinfrank.ryco");
      assert.equal(stable.artifactName, "Ryco-${version}-${arch}.${ext}");
      assert.deepStrictEqual(stable.extraMetadata, { rycoDesktopFlavor: "stable" });
    }),
  );

  it.effect("gives the stable Mac app its Liquid Glass icon from the asset catalog", () =>
    Effect.gen(function* () {
      const catalog = { from: "apps/desktop/resources/Assets.car", to: "Assets.car" };
      const stable = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.1.47",
        false,
        false,
        undefined,
        undefined,
      );
      const mac = stable.mac as { readonly icon: string; readonly extendInfo?: unknown };
      assert.equal(mac.icon, "icon.icns");
      assert.deepStrictEqual(mac.extendInfo, {
        CFBundleIconName: "AppIcon",
        NSMicrophoneUsageDescription: "Ryco uses the microphone when you dictate into a message.",
        NSLocalNetworkUsageDescription:
          "Ryco finds your other computers on this network and connects to them directly.",
        NSBonjourServices: ["_ryco._tcp"],
      });
      assert.deepInclude(stable.extraResources as ReadonlyArray<unknown>, catalog);
      assert.ok(DESKTOP_BUILD_FILES.includes("!apps/desktop/resources/Assets.car"));

      // Nightly keeps its own artwork, which has no catalog.
      const nightly = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.1.47-nightly.20261111.1",
        false,
        false,
        undefined,
        undefined,
      );
      // Only the icon name goes; dictation still explains the microphone.
      assert.deepStrictEqual((nightly.mac as { readonly extendInfo?: unknown }).extendInfo, {
        NSMicrophoneUsageDescription: "Ryco uses the microphone when you dictate into a message.",
        NSLocalNetworkUsageDescription:
          "Ryco finds your other computers on this network and connects to them directly.",
        NSBonjourServices: ["_ryco._tcp"],
      });
      assert.notDeepInclude(nightly.extraResources as ReadonlyArray<unknown>, catalog);
    }),
  );

  it.effect("ships Ryco Computer Use as its own flavor-named bundle in Contents/Helpers", () =>
    Effect.gen(function* () {
      const stable = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.1.37",
        true,
        false,
        undefined,
        undefined,
      );
      assert.deepStrictEqual(stable.extraFiles, [
        {
          from: "apps/desktop/computer-use-app/Ryco Computer Use.app",
          to: "Helpers/Ryco Computer Use.app",
        },
      ]);
      // The bundle is sealed by osx-sign as nested code, never packed into app.asar.
      assert.ok(DESKTOP_BUILD_FILES.includes("!apps/desktop/computer-use-app/**"));
      const nightly = "0.1.38-nightly.20261101.4";
      assert.deepStrictEqual(resolveComputerUseHelperIdentity(nightly, "separate"), {
        name: "Ryco Nightly Computer Use",
        bundleId: "com.laurinfrank.ryco.nightly.computer-use",
      });
      assert.deepStrictEqual(resolveComputerUseHelperIdentity("0.1.37"), {
        name: "Ryco Computer Use",
        bundleId: "com.laurinfrank.ryco.computer-use",
      });
      const linux = yield* createBuildConfig(
        "linux",
        "AppImage",
        "0.1.37",
        false,
        false,
        undefined,
        undefined,
      );
      assert.equal(linux.extraFiles, undefined);
    }),
  );

  it.effect("points Linux electron-builder config at the generated icon directory", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "linux",
        "AppImage",
        "0.1.1",
        false,
        false,
        undefined,
        undefined,
      );

      assert.deepStrictEqual(config.linux, {
        target: ["AppImage"],
        executableName: "ryco",
        icon: "icons",
        category: "Development",
        desktop: {
          entry: {
            StartupWMClass: "ryco",
          },
        },
      });
    }),
  );

  it.effect("disables Windows signing when unsigned desktop artifacts are requested", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "win",
        "nsis",
        "0.1.1",
        false,
        false,
        undefined,
        undefined,
      );

      assert.deepStrictEqual(config.win, {
        target: ["nsis"],
        icon: "icon.ico",
        signAndEditExecutable: false,
      });
      assert.equal(config.npmRebuild, false);
      assert.deepStrictEqual(config.extraResources, [
        {
          from: "apps/desktop/resources/ryco-computer-use-helper.exe",
          to: "ryco-computer-use-helper.exe",
        },
        { from: "apps/desktop/resources/browser-extension", to: "browser-extension" },
        { from: "apps/desktop/resources/computer-use-licenses", to: "computer-use-licenses" },
        {
          from: "apps/desktop/resources/ryco-desktop-security-helper.exe",
          to: "ryco-desktop-security-helper.exe",
        },
        {
          from: "apps/desktop/resources/ryco-windows-firewall.exe",
          to: "ryco-windows-firewall.exe",
        },
      ]);
      assert.deepStrictEqual(config.nsis, {
        include: "apps/desktop/resources/windows-installer.nsh",
      });
    }),
  );
  it.effect(
    "signs non-notarized macOS bundles locally and explicitly includes native helpers",
    () =>
      Effect.gen(function* () {
        const config = yield* createBuildConfig(
          "mac",
          "dmg",
          "0.1.1",
          false,
          false,
          undefined,
          undefined,
        );
        assert.deepStrictEqual(config.mac, {
          target: ["dmg", "zip"],
          minimumSystemVersion: "13.0",
          icon: "icon.icns",
          extendInfo: {
            CFBundleIconName: "AppIcon",
            NSMicrophoneUsageDescription:
              "Ryco uses the microphone when you dictate into a message.",
            NSLocalNetworkUsageDescription:
              "Ryco finds your other computers on this network and connects to them directly.",
            NSBonjourServices: ["_ryco._tcp"],
          },
          category: "public.app-category.developer-tools",
          identity: "-",
          hardenedRuntime: false,
          strictVerify: true,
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
        });
        const signed = yield* createBuildConfig(
          "mac",
          "zip",
          "0.1.1",
          true,
          false,
          undefined,
          undefined,
        );
        assert.equal((signed.mac as Record<string, unknown>).identity, undefined);
        const signIgnore = (signed.mac as { signIgnore: string[] }).signIgnore.map(
          (pattern) => new RegExp(pattern),
        );
        const skipped = (file: string) => signIgnore.some((pattern) => pattern.test(file));
        assert.isTrue(
          skipped(
            "Ryco.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/de.lproj/locale.pak",
          ),
        );
        assert.isFalse(
          skipped(
            "Ryco.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework",
          ),
        );
        assert.isFalse(skipped("Ryco.app/Contents/Resources/ryco-window-material.node"));
        assert.equal((signed.mac as Record<string, unknown>).hardenedRuntime, undefined);
        assert.equal(signed.forceCodeSigning, true);
      }),
  );

  it.effect(
    "uses free local signing without enabling notarization or changing distribution signing",
    () =>
      Effect.gen(function* () {
        const identity = "A".repeat(40);
        const local = yield* createBuildConfig(
          "mac",
          "zip",
          "0.1.1",
          false,
          false,
          undefined,
          undefined,
          identity,
        );
        assert.equal(local.forceCodeSigning, true);
        assert.deepStrictEqual(
          {
            identity: (local.mac as Record<string, unknown>).identity,
            type: (local.mac as Record<string, unknown>).type,
            notarize: (local.mac as Record<string, unknown>).notarize,
          },
          { identity, type: "development", notarize: false },
        );
        const distribution = yield* createBuildConfig(
          "mac",
          "zip",
          "0.1.1",
          true,
          false,
          undefined,
          undefined,
          identity,
        );
        assert.equal((distribution.mac as Record<string, unknown>).identity, undefined);
      }),
  );
  it.effect("uses electron-builder 26 signtoolOptions for certificate-based Windows signing", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "win",
        "nsis",
        "0.1.1",
        true,
        false,
        undefined,
        undefined,
      );

      assert.deepStrictEqual(config.win, {
        target: ["nsis"],
        icon: "icon.ico",
        signtoolOptions: {
          signingHashAlgorithms: ["sha256"],
        },
      });
    }),
  );

  it.effect("uses Azure Trusted Signing options without signtoolOptions on Windows", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "win",
        "nsis",
        "0.1.1",
        true,
        false,
        undefined,
        undefined,
      ).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                AZURE_TRUSTED_SIGNING_PUBLISHER_NAME: "Example Publisher",
                AZURE_TRUSTED_SIGNING_ENDPOINT: "https://example.eus.codesigning.azure.net/",
                AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME: "ExampleProfile",
                AZURE_TRUSTED_SIGNING_ACCOUNT_NAME: "ExampleAccount",
              },
            }),
          ),
        ),
      );

      assert.deepStrictEqual(config.win, {
        target: ["nsis"],
        icon: "icon.ico",
        azureSignOptions: {
          publisherName: "Example Publisher",
          endpoint: "https://example.eus.codesigning.azure.net/",
          certificateProfileName: "ExampleProfile",
          codeSigningAccountName: "ExampleAccount",
          fileDigest: "SHA256",
          timestampDigest: "SHA256",
          timestampRfc3161: "http://timestamp.acs.microsoft.com",
        },
      });
    }),
  );

  it("excludes the bundled GitHub Copilot CLI from desktop artifacts", () => {
    assert.deepStrictEqual(DESKTOP_BUILD_FILES, [
      "**/*",
      "!apps/desktop/computer-use-app/**",
      "!apps/desktop/resources/ryco-computer-use-app",
      "!apps/desktop/prod-resources/ryco-computer-use-app",
      "!apps/desktop/resources/ryco-desktop-security-helper",
      "!apps/desktop/prod-resources/ryco-desktop-security-helper",
      "!apps/desktop/resources/ryco-desktop-security-helper.exe",
      "!apps/desktop/prod-resources/ryco-desktop-security-helper.exe",
      "!apps/desktop/resources/ryco-windows-firewall.exe",
      "!apps/desktop/prod-resources/ryco-windows-firewall.exe",
      "!apps/desktop/resources/windows-installer.nsh",
      "!apps/desktop/prod-resources/windows-installer.nsh",
      "!apps/desktop/resources/ryco-desktop-speech-helper",
      "!apps/desktop/prod-resources/ryco-desktop-speech-helper",
      "!apps/desktop/resources/entitlements.mac.plist",
      "!apps/desktop/prod-resources/entitlements.mac.plist",
      "!apps/desktop/resources/ryco-window-material.node",
      "!apps/desktop/resources/Assets.car",
      "!apps/desktop/prod-resources/Assets.car",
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
    ]);
    assert.deepStrictEqual(EXTERNALIZED_DESKTOP_DEPENDENCY_PATHS, [
      "node_modules/@github/copilot",
      "node_modules/@github/copilot-darwin-arm64",
      "node_modules/@github/copilot-darwin-x64",
      "node_modules/@github/copilot-linux-arm64",
      "node_modules/@github/copilot-linux-x64",
      "node_modules/@github/copilot-win32-arm64",
      "node_modules/@github/copilot-win32-x64",
    ]);
    assert.deepStrictEqual(ANTHROPIC_CLAUDE_AGENT_SDK_NATIVE_PACKAGE_PATHS, [
      "node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64",
      "node_modules/@anthropic-ai/claude-agent-sdk-darwin-x64",
      "node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64",
      "node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64-musl",
      "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64",
      "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64-musl",
      "node_modules/@anthropic-ai/claude-agent-sdk-win32-arm64",
      "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64",
    ]);
    assert.deepStrictEqual(PRUNED_DESKTOP_DEPENDENCY_PATHS, [
      ...EXTERNALIZED_DESKTOP_DEPENDENCY_PATHS,
      ...ANTHROPIC_CLAUDE_AGENT_SDK_NATIVE_PACKAGE_PATHS,
    ]);
    assert.equal(COPILOT_SDK_PACKAGE_JSON_PATH, "node_modules/@github/copilot-sdk/package.json");
  });

  it("signs the Mac app with electron-builder's entitlements plus the microphone", () => {
    // electron-builder reads this file by name from buildResources for the app bundle.
    const plist = readFileSync(
      new URL(
        `../${DESKTOP_BUILD_RESOURCES_RELATIVE_DIR}/${MAC_ENTITLEMENTS_FILE_NAME}`,
        import.meta.url,
      ),
      "utf8",
    );
    const keys = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]);
    assert.deepStrictEqual(keys, [
      "com.apple.security.cs.allow-jit",
      "com.apple.security.cs.allow-unsigned-executable-memory",
      "com.apple.security.cs.disable-library-validation",
      "com.apple.security.device.audio-input",
    ]);
  });

  it.effect("packages the macOS security helper outside the app archive", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.1.1",
        true,
        false,
        undefined,
        undefined,
      );

      assert.deepStrictEqual(config.extraResources, [
        { from: "apps/desktop/resources/ryco-computer-use-helper", to: "ryco-computer-use-helper" },
        { from: "apps/desktop/resources/browser-extension", to: "browser-extension" },
        { from: "apps/desktop/resources/computer-use-licenses", to: "computer-use-licenses" },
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
        {
          from: "apps/desktop/resources/ryco-window-material.node",
          to: "ryco-window-material.node",
        },
        { from: "apps/desktop/resources/Assets.car", to: "Assets.car" },
        {
          from: "apps/server/dist/device-helper",
          to: "device-helper",
        },
      ]);
      assert.deepStrictEqual(config.protocols, [
        { name: "Ryco Hosted Authorization", schemes: ["ryco"] },
      ]);

      const nightly = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.1.1-nightly.20260812.1",
        true,
        false,
        undefined,
        undefined,
      );
      assert.deepStrictEqual(nightly.protocols, [
        { name: "Ryco Hosted Authorization", schemes: ["ryco-preview"] },
      ]);
    }),
  );

  it.effect("prunes bundled provider CLI payloads without removing JS SDKs or sharp", () =>
    Effect.gen(function* () {
      const tempRoot = mkdtempSync(path.join(tmpdir(), "ryco-desktop-prune-"));
      try {
        const stageAppDir = path.join(tempRoot, "app");
        const copilotSdkPackageJson = path.join(stageAppDir, COPILOT_SDK_PACKAGE_JSON_PATH);
        const anthropicNativeDir = path.join(
          stageAppDir,
          "node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64",
        );
        const anthropicSdkDir = path.join(
          stageAppDir,
          "node_modules/@anthropic-ai/claude-agent-sdk",
        );
        const anthropicPeerSdkDir = path.join(stageAppDir, "node_modules/@anthropic-ai/sdk");
        const sharpDir = path.join(stageAppDir, "node_modules/sharp");

        for (const dir of [
          path.dirname(copilotSdkPackageJson),
          path.join(stageAppDir, "node_modules/@github/copilot"),
          anthropicNativeDir,
          anthropicSdkDir,
          anthropicPeerSdkDir,
          sharpDir,
        ]) {
          mkdirSync(dir, { recursive: true });
        }
        writeFileSync(
          copilotSdkPackageJson,
          [
            "{",
            '  "dependencies": {',
            '    "@github/copilot": "1.0.0",',
            '    "keep": "1.0.0"',
            "  }",
            "}",
            "",
          ].join("\n"),
        );
        writeFileSync(path.join(anthropicNativeDir, "claude"), "native claude binary");
        writeFileSync(path.join(anthropicSdkDir, "sdk.mjs"), "export {}");
        writeFileSync(path.join(anthropicPeerSdkDir, "index.mjs"), "export {}");
        writeFileSync(path.join(sharpDir, "index.js"), "module.exports = {}");

        yield* pruneExternalizedDesktopDependencies(stageAppDir);

        assert.equal(existsSync(path.join(stageAppDir, "node_modules/@github/copilot")), false);
        assert.equal(existsSync(anthropicNativeDir), false);
        assert.equal(existsSync(anthropicSdkDir), true);
        assert.equal(existsSync(anthropicPeerSdkDir), true);
        assert.equal(existsSync(sharpDir), true);
        const prunedCopilotSdkPackageJson = readFileSync(copilotSdkPackageJson, "utf8");
        assert.equal(prunedCopilotSdkPackageJson.includes('"@github/copilot"'), false);
        assert.equal(prunedCopilotSdkPackageJson.includes('"keep": "1.0.0"'), true);
      } finally {
        rmSync(tempRoot, { recursive: true, force: true });
      }
    }),
  );

  it("generates an unsigned macOS install helper for stable and nightly bundle names", () => {
    assert.equal(MAC_UNSIGNED_INSTALL_HELPER_NAME, "Install Ryco.command");
    assert.equal(MAC_UNSIGNED_README_NAME, "README-macOS.txt");

    const stableScript = createMacUnsignedInstallScript("Ryco");
    assert.ok(stableScript.includes("APP_NAME='Ryco.app'"));
    assert.ok(stableScript.includes("xattr -dr com.apple.quarantine"));
    assert.ok(stableScript.includes('TARGET_APP="/Applications/$APP_NAME"'));

    const nightlyScript = createMacUnsignedInstallScript("Ryco (Nightly)");
    assert.ok(nightlyScript.includes("APP_NAME='Ryco (Nightly).app'"));
    assert.ok(nightlyScript.includes('ditto "$SOURCE_APP" "$TARGET_APP"'));
  });

  it("explains the unsigned macOS install fallback without promising notarization", () => {
    const readme = createMacUnsignedInstallReadme("Ryco");
    assert.ok(readme.includes("unsigned and not notarized"));
    assert.ok(readme.includes("Developer ID signing was disabled for this build"));
    assert.ok(readme.includes("https://github.com/sak0a/ryco/releases"));
  });

  it("resolves unsigned macOS DMG assets to absolute staged files", () => {
    const stageResourcesDir = path.join(
      repoRoot,
      ".tmp",
      "ryco-stage",
      "app",
      DESKTOP_BUILD_RESOURCES_RELATIVE_DIR,
    );
    const resolved = resolveMacUnsignedInstallAssetPaths(stageResourcesDir, path);

    assert.equal(
      resolved.installHelperFilePath,
      path.join(stageResourcesDir, MAC_UNSIGNED_INSTALL_HELPER_NAME),
    );
    assert.equal(resolved.installHelperDmgPath, resolved.installHelperFilePath);
    assert.equal(resolved.readmeFilePath, path.join(stageResourcesDir, MAC_UNSIGNED_README_NAME));
    assert.equal(resolved.readmeDmgPath, resolved.readmeFilePath);
  });

  it.effect("uses electron-builder's current DMG window schema", () =>
    Effect.gen(function* () {
      const installHelperPath = "/tmp/ryco-stage/app/apps/desktop/resources/Install Ryco.command";
      const readmePath = "/tmp/ryco-stage/app/apps/desktop/resources/README-macOS.txt";
      const config = yield* createBuildConfig("mac", "dmg", "0.1.1", false, false, undefined, {
        installHelperFilePath: installHelperPath,
        readmeFilePath: readmePath,
        installHelperDmgPath: installHelperPath,
        readmeDmgPath: readmePath,
      });

      assert.deepStrictEqual(config.dmg, {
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
            path: installHelperPath,
            name: MAC_UNSIGNED_INSTALL_HELPER_NAME,
          },
          {
            x: 420,
            y: 320,
            type: "file",
            path: readmePath,
            name: MAC_UNSIGNED_README_NAME,
          },
        ],
        iconSize: 80,
        iconTextSize: 12,
      });
    }),
  );

  it("falls back to the default mock update port when the configured port is blank", () => {
    assert.equal(resolveMockUpdateServerUrl(undefined), "http://localhost:3000");
    assert.equal(resolveMockUpdateServerUrl(4123), "http://localhost:4123");
  });

  it.effect("normalizes mock update server ports from env-style strings", () =>
    Effect.gen(function* () {
      assert.equal(yield* resolveMockUpdateServerPort(undefined), undefined);
      assert.equal(yield* resolveMockUpdateServerPort(""), undefined);
      assert.equal(yield* resolveMockUpdateServerPort("   "), undefined);
      assert.equal(yield* resolveMockUpdateServerPort("4123"), 4123);
    }),
  );

  it.effect("rejects non-numeric or out-of-range mock update ports", () =>
    Effect.gen(function* () {
      const invalidPorts = ["abc", "12.5", "0", "65536"];
      for (const port of invalidPorts) {
        const exit = yield* Effect.exit(resolveMockUpdateServerPort(port));
        assert.equal(exit._tag, "Failure");
      }
    }),
  );

  it.effect("preserves explicit false boolean flags over true env defaults", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveBuildOptions({
        platform: Option.some("mac"),
        target: Option.none(),
        arch: Option.some("arm64"),
        buildVersion: Option.none(),
        outputDir: Option.some("release-test"),
        skipBuild: Option.some(false),
        prebuiltJs: Option.some(false),
        keepStage: Option.some(false),
        signed: Option.some(false),
        verbose: Option.some(false),
        mockUpdates: Option.some(false),
        mockUpdateServerPort: Option.none(),
      }).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                RYCO_DESKTOP_SKIP_BUILD: "true",
                RYCO_DESKTOP_PREBUILT_JS: "true",
                RYCO_DESKTOP_KEEP_STAGE: "true",
                RYCO_DESKTOP_SIGNED: "true",
                RYCO_DESKTOP_VERBOSE: "true",
                RYCO_DESKTOP_MOCK_UPDATES: "true",
              },
            }),
          ),
        ),
      );

      assert.equal(resolved.skipBuild, false);
      assert.equal(resolved.prebuiltJs, false);
      assert.equal(resolved.keepStage, false);
      assert.equal(resolved.signed, false);
      assert.equal(resolved.verbose, false);
      assert.equal(resolved.mockUpdates, false);
    }),
  );

  const archInput = (platform: "mac" | "linux" | "win", arch: Option.Option<"arm64" | "x64">) => ({
    platform: Option.some(platform),
    target: Option.none(),
    arch,
    buildVersion: Option.none(),
    outputDir: Option.some("release-test"),
    skipBuild: Option.none(),
    prebuiltJs: Option.none(),
    keepStage: Option.none(),
    signed: Option.none(),
    verbose: Option.none(),
    mockUpdates: Option.none(),
    mockUpdateServerPort: Option.none(),
  });
  const withEnv = (env: Record<string, string>) =>
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

  it.effect("reads the prebuilt-JS mode from the environment", () =>
    Effect.gen(function* () {
      const off = yield* resolveBuildOptions(archInput("win", Option.some("arm64"))).pipe(
        withEnv({}),
      );
      assert.equal(off.prebuiltJs, false);
      const on = yield* resolveBuildOptions(archInput("win", Option.some("arm64"))).pipe(
        withEnv({ RYCO_DESKTOP_PREBUILT_JS: "true" }),
      );
      assert.equal(on.prebuiltJs, true);
      assert.equal(on.skipBuild, false);
    }),
  );

  it.effect("builds macOS artifacts for Apple Silicon only", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveBuildOptions(archInput("mac", Option.none())).pipe(
        withEnv({}),
      );
      assert.equal(resolved.arch, "arm64");

      const intel = yield* resolveBuildOptions(archInput("mac", Option.some("x64"))).pipe(
        withEnv({}),
        Effect.flip,
      );
      assert.match(intel.message, /Apple Silicon \(arm64\) only/);

      const intelFromEnv = yield* resolveBuildOptions(archInput("mac", Option.none())).pipe(
        withEnv({ RYCO_DESKTOP_ARCH: "x64" }),
        Effect.flip,
      );
      assert.match(intelFromEnv.message, /Apple Silicon \(arm64\) only/);

      const universal = yield* Effect.exit(
        resolveBuildOptions(archInput("mac", Option.none())).pipe(
          withEnv({ RYCO_DESKTOP_ARCH: "universal" }),
        ),
      );
      assert.equal(universal._tag, "Failure");
    }),
  );

  it.effect("keeps both x64 and arm64 for Linux and Windows artifacts", () =>
    Effect.gen(function* () {
      for (const platform of ["linux", "win"] as const) {
        for (const arch of ["x64", "arm64"] as const) {
          const resolved = yield* resolveBuildOptions(archInput(platform, Option.some(arch))).pipe(
            withEnv({}),
          );
          assert.equal(resolved.arch, arch);
        }
      }
    }),
  );
});
