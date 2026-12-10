/**
 * RC-015 — wraps the spotlight video in an input surface, but only when this
 * user is actually controlling the machine that published it.
 *
 * A drop-in: `<ControlledScreen trackRef={t}><VideoTrack …/></ControlledScreen>`
 * renders its children unchanged in every case except the one that matters.
 * It exists so the two classroom UIs (shiksha-frontend and
 * shiksha-teacher-dashboard each have their own `GroupSessionClassroomUI.jsx`,
 * and they are NOT synced) do not each re-derive these two conditions.
 *
 * Note: Both conditions are essential, and both fail silently if dropped:
 *
 * 1. **The track must be the companion's.** The classroom picks the spotlight
 *    with `trackRefs.find(t => t.source === ScreenShare)` — the first
 *    screenshare in the room, which is normally a teacher presenting slides.
 *    Attaching an input surface to that would capture a controller's clicks
 *    over somebody else's video. The companion publishes under the identity
 *    the server mints for the host binding, `rcdev_<host_binding_id>`, so that
 *    prefix is the test — and it also hands us the binding id the packets must
 *    be addressed to, with no extra plumbing.
 *
 * 2. **Only the controller gets a surface.** The owner is watching their own
 *    screen; giving them one would let them fight their own remote cursor, and
 *    worse, would publish input packets from the wrong side of the grant.
 */
import { useRoomContext } from "@livekit/components-react";

import { useAssistance } from "./AssistanceProvider";
import RemoteInputSurface from "./RemoteInputSurface";
import { companionIdentity } from "../../../collaboration/inputTransport.js";

const PREFIX = companionIdentity("");   // "rcdev_" — derived, never retyped

export default function ControlledScreen({ trackRef, children }) {
  const { active, currentUserId } = useAssistance();
  const room = useRoomContext();

  const identity = trackRef?.participant?.identity || "";
  if (!identity.startsWith(PREFIX)) return children;

  // `active` covers paused as well as active; a paused grant must not inject.
  if (!active || active.state !== "active") return children;
  if (!currentUserId || active?.controller?.user_id !== currentUserId) return children;

  return (
    <RemoteInputSurface
      grant={active}
      hostBindingId={identity.slice(PREFIX.length)}
      room={room}
    >
      {children}
    </RemoteInputSurface>
  );
}
