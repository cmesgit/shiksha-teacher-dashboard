import { describe, expect, it } from "vitest";
import { isMediaDeviceError, mediaDeviceNotice } from "./mediaDeviceError";

const err = (name, message = "") => Object.assign(new Error(message), { name });

describe("isMediaDeviceError", () => {
  it("treats a denied, missing, busy or unsupported device as a media error", () => {
    for (const n of ["NotAllowedError", "PermissionDeniedError", "NotFoundError", "NotReadableError",
      "OverconstrainedError", "SecurityError", "AbortError", "TrackStartError", "DevicesNotFoundError"]) {
      expect(isMediaDeviceError(err(n))).toBe(true);
    }
  });

  it("recognises a wrapped error by its message", () => {
    expect(isMediaDeviceError(new Error("Permission denied"))).toBe(true);
    expect(isMediaDeviceError(new Error("Requested device not found"))).toBe(true);
  });

  it("does not hide a real connection failure", () => {
    expect(isMediaDeviceError(new Error("could not establish signal connection"))).toBe(false);
    expect(isMediaDeviceError(new Error("Lost connection to the group session."))).toBe(false);
    expect(isMediaDeviceError(err("ConnectionError", "websocket closed"))).toBe(false);
    expect(isMediaDeviceError(null)).toBe(false);
    expect(isMediaDeviceError(undefined)).toBe(false);
  });
});

describe("mediaDeviceNotice", () => {
  it("says what still works, for each cause", () => {
    expect(mediaDeviceNotice(err("NotAllowedError"))).toMatch(/still in the session/);
    expect(mediaDeviceNotice(err("NotFoundError"))).toMatch(/No microphone was found/);
    expect(mediaDeviceNotice(err("NotReadableError"))).toMatch(/in use by another app/);
  });
});
