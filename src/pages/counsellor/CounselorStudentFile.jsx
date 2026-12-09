// /teacher/counsellor/students/:learnerId — one student's whole history with
// this counsellor: every session (upcoming, past, cancelled), each one's
// private notes, and whether a report was published.
//
// Before 2026-12-10 the Students list opened only the LAST appointment, so a
// counsellor had no way to read what they wrote three sessions ago without
// hunting through History.
//
// NO NEW ENDPOINT, same reasoning as CounselorStudents.jsx: GET
// /counselor/appointments/ is already scoped to the acting counsellor, and
// notes come from the existing per-appointment notes route.

import React, { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { getAppointments, getNotes } from "../../api/counselorService";
import "../../styles/counsellor.css";

const fmtWhen = (iso) => new Date(iso).toLocaleString("en-IN", {
  weekday: "short", day: "numeric", month: "short", year: "numeric",
  hour: "numeric", minute: "2-digit", hour12: true,
});
const STATUS = {
  pending: ["Request", "co-chip--amber"],
  confirmed: ["Booked", "co-chip--slate"],
  completed: ["Completed", "co-chip--green"],
  cancelled: ["Cancelled", "co-chip--grey"],
  rejected: ["Declined", "co-chip--grey"],
  no_show: ["No-show", "co-chip--red"],
};

export default function CounselorStudentFile() {
  const { learnerId } = useParams();
  const [appts, setAppts] = useState(null);
  const [notes, setNotes] = useState({});
  const [error, setError] = useState("");

  useEffect(() => {
    getAppointments()
      .then((d) => setAppts((d.results || []).filter((a) => String(a.learner?.id) === String(learnerId))))
      .catch(() => setError("Couldn't load this student's sessions — please refresh."));
  }, [learnerId]);

  const sessions = useMemo(
    () => (appts || []).slice().sort((a, b) => new Date(b.scheduled_at) - new Date(a.scheduled_at)),
    [appts],
  );

  // Notes only exist on sessions that happened; fetch those in parallel.
  useEffect(() => {
    const done = sessions.filter((a) => a.status === "completed");
    if (!done.length) return;
    Promise.all(done.map((a) => getNotes(a.id).then((n) => [a.id, n]).catch(() => [a.id, []])))
      .then((pairs) => setNotes(Object.fromEntries(pairs)));
  }, [sessions]);

  const name = sessions[0]?.learner?.display_name || "Student";
  const upcoming = sessions.filter((a) => ["pending", "confirmed"].includes(a.status)
    && new Date(a.scheduled_at) > new Date());
  const completed = sessions.filter((a) => a.status === "completed").length;
  const latestId = sessions[0]?.id;

  return (
    <div className="co-page">
      <Link to="/teacher/counsellor/students" className="co-back">‹ All students</Link>
      <div className="co-head">
        <div>
          <h1 className="co-title">{appts ? name : "Student"}</h1>
          {appts && (
            <p className="co-sub">
              {sessions.length} session{sessions.length === 1 ? "" : "s"} with you
              {completed ? ` · ${completed} completed` : ""}
              {upcoming.length ? ` · next ${fmtWhen(upcoming[upcoming.length - 1].scheduled_at)}` : ""}
            </p>
          )}
        </div>
        {latestId && (
          <Link className="co-btn co-btn--outline co-btn--sm" to={`/teacher/counsellor/appointments/${latestId}`}>
            Career profile & assessment
          </Link>
        )}
      </div>

      {error && <div className="co-error">{error}</div>}

      {appts === null && !error ? (
        <div className="co-skel" style={{ height: 160 }} />
      ) : sessions.length === 0 && !error ? (
        <div className="co-empty">
          <div className="co-empty-title">No sessions with this student</div>
          They may have booked with a different profile.
        </div>
      ) : (
        <div className="co-list">
          {sessions.map((a) => {
            const [label, tone] = STATUS[a.status] || [a.status, "co-chip--grey"];
            const ns = notes[a.id] || [];
            return (
              <div key={a.id} className="co-card co-file-row">
                <div className="co-file-head">
                  <Link to={`/teacher/counsellor/appointments/${a.id}`} className="co-card-title">
                    {fmtWhen(a.scheduled_at)}
                  </Link>
                  <span className={`co-chip ${tone}`}>{label}</span>
                  {a.has_report && <span className="co-chip co-chip--green">Report</span>}
                </div>
                {a.student_note && <div className="co-note co-note--inline">Booking note: "{a.student_note}"</div>}
                {a.cancel_reason && <div className="co-card-sub">Reason: {a.cancel_reason}</div>}
                {ns.length > 0 && (
                  <div className="co-file-notes">
                    {ns.map((n) => (
                      <div key={n.id} className="co-note-item">
                        <span>{fmtWhen(n.created_at)}</span>
                        <p>{n.content}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
