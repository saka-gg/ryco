import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";

/** Each benchmark run starts in its own new, private directory. */
export function makePrivateWorkDir(path: string): void {
  mkdirSync(path, { mode: 0o700 });
}

/** Keep short-lived synthetic job descriptors private, and remove them when the worker ends. */
export async function withPrivateJobFile<A>(
  path: string,
  contents: string,
  use: () => Promise<A>,
): Promise<A> {
  const descriptor = openSync(path, "wx", 0o600);
  try {
    try {
      writeFileSync(descriptor, contents);
    } finally {
      closeSync(descriptor);
    }
    return await use();
  } finally {
    rmSync(path, { force: true });
  }
}
