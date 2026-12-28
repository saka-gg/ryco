import type { HubNearbyAction, HubNearbyState } from "@ryco/contracts";

import { webEndpoint } from "../../platform/endpoint";
import { webHttpClient } from "../../platform/httpClient";

/**
 * This computer's side of being added by an app on its network
 * (`/api/hub/nearby`, docs/adding-devices.md). Apart from the primary's other
 * routes, which load with the app: only the settings that show it need this.
 */
const URL_PATH = "/api/hub/nearby";

async function request(init: { readonly method: "GET" | "POST"; readonly body?: string }) {
  const response = await webHttpClient.fetch(webEndpoint.resolveHttpUrl(URL_PATH), {
    ...init,
    credentials: "include",
    ...(init.body === undefined ? {} : { headers: { "content-type": "application/json" } }),
  });
  if (!response.ok) throw new Error(`Request failed (${String(response.status)}).`);
  return (await response.json()) as HubNearbyState;
}

export const fetchHubNearby = (): Promise<HubNearbyState> => request({ method: "GET" });
export const actOnHubNearby = (action: HubNearbyAction): Promise<HubNearbyState> =>
  request({ method: "POST", body: JSON.stringify(action) });
