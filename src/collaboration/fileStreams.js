/* shared/src/collaboration/fileStreams.js — RC-018.
 * ─────────────────────────────────────────────────────────────────────────
 * The byte half of a private file transfer: the sender's bounded write loop
 * and the recipient's bounded, verified read. Everything that decides *who*
 * may send *what* to *whom* is the server's (RC-017); this file moves bytes
 * between two browsers over one LiveKit stream and refuses anything the
 * server has not already authorized.
 *
 * 🔴 **Nothing here is a permission check.** A LiveKit room is not a
 * firewall: a modified client holding a publish-capable token can push raw
 * bytes at a participant whenever it likes, under any topic, with any
 * header it cares to invent. So the stream header is an UNTRUSTED HINT. The
 * only authority is the transfer the API hands back for the id in that
 * header — `streamRefusal()` compares the two, and a stream that does not
 * match is never read, never allocated and never saved.
 *
 * 🔴 **The recipient's digest is the recipient's own.** It is computed over
 * what actually arrived, never copied from the header, so an attacker who
 * controls the header cannot make wrong bytes verify. The sender can never
 * declare success — only the recipient posts a receipt, and the server
 * compares both the size and the digest against the offer.
 *
 * 🔴 **A SHA-256 proves integrity, never safety.** These are the bytes that
 * were offered; nothing scanned them. Every surface that shows a received
 * file must keep saying so.
 *
 * 🔴 **No active content is ever previewed.** This module hands back a Blob
 * and a name; it opens nothing, renders nothing and revokes every object URL
 * it creates. `downloadBlob` is a Save, not an open.
 */
import { MAX_REALTIME_BYTES, TRANSFER_TOPIC } from "../api/collaborationService";

/** Bytes per write. Small enough that one `write` cannot block the tab for
 *  long, large enough that a 10 MiB file is ~160 awaits, not 10,000. */
export const CHUNK_BYTES = 64 * 1024;

/** How often the sender re-asks whether the transfer is still `sending`.
 *  Every 16 chunks = 1 MiB, so a cancel stops production within ~1 MiB
 *  rather than at the end of the file. */
export const POLL_EVERY_CHUNKS = 16;

/** 🔴 A CLIENT rule, and it has to be: the server cannot see bytes, so only
 *  the recipient can notice that none are arriving. A sender that dies
 *  mid-stream otherwise leaves the recipient holding a partial file forever
 *  (until the server's 5-minute send timeout). */
export const IDLE_TIMEOUT_MS = 15_000;

/** Total bytes this tab will hold for not-yet-verified incoming files. The
 *  server's caps already imply it (2 active × 10 MiB); enforced here too so
 *  a flood of headers cannot be turned into an allocation. */
export const RECEIVE_BUDGET_BYTES = 2 * MAX_REALTIME_BYTES;

export const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * The LiveKit identity a browser joins a group session with.
 * Mirrors `sessions_app/services/group_session_token.py` exactly
 * (`token.with_identity(f"{user.id}_{session.id}")`). If that ever changes,
 * the sender check below silently stops matching — so it is one function,
 * named, rather than a template literal inlined at the comparison.
 */
export function participantIdentity(userId, sessionId) {
  if (!userId || !sessionId) return null;
  return `${userId}_${sessionId}`;
}

/* ── hashing ─────────────────────────────────────────────────────────── */

let hashWorker = null;
let hashSeq = 0;
const hashPending = new Map();

function workerOrNull() {
  if (hashWorker !== null) return hashWorker || null;
  try {
    hashWorker = new Worker(new URL("./fileHash.worker.js", import.meta.url), { type: "module" });
    hashWorker.onmessage = (event) => {
      const { id, hex, error } = event.data || {};
      const entry = hashPending.get(id);
      if (!entry) return;
      hashPending.delete(id);
      if (error) entry.reject(new Error(error));
      else entry.resolve(hex);
    };
    hashWorker.onerror = () => {
      // A worker that cannot start must not strand every pending hash.
      for (const [, entry] of hashPending) entry.reject(new Error("hash_worker_failed"));
      hashPending.clear();
    };
  } catch {
    hashWorker = false; // tried once; fall back from here on
  }
  return hashWorker || null;
}

