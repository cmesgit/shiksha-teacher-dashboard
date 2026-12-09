// CounsellingRoom.jsx — the in-app counselling session room (decision D1).
//
// IDENTICAL in shiksha-student-dashboard and shiksha-teacher-dashboard
// (src/components/live/CounsellingRoom.jsx). Edit both together.
//
// Why not PrivateClassroomUI: it keys its chat WebSocket
// (/ws/live-session/<id>/), notes and files panels on a PRIVATE-session id.
// Handing it a counselling appointment id would point those channels at
// whatever other session happens to share the number. This room is
// deliberately small: two video tiles, mic / camera / screen share, leave.
// No recording — see backend counseling/room.py.
//
// `join` is a function returning the backend's join payload
// ({token, ws_url, counterpart, ends_at}); the server enforces who and when,
// so a refusal arrives as its `detail` and is shown verbatim.

import { useEffect, useState } from "react";
import {
  LiveKitRoom, RoomAudioRenderer, VideoTrack, TrackToggle, DisconnectButton,
  useTracks, useParticipants, isTrackReference,
} from "@livekit/components-react";
import { Track } from "livekit-client";
import "./counsellingRoom.css";

// A refused or missing camera/microphone is NOT a reason to leave the room:
// the student can still see and hear the counsellor, and can turn devices on
// later. LiveKit reports those failures through onError too, and treating
// every onError as fatal swapped the room for the error screen — which
// unmounted LiveKitRoom and disconnected them (found on dev 2026-12-09, a
// browser with camera access blocked: "Client initiated disconnect").
const DEVICE_ERRORS = new Set([
  "NotAllowedError", "NotFoundError", "NotReadableError", "OverconstrainedError",
  "SecurityError", "AbortError",
]);
const isDeviceError = (e) =>
  DEVICE_ERRORS.has(e?.name) || /permission|device|getUserMedia|NotAllowed/i.test(e?.message || "");

const DEVICE_NOTICE =
  "Your camera or microphone isn't available — you can still see and hear your session. " +
  "To use them, allow access in your browser's address bar, then press Mic or Camera.";

const fmtTime = (iso) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });

function Tiles({ counterpart }) {
  const participants = useParticipants();
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  const alone = participants.length < 2;
  return (
    <div className="cr-stage">
      {alone && (
        <div className="cr-waiting">Waiting for {counterpart || "the other person"} to join…</div>
      )}
      <div className={`cr-grid cr-grid--${Math.min(tracks.length, 3)}`}>
        {tracks.map((ref) => {
          const name = ref.participant.name || ref.participant.identity;
          const live = isTrackReference(ref) && ref.publication && !ref.publication.isMuted;
          return (
            <div key={`${ref.participant.identity}-${ref.source}`} className="cr-tile">
              {live ? (
                <VideoTrack trackRef={ref} className="cr-video" />
              ) : (
                <div className="cr-avatar" aria-hidden="true">{(name || "?").slice(0, 1).toUpperCase()}</div>
              )}
              <div className="cr-name">
                {name}{ref.participant.isLocal ? " (you)" : ""}
                {ref.source === Track.Source.ScreenShare ? " · screen" : ""}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function CounsellingRoom({ join, onLeave, title = "Counselling session" }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let off = false;
    join()
      .then((d) => { if (!off) setData(d); })
      .catch((e) => {
        if (!off) setError(e?.response?.data?.detail || "Couldn't open the room — please try again.");
      });
    return () => { off = true; };
  }, [join]);

  if (error || !data) {
    return (
      <div className="cr-center">
        {error ? (
          <>
            <h2 className="cr-h">Can't join just yet</h2>
            <p className="cr-p">{error}</p>
            <div className="cr-row">
              <button className="cr-btn" onClick={onLeave}>Back to my sessions</button>
              <button className="cr-btn cr-btn--ghost" onClick={() => window.location.reload()}>Retry</button>
            </div>
          </>
        ) : (
          <p className="cr-p">Opening the room…</p>
        )}
      </div>
    );
  }

  return (
    <div className="cr-wrap">
      <header className="cr-head">
        <div>
          <div className="cr-title">{title}</div>
          <div className="cr-sub">with {data.counterpart} · ends {fmtTime(data.ends_at)} · not recorded</div>
        </div>
      </header>
      <LiveKitRoom
        className="cr-room"
        serverUrl={data.ws_url}
        token={data.token}
        connect
        video
        audio
        onDisconnected={onLeave}
        onMediaDeviceFailure={() => setNotice(DEVICE_NOTICE)}
        onError={(e) => {
          if (isDeviceError(e)) setNotice(DEVICE_NOTICE);
          else setError(e?.message || "Lost connection to the room.");
        }}
      >
        {notice && (
          <div className="cr-notice" role="status">
            {notice}
            <button type="button" className="cr-notice-x" aria-label="Dismiss" onClick={() => setNotice("")}>×</button>
          </div>
        )}
        <Tiles counterpart={data.counterpart} />
        <div className="cr-bar">
          <TrackToggle source={Track.Source.Microphone} className="cr-ctl">Mic</TrackToggle>
          <TrackToggle source={Track.Source.Camera} className="cr-ctl">Camera</TrackToggle>
          <TrackToggle source={Track.Source.ScreenShare} className="cr-ctl">Share screen</TrackToggle>
          <DisconnectButton className="cr-ctl cr-ctl--leave">Leave</DisconnectButton>
        </div>
        <RoomAudioRenderer />
      </LiveKitRoom>
    </div>
  );
}
