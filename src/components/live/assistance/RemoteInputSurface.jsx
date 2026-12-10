/**
 * RC-015 — the controller's input capture surface.
 *
 * Wraps the remote screen video while this user is controlling someone else's
 * machine. Everything about the wire lives in `collaboration/inputTransport.js`
 * and `collaboration/coordinates.js`; this file is only the browser half:
 * which events to listen to, when capture is allowed, and when to let go.
 *
 * Note: Capture is FOCUS-ONLY and opt-in. The surface is a button-like element
 * the controller must click to engage, and any of blur, tab-hidden or
 * pointercancel disengages it and releases everything held. The alternative —
 * a window-level listener while a grant is active — would mean the controller
 * typing their password into another tab and having it injected into a
 * student's machine. Focus is the user's own mental model of where their
 * keystrokes are going, and we do not break it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  InputTransport, TOPIC_STATUS, wheelSteps,
} from "../../../collaboration/inputTransport.js";
import { contentBox, toNormalised } from "../../../collaboration/coordinates.js";

/* Keys that never travel, whatever the capability set says. Ctrl+Alt+Del is
 * not interceptable by a browser anyway; the rest are listed so the refusal is
 * a decision here rather than an accident of what the browser forwards. */
const NEVER_SEND = new Set([
  "MetaLeft", "MetaRight",          // OS key: opens menus we cannot see
  "BrowserBack", "BrowserForward",
  "F11",                             // fullscreen on the CONTROLLER's browser
]);

/**
 * @param {object} p
 * @param {object} p.grant      the active grant row from the snapshot
 * @param {string} p.hostBindingId  addresses the packets
 * @param {object} p.room       the LiveKit room (publishData / dataReceived)
 * @param {React.RefObject<HTMLVideoElement>} p.videoRef  the remote screen
 * @param {() => void} [p.onStopped]
 */
