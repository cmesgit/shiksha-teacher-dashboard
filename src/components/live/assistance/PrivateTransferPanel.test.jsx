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
import { describe, expect, it } from "vitest";

import { OUTCOME_TEXT, TERMINAL_STATES } from "./PrivateTransferPanel";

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
