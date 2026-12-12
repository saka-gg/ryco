import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import { useTranslation } from "~/i18n";
import {
  offlineReviewKey,
  OFFLINE_REVIEW_MAX_AGE_MS,
  type OfflineReview,
} from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import { BookmarkIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  reviewStores,
  reviewStoreKey,
  subscribeReviewStores,
  type ReviewStore,
} from "./reviewStorage";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";

/** The offline shell can display saved text without loading any live review UI. */
export default function SavedReviewLibrary() {
  const key = useSyncExternalStore(subscribeReviewStores, reviewStoreKey);
  return key === "[]" ? null : <OpenReviews key={key} />;
}

type SavedEntry = { store: ReviewStore; review: OfflineReview };
const copyKey = (entry: SavedEntry) =>
  JSON.stringify([entry.store.key, offlineReviewKey(entry.review), entry.review.savedAt]);
const date = (ms: number) => new Date(ms).toLocaleString();

function OpenReviews() {
  const t = useTranslation(pullRequestsChangesMessages);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
        onClick={() => setOpen(true)}
      >
        <BookmarkIcon className="size-3.5" />
        {t("offline.title")}
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogPopup className="sm:max-w-4xl">
            <SavedReviews />
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}

/** No live reader, navigation to external links, remote markup or mutation providers. */
function SavedReviews() {
  const t = useTranslation(pullRequestsChangesMessages);
  const [entries, setEntries] = useState<SavedEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [failure, setFailure] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let generation: symbol | null = null;
    let timer: number | undefined;
    const load = () => {
      const active = Symbol();
      generation = active;
      window.clearTimeout(timer);
      void Promise.all(
        reviewStores().map(async (store) =>
          (await store.read()).map((review) => ({ store, review })),
        ),
      )
        .then((groups) => {
          if (active !== generation) return;
          const rows = groups.flat().toSorted((a, b) => b.review.savedAt - a.review.savedAt);
          setFailure(false);
          setEntries(rows);
          const firstExpiry = rows.at(-1)?.review.savedAt;
          if (firstExpiry !== undefined)
            timer = window.setTimeout(
              load,
              Math.max(0, firstExpiry + OFFLINE_REVIEW_MAX_AGE_MS - Date.now()),
            );
        })
        .catch(() => {
          if (active === generation) {
            setEntries([]);
            setFailure(true);
          }
        });
    };
    const stop = subscribeReviewStores(load);
    load();
    return () => {
      generation = null;
      window.clearTimeout(timer);
      stop();
    };
  }, []);
  const entry = entries?.find((row) => copyKey(row) === selected);
  const normalized = query.toLowerCase().trim();
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words">
          {entry ? "#" + entry.review.number + " · " + entry.review.title : t("offline.title")}
        </DialogTitle>
        <DialogDescription>{t("offline.description")}</DialogDescription>
      </DialogHeader>
      <DialogPanel className="space-y-3 text-sm">
        {failure ? <p role="alert">{t("offline.access")}</p> : null}
        {entry ? (
          <>
            <Button size="sm" variant="outline" onClick={() => setSelected(null)}>
              {t("offline.all")}
            </Button>
            <p className="text-xs wrap-anywhere">
              {entry.store.label} · {entry.review.viewer} ·{" "}
              {t("offline.date", { date: date(entry.review.savedAt) })} ·{" "}
              {entry.review.baseSha.slice(0, 9)} → {entry.review.headSha.slice(0, 9)}
            </p>
            <pre
              tabIndex={0}
              aria-label={t("offline.patch")}
              className="max-h-[55vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs select-text"
            >
              {entry.review.patch}
            </pre>
          </>
        ) : (
          <>
            {entries && entries.length > 1 ? (
              <input
                type="search"
                aria-label={t("offline.search")}
                placeholder={t("offline.search")}
                className="w-full rounded-md border px-3 py-2"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            ) : null}
            {!entries ? (
              <p role="status">{t("offline.loading")}</p>
            ) : entries.length === 0 ? (
              <p>{t("offline.empty")}</p>
            ) : null}
            {entries
              ?.filter(({ review, store }) =>
                [review.title, review.url, store.label, String(review.number)].some((field) =>
                  field.toLowerCase().includes(normalized),
                ),
              )
              .map((row) => {
                const { review, store } = row;
                return (
                  <div key={copyKey(row)} className="flex items-center gap-3 border-b pb-2">
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left hover:underline"
                      onClick={() => setSelected(copyKey(row))}
                    >
                      <span className="block wrap-anywhere">
                        #{review.number} · {review.title}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {store.label} · {review.viewer} · {date(review.savedAt)}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {review.url}
                      </span>
                    </button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t("offline.remove", { title: review.title })}
                      onClick={() => {
                        void store
                          .edit({ action: "remove", review })
                          .then((ok) => setFailure(!ok))
                          .catch(() => setFailure(true));
                      }}
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                );
              })}
          </>
        )}
      </DialogPanel>
    </>
  );
}
