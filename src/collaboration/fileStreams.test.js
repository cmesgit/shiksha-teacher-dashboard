/* RC-018 — the byte plane's refusals, bounds and verification.
 *
 * These test the observable security behaviour, not the helpers' internals:
 * that a stream the server has not authorized is never READ, that a sender
 * stops producing when the transfer stops, that a short, long or altered
 * file never reaches Save, and that the routing values come from the
 * server's `start` response and nowhere else.
 *
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto?.subtle) {
  vi.stubGlobal("crypto", webcrypto);
}

import {
  CHUNK_BYTES, POLL_EVERY_CHUNKS, concatChunks, downloadBlob, hashBlob,
  participantIdentity, receiveTransfer, sendTransfer, streamRefusal,
} from "./fileStreams";

const DIGEST = "a".repeat(64);
const SESSION = "11111111-1111-1111-1111-111111111111";
const SENDER = "22222222-2222-2222-2222-222222222222";
const ME = "33333333-3333-3333-3333-333333333333";

const transfer = (over = {}) => ({
  id: "t-1",
  version: 3,
  state: "sending",
  stream_id: "s-1",
  sender: { user_id: SENDER, display_name: "Ana" },
  recipient: { user_id: ME, display_name: "Bo" },
  name: "notes.pdf",
  mime: "application/pdf",
  size_bytes: 10,
  sha256: DIGEST,
  ...over,
});

const header = (over = {}) => ({
  id: "s-1",
  topic: "shiksha.file.bytes.v1",
  size: 10,
  name: "notes.pdf",
  mimeType: "application/pdf",
  attributes: { v: "1", transfer_id: "t-1", sha256: DIGEST, attempt: "1" },
  ...over,
});

const senderIdentity = `${SENDER}_${SESSION}`;
const ctx = { recipientUserId: ME, sessionId: SESSION };

describe("streamRefusal — the gate between an attacker's header and the server's record", () => {
  it("lets through a header that matches the transfer in every field", () => {
    expect(streamRefusal(header(), senderIdentity, transfer(), ctx)).toBeNull();
  });

  it.each([
    ["a transfer the API does not know", header(), null, ctx, "unknown_transfer"],
    ["a transfer that is not sending", header(), transfer({ state: "accepted" }), ctx, "not_sending"],
    ["a stream id the server never issued", header({ id: "other" }), transfer(), ctx, "stream_id_mismatch"],
    ["a transfer addressed to somebody else", header(), transfer({ recipient: { user_id: "x" } }), ctx, "not_for_me"],
    ["a sender who is not the offered sender", header(), transfer(), { ...ctx }, "wrong_sender"],
    ["a digest the header disagrees with", header({ attributes: { v: "1", transfer_id: "t-1", sha256: "b".repeat(64) } }), transfer(), ctx, "digest_mismatch"],
    ["a size the header disagrees with", header({ size: 99 }), transfer(), ctx, "size_mismatch"],
    ["another topic entirely", header({ topic: "lk.chat" }), transfer(), ctx, "wrong_topic"],
    ["an unknown protocol version", header({ attributes: { v: "9", transfer_id: "t-1", sha256: DIGEST } }), transfer(), ctx, "unknown_version"],
  ])("refuses %s", (_what, info, t, context, expected) => {
    // The "wrong sender" row deliberately passes a sender identity that is
    // not derived from the transfer's own sender.
    const identity = expected === "wrong_sender" ? "someone-else" : senderIdentity;
    expect(streamRefusal(info, identity, t, context)).toBe(expected);
  });

  it("refuses a file larger than the realtime cap even if everything else agrees", () => {
    const big = 10 * 1024 * 1024 + 1;
    expect(streamRefusal(header({ size: big }), senderIdentity,
      transfer({ size_bytes: big }), ctx)).toBe("too_large");
  });

  it("derives the sender identity the way the server mints it", () => {
    expect(participantIdentity(SENDER, SESSION)).toBe(`${SENDER}_${SESSION}`);
  });
});

/* A reader that records whether anything ever iterated it. */
function fakeReader(info, chunks, { fail = false } = {}) {
  const state = { read: false, aborted: false };
  const reader = {
    info,
    withAbortSignal(signal) {
      state.signal = signal;
      return {
        [Symbol.asyncIterator]() {
          state.read = true;
          let i = 0;
          return {
            async next() {
              if (signal?.aborted) {
                state.aborted = true;
                const err = new Error("aborted");
                err.name = "AbortError";
                throw err;
              }
              if (fail && i === 1) throw new Error("stream broke");
              if (i >= chunks.length) return { done: true, value: undefined };
              const value = chunks[i];
              i += 1;
              return { done: false, value };
            },
          };
        },
      };
    },
  };
  return { reader, state };
}

