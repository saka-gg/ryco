/**
 * The interface language at run time: which locale is showing, its loaded translations, and a
 * translator per namespace. Each app feeds it a {@link LocaleSelection} (web from
 * `navigator.languages` and the `language` client setting, mobile from its own adapters) and
 * reads it through a hook of its own; this module has no React or DOM.
 *
 * English is always present: each namespace's English catalog is bundled with the code that uses
 * it. Another locale's translations arrive as one lazily loaded bundle. A new selection is
 * published only once its bundle has loaded, so every surface switches language in the same
 * render and nothing flashes half-translated. A bundle that fails to load leaves the interface in
 * English, and the next selection tries again.
 */
import {
  type LocaleCode,
  type LocaleSelection,
  type TranslatedLocaleCode,
  SOURCE_LOCALE,
  resolveLocaleSelection,
  SYSTEM_LANGUAGE,
} from "./locales.ts";
import {
  type MessageArgs,
  type MessageNamespace,
  type RichMessageArgs,
  type SourceCatalog,
  formatMessage,
  formatRichMessage,
} from "./messages.ts";
import { messageFormatContextFor } from "./intl.ts";

/** One locale's translations, by namespace id. */
export interface LocaleBundle {
  readonly [namespaceId: string]: { readonly [key: string]: unknown } | undefined;
}

export type LocaleBundleLoaders = {
  readonly [Code in TranslatedLocaleCode]: () => Promise<LocaleBundle>;
};

export interface I18nSnapshot {
  readonly selection: LocaleSelection;
  /** The shown locale's translations; `null` while the source locale shows. */
  readonly bundle: LocaleBundle | null;
}

export interface Translator<Source extends SourceCatalog> {
  <Key extends keyof Source & string>(key: Key, ...args: MessageArgs<Source[Key]>): string;
  /** Parts for rich text: tag renderers and node placeholders come back in place. */
  rich<Node, Key extends keyof Source & string>(
    key: Key,
    ...args: RichMessageArgs<Source[Key], Node>
  ): Array<string | Node>;
  readonly locale: LocaleCode;
}

export interface I18nRuntime {
  readonly getSnapshot: () => I18nSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Shows a selection once its locale's bundle is loaded. Resolves when it is showing. */
  readonly select: (selection: LocaleSelection) => Promise<void>;
  /** Starts loading a locale's bundle without showing it, e.g. while a menu is open. */
  readonly preload: (locale: LocaleCode) => Promise<void>;
  readonly translator: <Source extends SourceCatalog>(
    snapshot: I18nSnapshot,
    namespace: MessageNamespace<string, Source>,
  ) => Translator<Source>;
}

export function createI18nRuntime(loaders: LocaleBundleLoaders): I18nRuntime {
  const listeners = new Set<() => void>();
  const bundles = new Map<LocaleCode, LocaleBundle>();
  const loading = new Map<LocaleCode, Promise<LocaleBundle | null>>();
  let snapshot: I18nSnapshot = {
    selection: resolveLocaleSelection(SYSTEM_LANGUAGE, []),
    bundle: null,
  };
  let latestRequest = 0;
  const translators = new WeakMap<I18nSnapshot, Map<string, Translator<SourceCatalog>>>();

  const publish = (next: I18nSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  const load = (locale: LocaleCode): Promise<LocaleBundle | null> => {
    if (locale === SOURCE_LOCALE) return Promise.resolve(null);
    const ready = bundles.get(locale);
    if (ready) return Promise.resolve(ready);
    const pending = loading.get(locale);
    if (pending) return pending;
    const next = loaders[locale as TranslatedLocaleCode]()
      .then((bundle) => {
        bundles.set(locale, bundle);
        return bundle;
      })
      .catch((error: unknown) => {
        console.warn(`The ${locale} interface translations did not load.`, error);
        return null;
      })
      .finally(() => loading.delete(locale));
    loading.set(locale, next);
    return next;
  };

  const sameSelection = (left: LocaleSelection, right: LocaleSelection) =>
    left.preference === right.preference &&
    left.locale === right.locale &&
    left.regionalLocale === right.regionalLocale &&
    left.direction === right.direction;

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    select: async (selection) => {
      const request = ++latestRequest;
      if (sameSelection(selection, snapshot.selection)) return;
      const bundle = await load(selection.locale);
      if (request !== latestRequest) return;
      if (selection.locale !== SOURCE_LOCALE && bundle === null) {
        // Shown in English until a later selection loads; `lang` must say so too.
        publish({
          selection: { ...selection, locale: SOURCE_LOCALE, direction: "ltr" },
          bundle: null,
        });
        return;
      }
      publish({ selection, bundle });
    },
    preload: async (locale) => {
      await load(locale);
    },
    translator: <Source extends SourceCatalog>(
      current: I18nSnapshot,
      namespace: MessageNamespace<string, Source>,
    ): Translator<Source> => {
      let byNamespace = translators.get(current);
      if (!byNamespace) {
        byNamespace = new Map();
        translators.set(current, byNamespace);
      }
      const existing = byNamespace.get(namespace.id);
      if (existing) return existing as unknown as Translator<Source>;
      const translate = createTranslator(current, namespace);
      byNamespace.set(namespace.id, translate as unknown as Translator<SourceCatalog>);
      return translate;
    },
  };
}

/** A namespace's translator for one snapshot: its translations, else English, else the key. */
function createTranslator<Source extends SourceCatalog>(
  current: I18nSnapshot,
  namespace: MessageNamespace<string, Source>,
): Translator<Source> {
  const context = messageFormatContextFor(current.selection);
  const translations = current.bundle?.[namespace.id];
  const lookup = (key: string) =>
    (translations?.[key] as Source[string] | undefined) ?? namespace.source[key] ?? key;
  return Object.assign(
    (key: string, params?: Readonly<Record<string, unknown>>) =>
      formatMessage(lookup(key), params, context),
    {
      rich: (key: string, params?: Readonly<Record<string, unknown>>) =>
        formatRichMessage(lookup(key), params, context),
      locale: current.selection.locale,
    },
  ) as unknown as Translator<Source>;
}

const SOURCE_SNAPSHOT: I18nSnapshot = {
  selection: resolveLocaleSelection(SOURCE_LOCALE, []),
  bundle: null,
};

/**
 * A namespace's English, as a translator: for shared logic's tests, and for callers that show
 * English on purpose. Interface code reads the runtime's translator for the language showing.
 */
export function sourceTranslator<Source extends SourceCatalog>(
  namespace: MessageNamespace<string, Source>,
): Translator<Source> {
  return createTranslator(SOURCE_SNAPSHOT, namespace);
}
