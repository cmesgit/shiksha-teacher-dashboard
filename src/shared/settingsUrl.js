/**
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │  GENERATED FILE — DO NOT EDIT HERE.                                         │
 * │  Canonical source: <workspace>/shared/src/shared/settingsUrl.js             │
 * │  Edit the canonical copy, then run `npm run sync:shared` (any app) to        │
 * │  propagate. `npm run check:shared` fails if an app's copy has drifted.       │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * The `?settings=<section>` deep link, without the Settings modal.
 *
 * ProfileSwitcher sits in every page's header, so anything it imports is in
 * each app's first download. The modal itself (SettingsModal + its sections,
 * ~80 KB unminified) is loaded only when someone opens Settings, but the
 * header still has to read the deep link on first render — so the link logic
 * lives here, in a file with no dependencies.
 *
 * SETTINGS_SECTION_KEYS must list the same keys as SECTIONS in
 * SettingsModal.jsx; SettingsModal checks that in development.
 */
export const SETTINGS_SECTION_KEYS = [
  "profiles", "personal", "academic", "guardian",
  "security", "sessions",
  "notifications", "goals",
  "billing", "teacher", "privacy",
];

/** The section named by `?settings=<key>`, or null. */
export function settingsSectionFromUrl() {
  if (typeof window === "undefined") return null;
  const key = new URLSearchParams(window.location.search).get("settings");
  return key && SETTINGS_SECTION_KEYS.includes(key) ? key : null;
}

/** Drop a `?settings` param that names no section (what the modal does while
 *  closed; used before the modal has been loaded). */
export function clearStaleSettingsParam() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("settings")) return;
  url.searchParams.delete("settings");
  window.history.replaceState(window.history.state, "", url);
}
