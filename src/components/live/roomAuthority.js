/* Teacher commands (mute, unmute, camera, lower hand, kick) are plain data
   messages, and students may send data too (raise hand, chat). Before
   2026-12-10 this listener obeyed whoever sent one, so any student could
   switch on another participant's mic or camera, the host's included.
   Obey only a sender whose server-issued role is a room authority. The role
   comes from the LiveKit token's metadata, which a participant cannot change
   (no token grants can_update_own_metadata). */
export const ROOM_COMMANDS = new Set([
  "force-mute", "force-unmute", "allow-mic", "revoke-mic",
  "force-camera-off", "force-camera-on", "allow-camera", "revoke-camera",
  "lower-hand", "kick",
]);
const AUTHORITY_ROLES = new Set(["presenter", "host", "teacher"]);

export function isRoomAuthority(participant) {
  try {
    const role = JSON.parse(participant?.metadata || "{}")?.role;
    return AUTHORITY_ROLES.has(String(role || "").toLowerCase());
  } catch {
    return false;
  }
}