async function hashInline(blob) {
  // A `BufferSource`, not the raw ArrayBuffer: WebCrypto accepts both, but a
  // Blob read inside a jsdom realm hands back an ArrayBuffer that Node's
  // WebCrypto rejects by brand, and a view over it is accepted everywhere.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * SHA-256 of a Blob as lowercase hex, in a worker when the runtime has one.
 *
 * The fallback is not a lesser digest — it is the same WebCrypto call on the
 * main thread, for runtimes without module workers (and for tests). The
 * reason for the worker is responsiveness during a live class, not secrecy.
 */
export async function hashBlob(blob) {
  const worker = workerOrNull();
  if (!worker) return hashInline(blob);
  const id = (hashSeq += 1);
  return new Promise((resolve, reject) => {
    hashPending.set(id, { resolve, reject });
    try {
      worker.postMessage({ id, blob });
    } catch (err) {
      hashPending.delete(id);
      // Structured-clone of a Blob is universally supported, but a failure
      // here must degrade rather than lose the file the user picked.
      hashInline(blob).then(resolve, () => reject(err));
    }
  });
}

/* ── the gate between a header and a transfer ────────────────────────── */

/**
 * Why this incoming stream must NOT be read, or null if it may be.
 *
 * `info` is the LiveKit header (attacker-controlled). `transfer` is what the
 * API returned for the transfer id that header claims — i.e. the server's
 * own record, readable only by the two parties. Every field is compared;
 * none is taken on trust.
 *
 * Returns a short machine reason, never prose, so a caller can count them.
 */
export function streamRefusal(info, senderIdentity, transfer, {
  recipientUserId, sessionId,
} = {}) {
  if (!info) return "no_header";
  if (info.topic && info.topic !== TRANSFER_TOPIC) return "wrong_topic";
  const attrs = info.attributes || {};
  if (attrs.v !== "1") return "unknown_version";
  if (!transfer) return "unknown_transfer";
  if (transfer.state !== "sending") return "not_sending";
  if (!transfer.stream_id || transfer.stream_id !== info.id) return "stream_id_mismatch";
  if (!recipientUserId || transfer.recipient?.user_id !== recipientUserId) return "not_for_me";
  const expectedSender = participantIdentity(transfer.sender?.user_id, sessionId);
  if (!expectedSender || senderIdentity !== expectedSender) return "wrong_sender";
  if (!SHA256_RE.test(transfer.sha256 || "")) return "bad_digest";
  if (attrs.sha256 !== transfer.sha256) return "digest_mismatch";
  if (info.size !== transfer.size_bytes) return "size_mismatch";
  if (!(transfer.size_bytes >= 0 && transfer.size_bytes <= MAX_REALTIME_BYTES)) return "too_large";
  return null;
}

/* ── sending ─────────────────────────────────────────────────────────── */

/**
 * Stream one file to exactly one participant.
 *
 * 🔴 Every routing value comes from `start` — the server's one-use response.
 * The stream id, the topic, the attributes and the destination identity are
 * never computed here, so a page cannot aim a stream at someone the server
 * did not name.
 *
 * `shouldContinue()` is asked every `POLL_EVERY_CHUNKS` writes and must
 * answer whether the transfer is still `sending`. That is what makes the
 * recipient's Cancel — and the server cancelling the stream when remote
 * control is approved between these two people — stop production rather than
 * merely discard a file that has already crossed the network.
 */
export async function sendTransfer({
  room, start, file, shouldContinue, onProgress, signal,
}) {
  const t = start?.transfer;
  if (!room?.localParticipant?.streamBytes) throw new Error("no_room");
  if (!t || !start.stream_id || !start.destination_identity) throw new Error("no_start");
  if (file.size !== t.size_bytes) throw new Error("file_changed");

  const writer = await room.localParticipant.streamBytes({
    name: t.name,
    topic: start.topic,
    streamId: start.stream_id,
    totalSize: file.size,
    mimeType: t.mime || "application/octet-stream",
    attributes: start.attributes,
    destinationIdentities: [start.destination_identity],
  });

  let sent = 0;
  let stopped = null;
  try {
    for (let offset = 0, chunk = 0; offset < file.size; offset += CHUNK_BYTES, chunk += 1) {
      if (signal?.aborted) { stopped = "aborted"; break; }
      if (chunk && chunk % POLL_EVERY_CHUNKS === 0 && shouldContinue) {
          if (!(await shouldContinue())) { stopped = "stopped"; break; }
      }
      const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
      // Awaited, so the writer's own backpressure paces us instead of
      // queueing the whole file in the SDK.
      await writer.write(bytes);
      sent += bytes.length;
      if (onProgress) onProgress(sent);
    }
  } finally {
    // Closing a stream we stopped early is correct: the recipient then sees a
    // short stream, hashes what came and reports a mismatch (or has already
    // cancelled). Leaving it open would hold a slot until the send timeout.
    try { await writer.close(); } catch { /* the peer may already be gone */ }
  }
  return { sent, stopped };
}

/* ── receiving ───────────────────────────────────────────────────────── */

let reserved = 0;

export function concatChunks(chunks, total) {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/**
 * Read one incoming stream, bounded, and verify it.
 *
 * Returns one of:
 *   `{discarded: reason}`                  — nothing was read or allocated
 *   `{failed: reason, received, sha256?}`  — read, then refused
 *   `{ok: true, blob, received, sha256}`   — hashed and matching the offer
 *
 * The caller posts the receipt; this function never touches the API beyond
 * the `lookup` it is handed, and never saves anything by itself.
 */
export async function receiveTransfer({
  reader, senderIdentity, lookup, recipientUserId, sessionId, onProgress, signal,
}) {
  const info = reader?.info;
  const tid = info?.attributes?.transfer_id || "";
  // 🔴 The id is read out of the header only to ASK the server about it. If
  // it names nothing, or names something that is not this stream, the body
  // is never touched.
  let transfer = null;
  if (tid) {
    try { transfer = await lookup(tid); } catch { transfer = null; }
  }
  const refusal = streamRefusal(info, senderIdentity, transfer, { recipientUserId, sessionId });
  if (refusal) return { discarded: refusal, transfer, transferId: tid };

  const size = transfer.size_bytes;
  if (reserved + size > RECEIVE_BUDGET_BYTES) {
    return { discarded: "budget", transfer, transferId: tid };
  }
  reserved += size;

  const ac = new AbortController();
  const onOuterAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) ac.abort();
    else signal.addEventListener("abort", onOuterAbort, { once: true });
  }
  let idle = null;
  const resetIdle = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => ac.abort(), IDLE_TIMEOUT_MS);
  };

  const chunks = [];
  let received = 0;
  try {
    resetIdle();
    for await (const chunk of reader.withAbortSignal(ac.signal)) {
      received += chunk.length;
      // 🔴 Bound BEFORE keeping. The declared size is the server's, agreed by
      // the recipient at Accept; a sender who writes past it is refused here
      // rather than allowed to grow this tab's memory.
      if (received > size) return { failed: "too_large", received };
      chunks.push(chunk);
      if (onProgress) onProgress(received);
      resetIdle();
    }
  } catch (err) {
    const aborted = ac.signal.aborted || err?.name === "AbortError";
    return { failed: aborted ? "aborted" : "error", received };
  } finally {
    if (idle) clearTimeout(idle);
    if (signal) signal.removeEventListener("abort", onOuterAbort);
    reserved -= size;
  }

  if (received !== size) return { failed: "size_mismatch", received };
  const blob = new Blob([concatChunks(chunks, received)],
    { type: transfer.mime || "application/octet-stream" });
  const sha256 = await hashBlob(blob);
  if (sha256 !== transfer.sha256) return { failed: "hash_mismatch", received, sha256 };
  return { ok: true, blob, received, sha256, transfer };
}

/* ── saving ──────────────────────────────────────────────────────────── */

/**
 * Save a verified Blob under the server-sanitised name.
 *
 * 🔴 The name is the one the SERVER returned, already made safe for Windows
 * (`transfers.py::clean_name`) — reserved device names, illegal characters,
 * trailing dots and bidi disguises are gone before the recipient ever saw it,
 * so what they approved is what they save.
 *
 * 🔴 The object URL is revoked immediately. A live blob: URL is a readable
 * handle to the file for as long as the tab is open; a Save does not need one
 * to outlive the click.
 */
export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = name || "file";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export default {
  CHUNK_BYTES, IDLE_TIMEOUT_MS, RECEIVE_BUDGET_BYTES, SHA256_RE,
  participantIdentity, hashBlob, streamRefusal, sendTransfer, receiveTransfer,
  concatChunks, downloadBlob,
};
