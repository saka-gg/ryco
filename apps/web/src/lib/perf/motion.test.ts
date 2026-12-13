import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_INACTIVE_PANEL_CONTAIN_INTRINSIC_SIZE,
  DOCUMENT_MOTION_PAUSED_ATTRIBUTE,
  PREFERS_REDUCED_MOTION_QUERY,
  resolveInactivePanelContentVisibilityStyle,
  shouldEnableAutoAnimate,
  syncDocumentMotionAttention,
} from "./motion";

describe("UI motion energy helpers", () => {
  it("uses the standard reduced-motion media query", () => {
    expect(PREFERS_REDUCED_MOTION_QUERY).toBe("(prefers-reduced-motion: reduce)");
  });

  it("enables auto-animate only when inside thresholds and motion is allowed", () => {
    expect(shouldEnableAutoAnimate({ prefersReducedMotion: false, withinThreshold: true })).toBe(
      true,
    );
    expect(shouldEnableAutoAnimate({ prefersReducedMotion: true, withinThreshold: true })).toBe(
      false,
    );
    expect(shouldEnableAutoAnimate({ prefersReducedMotion: false, withinThreshold: false })).toBe(
      false,
    );
  });

  it("adds content-visibility only for inactive panels", () => {
    expect(resolveInactivePanelContentVisibilityStyle({ active: true })).toBeUndefined();
    expect(resolveInactivePanelContentVisibilityStyle({ active: false })).toEqual({
      contentVisibility: "hidden",
      containIntrinsicSize: DEFAULT_INACTIVE_PANEL_CONTAIN_INTRINSIC_SIZE,
    });
    expect(
      resolveInactivePanelContentVisibilityStyle({
        active: false,
        containIntrinsicSize: "28rem 100vh",
      }),
    ).toEqual({
      contentVisibility: "hidden",
      containIntrinsicSize: "28rem 100vh",
    });
  });

  it("pauses running loops while nobody is looking and resumes only those", () => {
    const attributes = new Set<string>();
    const listeners = new Set<() => void>();
    let onAttention: ((attentive: boolean) => void) | null = null;
    const animation = (playState: AnimationPlayState, iterations: number) => {
      const self = {
        playState,
        effect: { getTiming: () => ({ iterations }) },
        pause: () => {
          self.playState = "paused";
        },
        play: () => {
          self.playState = "running";
        },
      };
      return self;
    };
    const spinner = animation("running", Number.POSITIVE_INFINITY);
    const entrance = animation("running", 1);
    const reducedMotionLoop = animation("paused", Number.POSITIVE_INFINITY);
    const animations = [spinner, entrance, reducedMotionLoop];
    const release = syncDocumentMotionAttention(
      {
        isAttentive: () => true,
        subscribe: (listener) => {
          onAttention = listener;
          return () => {
            onAttention = null;
          };
        },
      },
      {
        documentElement: {
          toggleAttribute: (name, force) => {
            if (force) attributes.add(name);
            else attributes.delete(name);
            return force ?? false;
          },
        },
        getAnimations: () => animations,
        addEventListener: (_type, listener) => void listeners.add(listener),
        removeEventListener: (_type, listener) => void listeners.delete(listener),
      },
    );
    const setAttentive = (attentive: boolean) => onAttention?.(attentive);

    expect(attributes.has(DOCUMENT_MOTION_PAUSED_ATTRIBUTE)).toBe(false);
    setAttentive(false);
    expect(attributes.has(DOCUMENT_MOTION_PAUSED_ATTRIBUTE)).toBe(true);
    expect(spinner.playState).toBe("paused");
    // A one-shot entrance must finish, or content arriving meanwhile stays invisible.
    expect(entrance.playState).toBe("running");

    // A loop that starts while away is paused as it starts.
    const late = animation("running", Number.POSITIVE_INFINITY);
    animations.push(late);
    for (const listener of listeners) listener();
    expect(late.playState).toBe("paused");

    setAttentive(true);
    expect(attributes.has(DOCUMENT_MOTION_PAUSED_ATTRIBUTE)).toBe(false);
    expect(spinner.playState).toBe("running");
    expect(late.playState).toBe("running");
    // Paused by reduced motion, not by us: left alone.
    expect(reducedMotionLoop.playState).toBe("paused");
    expect(listeners.size).toBe(0);

    setAttentive(false);
    release();
    expect(spinner.playState).toBe("running");
    expect(onAttention).toBeNull();
  });
});
