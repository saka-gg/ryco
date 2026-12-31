import { i18n } from "@ryco/client-runtime/i18n";
import { mobileFileEditorMessages } from "@ryco/client-runtime/i18n/messages/mobileFileEditor";
import { subscribeEnvironmentServerConfigs } from "@ryco/client-runtime/rpc";
import {
  classifyWorkspaceFilePath,
  normalizeWorkspaceRelativePath,
  workspaceFileBasename,
} from "@ryco/client-runtime/state/files";
import type { ProjectReadFileResult } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { CommandFailure, type TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import { registerEnvironmentDevicePurge } from "../../persistence/environmentDevicePurge.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { Places } from "../files/places.ts";
import type { fileEditorContract } from "./contract.ts";
import {
  draftProblem,
  editorFailure,
  editorProblem,
  fileChangedSinceOpened,
  fileEditBase,
  fileEditState,
  fileWriteInput,
  type FileEditBase,
} from "./model.ts";
import { watchEditorFile } from "./watch.ts";

type Page = (typeof fileEditorContract)["topics"]["page"];
export type EditorRef = Page["params"]["Type"];
type Edit = (typeof fileEditorContract)["commands"]["edit"]["payload"]["Type"];
type Reload = (typeof fileEditorContract)["commands"]["reload"]["payload"]["Type"];
type Live = NonNullable<ReturnType<Places["live"]>>;
type SaveError = ReturnType<typeof editorFailure>["kind"];
const text = () => i18n.translator(i18n.getSnapshot(), mobileFileEditorMessages);
const failure = (message: string) => new CommandFailure("failed", message);
export const staleEditor = () => failure(text()("stale"));
const same = (a: Live | null, b: Live | null) =>
  a?.shell === b?.shell && a?.key === b?.key && a?.api === b?.api;

export function editorSession(core: PhoneCore, places: Places, ref: EditorRef, closed: () => void) {
  const { path } = ref;
  const kind = classifyWorkspaceFilePath(path);
  const valid =
    !!ref.editorId &&
    path === normalizeWorkspaceRelativePath(path) &&
    !path.includes("\0") &&
    path.trim() === path &&
    kind !== "binary" &&
    kind !== "image" &&
    (ref.projectId === null) !== (ref.threadId === null);
  const { appLifecycle, randomUUID } = core.platform;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  let unwatch = () => {};
  let stop = () => {};
  let source: Live | null = null;
  // Pin the original worktree, independently of connection changes or equal file versions.
  let checkout: string | null = null;
  let revision: string | null = null;
  let sequence = 0;
  let token: string | null = null;
  let base: FileEditBase | null = null;
  let draft: string | null = null;
  let latest: ProjectReadFileResult | null = null;
  let unsupported: ProjectReadFileResult | null = null;
  let loading = false;
  let reading = 0;
  let saving = false;
  let saved = false;
  let saveError: SaveError | null = null;
  let readFailed = false;
  let changedOnDisk = false;
  let refreshAfterSave = false;
  const dirty = () => !!base && draft !== base.contents;
  function measurements() {
    const stats = derived(({ original, draft }: { original: string; draft: string }) =>
      fileEditState(original, draft),
    );
    const draftError = derived(
      ({ base, draft, t }: { base: FileEditBase; draft: string; t: ReturnType<typeof text> }) =>
        draftProblem(draft, base, t),
    );
    return { stats, draftError };
  }
  let memo = measurements();
  let forgotten = false;
  let broadcasting = false;
  const readPlace = () =>
    valid && !forgotten && appLifecycle.isForeground()
      ? places.live(ref, WS_METHODS.projectsReadFile)
      : null;
  const writePlace = () => places.live(ref, WS_METHODS.projectsWriteFile, true);
  const moved = () => {
    const place = places.read(ref);
    return !!(place && checkout && place.key !== checkout);
  };
  const problem = () => {
    const t = text();
    if (!valid) return t("invalid");
    if (moved()) return t("moved");
    if (forgotten || !places.read(ref)) return t("missing");
    if (places.deniesRead(ref)) return t("denied");
    if (!source || !same(source, readPlace())) return t("offline");
    if (unsupported) return editorProblem(unsupported, t) ?? t("readFailed");
    if (!same(source, writePlace()) || !source.api.projects.writeFile) return t("denied");
    if (base && draft !== null) return memo.draftError({ base, draft, t });
    return null;
  };
  const conflict = () => {
    const t = text();
    if (saveError === "deleted" || saveError === "conflict")
      return editorFailure({ reason: saveError }, t).message;
    return changedOnDisk || fileChangedSinceOpened(base, latest) ? t("changed") : null;
  };
  const canSave = () =>
    dirty() &&
    !loading &&
    !saving &&
    !problem() &&
    !conflict() &&
    !readFailed &&
    saveError !== "unsupported";
  function seed(read: ProjectReadFileResult) {
    base = fileEditBase(read);
    draft = read.contents;
    sequence = 0;
    token = null;
    latest = null;
    revision = randomUUID();
    saveError = null;
    changedOnDisk = false;
    saved = false;
  }

  /** A refresh can only update the comparison. A confirmed reload may replace the draft,
   * provided no keystroke arrived while the replacement was on its way. */
  async function load(replace = false) {
    const place = source;
    if (!place || !same(place, readPlace()) || moved()) return false;
    if (saving) {
      refreshAfterSave = true;
      return false;
    }
    const attempt = ++reading;
    const before = sequence;
    const current = () =>
      attempt === reading && source === place && same(place, readPlace()) && !moved();
    loading = true;
    readFailed = false;
    notify();
    try {
      const read = await place.api.projects.readFile({ cwd: place.cwd, relativePath: path });
      if (!current()) return false;
      if (read.relativePath !== path || read.unchanged) throw staleEditor();
      if (editorProblem(read, text())) {
        unsupported = read;
        latest = null;
        return false;
      }
      unsupported = null;
      if (!base || (replace && sequence === before)) {
        seed(read);
        return true;
      }
      latest = read;
      changedOnDisk = fileChangedSinceOpened(base, read);
      return !replace;
    } catch {
      if (current()) readFailed = true;
      return false;
    } finally {
      if (attempt === reading) {
        loading = false;
        notify();
      }
    }
  }

  function disconnect() {
    reading++;
    loading = false;
    unwatch();
    unwatch = () => {};
    source = null;
    latest = null;
    unsupported = null;
  }
  function follow() {
    const next = readPlace();
    if (moved() || !next) {
      disconnect();
    } else if (!same(next, source) || source?.watchesFiles !== next.watchesFiles) {
      disconnect();
      checkout ??= next.key;
      source = next;
      void load();
      const watch = places.live(ref, WS_METHODS.projectsSubscribeFileChanges);
      if (watch && same(next, watch)) {
        unwatch = watchEditorFile(watch, path, (event) => {
          if (source !== next || !same(next, readPlace())) return;
          if (saving) {
            refreshAfterSave = true;
            return;
          }
          if (event.type === "deleted") {
            reading++;
            loading = false;
            saveError = "deleted";
            latest = null;
            notify();
            return;
          }
          if (
            event.version &&
            event.version === (latest ?? base)?.version &&
            !readFailed &&
            !saveError
          )
            return;
          changedOnDisk = base !== null;
          void load();
        });
      }
    }
    notify();
  }
  function purge() {
    memo = measurements();
    forgotten = true;
    disconnect();
    checkout = null;
    revision = null;
    sequence = 0;
    token = null;
    base = null;
    draft = null;
    readFailed = false;
    saved = false;
    changedOnDisk = false;
    saveError = null;
    refreshAfterSave = false;
  }

  function edit(input: Edit) {
    if (
      !base ||
      !revision ||
      input.revision !== revision ||
      input.sequence < sequence ||
      (input.sequence === sequence && input.draft !== draft)
    )
      throw staleEditor();
    if (input.sequence > sequence) {
      draft = input.draft;
      sequence = input.sequence;
      token = dirty() ? randomUUID() : null;
      saved = false;
      if (saveError === "failed") saveError = null;
      notify();
    }
    return {};
  }
  async function save(input: Edit) {
    edit(input);
    const place = source;
    if (saving) throw failure(text()("pending"));
    if (!place || !base || !canSave()) throw failure(problem() ?? conflict() ?? text()("stale"));
    const request = fileWriteInput({
      cwd: place.cwd,
      relativePath: path,
      contents: input.draft,
      base,
    });
    saving = true;
    saveError = null;
    refreshAfterSave = false;
    notify();
    try {
      if (!same(place, writePlace()) || moved() || revision !== input.revision) throw staleEditor();
      const answer = await place.api.projects.writeFile(request);
      if (
        answer.relativePath !== path ||
        !answer.version?.trim() ||
        answer.version !== answer.version.trim() ||
        answer.version.length > 128
      )
        throw staleEditor();
      if (revision !== input.revision || !same(place, writePlace()) || moved()) throw staleEditor();
      // This acknowledgment covers only the text sent. Newer keystrokes stay dirty.
      base = { ...base, contents: input.draft, version: answer.version };
      latest = null;
      token = dirty() ? randomUUID() : null;
      saved = !dirty();
      broadcasting = true;
      try {
        core.checkoutChanges.notify(place.environmentId, place.cwd);
      } finally {
        broadcasting = false;
      }
      return { saved: true, dirty: dirty() };
    } catch (cause) {
      if (revision !== input.revision) throw staleEditor();
      const error = editorFailure(cause, text());
      saveError = error.kind;
      if (error.kind === "conflict" || !same(place, source)) refreshAfterSave = true;
      throw failure(error.message);
    } finally {
      saving = false;
      if (refreshAfterSave && source) void load();
      notify();
    }
  }

  return {
    subscribe(callback: () => void) {
      listeners.add(callback);
      if (listeners.size === 1) {
        stop = subscribeAll(
          [
            places.subscribe,
            core.settings.subscribeConnections,
            subscribeEnvironmentServerConfigs,
            i18n.subscribe,
            (changed) => appLifecycle.subscribe(() => changed()),
            () =>
              registerEnvironmentDevicePurge((id, reason) => {
                if (id === ref.environmentId) {
                  // The open editor owns the unsent draft and its original version. Neither is cached content.
                  if (reason === "forget") purge();
                  else latest = null;
                  notify();
                }
              }),
            () =>
              core.checkoutChanges.subscribe((id, cwd) => {
                if (
                  !broadcasting &&
                  source?.environmentId === id &&
                  (!cwd || cwd === source.cwd) &&
                  !source.watchesFiles
                )
                  void load();
              }),
          ],
          follow,
        );
        follow();
      }
      return () => {
        listeners.delete(callback);
        if (listeners.size) return;
        stop();
        purge();
        closed();
      };
    },
    read(): TopicValue<Page> {
      const t = text();
      const visible = valid && !forgotten && !places.deniesRead(ref);
      const lines =
        draft === null ? null : memo.stats({ original: base?.contents ?? "", draft }).lineCount;
      const comparison = latest && latest.version !== base?.version ? latest.contents : null;
      const error = saveError
        ? editorFailure({ reason: saveError }, t).message
        : readFailed
          ? t("readFailed")
          : null;
      return {
        state: {
          title: visible ? workspaceFileBasename(path) : t("title"),
          revision: visible ? revision : null,
          sequence: visible ? sequence : 0,
          draft: visible ? draft : null,
          dirty: visible && dirty(),
          loading: visible && loading,
          saving: visible && saving,
          canSave: visible && canSave(),
          problem: problem(),
          error: visible ? error : null,
          conflict: visible ? conflict() : null,
          latest: visible ? comparison : null,
          save: t("save"),
          saveLabel: t("saveLabel"),
          copy: t("copy"),
          compare: visible && comparison !== null ? t("compare") : null,
          lines: visible && lines !== null ? t("lines", { count: lines }) : null,
          reload: visible && source && base && !saving && !loading ? t("reload") : null,
          retry: visible && source && error && !saving && !loading ? t("retry") : null,
          status: !visible
            ? null
            : saving
              ? t("saving")
              : loading
                ? t("loading")
                : saved
                  ? t("saved")
                  : null,
          discard:
            visible && token && dirty()
              ? {
                  token,
                  title: t("discardTitle"),
                  detail: t("discardDetail"),
                  discard: t("discard"),
                  keep: t("keep"),
                }
              : null,
        },
        lists: {},
      };
    },
    edit,
    save,
    async refresh() {
      if (!(await load())) throw failure(text()("readFailed"));
      return {};
    },
    async reload(input: Reload) {
      if (!base || input.revision !== revision || input.confirmToken !== token || saving || loading)
        throw staleEditor();
      if (!(await load(true))) throw failure(readFailed ? text()("readFailed") : text()("stale"));
      return {};
    },
  };
}
