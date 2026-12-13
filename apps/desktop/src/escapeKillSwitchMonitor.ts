// Adapted from Synara v0.9.1, readiness watchdog from v1.0.4 (d36a31a29);
// see docs/licenses/synara-computer-use.txt.
import * as ChildProcess from "node:child_process";
import * as Readline from "node:readline";

import { parseAppSnapHelperMessage, type AppSnapHelperMessage } from "./appSnapManager.ts";

const RESPAWN_BASE_DELAY_MS = 1_000;
const RESPAWN_MAX_DELAY_MS = 30_000;
const LISTENER_START_TIMEOUT_MS = 10_000;
/** How long an activation waits for readiness when it had to start the helper. */
const COLD_ACTIVATION_WAIT_MS = 3_000;
/** How long an activation waits for an already running helper to acknowledge arm. */
const WARM_ACTIVATION_WAIT_MS = 1_000;
/**
 * A disarmed helper reports nothing, so it guards nothing: it stops this long after the
 * last disarm (or after starting disarmed). The next arm spawns a fresh helper, and input
 * stays fenced until that helper reports ready, exactly as on a first start.
 */
const IDLE_HELPER_STOP_MS = 60_000;
const MAX_HELPER_STDERR_CHARS = 4_000;
/** Helper failures the helper itself retries (tap reinstall, a fresh grant probe). */
const SELF_RECOVERING_HELPER_ERRORS: ReadonlySet<string> = new Set([
  "input-monitoring-required",
  "event_tap_disabled",
  "event_tap_unavailable",
]);

export type PhysicalComputerInput = Extract<AppSnapHelperMessage, { type: "physical-input" }>;
export interface ComputerInputMonitorState {
  readonly ready: boolean;
  readonly error?: string;
}

export interface EscapeKillSwitchMonitorOptions {
  helperPath: string;
  /**
   * Called for every physical, unmodified Escape the armed helper observed.
   * The callback owns all kill semantics — this class only transports the
   * event and tracks which side of the arm gate the helper is on.
   */
  onEscape: () => void;
  onPhysicalInput?: (event: PhysicalComputerInput) => void;
  onStateChange?: (state: ComputerInputMonitorState) => void;
  onError?: (message: string) => void;
  /** Injectable for tests. */
  spawn?: typeof ChildProcess.spawn;
}

/**
 * Owns the dedicated `--escape-monitor` helper process for the desktop.
 *
 * The helper's listen-only event tap observes physical Escape keypresses and
 * reports them without consuming them. It only reports while armed, so this
 * class forwards `setArmed` (driven by the computer host's live driver
 * generation) as `arm`/`disarm` stdin lines. An unexpected helper exit is
 * retried with exponential backoff; the armed flag is replayed after every
 * respawn so a restarted helper resumes on the same side of the gate.
 *
 * Readiness is explicit: a missing grant, disabled tap or dead helper closes
 * native input admission until the listener is healthy again.
 *
 * The helper (a global event tap, run through Ryco Computer Use's broker) only
 * lives while armed plus a short tail: a disarmed helper reports nothing, and
 * keeping it would pin the broker for the app's lifetime.
 */
export class EscapeKillSwitchMonitor {
  #options: EscapeKillSwitchMonitorOptions;
  #spawn: typeof ChildProcess.spawn;
  #child: ChildProcess.ChildProcess | null = null;
  #disposed = false;
  #armed = false;
  #restartTimer: NodeJS.Timeout | null = null;
  #readinessTimer: NodeJS.Timeout | null = null;
  #idleTimer: NodeJS.Timeout | null = null;
  #consecutiveFailures = 0;
  #state: ComputerInputMonitorState = { ready: false, error: "input_monitor_starting" };
  #readinessWaiters = new Set<() => void>();

  constructor(options: EscapeKillSwitchMonitorOptions) {
    this.#options = options;
    this.#spawn = options.spawn ?? ChildProcess.spawn;
  }

  get isRunning(): boolean {
    return this.#child !== null;
  }

  get state(): ComputerInputMonitorState {
    return this.#state;
  }

