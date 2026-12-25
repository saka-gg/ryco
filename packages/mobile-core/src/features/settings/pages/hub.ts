import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";

import { createHubCapabilityClient } from "../../../hostedHub/hubCapability.ts";
import {
  buildHubDomainResetPlan,
  createHubProfile,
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
      : createHubProfile({ origin: hosted.hubOrigin, label: "Ryco Hub", allowInsecure });
  const current = () => readCachedMobileHubProfile() ?? buildProfile;
  const client = createHubCapabilityClient(createMobileHttpClient(() => null));
  const texts = () => i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);

  /** The whole relay plane is behind this, so it loads when somebody changes the Hub. */
  const shared = () => import("../../hub/model/changeHub.ts");
  const change = async (next: HubProfile | null) => {
    const { changeHubProfile } = await shared();
    try {
      await changeHubProfile({ kv: mobileKV, fromOrigin: current()?.origin ?? null, next });
    } catch {
      throw new Error(texts()("hub.changeFailed"));
    }
  };
  const checkAndSave = async (origin: string) => {
    const { checkHubAddress } = await shared();
    const checked = await checkHubAddress(client, origin, { allowInsecure }).catch(() => ({
      problem: "Ryco could not check this Hub. Try again.",
    }));
    if ("problem" in checked) throw new Error(checked.problem);
    if (checked.profile !== null) await change(checked.profile);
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
                label: t("hub.domain"),
                value: profile?.origin ?? t("hub.notConfigured"),
                title: "Hub domain",
                message:
                  "Enter your Hub domain. Ryco checks that it can be used before it is saved.",
                fields: [
                  promptField({
                    id: "origin",
                    label: t("hub.domain"),
                    placeholder: "https://hub.your-domain.com",
                    text: profile?.origin ?? "",
                  }),
                ],
                confirmLabel: "Check and save",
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
                    ? { label: "Use default", act: () => change(null) }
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
    subscribe: subscribeMobileHubProfile,
  };
}
