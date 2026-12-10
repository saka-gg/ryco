/**
 * German for Einstellungen → Sicherheit eines Geräts. Machine-translated; needs review by a fluent reader
 * (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsSecurityMessages } from "../en/settingsSecurity.ts";

export default {
  "secretReference.hint":
    "Oder ein Verweis, den das Gerät liest, wenn es den Wert braucht: op://vault/item/field (1Password) oder keychain://service/account.",
  "secretReference.notConnected": "Dieses Gerät ist nicht verbunden.",
  "secretReference.checkFailed": "Der Verweis konnte nicht geprüft werden.",
  "secretReference.unsupported":
    "Dieses Gerät kennt noch keine Secret-Verweise und würde diesen Text als Wert verwenden. Aktualisiere zuerst Ryco darauf.",
  "secretReference.readFrom": "Wird auf diesem Gerät aus {provider} gelesen",
  "secretReference.invalid": "Kein gültiger {provider}-Verweis. Schreib ihn als {example}.",
  "secretReference.checking": "Prüft …",
  "secretReference.checkAgain": "Erneut prüfen",
  "secretReference.check": "Prüfen",
  "secretReference.provider.onePassword": "1Password",
  "secretReference.provider.keychain": "Schlüsselbund",
  "secretReference.state.resolved": "Lesbar",
  "secretReference.state.locked": "Gesperrt",
  "secretReference.state.denied": "Zugriff verweigert",
  "secretReference.state.notFound": "Nicht gefunden",
  "secretReference.state.unavailable": "Nicht verfügbar",
  "secretReference.state.timeout": "Keine Antwort",
  "secretReference.state.invalid": "Ungültig",
} as const satisfies TranslationCatalog<typeof settingsSecurityMessages.source>;
