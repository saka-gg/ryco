import { vi } from "vite-plus/test";

import type { NotificationDevice } from "../../src/host/notificationDevice.ts";

/** A phone without push whose notifications are allowed. Tests replace what they are about. */
export const createFakeNotifications = (
  fields: Partial<NotificationDevice> = {},
): NotificationDevice => ({
  push: null,
  pushKey: null,
  readPermission: async () => true,
  requestPermission: async () => true,
  setCategories: async () => undefined,
  present: vi.fn(async () => undefined),
  readDeviceToken: () => Promise.reject(new Error("No push.")),
  subscribeDeviceToken: () => () => undefined,
  setBadge: vi.fn(async () => undefined),
  ...fields,
});
