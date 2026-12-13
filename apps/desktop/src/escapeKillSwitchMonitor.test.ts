// Adapted from Synara v0.9.1; see docs/licenses/synara-computer-use.txt.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type * as ChildProcess from "node:child_process";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EscapeKillSwitchMonitor,
  type EscapeKillSwitchMonitorOptions,
} from "./escapeKillSwitchMonitor.ts";

/**
 * A stand-in for the `--escape-monitor` helper: stdin lines are captured as
 * arm/disarm commands, stdout is the NDJSON channel the helper reports on,
 * and `close`/`error` simulate the process dying underneath the monitor.
 * `stdin.write` is a plain function rather than a real Writable so command
 * delivery is synchronous in assertions.
 */
class FakeHelper extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdinCommands: string[] = [];
  readonly stdin = {
    write: (chunk: string | Uint8Array) => {
      this.stdinCommands.push(String(chunk));
      return true;
    },
  };
  readonly kill = vi.fn();
}

function makeMonitor(
  overrides?: Partial<
    Pick<
      EscapeKillSwitchMonitorOptions,
      "onEscape" | "onError" | "onPhysicalInput" | "onStateChange"
    >
  >,
) {
  const helpers: FakeHelper[] = [];
  const spawn = (() => {
    const helper = new FakeHelper();
    helpers.push(helper);
    return helper;
  }) as unknown as typeof ChildProcess.spawn;
  const monitor = new EscapeKillSwitchMonitor({
    helperPath: "/fixture/appsnap",
    onEscape: overrides?.onEscape ?? (() => undefined),
    ...(overrides?.onError ? { onError: overrides.onError } : {}),
    ...(overrides?.onPhysicalInput ? { onPhysicalInput: overrides.onPhysicalInput } : {}),
    ...(overrides?.onStateChange ? { onStateChange: overrides.onStateChange } : {}),
    spawn,
  });
  return { monitor, helpers };
}

