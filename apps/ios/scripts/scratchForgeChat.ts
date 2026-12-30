/** A chat whose workspace has a pull request of the scratch forge. */
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { FORGE_REMOTE } from "./scratchForge.ts";
import type { ScratchNode } from "./scratchNode.ts";

export interface ForgeChat {
  readonly title: string;
  readonly pull: number;
  readonly startedBy?: string;
}

/**
 * `startedBy` names an app connected on the Hub that started the chat, which no app here can be.
 * The node starts again for it, so this comes before the phone does.
 */
export async function startForgeChat(node: ScratchNode, input: ForgeChat): Promise<string> {
  const threadId = await node.startThread(input.title, "Say hello");
  await node.pause();
  try {
    const data = new DatabaseSync(node.database, { timeout: 10_000 });
    try {
      const worktreeId = randomUUID();
      const now = new Date().toISOString();
      const link = {
        number: input.pull,
        title: null,
        url: `${FORGE_REMOTE.replace(/\.git$/u, "")}/pull/${input.pull}`,
        state: "open",
        isDraft: false,
        terminalAt: null,
        source: "manual",
        linkedAt: now,
      };
      data
        .prepare(
          `INSERT INTO projection_worktrees
             (worktree_id, project_id, branch, origin, pr_number, pr_state, created_at, updated_at,
              manual_position, pull_requests_json)
           SELECT ?, project_id, COALESCE(branch, 'main'), 'manual', ?, 'open', ?, ?, 0, ?
           FROM projection_threads WHERE thread_id = ?`,
        )
        .run(worktreeId, input.pull, now, now, JSON.stringify([link]), threadId);
      data
        .prepare("UPDATE projection_threads SET worktree_id = ? WHERE thread_id = ?")
        .run(worktreeId, threadId);
      if (input.startedBy !== undefined) {
        // As `integrationMessageId` in `packages/shared/src/messageIntegration.ts` mints it.
        const name = encodeURIComponent(input.startedBy);
        const messageId = `message-agent-control-${randomUUID()}-app:claude:${name}-create-0`;
        data
          .prepare(
            "UPDATE projection_thread_messages SET message_id = ? WHERE thread_id = ? AND role = 'user'",
          )
          .run(messageId, threadId);
      }
    } finally {
      data.close();
    }
  } finally {
    await node.resume();
  }
  return threadId;
}