export default function RemoteInputSurface({
  grant, hostBindingId, room, videoRef, onStopped, children,
}) {
  const [engaged, setEngaged] = useState(false);
  const [stopped, setStopped] = useState(null);
  const surfaceRef = useRef(null);
  const transportRef = useRef(null);

  const capabilities = useMemo(
    () => new Set(Array.isArray(grant?.capabilities) ? grant.capabilities : []),
    [grant],
  );

  /* ── The transport ──────────────────────────────────────────────────── */
  useEffect(() => {
    if (!grant?.id || !room || !hostBindingId) return undefined;

    const transport = new InputTransport({
      grantId: grant.id,
      epoch: grant.epoch,
      captureGeneration: grant.capture_generation ?? 1,
      hostBindingId,
      publish: ({ bytes, topic, reliable, to }) => {
        // Addressed, never broadcast — see inputTransport's note.
        room.localParticipant?.publishData(bytes, {
          reliable, topic, destinationIdentities: to,
        });
      },
    });
    transportRef.current = transport;

    const onData = (payload, _participant, _kind, topic) => {
      if (topic !== TOPIC_STATUS) return;
      try {
        transport.onStatus(JSON.parse(new TextDecoder().decode(payload)));
      } catch {
        /* A malformed status packet is not a reason to tear down control. */
      }
      if (!transport.active) {
        setStopped(transport.stopped);
        setEngaged(false);
      }
    };
    room.on("dataReceived", onData);

    /* Note: Heartbeats run from the moment the grant is live, not from first
     * input. The companion's gate closes if it stops hearing from us, so a
     * controller who sits still would otherwise lose control for being
     * careful. */
    const timer = setInterval(() => transport.tick(performance.now()), 50);

    return () => {
      clearInterval(timer);
      room.off("dataReceived", onData);
      transport.releaseAll();
      transportRef.current = null;
    };
  }, [grant?.id, grant?.epoch, grant?.capture_generation, room, hostBindingId]);

  useEffect(() => {
    if (stopped && onStopped) onStopped(stopped);
  }, [stopped, onStopped]);

  /* ── Letting go ─────────────────────────────────────────────────────── */
  const disengage = useCallback(() => {
    setEngaged(false);
    transportRef.current?.releaseAll();
  }, []);

  useEffect(() => {
    if (!engaged) return undefined;
    const onHidden = () => { if (document.hidden) disengage(); };
    // A browser-level shortcut can move focus without firing blur on us.
    window.addEventListener("blur", disengage);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("blur", disengage);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [engaged, disengage]);

  /* ── Pointer ────────────────────────────────────────────────────────── */
  /* Note: Find the <video> ourselves rather than demanding a ref.
     The tile renders LiveKit's <VideoTrack>, a component — not an element —
     so a caller has no clean ref to hand us, and a caller who guesses wrong
     gets a wrong contentBox and a cursor that lands in the wrong place, with
     no error. Reading the element out of our own subtree removes that whole
     class of integration mistake; `videoRef` stays supported for a caller who
     does have one. */
  const pointAt = useCallback((e) => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    const video = videoRef?.current || surface.querySelector("video");
    if (!video || !video.videoWidth) return null;
    const rect = surface.getBoundingClientRect();
    const box = contentBox(
      rect.width, rect.height, video.videoWidth, video.videoHeight,
    );
    return toNormalised(e.clientX - rect.left, e.clientY - rect.top, box);
  }, [videoRef]);

  const onPointerMove = useCallback((e) => {
    if (!engaged || !capabilities.has("pointer.move")) return;
    transportRef.current?.moveTo(pointAt(e));
  }, [engaged, capabilities, pointAt]);

  const onPointerDown = useCallback((e) => {
    if (!engaged) { setEngaged(true); surfaceRef.current?.focus(); return; }
    if (!capabilities.has("pointer.button")) return;
    e.preventDefault();
    transportRef.current?.button(e.button, true, pointAt(e));
  }, [engaged, capabilities, pointAt]);

  const onPointerUp = useCallback((e) => {
    if (!engaged || !capabilities.has("pointer.button")) return;
    e.preventDefault();
    transportRef.current?.button(e.button, false, pointAt(e));
  }, [engaged, capabilities, pointAt]);

  const onWheel = useCallback((e) => {
    if (!engaged || !capabilities.has("pointer.scroll")) return;
    e.preventDefault();
    transportRef.current?.scroll(
      wheelSteps(e.deltaX, e.deltaMode), wheelSteps(e.deltaY, e.deltaMode), pointAt(e),
    );
  }, [engaged, capabilities, pointAt]);

  /* ── Keyboard ───────────────────────────────────────────────────────── */
  const onKeyDown = useCallback((e) => {
    if (!engaged) return;
    // Escape always means "give me my keyboard back", and is never forwarded.
    if (e.key === "Escape") { e.preventDefault(); disengage(); return; }
    if (!capabilities.has("keyboard.physical")) return;
    if (NEVER_SEND.has(e.code)) return;
    e.preventDefault();          // Note: or the key also acts on THIS page
    transportRef.current?.key(e.code, true);
  }, [engaged, capabilities, disengage]);

  const onKeyUp = useCallback((e) => {
    if (!engaged || !capabilities.has("keyboard.physical")) return;
    if (NEVER_SEND.has(e.code)) return;
    e.preventDefault();
    transportRef.current?.key(e.code, false);
  }, [engaged, capabilities]);

  if (!grant) return children ?? null;

  return (
    <div
      ref={surfaceRef}
      className={`sa-input-surface${engaged ? " is-engaged" : ""}`}
      // Focusable so the browser's own focus model is what gates capture.
      tabIndex={0}
      role="application"
      aria-label={
        engaged
          ? "Controlling the shared screen. Press Escape to stop sending input."
          : "Click to control the shared screen"
      }
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerMove={onPointerMove}
      onPointerCancel={disengage}
      onPointerLeave={() => transportRef.current?.moveTo(null)}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={disengage}
    >
      {children}
      {!engaged && (
        <div className="sa-input-hint" aria-hidden="true">
          Click to control · Esc to stop
        </div>
      )}
    </div>
  );
}
