/**
 * The share extension opens `<scheme>://expo-sharing`; the app reads it as a
 * New Task that takes the share.
 */
export const INCOMING_SHARE_NEW_TASK_PATH = "tasks/new?share=incoming";

export function rewriteIncomingSharePath(path: string): string {
  return /^\/?expo-sharing(?:[/?#]|$)/.test(path) ? INCOMING_SHARE_NEW_TASK_PATH : path;
}
