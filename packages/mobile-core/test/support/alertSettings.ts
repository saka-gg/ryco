import type { settingsContract } from "../../src/features/settings/contract.ts";
import type { startFakeHost } from "./fakeHost.ts";

type Page = (typeof settingsContract)["topics"]["page"];
const NOTIFICATIONS = { page: "notifications", environmentId: null, projectId: null } as const;

/** The Notifications page of the settings, open for as long as the phone runs. */
export function openAlertSettings(
  phone: Pick<ReturnType<typeof startFakeHost>, "run" | "subscribe" | "until" | "value">,
) {
  const page = phone.subscribe("settings.page", NOTIFICATIONS);
  const sections = () => phone.value<Page>(page).lists.sections;
  const row = (id: string) =>
    sections()
      .flatMap(({ rows }) => rows)
      .find((candidate) => candidate.id === id);
  return {
    sections,
    row,
    /** Whether a switch is on; undefined for one that is not there. */
    isOn: (id: string) => {
      const control = row(id)?.control;
      return control?.kind === "switch" ? control.isOn : undefined;
    },
    /** As a person would: once the switch is there and can be used. */
    set: async (id: string, isOn: boolean) => {
      await phone.until(() => {
        if (row(id)?.isEnabled !== true) throw new Error(`${id} is not offered.`);
      });
      const answer = await phone.run("settings.change", {
        ...NOTIFICATIONS,
        row: id,
        change: { kind: "switch", isOn },
      });
      if (!("value" in answer)) throw new Error(`${id} was not changed: ${JSON.stringify(answer)}`);
    },
  };
}
