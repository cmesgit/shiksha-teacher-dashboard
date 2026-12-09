/**
 * ProtectedCounsellorRoute  ·  the gate for /teacher/counsellor/*
 * ───────────────────────────────────────────────────────────────
 * Why this exists instead of ProtectedTeacherRoute:
 *
 * The counsellor console lives inside the teacher app, so it inherited
 * ProtectedTeacherRoute — which admits only a TEACHER-context token. That
 * token is UNMINTABLE for someone who is purely a counsellor:
 * TeacherContextView returns 409 `no_teacher` with no TeacherProfile, then
 * 403 `not_approved` without both approved_tracks() AND the TEACHER role
 * (shiksha-backend/accounts/auth_flow.py). So an approved counsellor who
 * does not also teach could never open the console that is built for them.
 *
 * Nothing on the server required that. Every console endpoint is behind
 * IsApprovedCounselor (counseling/views.py) — authenticated plus an APPROVED
 * CounselorProfile, with no role check and no context claim. The API has
 * always been willing; only this wrapper said no.
 *
 * What this gate does NOT do: decide whether the counsellor is approved.
 * It admits on the COUNSELOR role alone and lets CounselorLayout fetch the
 * profile and render the apply / pending / rejected / suspended screens, the
 * same way TrackSwitcher already gates its Counselling pill on the role.
 * Approval is the server's answer to give, not this component's to guess —
 * and a role without an approved profile simply lands on the apply form.
 *
 * Teacher context still passes, unchanged and first, so every existing
 * counsellor-who-also-teaches keeps byte-for-byte today's path.
 *
 * 2026-12 (COUNSELLING_FLOW_PLAN.md D6): ANY signed-in account now passes.
 * Admitting only the COUNSELOR role meant an outside counsellor — no role
 * yet, because the role is what approval grants — could never reach the
 * apply form, so the only way to become a counsellor was to already be a
 * teacher. The public /counselling/join page signs them in and sends them
 * here; CounselorLayout then shows the form (no profile), the status screen
 * (pending/rejected/suspended) or the console (approved). Nothing is exposed
 * by this: every console endpoint is IsApprovedCounselor server-side, and
 * the apply endpoint is IsAuthenticated by design.
 */
import { useEffect } from "react";
import { useAuth } from "../contexts/AuthContext";
import { LOGIN_URL } from "../config/urls";
import { Centered } from "./ProtectedTeacherRoute";

export default function ProtectedCounsellorRoute({ children }) {
  const { isAuthenticated, loading } = useAuth();

  useEffect(() => {
    if (loading) return;
    if (!isAuthenticated) window.location.href = LOGIN_URL;
  }, [loading, isAuthenticated]);

  if (loading) return <Centered>Loading your console…</Centered>;
  if (!isAuthenticated) return <Centered>Redirecting to sign in…</Centered>;
  return children;
}
