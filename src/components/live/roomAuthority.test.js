import { describe, expect, it } from "vitest";
import { ROOM_COMMANDS, isRoomAuthority } from "./roomAuthority";

const p = (meta) => ({ metadata: typeof meta === "string" ? meta : JSON.stringify(meta) });

describe("isRoomAuthority", () => {
  it("accepts the roles our tokens give teachers and hosts", () => {
    expect(isRoomAuthority(p({ role: "presenter", user_type: "teacher" }))).toBe(true);
    expect(isRoomAuthority(p({ role: "host", type: "group_session" }))).toBe(true);
    expect(isRoomAuthority(p({ role: "teacher", type: "private_session" }))).toBe(true);
  });

  it("refuses students, guests, spectators, no sender and junk", () => {
    for (const meta of [{ role: "viewer" }, { role: "student" }, { role: "guest" },
      { role: "spectator" }, {}, "", "not json", '["host"]']) {
      expect(isRoomAuthority(p(meta))).toBe(false);
    }
    expect(isRoomAuthority(undefined)).toBe(false);
    expect(isRoomAuthority({})).toBe(false);
  });
});

describe("ROOM_COMMANDS", () => {
  it("covers every command the control bars obey", () => {
    for (const t of ["force-mute", "force-unmute", "allow-mic", "revoke-mic",
      "force-camera-off", "force-camera-on", "allow-camera", "revoke-camera", "lower-hand", "kick"]) {
      expect(ROOM_COMMANDS.has(t)).toBe(true);
    }
    // Student → teacher messages must still flow.
    expect(ROOM_COMMANDS.has("raise-hand")).toBe(false);
  });
});
