/* RC-018 — the engine's observable behaviour.
 *
 * What is worth pinning here is ordering and authorization, not plumbing:
 * that no file byte reaches the network before the server has issued a
 * `start`, that only the recipient's own verdict is posted, that a stream
 * which does not match an accepted transfer is never read, and that the
 * binding handshake answers exactly one asker and never the room.
 *
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", webcrypto);

vi.mock("../api/collaborationService", () => ({
  default: {},
  MAX_REALTIME_BYTES: 10 * 1024 * 1024,
  TRANSFER_TOPIC: "shiksha.file.bytes.v1",
}));

import useFileTransfers from "./useFileTransfers";

const SESSION = "s-session";
const ME = "me-user";
const PEER = "peer-user";
const PEER_IDENTITY = `${PEER}_${SESSION}`;

function makeRoom() {
  const handlers = new Map();
  const state = { published: [], streams: [], byteHandler: null };
  return {
    state,
    on(evt, fn) { handlers.set(evt, [...(handlers.get(evt) || []), fn]); },
    off(evt, fn) { handlers.set(evt, (handlers.get(evt) || []).filter((f) => f !== fn)); },
    emit(evt, ...args) { (handlers.get(evt) || []).forEach((f) => f(...args)); },
    registerByteStreamHandler(topic, fn) { state.byteHandler = { topic, fn }; },
    unregisterByteStreamHandler() { state.byteHandler = null; },
    localParticipant: {
      async publishData(payload, options) {
        state.published.push({
          msg: JSON.parse(new TextDecoder().decode(payload)),
          options,
        });
      },
      async streamBytes(options) {
        state.streams.push(options);
        return { async write() {}, async close() {} };
      },
    },
  };
}

function makeActions(over = {}) {
  return {
    offerFile: vi.fn(async (body) => ({ id: "t-1", version: 1, ...body })),
    startTransfer: vi.fn(async () => ({
      transfer: { id: "t-1", name: "a.pdf", mime: "application/pdf", size_bytes: 4 },
      stream_id: "stream-1",
      topic: "shiksha.file.bytes.v1",
      destination_identity: PEER_IDENTITY,
      attributes: { v: "1", transfer_id: "t-1", sha256: "0".repeat(64), attempt: "1" },
    })),
    readTransfer: vi.fn(async () => null),
    transferReceipt: vi.fn(async () => ({})),
    cancelTransfer: vi.fn(async () => ({})),
    ...over,
  };
}

const setup = (over = {}) => {
  const room = makeRoom();
  const actions = over.actions || makeActions();
  const props = {
    room,
    sessionId: SESSION,
    bindingId: "my-binding",
    currentUserId: ME,
    transfers: [],
    actions,
    enabled: true,
    ...over,
  };
  const view = renderHook((p) => useFileTransfers(p), { initialProps: props });
  return { room, actions, view, props };
};

describe("binding discovery", () => {
  it("answers one asker, privately, with this tab's own binding id", async () => {
    const { room } = setup();
    act(() => {
      room.emit("dataReceived",
        new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-who" })),
        { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
    });
    await waitFor(() => expect(room.state.published).toHaveLength(1));
    const sent = room.state.published[0];
    expect(sent.msg).toEqual({ v: 1, t: "bind-is", binding_id: "my-binding" });
    expect(sent.options.destinationIdentities).toEqual([PEER_IDENTITY]);
  });

  it("asks again within the window, because the first ask can be dropped", async () => {
    // Proven on the real stack: a peer that has only just connected is not
    // yet a known identity, and a packet addressed to it is discarded. One
    // ask would report "they cannot receive files" to a peer who can.
    vi.useFakeTimers();
    try {
      const { room, view } = setup();
      view.result.current.offerFile({
        file: Object.assign(new Blob([new Uint8Array(4)]), { name: "a.pdf" }),
        recipientIdentity: PEER_IDENTITY,
      }).catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      expect(room.state.published).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2600);
      expect(room.state.published.length).toBeGreaterThan(1);
      // Every one of them is still the directed ask, never a broadcast.
      for (const p of room.state.published) {
        expect(p.msg).toEqual({ v: 1, t: "bind-who" });
        expect(p.options.destinationIdentities).toEqual([PEER_IDENTITY]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops asking the moment it is answered", async () => {
    vi.useFakeTimers();
    try {
      const { room, view } = setup();
      view.result.current.offerFile({
        file: Object.assign(new Blob([new Uint8Array(4)]), { name: "a.pdf" }),
        recipientIdentity: PEER_IDENTITY,
      }).catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      room.emit("dataReceived",
        new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: "peer-binding" })),
        { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
      const asks = room.state.published.filter((p) => p.msg.t === "bind-who").length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(room.state.published.filter((p) => p.msg.t === "bind-who")).toHaveLength(asks);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never answers data with no attributable sender", async () => {
    const { room } = setup();
    act(() => {
      room.emit("dataReceived",
        new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-who" })),
        undefined, undefined, "shiksha.collab.bind.v1");
    });
    expect(room.state.published).toHaveLength(0);
  });

  it("answers a peer at most once a second, so an ask cannot be an amplifier", async () => {
    const { room } = setup();
    const ask = () => act(() => {
      room.emit("dataReceived",
        new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-who" })),
        { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
    });
    ask(); ask(); ask();
    await waitFor(() => expect(room.state.published.length).toBeGreaterThan(0));
    expect(room.state.published).toHaveLength(1);
  });

  it("refuses a binding id that is not the shape of one", async () => {
    const { room, view } = setup();
    // Ask first, so there IS an outstanding ask to answer — the refusal has
    // to come from the value, not from the reply being unsolicited.
    const pending = view.result.current.offerFile({
      file: Object.assign(new Blob([new Uint8Array(4)]), { name: "a.pdf" }),
      recipientIdentity: PEER_IDENTITY,
    }).catch((e) => e.message);
    await waitFor(() => expect(room.state.published).toHaveLength(1));
    act(() => {
      room.emit("dataReceived",
        new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: "x".repeat(65) })),
        { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
    });
    expect(view.result.current.knownIdentity(PEER_IDENTITY)).toBeNull();
    // Still waiting, not satisfied by the over-long value.
    await act(async () => {
      room.emit("dataReceived",
        new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: "peer-binding" })),
        { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
    });
    await pending;
    expect(view.result.current.knownIdentity(PEER_IDENTITY)).toBe("peer-binding");
  });

  it("ignores an unsolicited binding id", async () => {
    const { room, view } = setup();
    act(() => {
      room.emit("dataReceived",
        new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: "forged" })),
        { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
    });
    expect(view.result.current.knownIdentity(PEER_IDENTITY)).toBeNull();
  });
});

describe("offering", () => {
  it("sends a digest, never bytes, and only after the recipient is reachable", async () => {
    const { room, actions, view } = setup();
    // The peer answers the handshake as soon as it is asked.
    room.on("__never__", () => {});
    const original = room.localParticipant.publishData;
    room.localParticipant.publishData = async (payload, options) => {
      await original(payload, options);
      const msg = JSON.parse(new TextDecoder().decode(payload));
      if (msg.t === "bind-who") {
        room.emit("dataReceived",
          new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: "peer-binding" })),
          { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
      }
    };

    const file = Object.assign(new Blob([new Uint8Array([1, 2, 3, 4])]), { name: "a.pdf" });
    await act(async () => {
      await view.result.current.offerFile({ file, recipientIdentity: PEER_IDENTITY });
    });

    expect(actions.offerFile).toHaveBeenCalledTimes(1);
    const body = actions.offerFile.mock.calls[0][0];
    expect(body.recipientBindingId).toBe("peer-binding");
    expect(body.sizeBytes).toBe(4);
    expect(body.sha256).toMatch(/^[0-9a-f]{64}$/);
    // 🔴 The whole point: nothing opened a byte stream at offer time.
    expect(room.state.streams).toHaveLength(0);
  });

  it("re-asks once when the server no longer knows the cached binding", async () => {
    const actions = makeActions();
    let calls = 0;
    actions.offerFile = vi.fn(async (body) => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("not in room"), { status: 404, code: "not_found" });
      return { id: "t-1", version: 1, ...body };
    });
    const { room, view } = setup({ actions });
    let answer = "old-binding";
    const original = room.localParticipant.publishData;
    room.localParticipant.publishData = async (payload, options) => {
      await original(payload, options);
      const msg = JSON.parse(new TextDecoder().decode(payload));
      if (msg.t === "bind-who") {
        room.emit("dataReceived",
          new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: answer })),
          { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
        answer = "new-binding";
      }
    };
    const file = Object.assign(new Blob([new Uint8Array(4)]), { name: "a.pdf" });
    await act(async () => {
      await view.result.current.offerFile({ file, recipientIdentity: PEER_IDENTITY });
    });
    expect(actions.offerFile).toHaveBeenCalledTimes(2);
    expect(actions.offerFile.mock.calls[0][0].recipientBindingId).toBe("old-binding");
    expect(actions.offerFile.mock.calls[1][0].recipientBindingId).toBe("new-binding");
  });

  it("refuses to offer when the other tab never answers", async () => {
    vi.useFakeTimers();
    const { view } = setup();
    const file = Object.assign(new Blob([new Uint8Array(4)]), { name: "a.pdf" });
    const promise = view.result.current
      .offerFile({ file, recipientIdentity: PEER_IDENTITY })
      .catch((e) => e.message);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    await expect(promise).resolves.toBe("recipient_unreachable");
    vi.useRealTimers();
  });

  it("still refuses an empty file before touching the network", async () => {
    // RC-019 changed the other half of this: a file over the realtime cap is
    // no longer refused here, it is offered as durable (see "large files").
    const { actions, view } = setup();
    const file = Object.assign(new Blob([]), { name: "empty.bin" });
    await expect(view.result.current.offerFile({ file, recipientIdentity: PEER_IDENTITY }))
      .rejects.toThrow("empty");
    expect(actions.offerFile).not.toHaveBeenCalled();
  });
});

describe("receiving", () => {
  const data = new Uint8Array([9, 9, 9, 9]);

  async function digest() {
    const d = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function reader(info, chunks) {
    const seen = { read: false };
    return {
      seen,
      info,
      withAbortSignal() {
        return {
          [Symbol.asyncIterator]() {
            seen.read = true;
            let i = 0;
            return {
              async next() {
                if (i >= chunks.length) return { done: true };
                const value = chunks[i]; i += 1;
                return { done: false, value };
              },
            };
          },
        };
      },
    };
  }

  it("verifies, posts the recipient's own receipt and holds the file for Save", async () => {
    const sha = await digest();
    const record = {
      id: "t-1", version: 5, state: "sending", stream_id: "stream-1",
      sender: { user_id: PEER }, recipient: { user_id: ME },
      name: "a.pdf", mime: "application/pdf", size_bytes: 4, sha256: sha,
    };
    const actions = makeActions({ readTransfer: vi.fn(async () => record) });
    const { room, view } = setup({ actions });

    const r = reader({
      id: "stream-1", topic: "shiksha.file.bytes.v1", size: 4,
      attributes: { v: "1", transfer_id: "t-1", sha256: sha },
    }, [data]);

    act(() => { room.state.byteHandler.fn(r, { identity: PEER_IDENTITY }); });

    await waitFor(() => expect(actions.transferReceipt).toHaveBeenCalled());
    expect(actions.transferReceipt.mock.calls[0][1]).toMatchObject({
      expectedVersion: 5, bytesReceived: 4, sha256: sha, result: "verified",
    });
    await waitFor(() => expect(view.result.current.ready["t-1"]).toBeTruthy());
    expect(view.result.current.ready["t-1"].name).toBe("a.pdf");
  });

  it("never reads — and never reports on — a stream the server does not vouch for", async () => {
    const actions = makeActions({
      readTransfer: vi.fn(async () => ({
        id: "t-1", version: 5, state: "sending", stream_id: "a-different-stream",
        sender: { user_id: PEER }, recipient: { user_id: ME },
        size_bytes: 4, sha256: "0".repeat(64),
      })),
    });
    const { room, view } = setup({ actions });
    const r = reader({
      id: "stream-1", topic: "shiksha.file.bytes.v1", size: 4,
      attributes: { v: "1", transfer_id: "t-1", sha256: "0".repeat(64) },
    }, [data]);

    act(() => { room.state.byteHandler.fn(r, { identity: PEER_IDENTITY }); });
    await new Promise((res) => setTimeout(res, 20));

    expect(r.seen.read).toBe(false);
    expect(actions.transferReceipt).not.toHaveBeenCalled();
    expect(view.result.current.ready["t-1"]).toBeUndefined();
  });
});

describe("sending", () => {
  beforeEach(() => vi.useRealTimers());

  it("opens the byte stream only after the server's start, and only for an accepted transfer this tab offered", async () => {
    const { room, actions, view } = setup();
    const original = room.localParticipant.publishData;
    room.localParticipant.publishData = async (payload, options) => {
      await original(payload, options);
      const msg = JSON.parse(new TextDecoder().decode(payload));
      if (msg.t === "bind-who") {
        room.emit("dataReceived",
          new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: "peer-binding" })),
          { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
      }
    };
    const file = Object.assign(new Blob([new Uint8Array([1, 2, 3, 4])]), { name: "a.pdf" });
    await act(async () => {
      await view.result.current.offerFile({ file, recipientIdentity: PEER_IDENTITY });
    });
    expect(room.state.streams).toHaveLength(0);

    const accepted = [{
      id: "t-1", version: 2, state: "accepted",
      sender: { user_id: ME }, recipient: { user_id: PEER }, size_bytes: 4,
    }];
    await act(async () => { view.rerender({ ...setupProps(room, actions), transfers: accepted }); });

    await waitFor(() => expect(actions.startTransfer).toHaveBeenCalledWith("t-1", 2));
    await waitFor(() => expect(room.state.streams).toHaveLength(1));
    expect(room.state.streams[0].destinationIdentities).toEqual([PEER_IDENTITY]);
    expect(room.state.streams[0].streamId).toBe("stream-1");
  });

  it("keeps streaming when its snapshot still says accepted (stale), and stops on a real cancel", async () => {
    const run = async (readState) => {
      const SIZE = 40 * 64 * 1024;
      const actions = makeActions({
        readTransfer: vi.fn(async () => ({ id: "t-1", state: readState })),
        startTransfer: vi.fn(async () => ({
          transfer: { id: "t-1", name: "a.pdf", mime: "application/pdf", size_bytes: SIZE },
          stream_id: "stream-1", topic: "shiksha.file.bytes.v1",
          destination_identity: PEER_IDENTITY,
          attributes: { v: "1", transfer_id: "t-1", sha256: "0".repeat(64), attempt: "1" },
        })),
      });
      const { room, view } = setup({ actions });
      const original = room.localParticipant.publishData;
      room.localParticipant.publishData = async (payload, options) => {
        await original(payload, options);
        const msg = JSON.parse(new TextDecoder().decode(payload));
        if (msg.t === "bind-who") {
          room.emit("dataReceived",
            new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: "peer-binding" })),
            { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
        }
      };
      let written = 0;
      room.localParticipant.streamBytes = async (options) => {
        room.state.streams.push(options);
        return { async write(c) { written += c.length; }, async close() {} };
      };
      // 40 chunks: polled at 16 and 32.
      const file = Object.assign(new Blob([new Uint8Array(SIZE)]), { name: "a.pdf" });
      await act(async () => {
        await view.result.current.offerFile({ file, recipientIdentity: PEER_IDENTITY });
      });
      const accepted = [{
        id: "t-1", version: 2, state: "accepted",
        sender: { user_id: ME }, recipient: { user_id: PEER }, size_bytes: file.size,
      }];
      await act(async () => { view.rerender({ ...setupProps(room, actions), transfers: accepted }); });
      await waitFor(() => expect(room.state.streams).toHaveLength(1));
      await new Promise((r) => setTimeout(r, 50));
      return { written, size: file.size, notes: view.result.current.notes };
    };
    const healthy = await run("sending");
    expect(healthy.written).toBe(healthy.size);
    expect(healthy.notes["t-1"]).toBeUndefined();
    const cancelled = await run("cancelled");
    expect(cancelled.written).toBeLessThan(cancelled.size);
    expect(cancelled.notes["t-1"]).toBe("stopped");
  });

  function setupProps(room, actions) {
    return {
      room, sessionId: SESSION, bindingId: "my-binding", currentUserId: ME,
      transfers: [], actions, enabled: true,
    };
  }
});

describe("how a transfer ended", () => {
  const ENDED = {
    id: "t-9", version: 5, state: "received", name: "a.pdf",
    sender: { user_id: ME, display_name: "Me" },
    recipient: { user_id: PEER, display_name: "Pat" },
  };
  const LIVE = { ...ENDED, state: "sending" };

  it("asks the server what it ended as once it leaves the live window", async () => {
    // 🔴 The snapshot only carries offered/accepted/sending. A finished
    // transfer simply disappears, so without this the sender's panel shows a
    // delivery and a failure identically — as an empty form.
    const readTransfer = vi.fn(async () => ENDED);
    const { view, props } = setup({ actions: makeActions({ readTransfer }), transfers: [LIVE] });
    await act(async () => { view.rerender({ ...props, transfers: [] }); });
    await waitFor(() => expect(view.result.current.outcomes["t-9"]).toBeTruthy());
    expect(readTransfer).toHaveBeenCalledWith("t-9");
    expect(view.result.current.outcomes["t-9"]).toMatchObject({
      state: "received", mine: true, other: "Pat",
    });
  });

  it("takes the verdict from the server, never from this tab's hopes", async () => {
    const readTransfer = vi.fn(async () => ({ ...ENDED, state: "failed" }));
    const { view, props } = setup({ actions: makeActions({ readTransfer }), transfers: [LIVE] });
    await act(async () => { view.rerender({ ...props, transfers: [] }); });
    await waitFor(() => expect(view.result.current.outcomes["t-9"]?.state).toBe("failed"));
  });

  it("says nothing when the record is gone or no longer ours to read", async () => {
    const readTransfer = vi.fn(async () => { throw new Error("404"); });
    const { view, props } = setup({ actions: makeActions({ readTransfer }), transfers: [LIVE] });
    await act(async () => { view.rerender({ ...props, transfers: [] }); });
    await waitFor(() => expect(readTransfer).toHaveBeenCalled());
    expect(view.result.current.outcomes["t-9"]).toBeUndefined();
  });

  it("keeps the verdict when an overlapping poll lists the transfer again", async () => {
    /* 🔴 The bug this pins: snapshot polls overlap, so a response sent before
     * the decision landed still carries the transfer. Treating that as a new
     * offer wiped the verdict — which is exactly why declining a file showed
     * the recipient nothing at all in a real browser. */
    const DECLINED = { ...ENDED, state: "declined" };
    const readTransfer = vi.fn(async () => DECLINED);
    const OFFERED = { ...ENDED, state: "offered" };
    const { view, props } = setup({
      actions: makeActions({ readTransfer }), transfers: [OFFERED],
    });
    await act(async () => { view.rerender({ ...props, transfers: [] }); });
    await waitFor(() => expect(view.result.current.outcomes["t-9"]).toBeTruthy());
    // The stale poll, arriving after the decision.
    await act(async () => { view.rerender({ ...props, transfers: [OFFERED] }); });
    expect(view.result.current.outcomes["t-9"]).toBeTruthy();
    await act(async () => { view.rerender({ ...props, transfers: [] }); });
    expect(view.result.current.outcomes["t-9"]).toMatchObject({ state: "declined" });
    expect(readTransfer).toHaveBeenCalledTimes(1);
  });

  it("dismissing clears it", async () => {
    const { view, props } = setup({
      actions: makeActions({ readTransfer: vi.fn(async () => ENDED) }),
      transfers: [LIVE],
    });
    await act(async () => { view.rerender({ ...props, transfers: [] }); });
    await waitFor(() => expect(view.result.current.outcomes["t-9"]).toBeTruthy());
    act(() => { view.result.current.dismissOutcome("t-9"); });
    expect(view.result.current.outcomes["t-9"]).toBeUndefined();
  });
});

