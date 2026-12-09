/**
 * The shape of a translated locale's bundle: every namespace, every key (`LocaleMessages`).
 * Type-only, so the English catalogs stay out of every chunk but their consumers'.
 */
import type { MessageNamespace, SourceCatalog, TranslationCatalog } from "../messages.ts";
import type { SOURCE_NAMESPACES } from "./en/index.ts";

type Namespaces = (typeof SOURCE_NAMESPACES)[number];

type SourceOf<Namespace> =
  Namespace extends MessageNamespace<string, infer Source extends SourceCatalog> ? Source : never;

/** One translated locale's bundle: every namespace, every key. */
export type LocaleMessages = {
  readonly [Namespace in Namespaces as Namespace["id"]]: TranslationCatalog<SourceOf<Namespace>>;
};
