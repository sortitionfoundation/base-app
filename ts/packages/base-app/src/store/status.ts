import { derived, type Readable } from "svelte/store";
import type { View } from "../rpc/protocol";
import type { ViewStore } from "./views";

/** The built-in `app.status` view (apps may add fields). */
export interface AppStatus extends View {
  status: "open" | "closed";
  dirty: boolean;
  file_name: string | null;
  app_id: string;
  app_version: string;
  schema_version: number;
}

export const STATUS_KEY = "app.status";

export function statusStore(views: ViewStore): Readable<AppStatus | null> {
  return derived(views.view<AppStatus>(STATUS_KEY), (s) => s.view);
}

/**
 * Window title, from `AbstractMainWindow.update_window_title()`:
 * "<file>[*] — <App>" when a project is open ("Unsaved Project*" if it has
 * no file yet), else just the app name.
 */
export function windowTitle(
  appName: string,
  status: Pick<AppStatus, "status" | "dirty" | "file_name"> | null,
): string {
  if (!status || status.status !== "open") return appName;
  const name = status.file_name
    ? status.dirty
      ? `${status.file_name}*`
      : status.file_name
    : "Unsaved Project*";
  return `${name} — ${appName}`;
}
