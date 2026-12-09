/* shared/src/components/live/assistance/AssistanceMenu.jsx — RC-011.
 * ─────────────────────────────────────────────────────────────────────────
 * The entry point, placed next to the existing screen controls.
 *
 * 🔴 **Identical for every role.** frontend-ux: "Request button never
 * implies role eligibility. Show a teacher and a student identically when
 * authorized." Nothing here branches on teacher/student. Whether a request
 * is permitted at all is OD-01's per-context predicate, decided on the
 * server; a UI that hid the button for students would quietly re-implement
 * an authorization rule in the one place it cannot be enforced.
 *
 * 🔴 **Absent means absent.** When the feature is off every route answers
 * 404, `available` stays false, and this renders nothing at all — no greyed
 * control, no "unavailable" badge. A disabled-looking button invites support
 * tickets about a feature nobody has been told about yet.
 *
 * 🔴 **No full-room announcement.** Requests privately target the people
 * involved. Nothing in this menu broadcasts to the room.
 */
import React, { useCallback, useState } from "react";

import { useAssistance } from "./AssistanceProvider";
import CompanionSetupDialog from "./CompanionSetupDialog";

/**
 * Which kind of computer this browser is on, for WORDING only — never for
 * authorization (the server decides every request).
 *
 * 🔴 The companion exists for Windows only. On Linux the desktop decides:
 * COSMIC's portal offers ScreenCast but no RemoteDesktop, so a Linux PC
 * cannot be controlled the permissioned way (owner decision 2026-12-09:
 * view-only; docs/architecture/shiksha-remote/LINUX-TARGET.md). Viewing is
 * already the room's own Share screen, which uses the same portal. Offering
 * "Set up remote assistance" there sent people to install an app that does
 * not exist for their computer.
 *
 * "unknown" keeps the original behaviour: guessing wrong must never hide the
 * setup from a Windows user.
 */
export function companionPlatform(nav = typeof navigator !== "undefined" ? navigator : null) {
  if (!nav) return "unknown";
  const hint = (nav.userAgentData?.platform || nav.platform || "").toLowerCase();
  const ua = (nav.userAgent || "").toLowerCase();
  if (hint.startsWith("win") || ua.includes("windows nt")) return "windows";
  if (ua.includes("android") || /iphone|ipad|ipod/.test(ua)) return "mobile";
  if (hint.includes("mac") || ua.includes("mac os x")) return "mac";
  if (hint.includes("linux") || hint.includes("chrome os") || ua.includes("linux") || ua.includes("cros")) return "linux";
  return "unknown";
}

const VIEW_ONLY_TEXT = {
  linux: "Remote control works on Windows computers for now. On this computer, use Share screen: people can watch your screen but not control it.",
  mac: "Remote control works on Windows computers for now. On this Mac, use Share screen: people can watch your screen but not control it.",
  mobile: "Remote control works on Windows computers for now. People can still watch if you share your screen.",
};

export function AssistanceMenu({ canUseAssistance = true, platform = companionPlatform() }) {
  const {
    available, bindingId, myHostBinding, hosts, active, outgoing,
    allowRequests, setAllowRequests, capabilities, actions,
  } = useAssistance();

  const [setupOpen, setSetupOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const request = useCallback(async (hostBindingId) => {
    setBusy(true);
    try {
      await actions.requestControl(hostBindingId, capabilities);
    } catch {
      /* surfaced by the provider */
    } finally {
      setBusy(false);
    }
  }, [actions, capabilities]);

  // Spectators, public broadcast viewers and disabled session kinds: nothing.
  if (!available || !canUseAssistance) return null;

  // While control is running the status bar owns the screen; a second set of
  // controls here would give two places to stop, one of which is wrong.
  if (active) return null;

  const sharing = myHostBinding?.state === "ready";

  return (
    <div className="sa-menu">
      {!myHostBinding && VIEW_ONLY_TEXT[platform] ? (
        <span className="sa-note" role="note">{VIEW_ONLY_TEXT[platform]}</span>
      ) : null}

      {!myHostBinding && !VIEW_ONLY_TEXT[platform] ? (
        <button
          type="button"
          className="sa-btn"
          onClick={() => setSetupOpen(true)}
        >
          Set up remote assistance
        </button>
      ) : null}

      {myHostBinding && !sharing ? (
        <span className="sa-note" role="status">
          Waiting for you to choose a screen in the app on your computer.
        </span>
      ) : null}

      {sharing ? (
        <span className="sa-shared" role="status">
          {/* The honest two-part state: the display is shared, and that is
            * not the same as control being allowed. Collapsing these is how
            * someone ends up believing they consented to one thing when they
            * consented to the other. */}
          {allowRequests
            ? "Display shared; people can ask to control it"
            : "Display shared; control not allowed yet"}
        </span>
      ) : null}

      {myHostBinding ? (
        <label className="sa-mute">
          <input
            type="checkbox"
            checked={allowRequests}
            disabled={busy}
            onChange={(e) => setAllowRequests(e.target.checked)}
          />
          <span>Let people in this meeting ask to control my computer</span>
        </label>
      ) : null}

      {hosts.length > 0 && !outgoing ? (
        <ul className="sa-hosts">
          {hosts.map((h) => (
            <li key={h.id} className="sa-host">
              <span className="sa-host-name">
                {h.owner?.name || "Participant"}
                {h.device?.name ? ` — ${h.device.name}` : ""}
              </span>
              <button
                type="button"
                className="sa-btn"
                disabled={busy}
                onClick={() => request(h.id)}
              >
                Request control
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {setupOpen ? (
        <CompanionSetupDialog bindingId={bindingId} onClose={() => setSetupOpen(false)} />
      ) : null}
    </div>
  );
}

export default AssistanceMenu;
