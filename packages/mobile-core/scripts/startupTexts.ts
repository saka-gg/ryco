import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { mobileConnectionMessages } from "@ryco/client-runtime/i18n/messages/mobileConnection";
import { mobileNavigationMessages } from "@ryco/client-runtime/i18n/messages/mobileNavigation";

import mobileConnection from "../../client-runtime/src/i18n/catalogs/de/mobileConnection.ts";
import mobileNavigation from "../../client-runtime/src/i18n/catalogs/de/mobileNavigation.ts";
import { connectionTexts } from "../src/features/connection/texts.ts";
import { navigationTexts } from "../src/features/navigation/texts.ts";
import { HEADER, member, type SwiftFile } from "./swiftContract.ts";

type Labels = Record<string, string | Record<string, string>>;

function initializer(labels: Labels) {
  const quote = (value: string) => JSON.stringify(value);
  return Object.entries(labels)
    .map(([field, value]) => {
      const literal =
        typeof value === "string"
          ? quote(value)
          : "[" +
            Object.entries(value)
              .map(([key, text]) => quote(key) + ": " + quote(text))
              .join(", ") +
            "]";
      return "      " + member(field) + ": " + literal;
    })
    .join(",\n");
}

/** Until the first snapshot, and even if the core cannot start, use the device language.
 * Generate from the same view models so the app never maintains a second set of strings. */
export function startupTextsSource(): SwiftFile {
  const snapshot = (locale: "en" | "de") => ({
    selection: resolveLocaleSelection(locale, []),
    bundle: locale === "de" ? { mobileConnection, mobileNavigation } : null,
  });
  const defaults = (type: string, render: (language: "en" | "de") => Labels) =>
    `extension ${type}TextsTopic.State {
  public static let startup: Self = {
    if Bundle.main.preferredLocalizations.first == "de" {
      return Self(
${initializer(render("de"))}
      )
    }
    return Self(
${initializer(render("en"))}
    )
  }()
}
`;
  return {
    name: "StartupTexts.swift",
    content:
      HEADER +
      "import Foundation\n\n" +
      defaults("Navigation", (language) =>
        navigationTexts(i18n.translator(snapshot(language), mobileNavigationMessages)),
      ) +
      "\n" +
      defaults("Connection", (language) =>
        connectionTexts(i18n.translator(snapshot(language), mobileConnectionMessages)),
      ),
  };
}
