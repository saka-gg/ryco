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
  /**
   * The version the machine named last for a file whose bytes the app reads itself; null for a
   * large one, which has none.
   */
  readonly noticed: string | null | undefined;
  /** The app's last read of those bytes failed. */
  readonly missed: boolean;
}

const UNREAD: OpenFile = {
  data: null,
  pages: [],
  lineCount: 0,
  error: null,
  loading: false,
  version: "",
  noticed: undefined,
  missed: false,
};

/** The files on screen and the last few before them. Never in storage. */
export function createOpenFiles() {
  const files = new Map<string, OpenFile>();
  const reads = new Map<string, Promise<void>>();
  /** How many screens show a file. Those stay, however many were opened from them. */
  const followers = new Map<string, number>();
  const listeners = new Set<() => void>();
  let revision = 0;
  const keyOf = (place: FilesPlace, path: string) => `${place.key}\n${path}`;
  const read = (place: FilesPlace, path: string) => files.get(keyOf(place, path)) ?? UNREAD;

  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  function write(key: string, next: Partial<OpenFile>) {
    const file = { ...(files.get(key) ?? UNREAD), ...next };
    files.delete(key);
    files.set(key, file);
    for (const old of [...files.keys()]) {
      if (files.size <= MAX_FILES) break;
      if (old !== key && !followers.has(old)) files.delete(old);
    }
    changed();
  }

  function load(place: FilesPlace, path: string): Promise<void> {
    const key = keyOf(place, path);
    const running = reads.get(key);
    if (running) return running;
    const { api, cwd } = place;
    if (api === null) return Promise.resolve();
    const held = files.get(key)?.data ?? null;
    write(key, { loading: true });
    /** What the read brought, unless the file was forgotten meanwhile. */
    const settle = (next: Partial<OpenFile>) => {
      if (reads.get(key) === settled) write(key, { ...next, loading: false });
    };
    const settled: Promise<void> = readFileSince(
      api.projects.readFile,
      { cwd, relativePath: path },
      held,
    )
      .then(
        (data) =>
          settle({
            ...(data === held ? {} : { data, ...filePages(data.contents) }),
            version: data.version,
            error: null,
          }),
        (error: unknown) =>
          settle({
            error: error instanceof Error && error.message !== "" ? error.message : "Failed.",
          }),
      )
      .finally(() => {
        if (reads.get(key) === settled) reads.delete(key);
      });
    reads.set(key, settled);
    return settled;
  }

  /** Has the app read the bytes of a file again. */
  const readAgain = (key: string) =>
    write(key, { version: `again ${(revision += 1)}`, missed: false });

  /** Follows a file while somebody looks at it, over whichever connection there is. */
  function follow(readPlace: () => FilesPlace | null, path: string, readsText: boolean) {
    let api: EnvironmentApi | null = null;
    let stop = () => {};
    let followed: string | null = null;
    const hold = (key: string | null) => {
      if (key === followed) return;
      if (followed !== null) {
        const left = (followers.get(followed) ?? 1) - 1;
        if (left === 0) followers.delete(followed);
        else followers.set(followed, left);
      }
      if (key !== null) followers.set(key, (followers.get(key) ?? 0) + 1);
      followed = key;
    };
    return {
      /** After every change of a store: only a new connection or a forgotten file does something. */
      check: () => {
        const place = readPlace();
        const next = place?.api ?? null;
        const wasOn = followed;
        hold(place && keyOf(place, path));
        // A chat can move to another folder over the same connection.
        if (next === api && followed === wasOn) {
          if (place === null || next === null || !readsText) return;
          const key = keyOf(place, path);
          if (!files.has(key) && !reads.has(key)) void load(place, path);
          return;
        }
        stop();
        stop = () => {};
        api = next;
        if (place === null || next === null) return;
        if (readsText) {
          // One over the connection before may still fail.
          const running = reads.get(keyOf(place, path));
          void (running?.then(() => load(place, path)) ?? load(place, path));
        } else if (files.get(keyOf(place, path))?.missed) {
          readAgain(keyOf(place, path));
        }
        const watch = next.projects.subscribeFileChanges;
        if (!place.watchesFiles || watch === undefined) return;
        const key = keyOf(place, path);
        stop = watchProjectFile(watch, { cwd: place.cwd, relativePath: path }, (event) => {
          if (event.type === "deleted") {
            if (readsText) void load(place, path);
            return;
          }
          const file = files.get(key) ?? UNREAD;
          if (!readsText) {
            // The first one names what the app is reading already.
            const isNew =
              event.type === "changed" ||
              (file.noticed !== undefined && file.noticed !== event.version);
            if (event.version !== file.noticed) write(key, { noticed: event.version });
            if (isNew) readAgain(key);
            return;
          }
          const version = event.version ?? "";
          const isShown = () => {
            const { version: shown, error } = files.get(key) ?? UNREAD;
            return shown === version && error === null;
          };
          const running = reads.get(key);
          if (running === undefined) {
            if (!isShown()) void load(place, path);
            return;
          }
          // The read on its way may have begun before the change.
          void running.then(() => {
            if (api === next && followed === key && !isShown()) void load(place, path);
          });
        });
      },
      /** Something changed in the folder. A machine that tells of single files has said which. */
      outdate: () => {
        const place = readPlace();
        if (place === null || place.api === null || place.watchesFiles) return;
        const key = keyOf(place, path);
        if (!readsText) return readAgain(key);
        void (reads.get(key)?.then(() => load(place, path)) ?? load(place, path));
      },
      stop: () => {
        stop();
        hold(null);
      },
    };
  }

  return {
    read,
    load,
    follow,
    /** The app could not read the bytes: it tries again over the next connection. */
    missed: (place: FilesPlace, path: string): void => {
      const key = keyOf(place, path);
      // An image inside a rendered text has no screen of its own to try again.
      if (followers.has(key)) write(key, { missed: true });
    },
    /** Drops every text of a machine; a read on its way brings nothing back. */
    forget: (environmentId: string): void => {
      for (const key of [...files.keys()]) {
        if (key.startsWith(`${environmentId}\n`)) files.delete(key);
      }
      // Whoever still shows such a file can then start a read of its own.
      for (const key of [...reads.keys()]) {
        if (key.startsWith(`${environmentId}\n`)) reads.delete(key);
      }
      changed();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
