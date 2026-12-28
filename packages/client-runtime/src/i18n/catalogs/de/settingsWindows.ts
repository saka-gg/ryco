/**
 * German for the Windows-only settings (`../en/settingsWindows.ts`). Machine-translated; needs
 * review by a fluent reader (`review: "machine"` in SUPPORTED_LOCALES until then).
 */
import type { TranslationCatalog } from "../../messages.ts";
import type { settingsWindowsMessages } from "../en/settingsWindows.ts";

export default {
  "firewall.title": "Windows-Firewall",
  "firewall.open": "Deine anderen Geräte erreichen Ryco auf diesem PC direkt.",
  "firewall.closed":
    "Die Windows-Firewall lässt deine anderen Geräte nicht direkt zu Ryco auf diesem PC. Sie nehmen stattdessen Tailscale oder den Hub, was langsamer sein kann.",
  "firewall.closedHint":
    "Windows fragt einmal nach einem Administrator. Nur Geräte in deinem privaten Netzwerk kommen herein, und nur zu Ryco.",
  "firewall.publicNetwork":
    "Dieser PC behandelt sein Netzwerk als öffentlich, deshalb bleibt Ryco dafür geschlossen. Stelle das Netzwerk zu Hause in den Windows-Einstellungen auf privat.",
  "firewall.managed":
    "Die Windows-Firewall blockiert hier alle eingehenden Verbindungen, oder deine Organisation entscheidet darüber. Ryco kann das nicht ändern.",
  "firewall.unknown":
    "Windows hat nicht gesagt, ob deine anderen Geräte Ryco auf diesem PC erreichen.",
  "firewall.status.open": "Erlaubt",
  "firewall.status.closed": "Blockiert",
  "firewall.status.publicNetwork": "Öffentliches Netzwerk",
  "firewall.status.managed": "Von Windows blockiert",
  "firewall.status.unknown": "Unbekannt",
  "firewall.allow": "In der Windows-Firewall erlauben",
  "firewall.allowing": "Warten auf Windows …",
  "firewall.openNetworkSettings": "Netzwerkeinstellungen öffnen",
  "firewall.checkAgain": "Erneut prüfen",
  "firewall.declined":
    "Es wurde nichts geändert: Windows hat keine Zustimmung eines Administrators bekommen.",
  "firewall.failed":
    "Windows hat die Regel nicht übernommen. Deine anderen Geräte bleiben ausgesperrt.",
  "accountKeys.title": "Ryco-Konto",
  "accountKeys.noTpm":
    "Melde dich an, dann erscheinen hier deine anderen Geräte. Windows bietet Ryco auf diesem PC keinen Sicherheitschip an. Deshalb fragt Ryco dich vorher, ob Windows die Schlüssel deines Kontos aufbewahren darf.",
  "accountKeys.signIn": "Anmelden",
  "accountKeys.signingIn": "Anmeldung wird geöffnet …",
  "accountKeys.failed": "Die Anmeldung hat nicht geklappt. Versuche es noch einmal.",
  "withoutChip.title": "Ohne Sicherheitschip anmelden?",
  "withoutChip.body":
    "Dieser PC hat keinen Sicherheitschip, den Ryco nutzen kann. Windows würde deshalb die Schlüssel deines Kontos aufbewahren, verschlüsselt für deinen Windows-Benutzer. Ein schädliches Programm, das unter deinem Benutzer läuft, könnte sie kopieren und dein Konto woanders nutzen, bis du diesen PC auf einem anderen Gerät aus deinem Konto entfernst.",
  "withoutChip.tip":
    "Viele PCs haben den Chip, er ist nur ausgeschaltet. Suche in den Firmware-Einstellungen (UEFI) nach „Intel PTT“ oder „AMD fTPM“. Dann entfällt diese Frage.",
  "withoutChip.cancel": "Abbrechen",
  "withoutChip.continue": "Weiter zur Anmeldung",
  "withoutChip.row": "Ohne Sicherheitschip",
  "withoutChip.rowDescription":
    "Windows bewahrt die Schlüssel deines Kontos auf diesem PC auf, weil er keinen Sicherheitschip hat, den Ryco nutzen kann.",
  "withoutChip.chipAvailable":
    "Dieser PC hat jetzt einen Sicherheitschip. Lass ihn die Schlüssel deines Kontos aufbewahren: Ryco startet neu, und du meldest dich noch einmal an.",
  "withoutChip.end": "Schlüssel löschen",
  "withoutChip.useChip": "Chip verwenden",
  "withoutChip.endTitle": "Kontoschlüssel dieses PCs löschen?",
  "withoutChip.endBody":
    "Ryco meldet sich ab, nimmt diese App aus deinem Konto, löscht die Schlüssel und startet neu. Deine Chats bleiben auf diesem PC und auf deinen anderen Geräten, und du kannst dich jederzeit wieder anmelden.",
  "withoutChip.endFailed": "Die Schlüssel wurden nicht gelöscht. Versuche es noch einmal.",
  "accountKeys.checkFailed":
    "Windows hat nicht gesagt, ob dieser PC einen TPM-2.0-Sicherheitschip für die Schlüssel deines Kontos hat. Deshalb kannst du dich noch nicht anmelden.",
  "accountKeys.checkAgain": "Erneut prüfen",
} as const satisfies TranslationCatalog<typeof settingsWindowsMessages.source>;
