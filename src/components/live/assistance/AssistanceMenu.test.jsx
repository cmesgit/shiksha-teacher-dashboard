/* RC-026 view-only: Linux/Mac/phones get honest wording, not a setup that cannot finish.
 *
 * @vitest-environment jsdom
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

const ctx = { value: null };
vi.mock("./AssistanceProvider", () => ({ useAssistance: () => ctx.value }));
vi.mock("./CompanionSetupDialog", () => ({ default: () => null }));

import { AssistanceMenu, companionPlatform } from "./AssistanceMenu";

afterEach(cleanup);

const base = {
  available: true, bindingId: "b", myHostBinding: null, hosts: [], active: null,
  outgoing: null, allowRequests: false, setAllowRequests: vi.fn(), capabilities: [],
  actions: { requestControl: vi.fn() },
};

describe("companionPlatform (wording only)", () => {
  it.each([
    [{ userAgentData: { platform: "Windows" }, userAgent: "" }, "windows"],
    [{ platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }, "windows"],
    [{ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" }, "linux"],
    [{ userAgentData: { platform: "Linux" }, userAgent: "" }, "linux"],
    [{ platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)" }, "mac"],
    [{ platform: "Linux armv8l", userAgent: "Mozilla/5.0 (Linux; Android 14)" }, "mobile"],
    [{ platform: "", userAgent: "" }, "unknown"],
    [null, "unknown"],
  ])("%j → %s", (nav, want) => {
    expect(companionPlatform(nav)).toBe(want);
  });
});

describe("AssistanceMenu on a computer the companion does not support", () => {
  it("on Linux, says view-only and points at Share screen instead of offering a setup that cannot finish", () => {
    ctx.value = base;
    render(<AssistanceMenu platform="linux" />);
    expect(screen.queryByText("Set up remote assistance")).toBeNull();
    expect(screen.getByRole("note").textContent).toMatch(/Share screen.*watch.*not control/);
  });

  it("on Linux, can still ask to control someone else's Windows computer", () => {
    ctx.value = { ...base, hosts: [{ id: "h1", owner: { name: "Asha" }, device: { name: "Laptop" } }] };
    render(<AssistanceMenu platform="linux" />);
    expect(screen.getByText("Request control")).toBeTruthy();
  });

  it("on Windows, and when the platform is unknown, offers setup as before", () => {
    ctx.value = base;
    render(<AssistanceMenu platform="windows" />);
    expect(screen.getByText("Set up remote assistance")).toBeTruthy();
    cleanup();
    render(<AssistanceMenu platform="unknown" />);
    expect(screen.getByText("Set up remote assistance")).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });
});