  start(): void {
    if (this.#disposed || this.#child) return;
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer);
      this.#restartTimer = null;
    }
    this.#spawnHelper();
  }

  async activate(refreshGrantedAccess = false): Promise<void> {
    // The short-lived permission helper may see a newly granted TCC entry
    // before this process's cached preflight does. Replace only that denied
    // listener after a fresh grant probe; an ordinary action never prompts.
    if (refreshGrantedAccess && this.#state.error === "input-monitoring-required") {
      const child = this.#child;
      this.#child = null;
      try {
        child?.kill("SIGTERM");
      } catch {
        /* The old listener is already unavailable. */
      }
    }
    const cold = this.#child === null;
    this.setArmed(true);
    if (this.#state.ready || this.#state.error !== "input_monitor_starting") return;
    // A helper this activation just spawned still has to start and install its
    // tap; waiting longer only delays the reply, input stays fenced either way.
    const wait = cold && this.#child !== null ? COLD_ACTIVATION_WAIT_MS : WARM_ACTIVATION_WAIT_MS;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.#readinessWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, wait);
      this.#readinessWaiters.add(finish);
    });
  }

  setArmed(armed: boolean): void {
    const changed = this.#armed !== armed;
    this.#armed = armed;
    if (armed) this.#clearIdleStop();
    if (armed && !this.#child) {
      // The first respawn after a failure follows demand at once. Once the
      // helper keeps failing, activations wait out the backoff instead of
      // respawning a helper that dies or stalls on every action.
      if (!this.#restartTimer || this.#consecutiveFailures <= 1) this.start();
      return;
    }
    if (changed)
      this.#setState({
        ready: false,
        error: armed ? "input_monitor_starting" : "input_monitor_idle",
      });
    if (armed) {
      if (changed) this.#watchReadiness();
      this.#writeCommand("arm");
    } else {
      this.#writeCommand("disarm");
      if (this.#restartTimer) {
        clearTimeout(this.#restartTimer);
        this.#restartTimer = null;
      }
      if (!this.#idleTimer) this.#scheduleIdleStop();
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#clearIdleStop();
    this.#setState({ ready: false, error: "input_monitor_stopped" });
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer);
      this.#restartTimer = null;
    }
    const child = this.#child;
    this.#child = null;
    try {
      child?.kill("SIGTERM");
    } catch {
      // Best effort; the helper also exits itself once its parent is gone.
    }
  }

  #spawnHelper(): void {
    this.#setState({ ready: false, error: "input_monitor_starting" });
    const child = this.#spawn(this.#options.helperPath, ["--escape-monitor"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#child = child;

    const lines = Readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (this.#child !== child || this.#disposed) return;
      const message = parseAppSnapHelperMessage(line);
      if (message) this.#handleMessage(message, child);
    });

    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length >= MAX_HELPER_STDERR_CHARS) return;
      stderr = `${stderr}${chunk}`.slice(0, MAX_HELPER_STDERR_CHARS);
    });

    child.once("error", () => {
      if (this.#child !== child) return;
      if (this.#child === child) this.#child = null;
      this.#setState({ ready: false, error: "input_monitor_unavailable" });
      this.#reportError("The Escape monitor helper could not start.");
      if (!this.#disposed) this.#scheduleRestart();
    });
    child.once("close", (code) => {
      if (this.#child !== child) return;
      if (this.#child === child) this.#child = null;
      this.#setState({ ready: false, error: "input_monitor_unavailable" });
      const diagnostic = stderr.trim();
      if (code !== 0 && diagnostic.length > 0) {
        this.#reportError(`Escape monitor helper: ${diagnostic}`);
      }
      if (!this.#disposed) this.#scheduleRestart();
    });

    // A fresh helper starts disarmed; replay the armed side of the gate so a
    // respawn does not silently widen the window where Escape is inert.
    if (this.#armed) {
      this.#watchReadiness();
      this.#writeCommand("arm");
    } else {
      this.#scheduleIdleStop();
    }
  }

  #scheduleIdleStop(): void {
    this.#clearIdleStop();
    if (this.#armed || this.#disposed || !this.#child) return;
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = null;
      this.#stopIdleHelper();
    }, IDLE_HELPER_STOP_MS);
    this.#idleTimer.unref?.();
  }

  #clearIdleStop(): void {
    if (!this.#idleTimer) return;
    clearTimeout(this.#idleTimer);
    this.#idleTimer = null;
  }

  /**
   * Stops a disarmed helper. Disarmed, it reports no Escape (and this class
   * ignores any it would), so no protection is lost; the next arm takes the
   * same path as a first start and input waits for its `ready`.
   */
  #stopIdleHelper(): void {
    const child = this.#child;
    if (this.#armed || this.#disposed || !child) return;
    // Detached first: its close handler then neither restarts it nor reports
    // it as unavailable, which would interrupt input like a failed listener.
    this.#child = null;
    this.#setState({ ready: false, error: "input_monitor_idle" });
    try {
      child.kill("SIGTERM");
    } catch {
      // Best effort; the helper also exits itself once its parent is gone.
    }
  }

  #watchReadiness(): void {
    if (this.#readinessTimer) clearTimeout(this.#readinessTimer);
    const child = this.#child;
    if (!child || !this.#armed || this.#disposed) return;
    // An alive process can stall before acknowledging arm. Its mere presence
    // must not leave control paused forever; ordinary activation calls must
    // not restart this deadline. Known tap failures retain native retry logic.
    this.#readinessTimer = setTimeout(() => {
      this.#readinessTimer = null;
      if (
        this.#child !== child ||
        !this.#armed ||
        this.#disposed ||
        this.#state.error !== "input_monitor_starting"
      )
        return;
      this.#replaceHelper(
        child,
        "The Escape monitor helper did not acknowledge readiness; restarting.",
      );
    }, LISTENER_START_TIMEOUT_MS);
    this.#readinessTimer.unref?.();
  }

  /** Drops a live helper that cannot recover on its own and respawns it with backoff. */
  #replaceHelper(child: ChildProcess.ChildProcess, message: string): void {
    this.#child = null;
    this.#setState({ ready: false, error: "input_monitor_unavailable" });
    try {
      child.kill("SIGTERM");
    } catch {
      // Input remains fenced, and messages from this helper are ignored.
    }
    this.#reportError(message);
    this.#scheduleRestart();
  }

  #handleMessage(message: AppSnapHelperMessage, child: ChildProcess.ChildProcess): void {
    switch (message.type) {
      case "ready":
        if (!this.#armed) return;
        this.#consecutiveFailures = 0;
        this.#setState({ ready: true });
        return;
      case "escape":
        if (this.#armed && this.#state.ready) this.#options.onEscape();
        return;
      case "physical-input":
        if (this.#armed && this.#state.ready) this.#options.onPhysicalInput?.(message);
        return;
      case "escape-monitor-state":
        return;
      case "error":
        if (SELF_RECOVERING_HELPER_ERRORS.has(message.code)) {
          this.#setState({ ready: false, error: message.code });
          this.#reportError(message.message);
          return;
        }
        // Nothing would bring an armed, still running helper back from any
        // other failure, so it is replaced rather than left paused.
        if (this.#armed) {
          this.#replaceHelper(child, `${message.message} Restarting the Escape monitor helper.`);
          return;
        }
        // Disarmed: the next arm restarts the readiness deadline.
        this.#setState({ ready: false, error: "input_monitor_unavailable" });
        this.#reportError(message.message);
        return;
      default:
        return;
    }
  }

  #writeCommand(command: "arm" | "disarm"): void {
    try {
      this.#child?.stdin?.write(`${command}\n`);
    } catch {
      // The close handler owns recovery; a lost arm update is corrected on
      // the next respawn because the armed flag is replayed.
    }
  }

  #scheduleRestart(): void {
    if (this.#disposed || !this.#armed || this.#restartTimer) return;
    const delay = Math.min(
      RESPAWN_BASE_DELAY_MS * 2 ** this.#consecutiveFailures,
      RESPAWN_MAX_DELAY_MS,
    );
    this.#consecutiveFailures += 1;
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = null;
      if (this.#disposed || !this.#armed || this.#child) return;
      this.#spawnHelper();
    }, delay);
    this.#restartTimer.unref?.();
  }

  #reportError(message: string): void {
    try {
      this.#options.onError?.(message);
    } catch {
      // Diagnostics must never take the monitor down.
    }
  }

  #setState(state: ComputerInputMonitorState): void {
    if (this.#state.ready === state.ready && this.#state.error === state.error) return;
    if (state.error !== "input_monitor_starting" && this.#readinessTimer) {
      clearTimeout(this.#readinessTimer);
      this.#readinessTimer = null;
    }
    this.#state = state;
    this.#options.onStateChange?.(state);
    if (state.ready || state.error !== "input_monitor_starting") {
      for (const finish of this.#readinessWaiters) finish();
    }
  }
}
