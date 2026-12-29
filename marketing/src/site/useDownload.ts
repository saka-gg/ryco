/**
 * useDownload — resolves architecture-specific links for the download section.
 *
 * The repo's release assets are versioned (Ryco-X.Y.Z-arch.ext), so there's no
 * stable URL to hard-link. We fetch the latest release from the GitHub API once
 * (CORS-enabled, cached in localStorage + a shared in-flight promise) and match
 * assets by platform and architecture.
 *
 * macOS releases target Apple Silicon only, and browsers don't reliably say
 * which CPU a Mac has, so `label` names the requirement and goes with `href`;
 * a button without room for it links to `chooserHref`. Everything degrades to
 * the Releases page if the API is unreachable or rate-limited.
 */
import { useEffect, useState } from "react";
import { SITE } from "@/data/content";
import { resolveAssets, type AssetUrls, type ReleaseAsset } from "./downloadAssets";

const REPO = "saka-gg/ryco";
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const CACHE_KEY = "ryco:latest-release";
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6h

export type Os = "mac" | "windows" | "linux" | null;

interface Release {
  tag: string;
  assets: ReleaseAsset[];
}

export interface DownloadInfo {
  os: Os;
  osLabel: string | null;
  version: string | null;
  /** Call to action for `href`, with the CPU requirement on a Mac. */
  label: string;
  /** On-site platform choices, or GitHub Releases. Never a direct asset. */
  chooserHref: string;
  /** Direct Mac asset, on-site architecture choices, or GitHub Releases. */
  href: string;
  urls: AssetUrls | null;
  releasesUrl: string;
}

let inflight: Promise<Release | null> | null = null;

function loadCached(): Release | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const { t, data } = JSON.parse(raw) as { t: number; data: Release };
    return Date.now() - t < CACHE_TTL ? data : null;
  } catch {
    return null;
  }
}

function fetchLatest(): Promise<Release | null> {
  if (inflight) return inflight;
  const p = (async () => {
    const cached = loadCached();
    if (cached) return cached;
    try {
      const res = await fetch(API, { headers: { Accept: "application/vnd.github+json" } });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        tag_name?: string;
        assets?: Array<{ name: string; browser_download_url: string }>;
      };
      const data: Release = {
        tag: json.tag_name ?? "",
        assets: (json.assets ?? []).map((a) => ({ name: a.name, url: a.browser_download_url })),
      };
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), data }));
      } catch {
        /* storage may be unavailable (private mode) — that's fine */
      }
      return data;
    } catch {
      return null;
    }
  })();
  inflight = p;
  // Release the shared promise once it settles, so a failed fetch doesn't pin
  // every later caller to the Releases fallback for the rest of the session —
  // concurrent callers still share this run; later mounts can retry.
  void p.finally(() => {
    if (inflight === p) inflight = null;
  });
  return p;
}

function detectOs(): Os {
  const hay = `${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
  if (/android|iphone|ipad|ipod/.test(hay)) return null; // desktop app n/a on mobile
  // iPadOS Safari masquerades as "MacIntel"/"Macintosh"; a touch-capable "Mac"
  // is really an iPad, so don't hand it a .dmg — fall back to Releases.
  if (/mac/.test(hay)) return navigator.maxTouchPoints > 1 ? null : "mac";
  if (/win/.test(hay)) return "windows";
  if (/linux|x11|cros/.test(hay)) return "linux";
  return null;
}

export function useDownload(): DownloadInfo {
  const [os, setOs] = useState<Os>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [urls, setUrls] = useState<AssetUrls | null>(null);

  useEffect(() => {
    const o = detectOs();
    setOs(o);
    let cancelled = false;
    (async () => {
      const rel = await fetchLatest();
      if (cancelled || !rel) return;
      setVersion(rel.tag || null);
      setUrls(resolveAssets(rel.assets));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const osLabel =
    os === "mac" ? "Mac" : os === "windows" ? "Windows" : os === "linux" ? "Linux" : null;

  // Windows and Linux user-agent strings don't reliably tell us the CPU
  // architecture. Let visitors choose rather than guessing a binary.
  const chooserHref = os ? "/#download" : SITE.releases;
  const href = os === "mac" ? (urls?.mac ?? SITE.releases) : chooserHref;
  const label =
    os === "mac"
      ? "Download for Apple Silicon"
      : osLabel
        ? `Download for ${osLabel}`
        : "Download Ryco";

  return {
    os,
    osLabel,
    version,
    label,
    chooserHref,
    href,
    urls,
    releasesUrl: SITE.releases,
  };
}
