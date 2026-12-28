export const TRANSPORT_ERROR_PATTERNS = [
  /\bSocketCloseError\b/i,
  /\bSocketOpenError\b/i,
  // Dropped connections and missed heartbeats fail in-flight calls with this.
  /\bSocketReadError\b/i,
  /Unable to connect to the Ryco server WebSocket\./i,
  /\bping timeout\b/i,
] as const;

/**
 * Effect's `Cause.squash` of a cause made only of interruptions: what a request
 * or subscription ends with when its client is disposed or reconnected under
 * it, or when the node interrupts it on its way down. The wire test pins it.
 */
export const INTERRUPTED_WITHOUT_ERROR = "All fibers interrupted without error";

export function isTransportConnectionErrorMessage(message: string | null | undefined): boolean {
  if (typeof message !== "string") {
    return false;
  }

  const normalizedMessage = message.trim();
  if (normalizedMessage.length === 0) {
    return false;
  }

  return (
    normalizedMessage === INTERRUPTED_WITHOUT_ERROR ||
    TRANSPORT_ERROR_PATTERNS.some((pattern) => pattern.test(normalizedMessage))
  );
}

export function sanitizeThreadErrorMessage(message: string | null | undefined): string | null {
  return isTransportConnectionErrorMessage(message) ? null : (message ?? null);
}

/**
 * The server does not implement the requested RPC: an older server, or a
 * handler that was never wired. A caller may fall back to an older method.
 */
export function isUnsupportedRpcError(error: unknown): boolean {
  const message =
    error instanceof Error && error.message.trim().length > 0 ? error.message : String(error);
  return message.includes("Unknown request tag");
}
