/**
 * OD-01's admit-time disclosure.
 *
 * Note: A hard requirement on RC-011, not a nicety. OD-01 resolved that in an
 * **instant collaboration** anyone the host admitted may ask to control the
 * host's desktop — including an `InstantCollaborationGuest`, whose entire
 * identity is a display name they typed. From architecture-decisions.md:
 *
 *   "Admitting a guest to a collab makes them eligible to ask for the host's
 *    desktop. The admit UI must say so in plain words — a host clicking
 *    'Admit' to let someone watch, and thereby granting them standing to
 *    request desktop control, is exactly the kind of silent widening this pack
 *    exists to prevent."
 *
 * Two conditions, both essential in OPPOSITE directions:
 *
 *   - `instant` only. In a scheduled classroom OD-01 keeps control
 *     teacher-initiated, so admitting confers no such standing and saying it
 *     would be a lie the other way round.
 *   - `available` only. While the feature is switched off every collaboration
 *     route answers 404 and admitting confers nothing, so the sentence would
 *     be false today.
 *
 * Canonical here because it is needed in more than one classroom: the public
 * site and the teacher dashboard each have their own GroupSessionClassroomUI
 * (they are not synced), and both can host instant sessions.
 */
import { useAssistance } from "./AssistanceProvider";

export default function AdmitControlDisclosure({ instant }) {
  const { available } = useAssistance();
  if (!available || !instant) return null;
  return (
    <p className="sa-admit-disclosure">
      Anyone you admit can also <strong>ask to control your screen</strong>.
      They cannot start without you allowing it and confirming on your own
      computer, and you can stop it at any time.
    </p>
  );
}
