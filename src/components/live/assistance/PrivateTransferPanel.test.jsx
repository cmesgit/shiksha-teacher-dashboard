/* RC-018 — every terminal state must say something.
 *
 * 🔴 Why this file exists: the panel looked up a transfer's final state in a
 * table keyed by name, and the name it used for a declined offer ("declined")
 * is not the name the server uses ("rejected", transfers.py::REJECTED). A
 * missing key renders NOTHING — so declining a file in a real browser showed
 * the recipient an empty panel, with no error anywhere to find. A table keyed
 * by a server vocabulary has to be checked against that vocabulary.
 *
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const ctx = { value: null };
vi.mock("@livekit/components-react", () => ({ useRoomContext: () => null }));
vi.mock("./AssistanceProvider", () => ({ useAssistanceOptional: () => ctx.value }));

import PrivateTransferPanel, {
  DURABLE_OUTCOME_TEXT, OUTCOME_TEXT, TERMINAL_STATES,
} from "./PrivateTransferPanel";

describe("how a transfer ended, in words", () => {
  it("covers every terminal state the server can leave a transfer in", () => {
    expect(Object.keys(OUTCOME_TEXT).sort()).toEqual([...TERMINAL_STATES].sort());
  });

  it("tells the sender something about each of them", () => {
    for (const state of TERMINAL_STATES) {
      const line = OUTCOME_TEXT[state].mine("Pat");
      expect(typeof line, state).toBe("string");
      // A sentence, not a status word: the person reads this, not a log.
      expect(line.length, state).toBeGreaterThan(20);
      expect(line.trim(), state).toMatch(/[.!]$/);
    }
  });

  it("says nothing to the recipient about a file that arrived — their own card does", () => {
    // They are the ones who chose Save or Discard; this tab does not know
    // which, so any verdict here would be a guess.
    expect(OUTCOME_TEXT.received.theirs).toBeNull();
  });

  it("tells the recipient about every OTHER ending", () => {
    for (const state of TERMINAL_STATES.filter((s) => s !== "received")) {
      expect(typeof OUTCOME_TEXT[state].theirs, state).toBe("function");
      expect(OUTCOME_TEXT[state].theirs("Pat").length, state).toBeGreaterThan(0);
    }
  });
});

/* RC-019: every reason the server writes when a DURABLE transfer ends badly
 * (transfers.py: _SCAN_FAILURES, _due, complete_upload, fail_for_binding).
 * Generic OUTCOME_TEXT.failed would tell the sender "the file was not what
 * they received" about a file the virus check blocked — a false statement. */
const DURABLE_END_REASONS = [
  "malware_found", "scan_failed", "scan_unavailable", "hash_mismatch",
  "size_mismatch", "storage_lost", "upload_timeout", "retention", "disconnected",
];

describe("how a large file ended, in words", () => {
  it("covers every durable-only reason the server can write", () => {
    expect(Object.keys(DURABLE_OUTCOME_TEXT).sort()).toEqual([...DURABLE_END_REASONS].sort());
  });

  it("tells both sides a sentence for each", () => {
    for (const reason of DURABLE_END_REASONS) {
      for (const side of ["mine", "theirs"]) {
        const line = DURABLE_OUTCOME_TEXT[reason][side]("Pat");
        expect(line.length, `${reason}/${side}`).toBeGreaterThan(20);
        expect(line.trim(), `${reason}/${side}`).toMatch(/[.!]$/);
      }
    }
  });
});

describe("a large file removed after it was ready", () => {
  afterEach(cleanup);

  it("is not called 'cancelled before it arrived'", () => {
    ctx.value = {
      available: true, enabled: true, bindingId: "b", currentUserId: "me", transfers: [],
      liveGrants: [], actions: {},
      fileTransfers: {
        maxBytes: 1, progress: {}, notes: {}, ready: {}, canSend: () => false,
        isDurable: () => true, dismissOutcome: vi.fn(),
        outcomes: { d: { state: "cancelled", mode: "durable", scanState: "clean",
          name: "big.iso", mine: false, other: "Pat" } },
      },
    };
    render(<PrivateTransferPanel />);
    expect(screen.queryByText(/before it arrived/i)).toBeNull();
    expect(screen.getByText(/can no longer be downloaded/i)).toBeTruthy();
  });
});

describe("the panel only ever calls a durable file virus-checked", () => {
  afterEach(cleanup);
  const ME = "me";
  const base = {
    version: 1, size_bytes: 20 * 1024 * 1024, expires_at: "2026-12-16T10:00:00Z",
    sender: { user_id: "pat", display_name: "Pat" }, recipient: { user_id: ME, display_name: "Me" },
  };
  const mount = (transfers, extra = {}) => {
    const ft = {
      maxBytes: 10 * 1024 * 1024, progress: {}, notes: {}, ready: {}, outcomes: {},
      canSend: () => false, cancel: vi.fn(), download: vi.fn(), dismissOutcome: vi.fn(),
      isDurable: (t) => t.mode === "durable",
      ...extra,
    };
    ctx.value = {
      available: true, enabled: true, bindingId: "b", currentUserId: ME,
      fileTransfers: ft, transfers, liveGrants: [], actions: { decideTransfer: vi.fn() },
    };
    render(<PrivateTransferPanel />);
    return ft;
  };

  it("with large files off, the panel states a plain 10 MB limit", () => {
    mount([], { largeFiles: false });
    expect(screen.getByText(/^Files up to 10(\.0)? MB\.$/)).toBeTruthy();
    expect(screen.queryByText(/checked for viruses first/i)).toBeNull();
  });

  it("with large files on, the panel names both limits", () => {
    mount([], { largeFiles: true, largeMaxBytes: 100 * 1024 * 1024 });
    expect(screen.getByText(/up to\s+100(\.0)? MB, are uploaded and checked/i)).toBeTruthy();
  });

  it("a realtime offer says it is NOT checked", () => {
    mount([{ ...base, id: "r", mode: "realtime", state: "offered", name: "a.pdf" }]);
    expect(screen.getByText(/not checked for viruses/i)).toBeTruthy();
  });

  it("a durable offer says it WILL be checked before download", () => {
    mount([{ ...base, id: "d", mode: "durable", state: "offered", name: "big.iso" }]);
    expect(screen.getByText(/checked for viruses before you can download/i)).toBeTruthy();
    expect(screen.queryByText(/not checked/i)).toBeNull();
  });

  it("a scanning file has no Download button", () => {
    mount([{ ...base, id: "d", mode: "durable", state: "scanning", name: "big.iso" }]);
    expect(screen.getByText(/checking it for viruses/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("the recipient can stop a large file that is still uploading", () => {
    // A crashed sender leaves no page-leave; without this the card sits at
    // "uploading" until the server's one-hour deadline.
    const ft = mount([{ ...base, id: "d", mode: "durable", state: "uploading", name: "big.iso" }]);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(ft.cancel).toHaveBeenCalledWith("d");
  });

  it("a ready file offers Download, which goes through the engine", () => {
    const ft = mount([{ ...base, id: "d", mode: "durable", state: "ready", name: "big.iso" }]);
    expect(screen.getByText(/nothing found/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(ft.download).toHaveBeenCalledWith("d");
  });

  it("the sender can withdraw a ready file", () => {
    const sent = { ...base, sender: { user_id: ME }, recipient: { user_id: "pat", display_name: "Pat" } };
    const ft = mount([{ ...sent, id: "d", mode: "durable", state: "ready", name: "big.iso" }]);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(ft.cancel).toHaveBeenCalledWith("d");
  });
});
