import type { DesktopHubAccountMethod } from "@ryco/contracts/desktop-hub-account";

import { hostedHubApi, type HostedHubApi } from "./api";

export { HostedHubApiError } from "./api";

/** The Hub requests of the surfaces the website and the desktop app share. */
export type HubAccountApi = Pick<HostedHubApi, DesktopHubAccountMethod>;

/** The website asks the Hub itself; the desktop app's window asks main (`./hubAccountApi.standard`). */
export const hubAccountApi: HubAccountApi = hostedHubApi;