describe("EscapeKillSwitchMonitor", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("forwards arm and disarm commands to the helper", () => {
    const { monitor, helpers } = makeMonitor();
    monitor.start();
    const helper = helpers[0]!;
    monitor.setArmed(true);
    monitor.setArmed(false);
    expect(helper.stdinCommands).toEqual(["arm\n", "disarm\n"]);
    monitor.dispose();
  });

  it("reports an escape line from the helper exactly once per line", async () => {
    const onEscape = vi.fn();
    const { monitor, helpers } = makeMonitor({ onEscape });
    monitor.start();
    monitor.setArmed(true);
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    helpers[0]!.stdout.write('{"type":"escape","capturedAt":"2026-09-18T00:00:00Z"}\n');
    await vi.waitFor(() => expect(onEscape).toHaveBeenCalledTimes(1));
    // A second physical press is a second event — the monitor must not
    // coalesce repeated presses, because each one re-confirms the kill.
    helpers[0]!.stdout.write('{"type":"escape"}\n');
    await vi.waitFor(() => expect(onEscape).toHaveBeenCalledTimes(2));
    monitor.dispose();
  });

  it("ignores ready and state messages but forwards helper errors", async () => {
    const onEscape = vi.fn();
    const onError = vi.fn();
    const { monitor, helpers } = makeMonitor({ onEscape, onError });
    monitor.start();
    const helper = helpers[0]!;
    helper.stdout.write('{"type":"ready"}\n');
    helper.stdout.write('{"type":"escape-monitor-state","armed":true}\n');
    helper.stdout.write(
      '{"type":"error","code":"input-monitoring-required","message":"input monitoring denied"}\n',
    );
    helper.stdout.write("not json at all\n");
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("input monitoring denied"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onEscape).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("respawns after an unexpected exit and replays the armed state", () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    monitor.start();
    monitor.setArmed(true);
    const first = helpers[0]!;
    first.emit("close", 1);
    // First respawn waits the base backoff, not forever.
    vi.advanceTimersByTime(1_100);
    expect(helpers).toHaveLength(2);
    const second = helpers[1]!;
    // The armed side of the gate is replayed so a restarted helper does not
    // silently widen the window where Escape is inert.
    expect(second.stdinCommands).toEqual(["arm\n"]);
    monitor.dispose();
  });

  it("publishes missing listener access and recovers when the existing helper becomes ready", async () => {
    const onStateChange = vi.fn();
    const onPhysicalInput = vi.fn();
    const onEscape = vi.fn();
    const { monitor, helpers } = makeMonitor({ onStateChange, onPhysicalInput, onEscape });
    monitor.start();
    monitor.setArmed(true);
    const helper = helpers[0]!;
    helper.stdout.write(
      '{"type":"error","code":"input-monitoring-required","message":"Permission required"}\n',
    );
    helper.stdout.write(
      '{"type":"physical-input","kind":"keyboard","pid":50,"text":"never forwarded"}\n',
    );
    helper.stdout.write('{"type":"escape"}\n');
    await vi.waitFor(() =>
      expect(monitor.state).toEqual({ ready: false, error: "input-monitoring-required" }),
    );
    expect(onPhysicalInput).not.toHaveBeenCalled();
    expect(onEscape).not.toHaveBeenCalled();
    helper.stdout.write('{"type":"ready"}\n');
    helper.stdout.write(
      '{"type":"physical-input","kind":"pointer","pid":50,"windowId":70,"text":"never forwarded"}\n',
    );
    await vi.waitFor(() =>
      expect(onPhysicalInput).toHaveBeenCalledWith({
        type: "physical-input",
        kind: "pointer",
        pid: 50,
        windowId: 70,
      }),
    );
    expect(monitor.state).toEqual({ ready: true });
    expect(helpers).toHaveLength(1);
    expect(onStateChange).toHaveBeenLastCalledWith({ ready: true });
    monitor.setArmed(false);
    helper.stdout.write('{"type":"physical-input","kind":"keyboard","pid":50}\n');
    helper.stdout.write('{"type":"escape"}\n');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onPhysicalInput).toHaveBeenCalledTimes(1);
    expect(onEscape).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("replaces a denied listener only after a fresh permission probe confirms the grant", async () => {
    const { monitor, helpers } = makeMonitor();
    const denied = monitor.activate();
    helpers[0]!.stdout.write(
      '{"type":"error","code":"input-monitoring-required","message":"Denied"}\n',
    );
    await denied;
    await monitor.activate();
    expect(helpers).toHaveLength(1);
    const recovered = monitor.activate(true);
    expect(helpers).toHaveLength(2);
    expect(helpers[0]!.kill).toHaveBeenCalledWith("SIGTERM");
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    expect(monitor.state.ready).toBe(false);
    helpers[1]!.stdout.write('{"type":"ready"}\n');
    await recovered;
    expect(monitor.state.ready).toBe(true);
    monitor.dispose();
  });

  it("closes readiness on helper exit and ignores late messages from that process", async () => {
    const onPhysicalInput = vi.fn();
    const { monitor, helpers } = makeMonitor({ onPhysicalInput });
    monitor.start();
    monitor.setArmed(true);
    const helper = helpers[0]!;
    helper.stdout.write('{"type":"ready"}\n');
    await vi.waitFor(() => expect(monitor.state.ready).toBe(true));
    helper.emit("close", 1);
    helper.stdout.write('{"type":"ready"}\n');
    helper.stdout.write('{"type":"physical-input","kind":"keyboard","pid":50}\n');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(monitor.state).toEqual({ ready: false, error: "input_monitor_unavailable" });
    expect(onPhysicalInput).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("waits for first activation readiness without spawning or polling while unused", async () => {
    const { monitor, helpers } = makeMonitor();
    expect(helpers).toHaveLength(0);
    let completed = false;
    const activation = monitor.activate().then(() => {
      completed = true;
    });
    expect(helpers).toHaveLength(1);
    expect(helpers[0]!.stdinCommands).toEqual(["arm\n"]);
    expect(completed).toBe(false);
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    await activation;
    expect(monitor.state.ready).toBe(true);
    monitor.setArmed(false);
    expect(monitor.state).toEqual({ ready: false, error: "input_monitor_idle" });
    const reactivated = monitor.activate();
    expect(monitor.state.ready).toBe(false);
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    await reactivated;
    expect(helpers).toHaveLength(1);
    monitor.dispose();
  });

  it("bounds readiness waits and does not restart a helper after disarm", async () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    const activation = monitor.activate();
    // A helper the activation started gets the cold-start wait.
    await vi.advanceTimersByTimeAsync(3_000);
    await activation;
    expect(monitor.state.ready).toBe(false);
    helpers[0]!.emit("close", 1);
    monitor.setArmed(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(helpers).toHaveLength(1);
    monitor.dispose();
  });

  it.each([false, true])(
    "recovers a silent listener readiness stall after rearm=%s without trusting its late output",
    async (rearm) => {
      vi.useFakeTimers();
      const onEscape = vi.fn();
      const { monitor, helpers } = makeMonitor({ onEscape });
      let activation = monitor.activate();
      const stalled = helpers[0]!;
      if (rearm) {
        stalled.stdout.write('{"type":"ready"}\n');
        await activation;
        monitor.setArmed(false);
        activation = monitor.activate();
      }
      await vi.advanceTimersByTimeAsync(10_000);
      await activation;
      expect(monitor.state.ready).toBe(false);
      expect(stalled.kill).toHaveBeenCalledWith("SIGTERM");
      stalled.stdout.write('{"type":"ready"}\n{"type":"escape"}\n');
      expect(onEscape).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(helpers).toHaveLength(2);
      expect(helpers[1]!.stdinCommands).toEqual(["arm\n"]);
      expect(monitor.state.ready).toBe(false);
      helpers[1]!.stdout.write('{"type":"ready"}\n{"type":"escape"}\n');
      expect(monitor.state.ready).toBe(true);
      expect(onEscape).toHaveBeenCalledOnce();
      monitor.dispose();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(helpers).toHaveLength(2);
    },
  );

  it("does not restart the readiness deadline on an ordinary activation", async () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    void monitor.activate();
    await vi.advanceTimersByTimeAsync(6_000);
    // Already armed: another action's activation must not extend the deadline.
    void monitor.activate();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(helpers[0]!.kill).toHaveBeenCalledWith("SIGTERM");
    expect(monitor.state).toEqual({ ready: false, error: "input_monitor_unavailable" });
    monitor.dispose();
  });

  it.each([
    ["ready", '{"type":"ready"}\n', { ready: true }],
    [
      "a native tap failure",
      '{"type":"error","code":"event_tap_disabled","message":"Tap disabled."}\n',
      { ready: false, error: "event_tap_disabled" },
    ],
  ] as const)(
    "leaves a listener that reported %s to its own recovery",
    async (_label, line, state) => {
      vi.useFakeTimers();
      const { monitor, helpers } = makeMonitor();
      const activation = monitor.activate();
      helpers[0]!.stdout.write(line);
      await vi.advanceTimersByTimeAsync(60_000);
      await activation;
      expect(monitor.state).toEqual(state);
      expect(helpers[0]!.kill).not.toHaveBeenCalled();
      expect(helpers).toHaveLength(1);
      monitor.dispose();
    },
  );

  it("replaces an armed helper that reports a failure it cannot recover from", async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const onEscape = vi.fn();
    const { monitor, helpers } = makeMonitor({ onError, onEscape });
    const activation = monitor.activate();
    const broken = helpers[0]!;
    broken.stdout.write('{"type":"ready"}\n');
    await activation;
    broken.stdout.write(
      '{"type":"error","code":"invalid_request","message":"Unknown Escape monitor request."}\n',
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.state).toEqual({ ready: false, error: "input_monitor_unavailable" });
    expect(broken.kill).toHaveBeenCalledWith("SIGTERM");
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("Restarting"));
    // Late output from the dropped helper is ignored.
    broken.stdout.write('{"type":"ready"}\n{"type":"escape"}\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.state.ready).toBe(false);
    expect(onEscape).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(helpers).toHaveLength(2);
    expect(helpers[1]!.stdinCommands).toEqual(["arm\n"]);
    helpers[1]!.stdout.write('{"type":"ready"}\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.state).toEqual({ ready: true });
    monitor.dispose();
  });

  it("leaves a disarmed helper's unknown failure to the next arm's readiness deadline", async () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    monitor.start();
    helpers[0]!.stdout.write('{"type":"error","code":"invalid_request","message":"Bad line."}\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.state).toEqual({ ready: false, error: "input_monitor_unavailable" });
    expect(helpers[0]!.kill).not.toHaveBeenCalled();
    monitor.setArmed(true);
    expect(monitor.state).toEqual({ ready: false, error: "input_monitor_starting" });
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.state).toEqual({ ready: true });
    monitor.dispose();
  });

  it("waits out the backoff once a stalled helper keeps failing", async () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    void monitor.activate();
    // First stall: the next activation respawns at once, as after a crash.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(helpers[0]!.kill).toHaveBeenCalledWith("SIGTERM");
    void monitor.activate();
    expect(helpers).toHaveLength(2);
    // Second stall in a row: activations no longer bypass the 2 s backoff.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(helpers[1]!.kill).toHaveBeenCalledWith("SIGTERM");
    void monitor.activate();
    void monitor.activate();
    expect(helpers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(helpers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(helpers).toHaveLength(3);
    // A helper that reports ready resets the backoff.
    helpers[2]!.stdout.write('{"type":"ready"}\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(monitor.state).toEqual({ ready: true });
    helpers[2]!.emit("close", 1);
    void monitor.activate();
    expect(helpers).toHaveLength(4);
    monitor.dispose();
  });

  it("does not spawn twice when activation overtakes the restart timer", async () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    const firstActivation = monitor.activate();
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    await firstActivation;
    helpers[0]!.emit("close", 1);
    const secondActivation = monitor.activate();
    helpers[1]!.stdout.write('{"type":"ready"}\n');
    await secondActivation;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(helpers).toHaveLength(2);
    monitor.dispose();
  });

  it("does not respawn once disposed", () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    monitor.start();
    const first = helpers[0]!;
    monitor.dispose();
    expect(first.kill).toHaveBeenCalledWith("SIGTERM");
    first.emit("close", 0);
    vi.advanceTimersByTime(60_000);
    expect(helpers).toHaveLength(1);
  });

  it("stops a disarmed helper after the idle tail and fences the next arm until ready", async () => {
    vi.useFakeTimers();
    const states: unknown[] = [];
    const onError = vi.fn();
    const { monitor, helpers } = makeMonitor({
      onError,
      onStateChange: (state) => states.push(state),
    });
    const activation = monitor.activate();
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    await activation;
    expect(monitor.state).toEqual({ ready: true });
    monitor.setArmed(false);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(helpers[0]!.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(helpers[0]!.kill).toHaveBeenCalledWith("SIGTERM");
    expect(monitor.isRunning).toBe(false);
    states.length = 0;
    // A deliberate stop is neither a failure nor a reason to respawn.
    helpers[0]!.emit("close", 0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(helpers).toHaveLength(1);
    expect(states).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
    expect(monitor.state).toEqual({ ready: false, error: "input_monitor_idle" });
    // The next arm starts a fresh helper; until it reports ready, input stays fenced.
    let activated = false;
    void monitor.activate().then(() => {
      activated = true;
    });
    expect(helpers).toHaveLength(2);
    expect(helpers[1]!.stdinCommands).toEqual(["arm\n"]);
    expect(monitor.state).toEqual({ ready: false, error: "input_monitor_starting" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(activated).toBe(false);
    helpers[1]!.stdout.write('{"type":"ready"}\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(activated).toBe(true);
    expect(monitor.state).toEqual({ ready: true });
    monitor.dispose();
  });

  it("keeps the helper when a task arms it again within the tail", async () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    monitor.setArmed(true);
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    await vi.advanceTimersByTimeAsync(0);
    monitor.setArmed(false);
    await vi.advanceTimersByTimeAsync(30_000);
    monitor.setArmed(true);
    helpers[0]!.stdout.write('{"type":"ready"}\n');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(helpers).toHaveLength(1);
    expect(helpers[0]!.kill).not.toHaveBeenCalled();
    monitor.dispose();
  });

  it("stops a helper started disarmed after the idle tail", async () => {
    vi.useFakeTimers();
    const { monitor, helpers } = makeMonitor();
    monitor.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(helpers[0]!.kill).toHaveBeenCalledWith("SIGTERM");
    expect(monitor.isRunning).toBe(false);
    monitor.dispose();
  });

  it("gives a helper an activation had to start longer to report ready", async () => {
    vi.useFakeTimers();
    const { monitor } = makeMonitor();
    let activated = false;
    void monitor.activate().then(() => {
      activated = true;
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(activated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(activated).toBe(true);
    // Still fenced: waiting out the activation never counts as ready.
    expect(monitor.state.ready).toBe(false);
    monitor.dispose();
  });
});
