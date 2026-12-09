/**
 * RoomExit.jsx — what a group-session room shows once you are no longer in
 * it, and the host's Leave / End dialog. (Canonical in shared/; synced into
 * the teacher and student apps. shiksha-frontend's Collab room keeps its own
 * copy, same as GroupSessionLive.jsx.)
 *
 * Before this, every way out of a room (Leave, a dropped connection, the
 * host ending it, being removed) did the same thing: navigate to the list with
 * no word about why, and no way back in short of re-typing the code. A
 * misclick on Leave cost you the room.
 *
 * <RoomExitScreen> replaces the room in place, so "Rejoin" is one click and
 * needs no code. Whether a rejoin can work is the server's call: the screen
 * asks for the room's status first and turns into "This session has ended"
 * if it is no longer live, rather than offering a button that can only fail.
 */
import { useEffect, useRef, useState } from "react";
import groupSessionService from "../../api/groupSessionService";
import "./RoomExit.css";

const COPY = {
  left: {
    title: "You left the room",
    body: "Left by mistake? You can go straight back in while the room is still open.",
    rejoin: "Rejoin",
  },
  dropped: {
    title: "You were disconnected",
    body: "Your connection to the room dropped and couldn't recover on its own.",
    rejoin: "Rejoin",
  },
  elsewhere: {
    title: "You're in this room somewhere else",
    body: "This window was disconnected because you joined from another tab or device.",
    rejoin: "Use this window instead",
  },
  ended: {
    title: "This session has ended",
    body: "The room is closed, so there is nothing to rejoin.",
  },
  host_ended: {
    title: "The host ended this session",
    body: "The room was closed for everyone.",
  },
  removed: {
    title: "You were removed from the room",
    body: "The host removed you from this session.",
  },
};

const REJOINABLE = new Set(["left", "dropped", "elsewhere"]);

export function RoomExitScreen({
  kind,
  sessionId,
  title,
  code,
  onRejoin,
  onBack,
  onSummary,
  onConfirmedEnded,
  backLabel = "Back to group sessions",
}) {
  // A rejoinable exit is only offered once the server says the room is
  // still live. `null` = still asking.
  const [stillLive, setStillLive] = useState(REJOINABLE.has(kind) ? null : false);
  const endedRef = useRef(onConfirmedEnded);
  useEffect(() => { endedRef.current = onConfirmedEnded; }, [onConfirmedEnded]);

  useEffect(() => {
    if (!REJOINABLE.has(kind) || !sessionId) return undefined;
    let cancelled = false;
    groupSessionService.getDetail(sessionId)
      .then((d) => {
        if (cancelled) return;
        const live = d?.status === "live";
        setStillLive(live);
        if (!live) endedRef.current?.();
      })
      // Can't tell (offline, say): offer Rejoin anyway — the join call
      // itself will say so if the room is gone.
      .catch(() => { if (!cancelled) setStillLive(true); });
    return () => { cancelled = true; };
  }, [kind, sessionId]);

  const effective = REJOINABLE.has(kind) && stillLive === false ? "ended" : kind;
  const copy = COPY[effective] || COPY.left;
  const canRejoin = REJOINABLE.has(effective);
  const isOver = effective === "ended" || effective === "host_ended";

  return (
    <div className="rx-screen" role="status" aria-live="polite">
      <div className="rx-card">
        <div className={`rx-mark${isOver || effective === "removed" ? " rx-mark--closed" : ""}`} aria-hidden="true">
          {isOver || effective === "removed" ? "■" : "↩"}
        </div>
        <h1 className="rx-title">{copy.title}</h1>
        {(title || code) && (
          <p className="rx-room">
            {title}
            {title && code ? " · " : ""}
            {code ? <span className="rx-code">{code}</span> : null}
          </p>
        )}
        <p className="rx-body">{copy.body}</p>

        <div className="rx-actions">
          {canRejoin && (
            <button
              type="button"
              className="rx-btn rx-btn--primary"
              onClick={onRejoin}
              disabled={stillLive === null}
            >
              {stillLive === null ? "Checking the room…" : copy.rejoin}
            </button>
          )}
          {isOver && onSummary && (
            <button type="button" className="rx-btn rx-btn--primary" onClick={onSummary}>
              See session summary
            </button>
          )}
          <button type="button" className="rx-btn rx-btn--ghost" onClick={onBack}>
            {backLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The host's way out. `mode="leave"` (from the Leave button) offers both
 * choices, because for a host "leave" and "end for everyone" are different
 * things and the old bar only did the first one silently. `mode="end"` (from
 * End Session / Host controls) asks once before closing the room.
 */
export function LeaveRoomDialog({ mode = "leave", busy = false, error = "", onLeave, onEnd, onCancel }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !busy) onCancel?.(); };
    document.addEventListener("keydown", onKey);
    dialogRef.current?.querySelector("button")?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);

  const ending = mode === "end";

  return (
    <div className="rx-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel?.(); }}>
      <div className="rx-dialog" role="dialog" aria-modal="true" aria-labelledby="rx-dialog-title" ref={dialogRef}>
        <h2 id="rx-dialog-title" className="rx-dialog-title">
          {ending ? "End this session for everyone?" : "Leave this room?"}
        </h2>
        <p className="rx-dialog-body">
          {ending
            ? "Everyone will be disconnected and the room closes. This can't be undone."
            : "If you just leave, the room stays open and you can rejoin. It closes on its own a few minutes after the last person leaves."}
        </p>
        {error && <p className="rx-dialog-error">{error}</p>}
        <div className="rx-dialog-actions">
          {!ending && (
            <button type="button" className="rx-btn rx-btn--primary" onClick={onLeave} disabled={busy}>
              Leave — keep the room open
            </button>
          )}
          <button type="button" className="rx-btn rx-btn--danger" onClick={onEnd} disabled={busy}>
            {busy ? "Ending…" : "End for everyone"}
          </button>
          <button type="button" className="rx-btn rx-btn--ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
