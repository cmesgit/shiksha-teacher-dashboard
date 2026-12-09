/* @vitest-environment jsdom */
/**
 * useCollaboration — refetch behaviour.
 *
 * A burst of refreshes (socket events, the poll, an action's own refetch) used
 * to fire one snapshot and one per-grant fetch EACH — about nine identical
 * GET /grants/{id}/ in a single second on a real owner page. A refetch is a
 * read of current state, so concurrent ones coalesce to one in flight plus at
 * most one queued behind it, and an identical grant fetch is shared.
 */
import { renderHook, act, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

const svc = vi.hoisted(() => ({
  createBinding: vi.fn(),
  heartbeatBinding: vi.fn(),
  deleteBinding: vi.fn(),
  getSnapshot: vi.fn(),
  getWsTicket: vi.fn(),
  getGrant: vi.fn(),
}));

vi.mock("../api/collaborationService", () => {
  class CollaborationError extends Error {
    constructor({ code, detail, status }) {
      super(detail || code);
      this.code = code || "unknown";
      this.status = status ?? 0;
    }
    get unavailable() { return this.status === 404; }
  }
  return { default: svc, CollaborationError };
});

import { useCollaboration } from "./useCollaboration";

const grantAt = (version) => ({ id: "g1", version, state: "requested" });

beforeEach(() => {
  vi.clearAllMocks();
  svc.createBinding.mockResolvedValue({ binding_id: "b1" });
  svc.heartbeatBinding.mockResolvedValue({});
  svc.deleteBinding.mockResolvedValue({});
  svc.getWsTicket.mockReturnValue(new Promise(() => {})); // never opens a socket
  svc.getGrant.mockImplementation(async (id) => ({
    id, controller: { user_id: "c" }, target: { user_id: "t" },
  }));
});

describe("useCollaboration snapshot", () => {
  it("keeps the server's transfer limits (the 10 MB cap reaches the panel)", async () => {
    const limits = { realtime_max_bytes: 10485760, large_files: false, large_max_bytes: null };
    svc.getSnapshot.mockResolvedValue({
      host_bindings: [], grants: [], transfers: [], transfer_limits: limits,
    });
    const { result } = renderHook(() =>
      useCollaboration({ session: { kind: "group", id: "s1" }, participantSid: "sid", enabled: true }));
    await waitFor(() => expect(result.current.snapshot.transfer_limits).toEqual(limits));
  });
});

describe("useCollaboration refetch", () => {
  it("shares one grant fetch and coalesces a burst of snapshot refreshes", async () => {
    svc.getSnapshot.mockResolvedValue({ host_bindings: [], grants: [grantAt(1)], transfers: [] });
    const { result } = renderHook(() =>
      useCollaboration({ session: { kind: "group", id: "s1" }, participantSid: "sid", enabled: true }));
    await waitFor(() => expect(result.current.snapshot.grants).toHaveLength(1));
    expect(svc.getGrant).toHaveBeenCalledTimes(1);

    // The grant moves on, and eight refreshes land at once.
    svc.getSnapshot.mockClear();
    svc.getGrant.mockClear();
    svc.getSnapshot.mockResolvedValue({ host_bindings: [], grants: [grantAt(2)], transfers: [] });
    await act(async () => {
      await Promise.all(Array.from({ length: 8 }, () => result.current.actions.refresh()));
    });

    // One in flight, at most one queued behind it — not eight.
    expect(svc.getSnapshot.mock.calls.length).toBeLessThanOrEqual(2);
    // And the new version's detail was fetched once, not once per refresh.
    expect(svc.getGrant).toHaveBeenCalledTimes(1);
  });

  it("still reads again after a request that arrived mid-flight", async () => {
    let release;
    svc.getSnapshot.mockResolvedValueOnce({ host_bindings: [], grants: [], transfers: [] });
    const { result } = renderHook(() =>
      useCollaboration({ session: { kind: "group", id: "s1" }, participantSid: "sid", enabled: true }));
    await waitFor(() => expect(svc.getSnapshot).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); });

    svc.getSnapshot.mockClear();
    svc.getSnapshot.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    svc.getSnapshot.mockResolvedValue({ host_bindings: [], grants: [grantAt(3)], transfers: [] });

    let first;
    act(() => { first = result.current.actions.refresh(); });
    // The state changes while that read is still in flight; an event asks again.
    act(() => { result.current.actions.refresh(); });
    await act(async () => {
      release({ host_bindings: [], grants: [], transfers: [] });
      await first;
    });

    // The queued read ran after it settled and so saw the newer state.
    await waitFor(() => expect(result.current.snapshot.grants).toHaveLength(1));
    expect(svc.getSnapshot).toHaveBeenCalledTimes(2);
  });
});
