/* Which dialog a participant is shown is an authorization-visible decision:
 * the consent dialog must appear for the person being asked and for nobody
 * else. These test that routing against snapshots, rather than testing that a
 * helper returns what the helper returns.
 */
import { describe, expect, it, vi } from "vitest";

/* See the note in ControlRequestDialog.test.jsx: mocked at the service
 * boundary so the canonical source can be tested without an app's dependency
 * tree. */
vi.mock("../../../api/collaborationService", () => ({
  default: {},
  CAPABILITIES: [
    "pointer.move", "pointer.button", "pointer.scroll",
    "keyboard.physical", "keyboard.text",
  ],
  CollaborationError: class CollaborationError extends Error {},
  /* RC-018 pulled `useFileTransfers` into the provider's import graph, and it
   * reads these two from the service module. A mock that omits an export the
   * graph needs fails at import time, with a message about the mock rather
   * than about the code — so they are listed, not because this file tests
   * transfers. */
  MAX_REALTIME_BYTES: 10 * 1024 * 1024,
  TRANSFER_TOPIC: "shiksha.file.bytes.v1",
}));

import { deriveAssistance, endedText } from "./AssistanceProvider";

const ME = "u-me";
const OTHER = "u-other";
const THIRD = "u-third";

const grant = (over = {}) => ({
  id: "g",
  state: "requested",
  controller: { user_id: OTHER, display_name: "Priya" },
  target: { user_id: ME, display_name: "Me" },
  capabilities: ["pointer.move"],
  ...over,
});

const snap = (grants = [], host_bindings = []) => ({ grants, host_bindings });

describe("who is shown the consent dialog", () => {
  it("shows it to the person being asked", () => {
    const d = deriveAssistance(snap([grant()]), ME);
    expect(d.incoming?.id).toBe("g");
    expect(d.outgoing).toBeNull();
  });

  it("does not show it to the requester", () => {
    const d = deriveAssistance(snap([grant()]), OTHER);
    expect(d.incoming).toBeNull();
    expect(d.outgoing?.id).toBe("g");
  });

  /* The snapshot is server-filtered, but a bystander who somehow received a
   * row must never be offered the decision — the consent dialog is the whole
   * control, and rendering it for the wrong person is the worst failure this
   * component has. */
  it("shows it to nobody else", () => {
    const d = deriveAssistance(snap([grant()]), THIRD);
    expect(d.incoming).toBeNull();
    expect(d.outgoing).toBeNull();
    expect(d.active).toBeNull();
  });
});

describe("the approved-but-not-yet-confirmed step is distinct", () => {
  it("is not treated as active control", () => {
    const d = deriveAssistance(snap([grant({ state: "approved" })]), ME);
    expect(d.awaitingLocal?.id).toBe("g");
    expect(d.active).toBeNull();
  });

  it("is not treated as a pending question for the host", () => {
    const d = deriveAssistance(snap([grant({ state: "approved" })]), ME);
    expect(d.incoming).toBeNull();
  });
});

describe("active control", () => {
  it("is found for the host", () => {
    const d = deriveAssistance(snap([grant({ state: "active" })]), ME);
    expect(d.active?.id).toBe("g");
  });

  it("is found for the controller", () => {
    const d = deriveAssistance(snap([grant({ state: "active" })]), OTHER);
    expect(d.active?.id).toBe("g");
  });

  it("includes paused, because paused control is still a live grant", () => {
    const d = deriveAssistance(snap([grant({ state: "paused" })]), ME);
    expect(d.active?.state).toBe("paused");
  });

  it.each(["declined", "revoked", "expired", "completed", "failed"])(
    "treats %s as not active", (state) => {
      const d = deriveAssistance(snap([grant({ state })]), ME);
      expect(d.active).toBeNull();
      expect(d.incoming).toBeNull();
    },
  );
});

describe("which displays can be asked about", () => {
  const binding = (over = {}) => ({
    id: "hb", state: "ready", owner: { id: OTHER, name: "Priya" }, ...over,
  });

  it("offers another participant's ready display", () => {
    const d = deriveAssistance(snap([], [binding()]), ME);
    expect(d.hosts).toHaveLength(1);
  });

  /* A binding that is not ready has no verified screen behind it. Offering a
   * Request button against one promises something the server will refuse. */
  it.each(["awaiting_local_share", "joining", "closed", "failed"])(
    "does not offer a binding in state %s", (state) => {
      const d = deriveAssistance(snap([], [binding({ state })]), ME);
      expect(d.hosts).toHaveLength(0);
    },
  );

  it("never offers the user their own display", () => {
    const d = deriveAssistance(snap([], [binding({ owner: { id: ME } })]), ME);
    expect(d.hosts).toHaveLength(0);
    expect(d.myHostBinding?.id).toBe("hb");
  });
});

describe("empty and malformed snapshots", () => {
  it("survives an absent snapshot", () => {
    const d = deriveAssistance(undefined, ME);
    expect(d.hosts).toEqual([]);
    expect(d.incoming).toBeNull();
  });

  it("survives rows missing the fields it keys on", () => {
    const d = deriveAssistance(snap([{ id: "x", state: "requested" }], [{ id: "y" }]), ME);
    expect(d.incoming).toBeNull();
    expect(d.hosts).toHaveLength(0);
  });
});

describe("endedText", () => {
  it("explains local_stop as an action on the controlled computer, not a fault", () => {
    expect(endedText("revoked", "local_stop")).toMatch(/computer being controlled/);
  });
  it("falls back to the state wording when there is no known reason", () => {
    expect(endedText("expired", null)).toBe("The permission expired.");
    expect(endedText("revoked", "something_new")).toBe("Control was stopped.");
    expect(endedText("weird", undefined)).toBe("Control stopped.");
  });
});
