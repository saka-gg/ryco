import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { createHubCapabilityClient } from "../../../hostedHub/hubCapability.ts";
import {
  buildHubDomainResetPlan,
  createHubProfile,
  deserializeHubProfile,
  HUB_PROFILE_STORAGE_KEY,
  hydrateMobileHubProfile,
  readCachedMobileHubProfile,
  subscribeMobileHubProfile,
  type HubProfile,
} from "../../../hostedHub/hubProfile.ts";
import { createMobileHttpClient } from "../../../platform/httpClient.ts";
import { mobileKV } from "../../../platform/kv.ts";
import { plainRow, promptField, promptRow, type SettingsCore, type SettingsPage } from "../page.ts";

/** Which Hub this phone uses. */
export function hubPage({ platform }: SettingsCore): SettingsPage {
  const { hosted, variant } = platform.hub.build();
  const allowInsecure = variant === "development";
  const buildProfile =
    hosted === null
      ? null
      : // oxlint-disable-next-line ryco/no-untranslated-text -- the product name
        createHubProfile({ origin: hosted.hubOrigin, label: "Ryco Hub", allowInsecure });
  const current = () => readCachedMobileHubProfile() ?? buildProfile;
  const client = createHubCapabilityClient(createMobileHttpClient(() => null));
  const texts = () => i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);

  /** The whole relay plane is behind this, so it loads when somebody changes the Hub. */
  const shared = () => import("../../hub/model/changeHub.ts");
  const change = async (next: HubProfile | null) => {
    const { changeHubProfile } = await shared();
    try {
      // Read again: with a saved Hub the phone could not read, the build's would be left
      // instead, and the trust in the saved one would stay.
      const saved = await mobileKV.getItem(HUB_PROFILE_STORAGE_KEY);
      const unread = saved === null ? null : deserializeHubProfile(saved);
      // The page knew of no Hub to leave, so nobody was asked.
      if (unread !== null && current() === null) throw new Error("The saved Hub was not read.");
      const left = unread ?? current();
      await changeHubProfile({ kv: mobileKV, fromOrigin: left?.origin ?? null, next });
    } catch {
      throw new Error(texts()("hub.changeFailed"));
    }
  };
  const checkAndSave = async (origin: string) => {
    const { checkHubAddress } = await shared();
    const checked = await checkHubAddress(client, origin, { allowInsecure }).catch(() => ({
      problem: texts()("hub.checkFailed"),
    }));
    if ("problem" in checked) throw new Error(checked.problem);
    if (checked.profile === null) throw new Error(texts()("hub.checkFailed"));
    await change(checked.profile);
  };

  return {
    read: () => {
      const t = texts();
      const profile = current();
      const usesOwn = (readCachedMobileHubProfile() ?? null) !== null;
      // Leaving a Hub asks first, in the same words wherever it is done from.
      const question = buildHubDomainResetPlan(profile?.origin ?? null, null)?.confirmation;
      const status = profile?.compatibility.status;
      return {
        title: t("hub.title"),
        sections: [
          {
            id: "hub",
            rows: [
              promptRow({
                id: "domain",
                // Until the saved Hub is read, the page would ask about the wrong one.
                isEnabled: readCachedMobileHubProfile() !== undefined,
                label: t("hub.domain"),
                value: profile?.origin ?? t("hub.notConfigured"),
                title: t("hub.domainTitle"),
                message: t("hub.domainMessage"),
                fields: [
                  promptField({
                    id: "origin",
                    label: t("hub.domain"),
                    // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                    placeholder: "https://hub.your-domain.com",
                    text: profile?.origin ?? "",
                  }),
                ],
                confirmLabel: t("hub.checkAndSave"),
                asksFirst: question !== undefined,
                confirm:
                  question === undefined
                    ? null
                    : {
                        title: question.title,
                        message: question.message,
                        confirmLabel: question.confirmText,
                      },
                submit: ([origin = ""]) => checkAndSave(origin),
                remove:
                  usesOwn && buildProfile !== null
                    ? { label: t("hub.useDefault"), act: () => change(null) }
                    : null,
              }),
              plainRow({
                id: "compatibility",
                label: t("hub.compatibility"),
                value:
                  status === "compatible"
                    ? t("hub.compatible")
                    : status === "incompatible"
                      ? t("hub.needsAttention")
                      : !usesOwn && buildProfile !== null
                        ? t("hub.buildConfigured")
                        : t("hub.notChecked"),
              }),
            ],
          },
        ],
      };
    },
    subscribe: (changed) => {
      let isOpen = true;
      const stop = subscribeMobileHubProfile(changed);
      // Nobody is told when there was none, and the page waits for that too.
      if (readCachedMobileHubProfile() === undefined) {
        void hydrateMobileHubProfile(mobileKV).then(() => isOpen && changed());
      }
      return () => {
        isOpen = false;
        stop();
      };
    },
  };
}
