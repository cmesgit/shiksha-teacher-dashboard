/* shared/src/components/live/assistance/AssistanceProvider.jsx — RC-011.
 * ─────────────────────────────────────────────────────────────────────────
 * RC-010 shipped `useCollaboration`: binding lifecycle, notification socket,
 * refetch loop, renders nothing. This is the layer that turns its snapshot
 * into the states frontend-ux-specification.md's table names, and nothing
 * more. It still renders no chrome of its own.
 *
 * 🔴 **This provider decides what to SHOW, never what is ALLOWED.** Every
 * authorization check lives on the server; a grant only becomes active when
 * the companion sets a native physical latch. "No write to frontend state
 * can open native gate." If a future edit here appears to grant something,
 * that is the bug, not a feature.
 *
 * 🔴 **`enabled` defaults false and the feature ships inert.** Both backend
 * flags default off, every route answers 404, and `available` only becomes
 * true after a successful snapshot. A disabled feature is absent, not
 * broken, so nothing here surfaces an error for it.
 *
 * 🔴 **Requests are private.** frontend-ux: "Offers/requests privately
 * target involved users, no full-room toast." The snapshot already excludes
 * strangers' requests; this must not widen that by announcing anything to
 * the room.
 */
import React, {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from "react";

import useCollaboration from "../../../hooks/useCollaboration";
import useFileTransfers from "../../../collaboration/useFileTransfers";
import collaboration, { CAPABILITIES } from "../../../api/collaborationService";

/** Grant states in which the grant still matters to the UI. */
const LIVE_STATES = Object.freeze(["requested", "approved", "active", "paused"]);

/** Transfer states that still need a surface. `offered` is the recipient's
 *  decision, `accepted` the sender's go-ahead, `sending` the bytes. Everything
 *  else is terminal and terminal is terminal (transfers.py::TRANSITIONS). */
/* RC-019 adds uploading → scanning → ready for durable (large) files. A
 * `ready` file stays here — downloadable — until its retention runs out. */
const TRANSFER_LIVE_STATES = Object.freeze(
  ["offered", "accepted", "sending", "uploading", "scanning", "ready"],
);

/** Terminal states, each of which the host/controller is told about by name. */
const ENDED_STATES = Object.freeze([
  "declined", "revoked", "expired", "completed", "failed",
]);

/* Human wording for why control ended. The UI must say which of these it is:
 * "Control stopped" with no reason invites the reading that it broke, and a
 * host who thinks the system is flaky is a host who stops using the Stop
 * button. */
const ENDED_REASON_TEXT = Object.freeze({
  declined: "You declined the request.",
  revoked: "Control was stopped.",
  expired: "The permission expired.",
  completed: "The session finished.",
  failed: "Control stopped because of a problem.",
});

/* A reason, when the server records one, is more specific than the state and
 * wins. `local_stop` is the one people misread: the owner's own computer ended
 * it (Stop chord, a dialog answered too early or dismissed, or physical input),
 * which is not a fault. */
const ENDED_REASON_DETAIL = Object.freeze({
  user_stop: "Control was stopped from the meeting.",
  local_stop: "Control was ended on the computer being controlled. That happens if its owner presses Stop, dismisses or answers the confirmation too early, or uses their own mouse or keyboard.",
  completed: "The session finished.",
  disconnected: "Control stopped because the connection was lost.",
  capture_lost: "Control stopped because the shared screen was lost.",
  protocol_error: "Control stopped because of a problem.",
  session_ended: "Control ended because the meeting ended.",
});

export function endedText(state, reason) {
  return ENDED_REASON_DETAIL[reason] || ENDED_REASON_TEXT[state] || "Control stopped.";
}

const AssistanceContext = createContext(null);

export function useAssistance() {
  const ctx = useContext(AssistanceContext);
  if (!ctx) throw new Error("useAssistance must be used inside <AssistanceProvider>");
  return ctx;
}

/** The same context, or null where there is no provider.
 *
 * Not a convenience: `FilesPanel` is mounted in the student app's 1:1
 * classroom too, which has no `<AssistanceProvider>` at all. A shared child
 * that threw there would take down a working room-files panel for a feature
 * that is not even offered there. */
export function useAssistanceOptional() {
  return useContext(AssistanceContext);
}

/** Exported for tests and for the wrappers' own gating. */
export function deriveAssistance(snapshot, currentUserId) {
  const grants = Array.isArray(snapshot?.grants) ? snapshot.grants : [];
  const hostBindings = Array.isArray(snapshot?.host_bindings) ? snapshot.host_bindings : [];
  const transfers = Array.isArray(snapshot?.transfers) ? snapshot.transfers : [];

  const mine = (g, side) => g?.[side]?.user_id && g[side].user_id === currentUserId;
  const live = (g) => LIVE_STATES.includes(g?.state);

  return {
    /* The host binding this user owns — present only once their own companion
     * has bound a display. Everyone else's appears in `hosts`. */
    myHostBinding: hostBindings.find((h) => h?.owner?.id === currentUserId) || null,

    /* Other people's shared displays that are actually ready to be asked
     * about. A binding in any other state is not offerable: showing a
     * "Request control" button against it would promise something the server
     * will refuse. */
    hosts: hostBindings.filter((h) => h?.owner?.id !== currentUserId && h?.state === "ready"),

    /* Someone is asking to control THIS user's machine. The consent dialog. */
    incoming: grants.find((g) => mine(g, "target") && g.state === "requested") || null,

    /* This user said Allow in the browser; the companion has not yet latched.
     * A distinct state on purpose — "Confirm on your computer" is the whole
     * point of the two-step consent, and collapsing it into "approved" would
     * hide the step that actually authorizes injection. */
    awaitingLocal: grants.find((g) => mine(g, "target") && g.state === "approved") || null,

    /* This user's own outstanding request to control someone else. */
    outgoing: grants.find(
      (g) => mine(g, "controller") && (g.state === "requested" || g.state === "approved"),
    ) || null,

    /* Running control, either direction. */
    active: grants.find(
      (g) => (mine(g, "controller") || mine(g, "target"))
        && (g.state === "active" || g.state === "paused"),
    ) || null,

    liveGrants: grants.filter((g) => live(g) && (mine(g, "controller") || mine(g, "target"))),

    /* Private file transfers this user is in, still in play. The snapshot
     * already excludes other people's — the server never shows a transfer to
     * a third party — so this is a shape filter, not an authorization one.
     *
     * 🔴 Both directions, one list. A person can be sending one file and
     * receiving another at the same time (the server allows two active each
     * way), and a UI that modelled "my transfer" as singular would lose one
     * of them silently. */
    transfers: transfers.filter(
      (t) => TRANSFER_LIVE_STATES.includes(t?.state)
        && (t?.sender?.user_id === currentUserId || t?.recipient?.user_id === currentUserId),
    ),

    /* What an offer may be (snapshot `transfer_limits`). Null from a server
     * that predates the field: then the server's refusal is the only word. */
    transferLimits: snapshot?.transfer_limits || null,
  };
}

export function AssistanceProvider({
  session,
  participantSid,
  currentUserId,
  /* The LiveKit room, for the private-transfer engine only.
   *
   * 🔴 Optional, and everything above it works without one. Pass it and this
   * tab can send and receive private files; leave it out (the 1:1 classroom,
   * tests) and the transfer engine is simply inert. Nothing else in this
   * provider touches the room — control input has its own transport. */
  room = null,
  /* The caller's own gate. Stays false until the release gate opens; the
   * backend flags are the real switch, this just avoids the request. */
  enabled = false,
  children,
}) {
  const { available, bindingId, snapshot, error, actions } = useCollaboration({
    session, participantSid, enabled,
  });

  const derived = useMemo(
    () => deriveAssistance(snapshot, currentUserId),
    [snapshot, currentUserId],
  );

  /* ── "control just ended" notice ───────────────────────────────────────
   * The snapshot shows a terminal grant, but only a grant this user was
   * actually in the middle of deserves an announcement. Without the ref, a
   * stale terminal row in a fresh snapshot would pop a "Control stopped"
   * banner at someone who never started one. */
  const wasLive = useRef(new Set());
  const [ended, setEnded] = useState(null);

  useEffect(() => {
    const grants = Array.isArray(snapshot?.grants) ? snapshot.grants : [];
    const seen = wasLive.current;
    for (const g of grants) {
      if (!g?.id) continue;
      const involved = g.controller?.user_id === currentUserId
        || g.target?.user_id === currentUserId;
      if (!involved) continue;
      if (LIVE_STATES.includes(g.state)) {
        seen.add(g.id);
      } else if (ENDED_STATES.includes(g.state) && seen.has(g.id)) {
        seen.delete(g.id);
        setEnded({
          id: g.id,
          state: g.state,
          reason: g.reason || null,
          text: endedText(g.state, g.reason),
        });
      }
    }
  }, [snapshot, currentUserId]);

  const dismissEnded = useCallback(() => setEnded(null), []);

  /* ── host's "stop asking me" switch ────────────────────────────────────
   * frontend-ux: "Host can decline or mute future requests for this meeting;
   * persist in Redis host binding and apply server side."
   *
   * Server side specifically. A local-only mute would still let the request
   * reach the host's tab, and anything that reaches the tab can be made to
   * render. The host binding is the authority; this is a view of it. */
  /* 🔴 Off unless the server says on. The server creates a host binding with
   * `allow_requests: false` — sharing a screen is not offering it for control, and the owner
   * enables assistance as a separate step (api-contracts.md: "default false until owner
   * enables assistance"). This used to read `!== false`, i.e. "allowed unless told otherwise",
   * the opposite of the server for a missing field, and the owner's switch was an inverted
   * pre-ticked "Stop people asking" box. Both now agree: off by default, an explicit opt-in. */
  const allowRequests = derived.myHostBinding?.allow_requests === true;

  const setAllowRequests = useCallback((allow) => {
    const id = derived.myHostBinding?.id;
    if (!id) return Promise.resolve(null);
    return actions.setAllowRequests(id, allow);
  }, [actions, derived.myHostBinding?.id]);

  /* RC-010's hook deliberately exposes only the actions it needed. `resume`
   * is not among them, and it is the one action whose absence would be
   * invisible: a Resume button wired to a missing function still renders,
   * still looks enabled, and does nothing when a host is trying to get their
   * machine back. So it is composed here explicitly rather than reached for
   * with optional chaining.
   *
   * It is `resume-intent`, never `resume`. The browser records that the host
   * wants control back; the companion still demands a fresh native physical
   * reapproval. api-contracts.md: "no browser-only resume". */
  const composedActions = useMemo(() => ({
    ...actions,
    resumeIntent: (grantId, expectedVersion) =>
      collaboration.resumeIntent(grantId, expectedVersion)
        .then((g) => { actions.refresh(); return g; }),

    /* ── private file transfers (RC-018) ──────────────────────────────
     * Thin on purpose: each is one route plus a refetch, so the snapshot —
     * not local state — stays the thing the UI renders. A transfer's state
     * can change for reasons this tab did not cause (the other side
     * cancelled, control was approved between the two of you, a deadline
     * elapsed), and only a refetch learns that.
     *
     * 🔴 `startTransfer` deliberately does NOT refetch before returning: its
     * response is one-use and carries the stream binding the caller must use
     * immediately, so a refresh in front of it would only delay the bytes. */
    offerFile: ({ recipientBindingId, name, sizeBytes, mime, sha256, mode }) =>
      collaboration.offerTransfer({
        senderBindingId: bindingId, recipientBindingId, name, sizeBytes, mime, sha256, mode,
      }).then((t) => { actions.refresh(); return t; }),

    decideTransfer: (transferId, accept, expectedVersion) =>
      collaboration.decideTransfer(transferId, accept, expectedVersion)
        .then((t) => { actions.refresh(); return t; }),

    startTransfer: (transferId, expectedVersion) =>
      collaboration.startTransfer(transferId, expectedVersion),

    readTransfer: (transferId) => collaboration.getTransfer(transferId),

    transferReceipt: (transferId, body) =>
      collaboration.transferReceipt(transferId, body)
        .then((t) => { actions.refresh(); return t; }),

    cancelTransfer: (transferId, reason) =>
      collaboration.cancelTransfer(transferId, reason)
        .then((t) => { actions.refresh(); return t; }),

    /* ── durable transfers (RC-019) ── */
    uploadParts: (transferId, partNumbers) =>
      collaboration.transferUploadParts(transferId, partNumbers),
    putPart: (url, blob, opts) => collaboration.putTransferPart(url, blob, opts),
    completeUpload: (transferId, parts, expectedVersion) =>
      collaboration.transferUploadComplete(transferId, parts, expectedVersion)
        .then((r) => { actions.refresh(); return r; }),
    downloadUrl: (transferId) => collaboration.transferDownloadUrl(transferId),
  }), [actions, bindingId]);

  /* ── private file transfers (RC-018) ───────────────────────────────────
   * Mounted here, not in the files panel: a file someone offered you must
   * keep arriving while you are looking at the chat tab, the people tab or
   * nothing at all. See useFileTransfers' header. */
  const fileTransfers = useFileTransfers({
    room,
    sessionId: session?.id || null,
    bindingId,
    currentUserId,
    transfers: derived.transfers,
    limits: derived.transferLimits,
    actions: composedActions,
    enabled: enabled && available,
  });

  const value = useMemo(() => ({
    available,
    bindingId,
    error,
    enabled,
    currentUserId,
    /* The transfer receiver needs it to derive the sender's LiveKit identity
     * (group_session_token.py: `{user.id}_{session.id}`), which is how it
     * tells the offered sender from anyone else who can publish. */
    sessionId: session?.id || null,
    capabilities: CAPABILITIES,
    ...derived,
    ended,
    dismissEnded,
    allowRequests,
    setAllowRequests,
    fileTransfers,
    actions: composedActions,
  }), [
    available, bindingId, error, enabled, currentUserId, session?.id, derived,
    ended, dismissEnded, allowRequests, setAllowRequests, fileTransfers,
    composedActions,
  ]);

  return (
    <AssistanceContext.Provider value={value}>
      {children}
    </AssistanceContext.Provider>
  );
}

export default AssistanceProvider;
