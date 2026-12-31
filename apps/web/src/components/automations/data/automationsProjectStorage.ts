import { EnvironmentId, ProjectId } from "@ryco/contracts";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../../hooks/useLocalStorage";

// Keep the existing key so the first visit returns to the project used before the page migration.
const STORAGE_KEY = "ryco:automations-dialog:v1";
const Preferences = Schema.Struct({
  lastProject: Schema.NullOr(
    Schema.Struct({
      projectKey: Schema.String,
      environmentId: EnvironmentId,
      projectId: ProjectId,
    }),
  ),
});
export type LastProject = typeof Preferences.Type.lastProject;

export function readLastAutomationsProject(): LastProject {
  try {
    return getLocalStorageItem(STORAGE_KEY, Preferences)?.lastProject ?? null;
  } catch {
    return null;
  }
}

export function rememberAutomationsProject(lastProject: NonNullable<LastProject>): void {
  try {
    setLocalStorageItem(STORAGE_KEY, { lastProject }, Preferences);
  } catch {
    // Storage is optional. The URL still identifies this checkout.
  }
}
