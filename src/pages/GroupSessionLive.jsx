import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { LiveKitRoom, RoomAudioRenderer } from "@livekit/components-react";
import { DisconnectReason } from "livekit-client";
import { RoomExitScreen, LeaveRoomDialog } from "../components/live/RoomExit";
import MobileAudioGate from "../components/live/MobileAudioGate";
import ReconnectingBanner from "../components/live/ReconnectingBanner";
import MediaDeviceNotice from "../components/live/MediaDeviceNotice";
import { isMediaDeviceError, mediaDeviceNotice } from "../components/live/mediaDeviceError";
import groupSessionService, { extractApiError } from "../api/groupSessionService";
import GroupSessionClassroomUI from "../components/live/GroupSessionClassroomUI";
import { useAuth } from "../contexts/AuthContext";
import { ACADEMY_BROWSE_URL } from "../config/urls";

const fullscreenWrap = {
  width: "100vw",
  height: "100vh",
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
  background: "#c9dde1",
  boxSizing: "border-box",
  padding: "14px",
};

const liveKitWrap = {
  flex: 1,
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
  overflow: "hidden",
};

const centerMsg = {
  width: "100vw",
  height: "100vh",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  flexDirection: "column",
  gap: 16,
  background: "#c9dde1",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function GroupSessionLive() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [resolvedId, setResolvedId] = useState(
    UUID_RE.test(String(id || "")) ? String(id) : null
  );
  const [livekitData, setLivekitData] = useState(null);
  const [sessionDetail, setSessionDetail] = useState(null);
  const [error, setError] = useState(null);
  const [mediaNotice, setMediaNotice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [remainingMs, setRemainingMs] = useState(null);
  // "idle" (not gated) | "pending" (knocking) | "denied" | "paywall"
  const [gateStatus, setGateStatus] = useState("idle");
  const [denyMessage, setDenyMessage] = useState("");
  // Bumped by "Rejoin" to run the join again from scratch.
  const [joinNonce, setJoinNonce] = useState(0);
  // Why we're out of the room: null (in it, or joining) | "left" | "dropped"
  // | "elsewhere" | "ended" | "host_ended" | "removed". See RoomExit.jsx.
  // Every exit used to navigate("/group-sessions") with no word about why
  // and no way back in — a misclick on Leave cost you the class.
  const [exit, setExit] = useState(null);
  // The ref is the source of truth: LiveKit's onDisconnected fires AFTER our
  // own Leave/End decided why, and must not overwrite that reason.
  const exitRef = useRef(null);
  // Host has asked to end: ignore the disconnect the room close causes.
  const endingRef = useRef(false);
  // Host's Leave / End dialog: null | "leave" | "end".
  const [leaveDialog, setLeaveDialog] = useState(null);
  const [endBusy, setEndBusy] = useState(false);
  const [endError, setEndError] = useState("");

  const { user } = useAuth();
  const roomId = resolvedId || id;

  const isHost = !!(
    user?.id &&
    sessionDetail?.hostId &&
    String(user.id) === String(sessionDetail.hostId)
  );

  const leaveTo = useCallback((kind) => {
    if (!exitRef.current) exitRef.current = kind;
    setLeaveDialog(null);
    setExit(exitRef.current);
  }, []);

  // Every way LiveKit can drop us lands here. Transient blips never do —
  // LiveKitRoom reconnects those itself under <ReconnectingBanner>; this
  // runs once it has given up, or the server closed or kicked us.
  const handleDisconnected = useCallback((reason) => {
    if (endingRef.current) return;
    switch (reason) {
      case DisconnectReason.ROOM_DELETED: return leaveTo("ended");
      case DisconnectReason.PARTICIPANT_REMOVED: return leaveTo("removed");
      case DisconnectReason.DUPLICATE_IDENTITY: return leaveTo("elsewhere");
      case DisconnectReason.CLIENT_INITIATED: return leaveTo("left");
      default: return leaveTo("dropped");
    }
  }, [leaveTo]);

  // The server's own "session_ended" frame on the chat socket. It may arrive
  // after LiveKit's ROOM_DELETED; if it says the host did it, say so.
  const handleRoomEnded = useCallback((reason) => {
    if (endingRef.current) return;
    if (exitRef.current === "ended" || exitRef.current === "host_ended") exitRef.current = null;
    leaveTo(reason === "host_ended" ? "host_ended" : "ended");
  }, [leaveTo]);

  const rejoin = useCallback(() => {
    exitRef.current = null;
    setExit(null);
    setLivekitData(null);
    setError(null);
    setGateStatus("idle");
    setLoading(true);
    setJoinNonce((n) => n + 1);
  }, []);

  // End for everyone (host). The old version navigated away even when the
  // call failed, telling the host the class was over while it carried on.
  const confirmEnd = async () => {
    setEndBusy(true);
    setEndError("");
    endingRef.current = true;
    try {
      await groupSessionService.endSession(roomId);
      exitRef.current = "host_ended";
      navigate("/group-sessions");
    } catch (e) {
      endingRef.current = false;
      setEndError(extractApiError(e, "Couldn't end the session. Check your connection and try again."));
      setEndBusy(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    if (!id) return undefined;

    if (UUID_RE.test(String(id))) {
      setResolvedId(String(id));
      return undefined;
    }

    (async () => {
      try {
        const res = await groupSessionService.joinByCode(id);
        if (cancelled) return;

        if (res?.session_id) {
          setResolvedId(String(res.session_id));
        } else {
          setError("No room found for that code.");
          setLoading(false);
        }
      } catch (err) {
        if (cancelled) return;
        setError(extractApiError(err, "No room found for that code."));
        setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    if (!resolvedId) return undefined;

    const load = async () => {
      try {
        const detail = await groupSessionService.getDetail(resolvedId);
        if (cancelled) return;
        setSessionDetail(detail);

        const joinData = await groupSessionService.joinRoom(resolvedId);
        if (cancelled) return;

        // 202 { status: "pending" } — the host has admit_mode="lobby" and
        // hasn't let us in yet. Start knocking instead of rendering the room.
        if (joinData?.status === "pending") {
          setGateStatus("pending");
          return;
        }
        setLivekitData(joinData);
        setRemainingMs(joinData.remaining_ms ?? null);
      } catch (err) {
        if (cancelled) return;
        setError(extractApiError(err, "Unable to join group session. It may not be open yet."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => { cancelled = true; };
  }, [resolvedId, joinNonce]);

  // While knocking: poll every 2s for the host's decision. Admit/deny is a
  // one-time, low-frequency event, so a short poll is simpler and lower-risk
  // than a dedicated realtime channel here (the guest has no LiveKit room
  // yet to receive a data-channel message on).
  //
  // This effect ONLY updates gateStatus — it deliberately does NOT also fetch
  // the real LiveKit credentials inline. Doing both in one async closure is
  // unsafe: setGateStatus("admitted") is a dependency of this very effect, so
  // it tears the effect down (running the cleanup that flips this closure's
  // own `cancelled` to true) before the *same* tick's later `await
  // joinRoom()` resolves — which then bails out via `if (cancelled) return`
  // and never calls setLoading(false), leaving the screen stuck forever.
  // The actual join happens in a separate effect below, keyed off gateStatus.
  useEffect(() => {
    if (gateStatus !== "pending" || !resolvedId) return undefined;
    let cancelled = false;
    let resolved = false;

    const tick = async () => {
      if (resolved) return;
      try {
        const res = await groupSessionService.getJoinStatus(resolvedId);
        if (cancelled || resolved) return;
        if (res.status === "admitted") {
          resolved = true;
          setGateStatus("admitted");
        } else if (res.status === "denied") {
          resolved = true;
          setGateStatus("denied");
          setDenyMessage(res.deny_message || "");
        }
      } catch {
        /* transient poll failure — try again next tick */
      }
    };

    const interval = setInterval(tick, 2000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [gateStatus, resolvedId]);

  // Just been admitted — fetch the real LiveKit credentials. Separate from
  // the polling effect above (see the comment there for why).
  useEffect(() => {
    if (gateStatus !== "admitted" || !resolvedId) return undefined;
    let cancelled = false;

    (async () => {
      setLoading(true);
      try {
        const joinData = await groupSessionService.joinRoom(resolvedId);
        if (cancelled) return;
        setLivekitData(joinData);
        setRemainingMs(joinData.remaining_ms ?? null);
      } catch (err) {
        if (cancelled) return;
        setError(extractApiError(err, "Unable to join group session."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [gateStatus, resolvedId]);

  useEffect(() => {
    if (remainingMs == null || remainingMs <= 0) return;

    const startedAt = Date.now();
    const startValue = remainingMs;
    const interval = setInterval(() => {
      const next = Math.max(0, startValue - (Date.now() - startedAt));
      setRemainingMs(next);
      if (next <= 0) clearInterval(interval);
    }, 1000);

    return () => clearInterval(interval);
  }, [livekitData]);

  useEffect(() => {
    if (remainingMs != null && remainingMs <= 0 && livekitData) {
      setGateStatus("paywall");
    }
  }, [remainingMs, livekitData]);

  // Closing or reloading the tab mid-class asks first — the cheapest guard
  // against the most common accidental leave.
  const inRoom = !!livekitData && !exit && gateStatus !== "paywall";
  useEffect(() => {
    if (!inRoom) return undefined;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [inRoom]);

  if (exit) {
    return (
      <RoomExitScreen
        kind={exit}
        sessionId={roomId}
        title={sessionDetail?.topic || sessionDetail?.subjectName || ""}
        code={sessionDetail?.shortCode || ""}
        onRejoin={rejoin}
        onBack={() => navigate("/group-sessions")}
      />
    );
  }

  if (loading) {
    return (
      <div style={centerMsg}>
        <p style={{ fontSize: 16, color: "#0f172a", margin: 0 }}>Joining group session…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div style={centerMsg}>
        <h2 style={{ margin: 0, color: "#0f172a" }}>Unable to join group session</h2>
        <p style={{ color: "#475569", margin: 0 }}>{error}</p>
        <div style={{ display: "flex", gap: 12 }}>
          <button
            onClick={() => navigate("/group-sessions")}
            style={{ padding: "10px 24px", borderRadius: 8, border: "none", background: "#015865", color: "#fff", fontWeight: 600, cursor: "pointer" }}
          >
            Back to Group Sessions
          </button>
          <button
            onClick={() => window.location.reload()}
            style={{ padding: "10px 24px", borderRadius: 8, border: "2px solid #94a3b8", background: "transparent", color: "#475569", fontWeight: 600, cursor: "pointer" }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (gateStatus === "pending") {
    return (
      <div style={centerMsg}>
        <div style={{
          width: 64, height: 64, borderRadius: "50%", background: "#415B7E",
          display: "flex", alignItems: "center", justifyContent: "center",
          color: "#fff", fontWeight: 700, fontSize: 22,
        }}>
          {(sessionDetail?.hostName || "?").charAt(0).toUpperCase()}
        </div>
        <h2 style={{ margin: 0, color: "#0f172a" }}>Asking to join…</h2>
        <p style={{ color: "#475569", margin: 0 }}>The host will let you in shortly</p>
        <button
          onClick={() => navigate("/group-sessions")}
          style={{ padding: "10px 24px", borderRadius: 8, border: "2px solid #94a3b8", background: "transparent", color: "#475569", fontWeight: 600, cursor: "pointer" }}
        >
          Cancel
        </button>
      </div>
    );
  }

  if (gateStatus === "denied") {
    return (
      <div style={centerMsg}>
        <h2 style={{ margin: 0, color: "#0f172a" }}>The host didn't let you in</h2>
        {denyMessage && <p style={{ color: "#475569", margin: 0 }}>{denyMessage}</p>}
        <button
          onClick={() => navigate("/group-sessions")}
          style={{ padding: "10px 24px", borderRadius: 8, border: "none", background: "#015865", color: "#fff", fontWeight: 600, cursor: "pointer" }}
        >
          Back to Group Sessions
        </button>
      </div>
    );
  }

  if (!livekitData) {
    return (
      <div style={centerMsg}>
        <h2 style={{ margin: 0, color: "#0f172a" }}>Group session not open yet</h2>
        <p style={{ color: "#475569", margin: 0 }}>
          The room hasn't started. Please wait for someone to accept and try again.
        </p>
        <button
          onClick={() => navigate("/group-sessions")}
          style={{ padding: "10px 24px", borderRadius: 8, border: "none", background: "#015865", color: "#fff", fontWeight: 600, cursor: "pointer" }}
        >
          Back to Group Sessions
        </button>
      </div>
    );
  }

  if (gateStatus === "paywall") {
    return (
      <div style={centerMsg}>
        <h2 style={{ margin: 0, color: "#0f172a" }}>Your free 15 minutes are up</h2>
        <p style={{ color: "#475569", margin: 0, maxWidth: 360, textAlign: "center" }}>
          Enroll in a course or subscribe to keep watching live sessions.
        </p>
        <div style={{ display: "flex", gap: 12 }}>
          <button
            onClick={() => { window.location.href = ACADEMY_BROWSE_URL; }}
            style={{ padding: "10px 24px", borderRadius: 8, border: "none", background: "#006d78", color: "#fff", fontWeight: 700, cursor: "pointer" }}
          >
            See courses
          </button>
          <button
            onClick={() => navigate("/subscribe")}
            style={{ padding: "10px 24px", borderRadius: 8, border: "2px solid #415B7E", background: "transparent", color: "#415B7E", fontWeight: 700, cursor: "pointer" }}
          >
            Subscribe
          </button>
        </div>
        <button
          onClick={() => navigate("/group-sessions")}
          style={{ background: "none", border: "none", color: "#64748b", textDecoration: "underline", cursor: "pointer", fontSize: 13 }}
        >
          Leave
        </button>
      </div>
    );
  }

  return (
    <div style={fullscreenWrap}>
      <LiveKitRoom
        serverUrl={livekitData.livekit_url}
        token={livekitData.token}
        connect={true}
        video={false}
        // Publish audio only for the host. Publishing for every joiner used to
        // race the ControlBar's mount-effect force-mute — audio={true} put the
        // mic on the wire a render before it got muted, briefly broadcasting a
        // student's room to the class, and fired an unwanted mic-permission
        // prompt for participants who never speak.
        audio={isHost}
        style={liveKitWrap}
        onDisconnected={handleDisconnected}
        onError={(err) => {
          // A denied/missing mic is not a lost session: keep the room, tell the person.
          if (isMediaDeviceError(err)) { setMediaNotice(mediaDeviceNotice(err)); return; }
          setError(err?.message || "Lost connection to the group session.");
        }}
      >
        <MediaDeviceNotice message={mediaNotice} onDismiss={() => setMediaNotice(null)} />
        <ReconnectingBanner />
        <GroupSessionClassroomUI
          role={
            sessionDetail?.sessionType === "instant" || isHost
              ? "PRESENTER"
              : "STUDENT"
          }
          session={{
            ...sessionDetail,
            id: resolvedId || id,
            subject: sessionDetail?.subjectName,
            topic: sessionDetail?.topic,
            shortCode: sessionDetail?.shortCode,
            sessionType: sessionDetail?.sessionType,
            admitMode: sessionDetail?.admitMode,
            roomStartedAt: sessionDetail?.roomStartedAt,
            hostId: sessionDetail?.hostId,
            hostName: sessionDetail?.hostName,
          }}
          chatConfig={{
            restGetPath:  `/sessions/group-sessions/${resolvedId || id}/chat/`,
            restPostPath: `/sessions/group-sessions/${resolvedId || id}/chat/send/`,
            wsPath:       `/ws/group-session/${resolvedId || id}/chat/`,
          }}
          groupSession={true}
          groupSessionRemainingMs={remainingMs}
          isHost={isHost}
          liveLimits={livekitData.limits}
          onLeave={() => leaveTo("left")}
          onLeaveRequest={isHost ? () => { setEndError(""); setLeaveDialog("leave"); } : null}
          onEndSession={isHost ? () => { setEndError(""); setLeaveDialog("end"); } : null}
          onRoomEnded={handleRoomEnded}
        />
        <RoomAudioRenderer />
        <MobileAudioGate />
      </LiveKitRoom>
      {leaveDialog && (
        <LeaveRoomDialog
          mode={leaveDialog}
          busy={endBusy}
          error={endError}
          onLeave={() => leaveTo("left")}
          onEnd={confirmEnd}
          onCancel={() => setLeaveDialog(null)}
        />
      )}
    </div>
  );
}
