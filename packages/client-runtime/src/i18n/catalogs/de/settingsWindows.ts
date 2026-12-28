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
    "Auf diesem PC kannst du dich nicht bei deinem Konto anmelden: Ryco bewahrt die Schlüssel eines Kontos nur in einem TPM-2.0-Sicherheitschip auf, und Windows bietet hier keinen an. Vielleicht ist er in den Firmware-Einstellungen (UEFI) des PCs ausgeschaltet. Deine anderen Geräte können diesen PC trotzdem nutzen, sobald er mit einem Code hinzugefügt ist.",
  "accountKeys.checkFailed":
    "Windows hat nicht gesagt, ob dieser PC einen TPM-2.0-Sicherheitschip für die Schlüssel deines Kontos hat. Deshalb kannst du dich noch nicht anmelden.",
  "accountKeys.checkAgain": "Erneut prüfen",
} as const satisfies TranslationCatalog<typeof settingsWindowsMessages.source>;
