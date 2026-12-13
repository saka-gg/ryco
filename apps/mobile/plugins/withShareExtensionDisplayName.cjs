"use strict";

// Sets the display name and, when ios.appleTeamId is configured, the signing team of
// expo-sharing's share extension (expo-sharing leaves its team empty, so a device build
// for a paid team fails to sign). Reverse-ordered mods run after extension creation.

const fs = require("fs");
const path = require("path");
const { withDangerousMod, withXcodeProject } = require("expo/config-plugins");

const TARGET_NAME = "expo-sharing-extension";

function stripComments(section) {
  return Object.fromEntries(
    Object.entries(section ?? {}).filter(([key]) => !key.endsWith("_comment")),
  );
}

function findByName(section, name) {
  return Object.entries(stripComments(section)).find(([, value]) => value?.name === name) ?? null;
}

function escapeXml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function withDisplayNamePlist(config, displayName) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const plistPath = path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME, "Info.plist");
      if (!fs.existsSync(plistPath)) {
        throw new Error(
          `${TARGET_NAME}/Info.plist was not generated. Register withShareExtensionDisplayName before expo-sharing.`,
        );
      }
      const source = fs.readFileSync(plistPath, "utf8");
      const displayNamePattern = /(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/;
      if (!displayNamePattern.test(source)) {
        throw new Error(`Could not update CFBundleDisplayName in ${plistPath}.`);
      }
      const next = source.replace(displayNamePattern, `$1${escapeXml(displayName)}$2`);
      if (next !== source) {
        fs.writeFileSync(plistPath, next);
      }
      return cfg;
    },
  ]);
}

function withExtensionBuildSettings(config, displayName) {
  return withXcodeProject(config, (cfg) => {
    const objects = cfg.modResults.hash.project.objects;
    const targetEntry = findByName(objects.PBXNativeTarget, TARGET_NAME);
    if (!targetEntry) {
      throw new Error(
        `${TARGET_NAME} Xcode target was not generated. Register withShareExtensionDisplayName before expo-sharing.`,
      );
    }
    const target = targetEntry[1];
    const configurationList = stripComments(objects.XCConfigurationList)[
      target.buildConfigurationList
    ];
    if (!configurationList) {
      throw new Error(`Could not find build configurations for ${TARGET_NAME}.`);
    }
    const appleTeamId = cfg.ios?.appleTeamId?.trim();
    const buildConfigurations = stripComments(objects.XCBuildConfiguration);
    for (const reference of configurationList.buildConfigurations ?? []) {
      const buildConfiguration = buildConfigurations[reference.value];
      if (buildConfiguration?.buildSettings) {
        buildConfiguration.buildSettings.INFOPLIST_KEY_CFBundleDisplayName = `"${displayName}"`;
        if (appleTeamId) {
          buildConfiguration.buildSettings.DEVELOPMENT_TEAM = appleTeamId;
        }
      }
    }
    if (appleTeamId) {
      cfg.modResults.addTargetAttribute("DevelopmentTeam", appleTeamId, {
        uuid: targetEntry[0],
        pbxNativeTarget: target,
      });
    }
    return cfg;
  });
}

/**
 * Gives the share extension's group a file reference of its own for every file it
 * shares with another group. expo-sharing builds its group with the `xcode` package's
 * `addPbxGroup`, which reuses any reference with the same path: its `Info.plist` lands
 * on the notification service's reference, and Xcode 27 refuses to open a project
 * where one reference is a member of two groups.
 */
function giveShareExtensionOwnFileReferences(project) {
  const objects = project.hash.project.objects;
  const groups = stripComments(objects.PBXGroup);
  const groupEntry = Object.entries(groups).find(
    ([, group]) => group?.name === TARGET_NAME || group?.name === `"${TARGET_NAME}"`,
  );
  if (!groupEntry) {
    throw new Error(
      `${TARGET_NAME} Xcode group was not generated. Register withShareExtensionDisplayName before expo-sharing.`,
    );
  }
  const [groupId, group] = groupEntry;
  const referencedElsewhere = new Set(
    Object.entries(groups)
      .filter(([id]) => id !== groupId)
      .flatMap(([, other]) => (other?.children ?? []).map((child) => child.value)),
  );
  group.children = (group.children ?? []).map((child) => {
    const reference = objects.PBXFileReference?.[child.value];
    if (!referencedElsewhere.has(child.value) || !reference) return child;
    const uuid = project.generateUuid();
    objects.PBXFileReference[uuid] = { ...reference };
    objects.PBXFileReference[`${uuid}_comment`] = child.comment;
    return { value: uuid, comment: child.comment };
  });
  return project;
}

function withOwnFileReferences(config) {
  return withXcodeProject(config, (cfg) => {
    cfg.modResults = giveShareExtensionOwnFileReferences(cfg.modResults);
    return cfg;
  });
}

module.exports = function withShareExtensionDisplayName(config) {
  const displayName = config.name;
  return withOwnFileReferences(
    withExtensionBuildSettings(withDisplayNamePlist(config, displayName), displayName),
  );
};
module.exports.giveShareExtensionOwnFileReferences = giveShareExtensionOwnFileReferences;
