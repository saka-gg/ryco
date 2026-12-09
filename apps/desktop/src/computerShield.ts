import type { CuaComputerTask } from "@ryco/shared/cuaDriverProtocol";

/**
 * The masked activation shield the computer host can be given (`CuaDriverHost`'s `shield`
 * option). No build provides one yet: without it, the host answers every engage request that
 * the shield is not available.
 */

export interface ComputerShieldEngagement {
  /** Caller-minted id — survives a lost engage reply as the cleanup handle. */
  readonly shieldId: string;
  /** Screen rect to cover, top-left-origin points (CGWindowList space). */
  readonly frame: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly windowId: number;
  readonly pid: number;
  /** Painted on the shield; already sanitized by the protocol parser. */
  readonly label?: string;
}

export interface ComputerShieldHost {
  /**
   * Present `request`'s shield and resolve once the helper confirms it is on
   * screen. Rejects when the helper cannot engage — the caller treats that
   * as `mask_unavailable` and refuses the activation rather than degrading
   * to an unmasked excursion.
   */
  engage(request: ComputerShieldEngagement, task?: CuaComputerTask): Promise<void>;
  /** Idempotent; resolves after the command is written. */
  release(shieldId: string): Promise<void>;
  /** The forced-release path; resolves with how many live shields it dropped. */
  releaseAll(): Promise<number>;
  /** Release every shield attributed to `task` (thread, or thread+turn). */
  endTask(task: CuaComputerTask): Promise<void>;
  /** Drop every shield and terminate the helper process. */
  stop(): Promise<void>;
  dispose(): Promise<void>;
}
