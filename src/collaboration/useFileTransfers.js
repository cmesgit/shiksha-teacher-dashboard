/* shared/src/collaboration/useFileTransfers.js — RC-018.
 * ─────────────────────────────────────────────────────────────────────────
 * The private-transfer engine: one incoming byte-stream handler, one
 * outgoing send loop, and the small amount of state a panel needs to render
 * them. It lives in `AssistanceProvider`, NOT in the panel.
 *
 * 🔴 **Why not in the panel.** `FilesPanel` is mounted only while the files
 * tab is open. A receiver whose engine unmounted mid-stream would drop the
 * file, leave the sender producing into nothing and strand the transfer in
 * `sending` until the server's 5-minute timeout. Receiving a file someone
 * offered you cannot depend on which tab you happen to have open, so the
 * engine sits at the provider — which is mounted for the whole room — and
 * the panel is only a view of it.
 *
 * 🔴 **Nothing here authorizes anything.** Every route re-checks the caller
 * server-side; every incoming stream is matched against the server's own
 * record before a byte of it is kept (`fileStreams.streamRefusal`).
 *
 * 🔴 **Bytes never leave this module except through an explicit Save.** A
 * verified file is held as a Blob, in memory, until the person clicks Save
 * or leaves — never written, never previewed, never auto-opened.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MAX_REALTIME_BYTES, TRANSFER_TOPIC } from "../api/collaborationService";
import {
  downloadBlob, hashBlob, participantIdentity, receiveTransfer, sendTransfer,
} from "./fileStreams";

/* ── binding discovery: browser to browser, by decision ───────────────────
 *
 * 🔴 **The REST plane deliberately does not provide this.** `POST transfers/`
 * needs `recipient_binding_id`, and no route on the collaboration plane lists
 * anyone else's binding: `GET snapshot/` returns host bindings, this
 * principal's grants and this principal's transfers, and nothing about who
 * else is bound. RC-017's own e2e sidesteps it by reading the other
 * simulated browser's id out of its own process.
 *
 * So the two tabs ask each other, over the data channel they already share,
 * and the exchange is deliberately the smallest thing that can work:
 *
 *   → {v:1,t:"bind-who"}              to ONE identity, never the room
 *   ← {v:1,t:"bind-is",binding_id}    from that identity, to the asker only
 *
 * It is sent only when a person has picked that one participant to send a
 * file to, which matches "offers/requests privately target involved users,
 * no full-room toast" (frontend-ux-specification.md). A binding id is an
 * identifier, not a bearer credential — every route checks ownership against
 * the authenticated principal, so learning someone's id lets you do exactly
 * one thing the owner has already allowed anyone in the room to do: offer
 * them a file, which they then have to accept.
 *
 * 🔴 **Ratified by the contract owner on 2026-12-09**, over the alternative
 * (a server route, `GET collaboration/v1/participants/`, returning the
 * room's bindings to anyone bound to it). It is therefore part of the wire
 * contract now, not a local invention: `realtime-event-contracts.md`
 * §"Browser↔browser binding discovery" is the source of truth, and the topic
 * and both frames below must match it. Change it there first.
 *
 * Why it was preferred: no server change, and it can be *directed*, so no
 * part of the room learns anything it was not already being offered a file
 * by. The route remains the fallback if a sender ever needs to address
 * someone whose tab is not currently answering; swapping to it touches only
 * `askForBinding` below.
 */
const DATA_TOPIC = "shiksha.collab.bind.v1";
const ASK = "bind-who";
const TELL = "bind-is";
const ASK_TIMEOUT_MS = 4000;
/** One answer per peer per second (`realtime-event-contracts.md`'s ceiling
 *  for this topic). Without it a peer can make this tab publish as fast as it
 *  can ask — small packets, but an amplifier all the same. */
const ANSWER_EVERY_MS = 1000;
/** A binding id is a UUID. Anything longer is not one, and is refused before
 *  it can be cached and later sent to the server as a recipient. */
