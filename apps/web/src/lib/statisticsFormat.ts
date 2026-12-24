import { PROVIDER_DISPLAY_NAMES } from "@ryco/contracts";

/** The most decimals a dollar axis shows. */
const USD_AXIS_MAX_DECIMALS = 4;

function isWholeAtDecimals(value: number, decimals: number): boolean {
  const scaled = Math.abs(value) * 10 ** decimals;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/**
 * A dollar axis tick with the decimals its axis's ticks need, the same on every
 * tick: a $0.01 step reads "$0.01", a $0.25 step "$0.25", a $25 step "$25".
 */
export function formatUsdAxisTick(value: number, ticks: readonly number[]): string {
  let decimals = 0;
  for (const tick of ticks) {
    while (decimals < USD_AXIS_MAX_DECIMALS && !isWholeAtDecimals(tick, decimals)) decimals += 1;
  }
  return `$${value.toFixed(decimals)}`;
}

/** Pretty provider name from a driver kind, e.g. "claudeAgent" → "Claude". */
export function formatProviderLabel(provider: string | undefined): string {
  if (!provider) {
    return "Unknown";
  }
  const known = (PROVIDER_DISPLAY_NAMES as Record<string, string>)[provider];
  if (known) {
    return known;
  }
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

/** Pretty model name from a slug, e.g. "claude-opus-4-8" → "Claude Opus 4.8". */
export function formatModelLabel(model: string): string {
  const trimmed = model.trim();
  const base = trimmed.includes("/") ? (trimmed.split("/").pop() ?? trimmed) : trimmed;
  const segments = base.split("-").reduce<Array<string>>((acc, segment) => {
    const previous = acc[acc.length - 1];
    if (/^\d+$/.test(segment) && previous !== undefined && /\d$/.test(previous)) {
      acc[acc.length - 1] = `${previous}.${segment}`;
    } else {
      acc.push(segment);
    }
    return acc;
  }, []);
  return segments
    .map((segment) => {
      const lower = segment.toLowerCase();
      if (lower === "gpt") return "GPT";
      if (lower === "mini") return "Mini";
      if (lower === "spark") return "Spark";
      if (/^\d/.test(segment)) return segment;
      return segment.charAt(0).toUpperCase() + segment.slice(1);
    })
    .join(" ");
}
