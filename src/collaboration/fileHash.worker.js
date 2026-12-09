/* shared/src/collaboration/fileHash.worker.js — RC-018.
 * ─────────────────────────────────────────────────────────────────────────
 * SHA-256 of a Blob, off the main thread.
 *
 * Both halves of a private transfer need this digest, and both need it at a
 * moment when the tab must stay responsive:
 *
 *   • the sender hashes the picked file BEFORE the offer exists, because the
 *     offer carries the digest — this is the one place where hashing a 10 MiB
 *     file on the main thread would freeze a live classroom's video grid;
 *   • the recipient hashes what actually arrived, before it is allowed to
 *     call anything "received".
 *
 * 🔴 `crypto.subtle.digest` has no streaming form, so the whole blob is read
 * into one buffer here. That is sound only because the realtime cap is 10 MiB
 * (`transfers.py::MAX_REALTIME_BYTES`) and the caller checks it first; this
 * worker must never be handed the durable path's files (RC-019).
 *
 * 🔴 This worker sees file bytes and nothing else. It holds no tokens, makes
 * no network call, and posts back a hex digest and an id — never content.
 */

async function sha256Hex(blob) {
  // A `BufferSource`, not the raw ArrayBuffer: WebCrypto accepts both, but a
  // Blob read inside a jsdom realm hands back an ArrayBuffer that Node's
  // WebCrypto rejects by brand, and a view over it is accepted everywhere.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

self.onmessage = async (event) => {
  const { id, blob } = event.data || {};
  try {
    self.postMessage({ id, hex: await sha256Hex(blob) });
  } catch (err) {
    // The message carries the failure's shape, never the bytes that caused it.
    self.postMessage({ id, error: String(err?.name || err?.message || "hash_failed") });
  }
};
