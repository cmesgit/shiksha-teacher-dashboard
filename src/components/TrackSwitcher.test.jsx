/* @vitest-environment jsdom */
/**
 * Which track pills the header draws, for the four kinds of account that can
 * reach it. The applicant case is the one that regressed: since the
 * counsellor console admits any signed-in account, someone applying to be a
 * counsellor (no teacher identity, no COUNSELOR role yet) was shown two
 * "Not added yet — tap to apply" pills for Academy and Skill Dev.
 */
import React from "react";
import { render, screen, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const mockAuth = vi.fn();
vi.mock("../contexts/AuthContext", () => ({ useAuth: () => mockAuth() }));

const { default: TrackSwitcher } = await import("./TrackSwitcher.jsx");

const pills = ({ teacherInfo = null, roles = [] }, path = "/teacher/counsellor") => {
  mockAuth.mockReturnValue({
    teacherInfo,
    hasRole: (r) => roles.includes(r),
    switchTrack: () => Promise.resolve(),
  });
  render(<MemoryRouter initialEntries={[path]}><TrackSwitcher /></MemoryRouter>);
  return screen.queryAllByRole("tab").map((t) => t.textContent.trim());
};

const TEACHER = { tracks: { academy: "approved", skill: "locked" } };

describe("track pills in the teacher-app header", () => {
  afterEach(() => cleanup());

  it("draws nothing for a counsellor APPLICANT (no teacher identity, no role)", () => {
    expect(pills({})).toEqual([]);
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("draws only Counselling for a pure approved counsellor", () => {
    expect(pills({ roles: ["COUNSELOR"] })).toEqual(["Counselling"]);
  });

  it("keeps Academy and Skill Dev for a teacher, unchanged", () => {
    expect(pills({ teacherInfo: TEACHER }, "/teacher/dashboard")).toEqual(["Academy", "Skill Dev"]);
  });

  it("keeps all three for a teacher who also counsels", () => {
    expect(pills({ teacherInfo: TEACHER, roles: ["COUNSELOR"] })).toEqual(["Academy", "Skill Dev", "Counselling"]);
  });
});
