import { describe, expect, it } from "vite-plus/test";

import { SOURCE_NAMESPACES } from "./catalogs/en/index.ts";
import { LOCALE_BUNDLE_LOADERS } from "./catalogs/loaders.ts";
import { checkLocaleBundle, duplicateNamespaceIds } from "./catalogCheck.ts";
import { SUPPORTED_LOCALES, type TranslatedLocaleCode } from "./locales.ts";
import { defineMessages } from "./messages.ts";

const translated = SUPPORTED_LOCALES.filter((locale) => locale.review !== "source").map(
  (locale) => locale.code as TranslatedLocaleCode,
);

describe("shipped catalogs", () => {
  it("give every namespace its own id", () => {
    expect(duplicateNamespaceIds(SOURCE_NAMESPACES)).toEqual([]);
  });

  it("have a loader for every translated locale and nothing else", () => {
    expect(Object.keys(LOCALE_BUNDLE_LOADERS).toSorted()).toEqual(translated.toSorted());
  });

  it.each(translated)(
    "translate every English message into %s, placeholders and tags intact",
    async (code) => {
      const bundle = await LOCALE_BUNDLE_LOADERS[code]();
      expect(checkLocaleBundle(code, SOURCE_NAMESPACES, bundle)).toEqual([]);
    },
  );
});

describe("checkLocaleBundle", () => {
  const source = defineMessages("ns", {
    plain: "On {device}",
    rich: "Close <kbd>Esc</kbd>",
    plural: { one: "{count} chat", other: "{count} chats" },
  });

  it("reports missing, extra and mismatched messages", () => {
    const problems = checkLocaleBundle("de", [source], {
      ns: {
        plain: "Auf {geraet}",
        rich: "Schließen Esc",
        plural: { other: "{count} Chats", few: "x" },
        stray: "?",
      },
      other: {},
    }).map(({ namespace, key, problem }) => `${namespace}/${key}: ${problem}`);
    expect(problems).toEqual([
      "other/null: no English namespace has this id",
      "ns/stray: not in the English catalog",
      "ns/plain: placeholders differ: English device, de geraet",
      "ns/rich: tags differ: English kbd, de none",
      "ns/plural: plural lacks the form(s) one",
      "ns/plural: plural form(s) few unused in de",
    ]);
  });

  it("reports a missing namespace and wrong message kinds", () => {
    expect(checkLocaleBundle("de", [source], {})).toEqual([
      { locale: "de", namespace: "ns", key: null, problem: "namespace missing" },
    ]);
    const problems = checkLocaleBundle("de", [source], {
      ns: { plain: { other: "x" }, rich: "Schließen <kbd>Esc</kbd>", plural: "Chats" },
    }).map(({ key, problem }) => `${key}: ${problem}`);
    expect(problems).toEqual([
      "plain: English is a plain message; the translation is not a string",
      "plural: English is a plural message; the translation is not",
    ]);
  });

  it("lets a plural form leave out the count, but not invent a placeholder", () => {
    const ok = {
      ns: {
        plain: "Auf {device}",
        rich: "<kbd>Esc</kbd>",
        plural: { one: "Ein Chat", other: "{count} Chats" },
      },
    };
    expect(checkLocaleBundle("de", [source], ok)).toEqual([]);
    const invented = { ns: { ...ok.ns, plural: { one: "{n} Chat", other: "{count} Chats" } } };
    expect(checkLocaleBundle("de", [source], invented).map((p) => p.problem)).toEqual([
      "placeholder(s) English lacks: n",
    ]);
  });
});
