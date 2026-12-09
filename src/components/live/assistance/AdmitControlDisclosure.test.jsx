/* @vitest-environment jsdom */
/**
 * OD-01's disclosure, and the two ways it can be wrong.
 *
 * Both conditions fail in OPPOSITE directions, which is why they are tested
 * rather than assumed:
 *   - missing in an instant collab → a host admits someone without being told
 *     they just granted standing to request their desktop. That is the exact
 *     "silent widening" OD-01 exists to prevent.
 *   - shown in a scheduled classroom → the opposite lie: control there stays
 *     teacher-initiated, so admitting confers no such standing.
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mockAssistance = vi.fn();
vi.mock("./AssistanceProvider", () => ({
  useAssistance: () => mockAssistance(),
}));

const { default: AdmitControlDisclosure } = await import("./AdmitControlDisclosure.jsx");

const show = (available, instant) => {
  mockAssistance.mockReturnValue({ available });
  const { container } = render(<AdmitControlDisclosure instant={instant} />);
  return container;
};

describe("the OD-01 admit disclosure", () => {
  it("warns the host in an instant collab, in plain words", () => {
    show(true, true);
    expect(screen.getByText(/ask to control your screen/i)).toBeTruthy();
    // It must also say control cannot start unilaterally, or the warning
    // reads as "you have already lost control" rather than "you decide".
    expect(screen.getByText(/confirming on your own/i)).toBeTruthy();
  });

  it("stays silent in a scheduled classroom", () => {
    expect(show(true, false).textContent).toBe("");
  });

  it("stays silent while the feature is switched off", () => {
    expect(show(false, true).textContent).toBe("");
  });

  it("stays silent when both are false", () => {
    expect(show(false, false).textContent).toBe("");
  });
});
