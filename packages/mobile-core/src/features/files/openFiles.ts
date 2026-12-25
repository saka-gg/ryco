import { watchProjectFile } from "@ryco/client-runtime/rpc/projectFileWatch";
import { readFileSince } from "@ryco/client-runtime/state/files";
import type { EnvironmentApi, ProjectReadFileResult } from "@ryco/contracts";

import { filePages, type FilePage } from "./model.ts";
import type { FilesPlace } from "./places.ts";

/** Read files kept in memory, so that going back to one shows it at once. */
const MAX_FILES = 8;

export interface OpenFile {
  readonly data: ProjectReadFileResult | null;
  readonly pages: ReadonlyArray<FilePage>;
  readonly lineCount: number;
  /** The machine's sentence; null when the last read worked. */
  readonly error: string | null;
  readonly loading: boolean;
  /** Changes with each notice of a change on the machine. */
  readonly version: string;
}

const UNREAD: OpenFile = {
  data: null,
  pages: [],
  lineCount: 0,
  error: null,
  loading: false,
  version: "",
};

/** The files on screen and the last few before them. Never in storage. */
export function createOpenFiles() {
  const files = new Map<string, OpenFile>();
  const reads = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();
  const keyOf = (place: FilesPlace, path: string) => `${place.key}\n${path}`;
  const read = (place: FilesPlace, path: string) => files.get(keyOf(place, path)) ?? UNREAD;

  function write(key: string, next: Partial<OpenFile>) {
    const file = { ...(files.get(key) ?? UNREAD), ...next };
    files.delete(key);
    files.set(key, file);
    if (files.size > MAX_FILES) files.delete(files.keys().next().value!);
    for (const listener of [...listeners]) listener();
  }

  function load(place: FilesPlace, path: string): Promise<void> {
    const key = keyOf(place, path);
    const running = reads.get(key);
    if (running) return running;
    const { api, cwd } = place;
    if (api === null) return Promise.resolve();
    const held = files.get(key)?.data ?? null;
    write(key, { loading: true });
    const settled = readFileSince(api.projects.readFile, { cwd, relativePath: path }, held)
      .then(
        (data) =>
          write(key, {
            ...(data === held ? {} : { data, ...filePages(data.contents) }),
            version: data.version,
            error: null,
            loading: false,
          }),
        (error: unknown) =>
          write(key, {
            error: error instanceof Error && error.message !== "" ? error.message : "Failed.",
            loading: false,
          }),
      )
      .finally(() => reads.delete(key));
    reads.set(key, settled);
    return settled;
  }

  /** Follows a file while somebody looks at it, over whichever connection there is. */
  function follow(readPlace: () => FilesPlace | null, path: string, readsText: boolean) {
    let api: EnvironmentApi | null = null;
    let stop = () => {};
    return {
      /** After every change of a store: only a new connection does something. */
      check: () => {
        const place = readPlace();
        const next = place?.api ?? null;
        if (next === api) return;
        stop();
        stop = () => {};
        api = next;
        if (place === null || next === null) return;
        if (readsText) {
          // One over the connection before may still fail.
          const running = reads.get(keyOf(place, path));
          void (running?.then(() => load(place, path)) ?? load(place, path));
        }
        const watch = next.projects.subscribeFileChanges;
        if (!place.watchesFiles || watch === undefined) return;
        const key = keyOf(place, path);
        stop = watchProjectFile(watch, { cwd: place.cwd, relativePath: path }, (event) => {
          if (event.type === "deleted") {
            if (readsText) void load(place, path);
            return;
          }
          const version = event.version ?? "";
          if (version === (files.get(key)?.version ?? "")) return;
          if (readsText) void load(place, path);
          else write(key, { version });
        });
      },
      stop: () => stop(),
    };
  }

  return {
    read,
    load,
    follow,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
