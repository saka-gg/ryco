import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { storageEntryLabel, storageText } from "./storageText.ts";

const translate = () => i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);

const EVERYTHING =
  "Archived, stopped session; owned and clean checkout. Its branch is merged through pull request #12. Its cache folders (node_modules, dist, .turbo and 2 more) go with it.";

describe("what a machine says about its storage", () => {
  it("leaves the English ones as they are", () => {
    expect(storageText(EVERYTHING, translate())).toBe(EVERYTHING);
  });

  describe("in German", () => {
    beforeEach(() => i18n.select(resolveLocaleSelection("de", [])));
    afterEach(() => i18n.select(resolveLocaleSelection("en", [])));

    it("translates every sentence of an entry", () => {
      expect(storageText(EVERYTHING, translate())).toBe(
        "Die Sitzung ist archiviert und beendet, der Checkout gehört Ryco und hat keine Änderungen. Sein Branch ist über den Pull Request #12 gemergt. Seine Cache-Ordner (node_modules, dist, .turbo und 2 weitere) werden mit gelöscht.",
      );
      expect(
        storageText(
          "Abandoned Ryco-owned data; no session references this path. Its branch is contained in origin/release-1.2. Its cache folders (dist) go with it.",
          translate(),
        ),
      ).toMatch(
        /^Verlassene .* in origin\/release-1\.2 enthalten\. .*\(dist\) werden mit gelöscht\.$/,
      );
    });

    it("keeps what the system of the machine said behind it, and what nobody knows", () => {
      expect(
        storageText(
          "Removed; deleting its cache folders in the background. EACCES: denied, unlink '/a'",
          translate(),
        ),
      ).toBe(
        "Entfernt. Die Cache-Ordner werden im Hintergrund gelöscht. EACCES: denied, unlink '/a'",
      );
      expect(storageText("Something newer.", translate())).toBe("Something newer.");
    });

    it("names the machine's own folders, and leaves a project its name", () => {
      expect(storageEntryLabel({ id: "logs", label: "Node logs" }, translate())).toBe(
        "Protokolle des Rechners",
      );
      expect(storageEntryLabel({ id: "repository:1", label: "Node logs" }, translate())).toBe(
        "Node logs",
      );
    });
  });
});
