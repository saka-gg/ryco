export interface ReleaseAsset {
  name: string;
  url: string;
}

const FILENAMES = {
  mac: /^Ryco-.+-arm64\.dmg$/i,
  winX64: /^Ryco-.+-x64\.exe$/i,
  winArm64: /^Ryco-.+-arm64\.exe$/i,
  linuxX64: /^Ryco-.+-x86_64\.AppImage$/i,
  linuxArm64: /^Ryco-.+-arm64\.AppImage$/i,
};

type AssetKey = keyof typeof FILENAMES;
export type AssetUrls = Record<AssetKey, string | null>;

export const PLATFORM_ASSETS = {
  macos: [{ key: "mac", label: "Apple Silicon" }],
  windows: [
    { key: "winX64", label: "x64" },
    { key: "winArm64", label: "ARM64" },
  ],
  linux: [
    { key: "linuxX64", label: "x64" },
    { key: "linuxArm64", label: "ARM64" },
  ],
} as const;

export function resolveAssets(assets: readonly ReleaseAsset[]): AssetUrls {
  const match = (key: AssetKey) =>
    assets.find((asset) => FILENAMES[key].test(asset.name))?.url ?? null;
  return {
    mac: match("mac"),
    winX64: match("winX64"),
    winArm64: match("winArm64"),
    linuxX64: match("linuxX64"),
    linuxArm64: match("linuxArm64"),
  };
}