const BINDING_ID_MAX = 64;

const encode = (obj) => new TextEncoder().encode(JSON.stringify(obj));

export function useFileTransfers({
  room, sessionId, bindingId, currentUserId, transfers, actions, enabled,
}) {
  /* Per-transfer UI state this tab owns: progress, the local failure a
   * server round-trip has not recorded yet, and the verified bytes. */
  const [progress, setProgress] = useState({});     // id -> bytes moved
  const [notes, setNotes] = useState({});           // id -> short machine reason
  const [ready, setReady] = useState({});           // id -> {name, size, mime}
  const blobs = useRef(new Map());                  // id -> Blob (never in state)
  const outgoing = useRef(new Map());               // id -> File waiting to be sent
  const started = useRef(new Set());                // ids this tab has already started
  const receiving = useRef(new Set());              // stream ids already being read
  const abortRefs = useRef(new Map());              // id -> AbortController

  const transfersRef = useRef(transfers);
  transfersRef.current = transfers;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const note = useCallback((id, reason) => {
    setNotes((prev) => (prev[id] === reason ? prev : { ...prev, [id]: reason }));
  }, []);

  /* ── binding discovery (see the block comment above) ─────────────── */

  const pendingAsks = useRef(new Map());            // identity -> {resolve, timer}
  const knownBindings = useRef(new Map());          // identity -> binding id
  const lastAnswered = useRef(new Map());           // identity -> when we last replied

  const askForBinding = useCallback((identity) => {
    if (!room?.localParticipant?.publishData || !identity) {
      return Promise.resolve(null);
    }
    const cached = knownBindings.current.get(identity);
    if (cached) return Promise.resolve(cached);
    const existing = pendingAsks.current.get(identity);
    if (existing) return existing.promise;

    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    const timer = setTimeout(() => {
      pendingAsks.current.delete(identity);
      resolve(null);
    }, ASK_TIMEOUT_MS);
    pendingAsks.current.set(identity, { resolve, timer, promise });

    room.localParticipant.publishData(encode({ v: 1, t: ASK }), {
      reliable: true, topic: DATA_TOPIC, destinationIdentities: [identity],
    }).catch(() => {});
    return promise;
  }, [room]);

  useEffect(() => {
    if (!room || !enabled) return undefined;
    const onData = (payload, participant, _kind, topic) => {
      if (topic && topic !== DATA_TOPIC) return;
      // 🔴 Server-origin data has no participant. Never answer it: there is
      // nobody to answer, and an identity we cannot attribute is not a peer.
      if (!participant?.identity) return;
      let msg;
      try { msg = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
      if (!msg || msg.v !== 1) return;

      if (msg.t === ASK) {
        // Answer only the asker, only with our own id, and only when we have
        // one. A tab with transfers unavailable simply does not reply, and
        // the asker's timeout tells the sender so in words.
        if (!bindingId) return;
        const now = Date.now();
        const last = lastAnswered.current.get(participant.identity) || 0;
        if (now - last < ANSWER_EVERY_MS) return;
        lastAnswered.current.set(participant.identity, now);
        room.localParticipant.publishData(
          encode({ v: 1, t: TELL, binding_id: bindingId }),
          { reliable: true, topic: DATA_TOPIC, destinationIdentities: [participant.identity] },
        ).catch(() => {});
        return;
      }

      if (msg.t === TELL) {
        const waiting = pendingAsks.current.get(participant.identity);
        if (!waiting) return;                       // unsolicited; ignored
        if (typeof msg.binding_id !== "string" || !msg.binding_id
            || msg.binding_id.length > BINDING_ID_MAX) return;
        clearTimeout(waiting.timer);
        pendingAsks.current.delete(participant.identity);
        knownBindings.current.set(participant.identity, msg.binding_id);
        waiting.resolve(msg.binding_id);
      }
    };
    // Additive: the classroom's own `dataReceived` handler for raise-hand
    // and force-mute keeps running alongside this one.
    room.on("dataReceived", onData);
    return () => { room.off("dataReceived", onData); };
  }, [room, bindingId, enabled]);

  // A participant who left may rejoin with a new binding; forget theirs.
  useEffect(() => {
    if (!room) return undefined;
    const forget = (p) => {
      if (!p?.identity) return;
      knownBindings.current.delete(p.identity);
      lastAnswered.current.delete(p.identity);
    };
    room.on("participantDisconnected", forget);
    return () => { room.off("participantDisconnected", forget); };
  }, [room]);

  /* ── receiving ────────────────────────────────────────────────────── */

  useEffect(() => {
    if (!room?.registerByteStreamHandler || !enabled || !bindingId || !currentUserId) {
      return undefined;
    }
    const handler = (reader, participantInfo) => {
      const info = reader?.info;
      // One reader per stream, ever. A duplicated handler call would read the
      // same stream twice and double-count every byte against the cap.
      if (!info?.id || receiving.current.has(info.id)) return;
      receiving.current.add(info.id);

      (async () => {
        const tid = info.attributes?.transfer_id || "";
        const ac = new AbortController();
        if (tid) abortRefs.current.set(tid, ac);
        const result = await receiveTransfer({
          reader,
          senderIdentity: participantInfo?.identity || "",
          lookup: (id) => actionsRef.current.readTransfer(id),
          recipientUserId: currentUserId,
          sessionId,
          signal: ac.signal,
          onProgress: (n) => setProgress((p) => ({ ...p, [tid]: n })),
        });
        if (tid) abortRefs.current.delete(tid);

        if (result.discarded) {
          // 🔴 Silent on purpose. A stream that does not match an accepted
          // transfer is noise an attacker can produce at will; telling the
          // user about it would hand them a way to spam a dialog. It is
          // simply never read.
          return;
        }

        const current = await actionsRef.current.readTransfer(tid).catch(() => null);
        if (!current) return;

        if (result.failed) {
          note(tid, result.failed);
          if (current.state === "sending") {
            await actionsRef.current.transferReceipt(tid, {
              expectedVersion: current.version,
              bytesReceived: result.received,
              sha256: result.sha256 || "0".repeat(64),
              result: "failed",
              reason: ["size_mismatch", "hash_mismatch", "aborted", "too_large"]
                .includes(result.failed) ? result.failed : "error",
            }).catch(() => {});
          }
          return;
        }

        // Verified. The server compares size AND digest again before it will
        // call this `received`, so a receipt is a claim, not a decision.
        try {
          await actionsRef.current.transferReceipt(tid, {
            expectedVersion: current.version,
            bytesReceived: result.received,
            sha256: result.sha256,
            result: "verified",
          });
          blobs.current.set(tid, result.blob);
          setReady((prev) => ({
            ...prev,
            [tid]: { name: current.name, size: current.size_bytes, mime: current.mime || "" },
          }));
        } catch (err) {
          // Refused (cancelled while in flight, a stale version, the flag
          // turned off): the bytes are dropped rather than offered for Save.
          note(tid, err?.code || "receipt_refused");
        }
      })();
    };

    room.registerByteStreamHandler(TRANSFER_TOPIC, handler);
    return () => {
      try { room.unregisterByteStreamHandler(TRANSFER_TOPIC); } catch { /* room gone */ }
    };
  }, [room, enabled, bindingId, currentUserId, sessionId, note]);

  /* ── sending ──────────────────────────────────────────────────────── */

  /**
   * Hash the file, then offer it. The digest is computed BEFORE the offer
   * because the offer carries it — and that ordering is also what makes
   * "zero bytes before consent" true of the network: the only thing that
   * leaves this tab before the recipient accepts is 64 hex characters.
   */
  const offerFile = useCallback(async ({ file, recipientIdentity }) => {
    if (!file) throw new Error("no_file");
    if (file.size > MAX_REALTIME_BYTES) throw new Error("too_large");
    if (file.size === 0) throw new Error("empty");
    const recipientBindingId = await askForBinding(recipientIdentity);
    if (!recipientBindingId) throw new Error("recipient_unreachable");
    const sha256 = await hashBlob(file);
    const transfer = await actionsRef.current.offerFile({
      recipientBindingId,
      name: file.name,
      sizeBytes: file.size,
      mime: file.type || undefined,
      sha256,
    });
    // Keyed by the server's id so a reload cannot resurrect a stale pairing
    // of file and transfer.
    outgoing.current.set(transfer.id, file);
    return transfer;
  }, [askForBinding]);

  /* The sender's reaction to Accept. Driven off the snapshot rather than the
   * accept call's response, because the tab that learns of the acceptance is
   * the recipient's — this one finds out through its own refetch. */
  useEffect(() => {
    if (!room || !enabled) return;
    for (const t of transfers) {
      if (t.state !== "accepted") continue;
      if (t.sender?.user_id !== currentUserId) continue;
      if (started.current.has(t.id)) continue;
      const file = outgoing.current.get(t.id);
      if (!file) continue;                           // another tab's offer
      started.current.add(t.id);

      (async () => {
        let start;
        try {
          start = await actionsRef.current.startTransfer(t.id, t.version);
        } catch (err) {
          note(t.id, err?.code || "start_refused");
          return;
        }
        const ac = new AbortController();
        abortRefs.current.set(t.id, ac);
        try {
          const { stopped } = await sendTransfer({
            room,
            start,
            file,
            signal: ac.signal,
            onProgress: (n) => setProgress((p) => ({ ...p, [t.id]: n })),
            /* 🔴 This is what makes Cancel — and the server cancelling the
             * stream when remote control is approved between these two
             * people — stop production, instead of merely discarding bytes
             * that have already crossed the network. */
            shouldContinue: async () => {
              const live = transfersRef.current.find((x) => x.id === t.id);
              if (live) return live.state === "sending";
              const fresh = await actionsRef.current.readTransfer(t.id).catch(() => null);
              return fresh?.state === "sending";
            },
          });
          if (stopped) note(t.id, stopped);
        } catch (err) {
          note(t.id, err?.message || "send_failed");
          await actionsRef.current.cancelTransfer(t.id, "error").catch(() => {});
        } finally {
          abortRefs.current.delete(t.id);
          outgoing.current.delete(t.id);
        }
      })();
    }
  }, [transfers, room, enabled, currentUserId, note]);

  /* ── actions the panel calls ──────────────────────────────────────── */

  const cancel = useCallback(async (id, reason = "user_cancel") => {
    abortRefs.current.get(id)?.abort();
    outgoing.current.delete(id);
    await actionsRef.current.cancelTransfer(id, reason);
  }, []);

  const save = useCallback((id) => {
    const blob = blobs.current.get(id);
    const meta = ready[id];
    if (!blob || !meta) return;
    downloadBlob(blob, meta.name);
  }, [ready]);

  /** Drop the bytes without saving. The only way they leave memory early. */
  const discard = useCallback((id) => {
    blobs.current.delete(id);
    setReady((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  /* Leaving the room drops every held file. Nothing is persisted, so a
   * refresh is a clean slate by construction. */
  useEffect(() => () => {
    for (const ac of abortRefs.current.values()) ac.abort();
    abortRefs.current.clear();
    blobs.current.clear();
  }, []);

  return useMemo(() => ({
    progress, notes, ready, offerFile, cancel, save, discard,
    knownIdentity: (identity) => knownBindings.current.get(identity) || null,
    /** True once this tab holds a File for an offer it made — i.e. this is
     *  the tab that can actually send it. */
    canSend: (id) => outgoing.current.has(id),
    maxBytes: MAX_REALTIME_BYTES,
    identityFor: (userId) => participantIdentity(userId, sessionId),
  }), [progress, notes, ready, offerFile, cancel, save, discard, sessionId]);
}

export default useFileTransfers;
