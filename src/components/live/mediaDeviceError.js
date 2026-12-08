/* A denied or missing microphone/camera is not a lost session.
 *
 * <LiveKitRoom audio> enables the mic when the room connects, and @livekit/components-react
 * routes a failure of that (permission denied, no device, device busy) into `onError` — the
 * same callback as a real connection failure. The live pages used `onError` to replace the
 * whole classroom with an error screen, so a teacher who clicked "Block" (or had no mic) was
 * thrown out of a room they had already joined. Media-device errors must stay on the page:
 * the teacher can still see the class, share a screen and type in chat, and can fix the
 * permission and unmute. Only a connection-level error should end the page.
 */

const DEVICE_ERROR_NAMES = new Set([
  "NotAllowedError",
  "PermissionDeniedError",
  "NotFoundError",
  "DevicesNotFoundError",
  "NotReadableError",
  "TrackStartError",
  "OverconstrainedError",
  "SecurityError",
  "AbortError",
]);

export function isMediaDeviceError(err) {
  if (!err) return false;
  if (DEVICE_ERROR_NAMES.has(err.name)) return true;
  // livekit-client wraps some of these; the DOMException name is then only in the message.
  const msg = String(err.message || "");
  return /permission (denied|dismissed)|requested device not found|could not start (audio|video) source|device in use/i.test(msg);
}

/* What to tell the person. Short, says what still works and what to do. */
export function mediaDeviceNotice(err) {
  const name = err?.name || "";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || /not found/i.test(String(err?.message || ""))) {
    return "No microphone was found. You are still in the session — you can watch, chat and share your screen. Connect a microphone and press Unmute to speak.";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || /device in use|could not start/i.test(String(err?.message || ""))) {
    return "Your microphone is in use by another app. You are still in the session — close the other app, then press Unmute.";
  }
  return "Microphone access is blocked. You are still in the session — you can watch, chat and share your screen. Allow the microphone in your browser's site settings, then press Unmute to speak.";
}
