import { implementFeature, type TopicSource } from "../../bridge/implement.ts";
import { remoteText } from "../../i18n/remoteText.ts";
import { createThreadMachine } from "../../remoteScreens/threadMachine.ts";
import type { PhoneCore } from "../../runtime.ts";
import { devicesContract } from "./contract.ts";
import { createDeviceAccess } from "./deviceAccess.ts";
import { threadDevicePreview } from "./model/deviceViewerModel.ts";
import { createDevicesSheets } from "./sheet.ts";
import { createDeviceViewers } from "./viewer.ts";

type PillTopic = (typeof devicesContract)["topics"]["pill"];

/** The device a chat's agent uses: shown while there is one, and nothing is streamed for it. */
function devicePill(core: PhoneCore, params: PillTopic["params"]["Type"]): TopicSource<PillTopic> {
  const access = createDeviceAccess(createThreadMachine(core, params));
  return {
    read: () => {
      const t = remoteText();
      const preview = access.api() === null ? null : threadDevicePreview(access.threadState(), t);
      if (preview === null) return { state: { pill: null }, lists: {} };
      const { name } = preview;
      return {
        state: {
          pill: {
            name,
            detail: t(
              preview.attaching
                ? "device.booting"
                : preview.agentActive
                  ? "viewer.agentUsing"
                  : "viewer.watchDetail",
            ),
            accessibilityLabel: t("viewer.watch", { name }),
          },
        },
        lists: {},
      };
    },
    subscribe: access.subscribe,
  };
}

export function devicesFeature(core: PhoneCore) {
  const sheets = createDevicesSheets(core);
  const viewers = createDeviceViewers(core);
  return implementFeature(devicesContract, {
    topics: {
      pill: (params) => devicePill(core, params),
      sheet: sheets.topic,
      viewer: viewers.topic,
    },
    commands: {
      act: async ({ action, udid, ...chat }) => {
        if (action === "open") {
          if (udid !== null) viewers.ask(chat, udid);
        } else {
          await sheets.find(chat)?.act(action, udid);
        }
        return {};
      },
      install: async ({ path, ...chat }) =>
        (await sheets.find(chat)?.install(path)) ?? { bundleId: null },
      launch: async ({ bundleId, ...chat }) => {
        await sheets.find(chat)?.launch(bundleId);
        return {};
      },
      watch: ({ streamId, udid }) => {
        viewers.find(streamId)?.watch(udid);
        return {};
      },
      touch: ({ streamId, phase, x, y }) => {
        viewers.find(streamId)?.touch(phase, x, y);
        return {};
      },
      press: ({ button, streamId }) => {
        viewers.find(streamId)?.press(button);
        return {};
      },
      type: ({ streamId, text }) => {
        viewers.find(streamId)?.type(text);
        return {};
      },
      key: ({ key, streamId }) => {
        viewers.find(streamId)?.key(key);
        return {};
      },
      drawn: ({ event, height, streamId, width }) => {
        viewers.find(streamId)?.drawn(event, width, height);
        return {};
      },
    },
  });
}
