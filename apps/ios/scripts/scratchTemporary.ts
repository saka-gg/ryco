/** What the tests of temporary chats ask of the node, and of the app's files. */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { ScratchNode } from "./scratchNode.ts";
import type { ControlRequests } from "./uiTests.ts";

const APP = "dev.ryco.app.native";

/** The folders the app keeps files in, its own and those it shares with its extensions. */
function foldersOf(simulator: string): ReadonlyArray<string> {
  const ask = (which: string) =>
    execFileSync("xcrun", ["simctl", "get_app_container", simulator, APP, which], {
      encoding: "utf8",
    });
  const groups = ask("groups").split("\n");
  return [ask("data"), ...groups.map((line) => line.split("\t").at(-1) ?? "")]
    .map((folder) => folder.trim())
    .filter((folder) => path.isAbsolute(folder));
}

/**
 * `POST /temporary` with `{threadId, afterMinutes?, onClose?, onSettle?, parentThreadId?}` makes a
 * chat temporary, which a node only does before its first message. It starts again for it, so this
 * comes before the app does.
 *
 * `POST /saved-with` with `{text}` names the app's files that hold the text, one a line.
 */
export function temporaryRequests(node: ScratchNode, simulator: string): ControlRequests {
  return {
    "/temporary": async (body) => {
      const { threadId, parentThreadId, ...rule } = JSON.parse(body) as {
        readonly threadId: string;
        readonly parentThreadId?: string;
      };
      const temporary = {
        rule: { afterMinutes: null, onClose: false, onSettle: false, ...rule },
        since: new Date().toISOString(),
        ...(parentThreadId === undefined ? {} : { parentThreadId }),
      };
      await node.pause();
      try {
        const database = new DatabaseSync(node.database, { timeout: 10_000 });
        try {
          database
            .prepare("UPDATE projection_threads SET temporary_json = ? WHERE thread_id = ?")
            .run(JSON.stringify(temporary), threadId);
        } finally {
          database.close();
        }
      } finally {
        await node.resume();
      }
      return "";
    },
    "/saved-with": async (body) => {
      const { text } = JSON.parse(body) as { readonly text: string };
      const found = foldersOf(simulator).flatMap((folder) =>
        fs
          .readdirSync(folder, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => path.join(entry.parentPath, entry.name))
          .filter((file) => {
            try {
              const content = fs.readFileSync(file);
              return content.includes(text) || content.includes(Buffer.from(text, "utf16le"));
            } catch {
              // Gone since it was listed.
              return false;
            }
          })
          .map((file) => path.relative(folder, file)),
      );
      return found.join("\n");
    },
  };
}
