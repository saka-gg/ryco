import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The machine avatar's connecting pulse, invoked as plain functions with React's hooks and
// Reanimated mocked (no React renderer exists in this suite). What it proves: every style the
// pulse animates per frame is opacity, a transform or a colour, never layout, and the pulse
// still reaches the same faded amber at its peak.

const hoisted = vi.hoisted(() => ({ progress: 0, focused: true }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useEffect: () => undefined };
});
vi.mock("react-native", () => ({ View: "View", useColorScheme: () => "dark" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView" },
  Easing: { bezier: () => (value: number) => value },
  cancelAnimation: () => undefined,
  useAnimatedStyle: (worklet: () => unknown) => ({ animated: worklet }),
  useReducedMotion: () => false,
  // The pulse starts at 0; any other shared value keeps its initial value.
  useSharedValue: <T,>(initial: T) => ({
    get: () => (initial === 0 ? hoisted.progress : initial),
    set: () => undefined,
  }),
  withRepeat: (value: unknown) => value,
  withTiming: (value: unknown) => value,
}));
vi.mock("../lib/useThemeColor", () => ({ useThemeColor: () => "#000" }));
vi.mock("../navigation/useScreenFocused", () => ({ useScreenFocused: () => hoisted.focused }));
vi.mock("./AppSymbol", () => ({ SymbolView: "SymbolView" }));

import { MachineAvatar } from "./MachineAvatar";

type Element = ReactElement<{ readonly children?: unknown; readonly style?: unknown }>;

/** The ring's layers: the ToneRing element of the avatar, called, and its fragment's children. */
function ringLayers(tone: "connecting" | "connected"): ReadonlyArray<Element> {
  const avatar = MachineAvatar({ symbol: "laptopcomputer", tone, size: 28 }) as Element;
  const ring = (avatar.props.children as ReadonlyArray<Element | null>)[0]!;
  const fragment = (ring.type as (props: unknown) => Element)(ring.props);
  return (fragment.props.children as ReadonlyArray<Element | null>).filter(
    (child): child is Element => child !== null,
  );
}

/** What each layer's animated style gives at the current progress. */
function animated(layers: ReadonlyArray<Element>): ReadonlyArray<Record<string, unknown>> {
  return layers.map((layer) => {
    const style = (layer.props.style as ReadonlyArray<unknown>).find(
      (part): part is { animated: () => Record<string, unknown> } =>
        typeof part === "object" && part !== null && "animated" in part,
    )!;
    return style.animated();
  });
}

const PAINT_ONLY = new Set(["opacity", "transform", "borderColor"]);

describe("MachineAvatar connecting pulse", () => {
  beforeEach(() => {
    hoisted.progress = 0;
    hoisted.focused = true;
  });

  it("animates only opacity, transform and colour, never layout", () => {
    for (const progress of [0, 0.5, 1]) {
      hoisted.progress = progress;
      const styles = animated(ringLayers("connecting"));
      expect(styles).toHaveLength(2);
      for (const style of styles) {
        for (const key of Object.keys(style)) expect(PAINT_ONLY).toContain(key);
      }
    }
  });

  it("fades the ring and grows the band from the ring's edge to its own", () => {
    const [ringAtRest, bandAtRest] = animated(ringLayers("connecting"));
    expect(ringAtRest!.opacity).toBe(1);
    expect(bandAtRest!.opacity).toBe(0);
    // 28 pt avatar: the band's outer edge starts at the ring's (14 + 1.5) of its own (14 + 4).
    expect(bandAtRest!.transform).toEqual([{ scale: 15.5 / 18 }]);

    hoisted.progress = 1;
    const [ringAtPeak, bandAtPeak] = animated(ringLayers("connecting"));
    // 0.85 amber at 0.18 / 0.85 opacity: the band's 0.18 amber, as before.
    expect(ringAtPeak!.opacity).toBeCloseTo(0.18 / 0.85);
    expect(bandAtPeak!.opacity).toBe(1);
    expect(bandAtPeak!.transform).toEqual([{ scale: 1 }]);
  });

  it("draws no band when connected or on a screen that is not focused", () => {
    expect(ringLayers("connected")).toHaveLength(1);
    hoisted.focused = false;
    expect(ringLayers("connecting")).toHaveLength(1);
  });
});