describe("receiveTransfer", () => {
  it("never reads a stream the server does not vouch for", async () => {
    const { reader, state } = fakeReader(header({ id: "forged" }), [new Uint8Array(10)]);
    const out = await receiveTransfer({
      reader, senderIdentity, lookup: async () => transfer(), ...ctx,
    });
    expect(out.discarded).toBe("stream_id_mismatch");
    expect(state.read).toBe(false);
  });

  it("never reads a stream whose transfer id names nothing", async () => {
    const { reader, state } = fakeReader(header(), [new Uint8Array(10)]);
    const out = await receiveTransfer({
      reader, senderIdentity, lookup: async () => { throw new Error("404"); }, ...ctx,
    });
    expect(out.discarded).toBe("unknown_transfer");
    expect(state.read).toBe(false);
  });

  it("verifies real bytes against the offer and hands back a Blob", async () => {
    const data = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const sha = await hashBlob(new Blob([data]));
    const t = transfer({ sha256: sha });
    const { reader } = fakeReader(
      header({ attributes: { v: "1", transfer_id: "t-1", sha256: sha } }),
      [data.slice(0, 4), data.slice(4)],
    );
    const seen = [];
    const out = await receiveTransfer({
      reader, senderIdentity, lookup: async () => t, ...ctx,
      onProgress: (n) => seen.push(n),
    });
    expect(out.ok).toBe(true);
    expect(out.received).toBe(10);
    expect(out.sha256).toBe(sha);
    expect(new Uint8Array(await out.blob.arrayBuffer())).toEqual(data);
    expect(seen).toEqual([4, 10]);
  });

  it("refuses bytes that are not the bytes that were offered", async () => {
    const data = new Uint8Array(10).fill(7);
    const t = transfer({ sha256: DIGEST });   // the offer's digest, not this data's
    const { reader } = fakeReader(header(), [data]);
    const out = await receiveTransfer({ reader, senderIdentity, lookup: async () => t, ...ctx });
    expect(out.failed).toBe("hash_mismatch");
    expect(out.blob).toBeUndefined();
  });

  it("stops a sender who writes past the agreed size, mid-stream", async () => {
    const t = transfer({ size_bytes: 10 });
    const { reader } = fakeReader(header({ size: 10 }),
      [new Uint8Array(8), new Uint8Array(8), new Uint8Array(8)]);
    const out = await receiveTransfer({ reader, senderIdentity, lookup: async () => t, ...ctx });
    expect(out.failed).toBe("too_large");
    expect(out.received).toBe(16);     // refused on the chunk that crossed it
  });

  it("refuses a short file rather than saving a truncated one", async () => {
    const t = transfer({ size_bytes: 10 });
    const { reader } = fakeReader(header({ size: 10 }), [new Uint8Array(4)]);
    const out = await receiveTransfer({ reader, senderIdentity, lookup: async () => t, ...ctx });
    expect(out.failed).toBe("size_mismatch");
  });

  it("gives up when the caller's signal aborts", async () => {
    const ac = new AbortController();
    ac.abort();
    const { reader } = fakeReader(header(), [new Uint8Array(10)]);
    const out = await receiveTransfer({
      reader, senderIdentity, lookup: async () => transfer(), ...ctx, signal: ac.signal,
    });
    expect(out.failed).toBe("aborted");
  });
});

/* A writer that records every call, so the test can assert what crossed the
 * network rather than what the function was asked to do. */
function fakeRoom() {
  const calls = { options: null, writes: [], closed: false };
  return {
    calls,
    localParticipant: {
      async streamBytes(options) {
        calls.options = options;
        return {
          async write(bytes) { calls.writes.push(bytes.length); },
          async close() { calls.closed = true; },
        };
      },
    },
  };
}

const startResponse = (over = {}) => ({
  transfer: transfer({ size_bytes: CHUNK_BYTES * 40 }),
  stream_id: "s-1",
  topic: "shiksha.file.bytes.v1",
  destination_identity: `${ME}_${SESSION}`,
  attributes: { v: "1", transfer_id: "t-1", sha256: DIGEST, attempt: "1" },
  ...over,
});

const fakeFile = (size) => {
  const blob = new Blob([new Uint8Array(size)]);
  return Object.assign(blob, { name: "notes.pdf" });
};

