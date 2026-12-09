// The counsellor moves a CONFIRMED session to another of their own open slots
// (PATCH /counseling/counselor/appointments/:id/reschedule/). The student is
// notified by bell + email with the optional reason. The slot list is the
// counsellor's own (GET counselor/slots/), so time off and other bookings are
// already excluded; the server re-checks both under a lock anyway.

import React, { useEffect, useMemo, useState } from "react";
import { getOwnSlots, rescheduleAppointment } from "../../api/counselorService";

const dayKey = (iso) => new Date(iso).toLocaleDateString("en-CA");
const fmtDay = (iso) => new Date(iso).toLocaleDateString("en-IN",
  { weekday: "short", day: "numeric", month: "short" });
const fmtTime = (iso) => new Date(iso).toLocaleTimeString("en-IN",
  { hour: "numeric", minute: "2-digit", hour12: true });

export default function CounselorReschedule({ appointmentId, studentName, onDone, onCancel }) {
  const [slots, setSlots] = useState(null);
  const [day, setDay] = useState("");
  const [pick, setPick] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    getOwnSlots(21)
      .then((d) => setSlots(d.slots || []))
      .catch(() => { setSlots([]); setError("Couldn't load your open times."); });
  }, []);

  const days = useMemo(() => {
    const m = new Map();
    (slots || []).forEach((s) => {
      const k = dayKey(s);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(s);
    });
    return [...m.entries()];
  }, [slots]);

  // Default to the first day with open times, without an extra render.
  const activeDay = day || days[0]?.[0] || "";

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await rescheduleAppointment(appointmentId, pick, reason.trim());
      onDone?.(pick);
    } catch (e) {
      setError(e?.response?.data?.detail || "Couldn't move the session.");
      setBusy(false);
    }
  };

  return (
    <div className="co-resched">
      <div className="co-sublabel" style={{ marginTop: 0 }}>Move to another of your open times</div>
      {slots === null ? (
        <div className="co-skel" style={{ height: 60 }} />
      ) : days.length === 0 ? (
        <p className="co-sub">
          You have no open times in the next three weeks. Add availability, or
          cancel the session instead.
        </p>
      ) : (
        <>
          <div className="co-resched-days" role="tablist" aria-label="Day">
            {days.map(([k, list]) => (
              <button key={k} type="button" role="tab" aria-selected={k === activeDay}
                className={`co-choice${k === activeDay ? " co-choice--on" : ""}`}
                onClick={() => { setDay(k); setPick(""); }}>
                {fmtDay(list[0])}
              </button>
            ))}
          </div>
          <div className="co-resched-times">
            {(days.find(([k]) => k === activeDay)?.[1] || []).map((s) => (
              <button key={s} type="button"
                className={`co-choice${s === pick ? " co-choice--on" : ""}`}
                onClick={() => setPick(s)}>
                {fmtTime(s)}
              </button>
            ))}
          </div>
          <div className="co-field" style={{ marginTop: 10 }}>
            <label className="co-label">Reason (sent to {studentName || "the student"}, optional)</label>
            <input className="co-input" maxLength={300} value={reason}
              placeholder="e.g. Something came up at that time"
              onChange={(e) => setReason(e.target.value)} />
          </div>
        </>
      )}
      {error && <div className="co-error" style={{ marginTop: 8 }}>{error}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button className="co-btn co-btn--sm" disabled={!pick || busy} onClick={submit}>
          {busy ? "Moving…" : pick ? `Move to ${fmtDay(pick)}, ${fmtTime(pick)}` : "Pick a time"}
        </button>
        <button className="co-btn co-btn--outline co-btn--sm" disabled={busy} onClick={onCancel}>Keep current time</button>
      </div>
    </div>
  );
}
