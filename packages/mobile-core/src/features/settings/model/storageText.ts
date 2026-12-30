/**
 * What a machine says about its storage, in the chosen language. It answers with fixed English
 * sentences (`apps/server/src/storage/StorageService.ts`), sometimes one after the other with an
 * error of its system behind them. A sentence that is not known here stays as the machine said it.
 */
import type { Translator } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

type Words = typeof mobileSettingsMessages.source;
type StorageTranslator = Translator<Words>;

/** Filled in by the machine, so matched below instead of word for word. */
const FILLED_IN = [
  "storageText.mergedPullRequest",
  "storageText.mergedInto",
  "storageText.cachesToo",
  "storageText.cachesTooMore",
] as const;
type FilledIn = (typeof FILLED_IN)[number];
type SentenceKey = Exclude<Extract<keyof Words, `storageText.${string}`>, FilledIn>;

const isSentence = (key: string): key is SentenceKey =>
  key.startsWith("storageText.") && !FILLED_IN.some((filled) => filled === key);

/** The machine's sentences, the longest first: one may begin like another. */
export const STORAGE_SENTENCES: ReadonlyArray<{
  readonly key: SentenceKey;
  readonly english: string;
}> = Object.keys(mobileSettingsMessages.source)
  .filter(isSentence)
  .map((key) => ({ key, english: mobileSettingsMessages.source[key] }))
  .toSorted((left, right) => right.english.length - left.english.length);

const MERGED_THROUGH = /^Its branch is merged through pull request #(\d+)\./;
const MERGED_INTO = /^Its branch is contained in (\S+)\.(?= |$)/;
const CACHES_TOO = /^Its cache folders \((.+?)(?: and (\d+) more)?\) go with it\./;

/** The sentence `text` begins with: how long it is there, and what it says. */
function firstSentence(
  text: string,
  t: StorageTranslator,
): { readonly length: number; readonly said: string } | null {
  const known = STORAGE_SENTENCES.find(({ english }) => text.startsWith(english));
  if (known !== undefined) return { length: known.english.length, said: t(known.key) };
  const through = MERGED_THROUGH.exec(text);
  if (through !== null) {
    const [{ length }, number = ""] = through;
    return { length, said: t("storageText.mergedPullRequest", { number }) };
  }
  const into = MERGED_INTO.exec(text);
  if (into !== null) {
    const [{ length }, ref = ""] = into;
    return { length, said: t("storageText.mergedInto", { ref }) };
  }
  const caches = CACHES_TOO.exec(text);
  if (caches === null) return null;
  const [{ length }, names = "", more] = caches;
  return {
    length,
    said:
      more === undefined
        ? t("storageText.cachesToo", { names })
        : t("storageText.cachesTooMore", { names, count: Number(more) }),
  };
}

export function storageText(text: string, t: StorageTranslator): string {
  const said: Array<string> = [];
  let rest = text;
  while (rest !== "") {
    const sentence = firstSentence(rest, t);
    if (sentence === null) {
      said.push(rest);
      break;
    }
    said.push(sentence.said);
    rest = rest.slice(sentence.length).trimStart();
  }
  return said.join(" ");
}

/** The machine's own folders have fixed ids; everything else is named after its project. */
const LABELS = {
  history: "storageLabel.history",
  "database-backups": "storageLabel.databaseBackups",
  attachments: "storageLabel.attachments",
  "task-files": "storageLabel.taskFiles",
  logs: "storageLabel.logs",
  "archives-and-secrets": "storageLabel.protected",
} as const;

export const storageEntryLabel = (
  { id, label }: { readonly id: string; readonly label: string },
  t: StorageTranslator,
): string => (Object.hasOwn(LABELS, id) ? t(LABELS[id as keyof typeof LABELS]) : label);