describe("large files (RC-019, durable)", () => {
  beforeEach(() => vi.useRealTimers());

  const answerAsks = (room) => {
    const original = room.localParticipant.publishData;
    room.localParticipant.publishData = async (payload, options) => {
      await original(payload, options);
      const msg = JSON.parse(new TextDecoder().decode(payload));
      if (msg.t === "bind-who") {
        room.emit("dataReceived",
          new TextEncoder().encode(JSON.stringify({ v: 1, t: "bind-is", binding_id: "peer-binding" })),
          { identity: PEER_IDENTITY }, undefined, "shiksha.collab.bind.v1");
      }
    };
  };
  const props = (room, actions, transfers = []) => ({
    room, sessionId: SESSION, bindingId: "my-binding", currentUserId: ME,
    transfers, actions, enabled: true,
  });
  const durableActions = (over = {}) => makeActions({
    startTransfer: vi.fn(async () => ({
      transfer: { id: "t-1", version: 3, state: "uploading" },
      upload_id: "u-1", part_size_bytes: 4, upload_expires_at: "2026-12-09T12:00:00Z",
    })),
    uploadParts: vi.fn(async (_id, numbers) => ({
      parts: numbers.map((n) => ({ number: n, url: `https://up.example/part/${n}`, expires_at: "x" })),
      upload_expires_at: "x",
    })),
    putPart: vi.fn(async (url) => `etag-${url.split("/").pop()}`),
    completeUpload: vi.fn(async () => ({ state: "scanning" })),
    downloadUrl: vi.fn((id) => `https://api.example/transfers/${id}/download/`),
    ...over,
  });
  const ACCEPTED = [{
    id: "t-1", version: 2, state: "accepted", mode: "durable",
    sender: { user_id: ME }, recipient: { user_id: PEER }, size_bytes: 10,
  }];

  it("offers a file over the realtime cap as durable, with its digest and nothing else", async () => {
    const actions = durableActions();
    const { room, view } = setup({ actions });
    answerAsks(room);
    const big = Object.assign(new Blob([new Uint8Array(10 * 1024 * 1024 + 1)]), { name: "big.iso" });
    await act(async () => {
      await view.result.current.offerFile({ file: big, recipientIdentity: PEER_IDENTITY });
    });
    const body = actions.offerFile.mock.calls[0][0];
    expect(body.mode).toBe("durable");
    expect(body.sizeBytes).toBe(10 * 1024 * 1024 + 1);
    expect(body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(actions.putPart).not.toHaveBeenCalled();     // nothing before Accept
    expect(actions.startTransfer).not.toHaveBeenCalled();
  });

  it("refuses a file over 10 MB at once when the server says large files are off", async () => {
    const actions = durableActions();
    const { room, view } = setup({
      actions,
      limits: { realtime_max_bytes: 10 * 1024 * 1024, large_files: false, large_max_bytes: null },
    });
    const sent = vi.spyOn(room.localParticipant, "publishData");
    const big = Object.assign(new Blob([new Uint8Array(10 * 1024 * 1024 + 1)]), { name: "big.iso" });
    await expect(view.result.current.offerFile({ file: big, recipientIdentity: PEER_IDENTITY }))
      .rejects.toThrow("large_unavailable");
    expect(sent).not.toHaveBeenCalled();            // nobody asked, nothing hashed
    expect(actions.offerFile).not.toHaveBeenCalled();
    expect(view.result.current.largeFiles).toBe(false);
  });

  it("refuses a file over the server's large-file limit before hashing it", async () => {
    const actions = durableActions();
    const { view } = setup({
      actions, limits: { realtime_max_bytes: 10, large_files: true, large_max_bytes: 10 * 1024 * 1024 + 5 },
    });
    const big = Object.assign(new Blob([new Uint8Array(10 * 1024 * 1024 + 6)]), { name: "big.iso" });
    await expect(view.result.current.offerFile({ file: big, recipientIdentity: PEER_IDENTITY }))
      .rejects.toThrow("large_too_big");
    expect(actions.offerFile).not.toHaveBeenCalled();
  });

  it("keeps a small file realtime", async () => {
    const actions = durableActions();
    const { room, view } = setup({ actions });
    answerAsks(room);
    await act(async () => {
      await view.result.current.offerFile({
        file: Object.assign(new Blob([new Uint8Array(4)]), { name: "a.pdf" }),
        recipientIdentity: PEER_IDENTITY,
      });
    });
    expect(actions.offerFile.mock.calls[0][0].mode).toBe("realtime");
  });

  it("after Accept uploads every part in order, exactly, then completes — and never opens a byte stream", async () => {
    const actions = durableActions();
    const { room, view } = setup({ actions });
    answerAsks(room);
    const file = Object.assign(new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]),
      { name: "big.bin" });
    await act(async () => {
      await view.result.current.offerFile({ file, recipientIdentity: PEER_IDENTITY });
    });
    await act(async () => { view.rerender(props(room, actions, ACCEPTED)); });

    await waitFor(() => expect(actions.completeUpload).toHaveBeenCalled());
    expect(actions.startTransfer).toHaveBeenCalledWith("t-1", 2);
    const sizes = actions.putPart.mock.calls.map(([url, blob]) => [url.split("/").pop(), blob.size]);
    expect(sizes).toEqual([["1", 4], ["2", 4], ["3", 2]]);
    // URLs are fetched in small batches, so none sits around long enough to expire.
    for (const [, numbers] of actions.uploadParts.mock.calls) expect(numbers.length).toBeLessThanOrEqual(2);
    expect(actions.completeUpload).toHaveBeenCalledWith("t-1", [
      { number: 1, etag: "etag-1" }, { number: 2, etag: "etag-2" }, { number: 3, etag: "etag-3" },
    ], 3);
    expect(room.state.streams).toHaveLength(0);
    expect(view.result.current.progress["t-1"]).toBe(10);
  });

  it("a part that fails ends the attempt and tells the server", async () => {
    const err = Object.assign(new Error("x"), { code: "part_upload_failed" });
    const actions = durableActions({ putPart: vi.fn(async () => { throw err; }) });
    const { room, view } = setup({ actions });
    answerAsks(room);
    const file = Object.assign(new Blob([new Uint8Array(10)]), { name: "big.bin" });
    await act(async () => {
      await view.result.current.offerFile({ file, recipientIdentity: PEER_IDENTITY });
    });
    await act(async () => { view.rerender(props(room, actions, ACCEPTED)); });
    await waitFor(() => expect(actions.cancelTransfer).toHaveBeenCalledWith("t-1", "error"));
    expect(actions.completeUpload).not.toHaveBeenCalled();
    expect(view.result.current.notes["t-1"]).toBe("part_upload_failed");
  });

  it("downloads only what the server says is available, by navigating to the server", async () => {
    const readTransfer = vi.fn(async () => ({ id: "t-1", state: "ready", download_available: true }));
    const actions = durableActions({ readTransfer });
    const { view } = setup({ actions });
    const clicked = [];
    const spy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click() {
      clicked.push(this.href);
    });
    try {
      let ok;
      await act(async () => { ok = await view.result.current.download("t-1"); });
      expect(ok).toBe(true);
      expect(clicked).toEqual(["https://api.example/transfers/t-1/download/"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not navigate to a file that is gone, and says why", async () => {
    const readTransfer = vi.fn(async () => ({ id: "t-1", state: "expired", download_available: false }));
    const actions = durableActions({ readTransfer });
    const { view } = setup({ actions });
    let ok;
    await act(async () => { ok = await view.result.current.download("t-1"); });
    expect(ok).toBe(false);
    expect(actions.downloadUrl).not.toHaveBeenCalled();
    expect(view.result.current.notes["t-1"]).toBe("gone");
  });

  it("records the reason and mode with a verdict, so a blocked file is not called a mismatch", async () => {
    const ended = {
      id: "t-9", version: 7, state: "failed", reason: "malware_found", mode: "durable",
      name: "x.zip", sender: { user_id: ME }, recipient: { user_id: PEER, display_name: "Pat" },
    };
    const readTransfer = vi.fn(async () => ended);
    const { view, props: p } = setup({
      actions: durableActions({ readTransfer }), transfers: [{ ...ended, state: "scanning" }],
    });
    await act(async () => { view.rerender({ ...p, transfers: [] }); });
    await waitFor(() => expect(view.result.current.outcomes["t-9"]).toMatchObject({
      state: "failed", reason: "malware_found", mode: "durable",
    }));
  });
});
