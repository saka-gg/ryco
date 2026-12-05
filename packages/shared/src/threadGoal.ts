/**
 * The message of the turn Ryco starts to pursue a thread's goal (a resumed or newly set goal on
 * an idle thread). One builder, so the server can recognize the turn it started: a provider
 * whose goals start with their own command (Claude's `/goal`) sends that command instead.
 */
export function threadGoalTurnPrompt(objective: string): string {
  return `Continue pursuing this goal: ${objective}`;
}