describe("sendTransfer", () => {
  it("takes every routing value from the server's start response", async () => {
    const room = fakeRoom();
    const start = startResponse();
    await sendTransfer({
      room, start, file: fakeFile(start.transfer.size_bytes), shouldContinue: async () => true,
    });
    expect(room.calls.options).toMatchObject({
      streamId: "s-1",
      topic: "shiksha.file.bytes.v1",
      destinationIdentities: [`${ME}_${SESSION}`],
      attributes: start.attributes,
      totalSize: start.transfer.size_bytes,
    });
    expect(room.calls.options.destinationIdentities).toHaveLength(1);
  });

  it("writes in bounded chunks and closes the stream", async () => {
    const room = fakeRoom();
    const start = startResponse();
    const { sent } = await sendTransfer({
      room, start, file: fakeFile(start.transfer.size_bytes), shouldContinue: async () => true,
    });
    expect(sent).toBe(start.transfer.size_bytes);
    expect(Math.max(...room.calls.writes)).toBeLessThanOrEqual(CHUNK_BYTES);
    expect(room.calls.closed).toBe(true);
  });

  it("stops producing once the transfer is no longer sending", async () => {
    const room = fakeRoom();
    const start = startResponse();
    let alive = true;
    const { sent, stopped } = await sendTransfer({
      room,
      start,
      file: fakeFile(start.transfer.size_bytes),
      shouldContinue: async () => { alive = false; return alive; },
    });
    expect(stopped).toBe("stopped");
    // It gave up at the first poll, not at the end of the file.
    expect(sent).toBe(CHUNK_BYTES * POLL_EVERY_CHUNKS);
    expect(room.calls.closed).toBe(true);
  });

  it("refuses a file that is not the file that was offered", async () => {
    const room = fakeRoom();
    const start = startResponse();
    await expect(sendTransfer({
      room, start, file: fakeFile(start.transfer.size_bytes - 1),
    })).rejects.toThrow("file_changed");
    expect(room.calls.options).toBeNull();     // nothing was opened
  });
});

describe("saving", () => {
  beforeEach(() => { vi.useRealTimers(); });

  it("revokes the object URL rather than leaving a readable handle open", async () => {
    const created = [];
    const revoked = [];
    vi.stubGlobal("URL", Object.assign(Object.create(URL), {
      createObjectURL: (b) => { created.push(b); return "blob:x"; },
      revokeObjectURL: (u) => revoked.push(u),
    }));
    downloadBlob(new Blob(["hi"]), "a.txt");
    await new Promise((r) => setTimeout(r, 1));
    expect(created).toHaveLength(1);
    expect(revoked).toEqual(["blob:x"]);
    vi.unstubAllGlobals();
  });
});

describe("the pending-receive budget", () => {
  /* Two 10 MiB receives are exactly the budget (the server's own cap: two
   * active per person). A third must be refused BEFORE anything is read,
   * because the only thing standing between a flood of headers and this
   * tab's memory is this check. */
  const MAX = 10 * 1024 * 1024;

  function blockingReader(streamId) {
    let release;
    const gate = new Promise((r) => { release = r; });
    return {
      release,
      reader: {
        info: {
          id: streamId, topic: "shiksha.file.bytes.v1", size: MAX,
          attributes: { v: "1", transfer_id: streamId, sha256: DIGEST },
        },
        withAbortSignal() {
          return {
            [Symbol.asyncIterator]() {
              return { async next() { await gate; return { done: true }; } };
            },
          };
        },
      },
    };
  }

  it("refuses a third concurrent file and never reads it", async () => {
    const start = (id) => {
      const { reader, release } = blockingReader(id);
      const promise = receiveTransfer({
        reader,
        senderIdentity,
        lookup: async () => transfer({ id, stream_id: id, size_bytes: MAX }),
        ...ctx,
      });
      return { promise, release };
    };
    const a = start("s-a");
    const b = start("s-b");
    // Let both reservations land before the third asks.
    await new Promise((r) => setTimeout(r, 5));
    const c = start("s-c");
    await expect(c.promise).resolves.toMatchObject({ discarded: "budget" });
    a.release(); b.release();
    await Promise.all([a.promise, b.promise]);
  });

  it("frees the budget again once a receive finishes", async () => {
    const { reader, release } = blockingReader("s-d");
    const promise = receiveTransfer({
      reader,
      senderIdentity,
      lookup: async () => transfer({ id: "s-d", stream_id: "s-d", size_bytes: MAX }),
      ...ctx,
    });
    release();
    await promise;
    const second = blockingReader("s-e");
    second.release();
    const out = await receiveTransfer({
      reader: second.reader,
      senderIdentity,
      lookup: async () => transfer({ id: "s-e", stream_id: "s-e", size_bytes: MAX }),
      ...ctx,
    });
    expect(out.discarded).toBeUndefined();
  });
});

describe("concatChunks", () => {
  it("joins chunks in order and nothing else", () => {
    const out = concatChunks([new Uint8Array([1, 2]), new Uint8Array([3])], 3);
    expect(Array.from(out)).toEqual([1, 2, 3]);
  });
});
