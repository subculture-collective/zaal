// A viewer's single choice for follower alerts. The server enforces it when it publishes an
// alert, so a browser cannot accidentally disclose a name by bypassing these controls.
import { api } from "./account-api.ts";

export interface FollowAlerts {
  show_name: boolean;
}

// Cards mounted together share a request. Never retain a previous account's result.
let loading: Promise<FollowAlerts> | undefined;

export function getFollowAlerts(): Promise<FollowAlerts> {
  loading ??= api<FollowAlerts>("GET", "/api/me/follow-alerts").finally(() => {
    loading = undefined;
  });
  return loading;
}

export function setFollowAlerts(show_name: boolean): Promise<FollowAlerts> {
  return api<FollowAlerts>("PUT", "/api/me/follow-alerts", { show_name });
}
