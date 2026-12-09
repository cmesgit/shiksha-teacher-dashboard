// PLACEMENT: src/pages/counsellor/CounselorAvailability.jsx   (NEW FILE — teacher dashboard app)
//
// Weekly availability windows. The backend materializes these into
// concrete bookable slots (session-duration steps, minus booked/past)
// for the landing-site picker — so a change here is live immediately.

import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  addAvailability, addTimeOff, deleteAvailability, deleteTimeOff, getAvailability, getTimeOff,
} from "../../api/counselorService";
import { useCounselor } from "../../layout/CounselorContext";
import "../../styles/counsellor.css";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export default function CounselorAvailability() {
  const { me } = useCounselor() || {};
  const [slots, setSlots] = useState(null);
  const [draft, setDraft] = useState({ weekday: 0, start_time: "16:00", end_time: "18:00" });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const today = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local
  const [offs, setOffs] = useState(null);
  const [offDraft, setOffDraft] = useState({ start_date: today, end_date: today, note: "" });

  useEffect(() => { getAvailability().then(setSlots).catch(() => setSlots([])); }, []);
  useEffect(() => { getTimeOff().then((d) => setOffs(d.results || [])).catch(() => setOffs([])); }, []);
  const flash = (ok, text) => { setMsg({ ok, text }); setTimeout(() => setMsg(null), 3500); };

  const add = async () => {
    setBusy(true);
    try {
      const s = await addAvailability(draft);
      setSlots((xs) => [...(xs || []), s].sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time)));
      flash(true, "Window added — it's bookable right away.");
    } catch (e) {
      const detail = e?.response?.data;
      flash(false, (detail?.non_field_errors?.[0]) || detail?.detail || "Start must be before end.");
    }
    setBusy(false);
  };

  const remove = async (id) => {
    try {
      await deleteAvailability(id);
      setSlots((xs) => xs.filter((x) => x.id !== id));
      flash(true, "Window removed. Existing bookings in it are unaffected.");
    } catch { flash(false, "Couldn't remove that window."); }
  };

  const addOff = async () => {
    setBusy(true);
    try {
      const t = await addTimeOff(offDraft);
      setOffs((xs) => [...(xs || []), t].sort((a, b) => a.start_date.localeCompare(b.start_date)));
      flash(true, t.clashes?.length
        ? `Time off added. ${t.clashes.length} session${t.clashes.length > 1 ? "s are" : " is"} still booked in it — move or cancel ${t.clashes.length > 1 ? "them" : "it"} below.`
        : "Time off added — students can't book those days.");
    } catch (e) {
      flash(false, e?.response?.data?.detail || "Couldn't add that time off.");
    }
    setBusy(false);
  };

  const removeOff = async (id) => {
    try {
      await deleteTimeOff(id);
      setOffs((xs) => xs.filter((x) => x.id !== id));
      flash(true, "Time off removed — those days are bookable again.");
    } catch { flash(false, "Couldn't remove that time off."); }
  };

  const fmtDay = (d) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN",
    { weekday: "short", day: "numeric", month: "short" });
  const fmtWhen = (iso) => new Date(iso).toLocaleString("en-IN",
    { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

  return (
    <div className="co-page">
      <div className="co-head">
        <div>
          <h1 className="co-title">Availability</h1>
          <p className="co-sub">
            Students book {me?.session_duration_minutes || 45}-minute slots inside
            these windows. Repeats every week.
          </p>
        </div>
      </div>

      {msg && <div className={msg.ok ? "co-ok" : "co-error"}>{msg.text}</div>}

      <div className="co-card" style={{ marginBottom: 14 }}>
        <h3 className="co-sec-title">Add a window</h3>
        <div className="co-avail-add">
          <div className="co-field">
            <label className="co-label">Day</label>
            <select className="co-select" value={draft.weekday}
              onChange={(e) => setDraft((d) => ({ ...d, weekday: Number(e.target.value) }))}>
              {WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}
            </select>
          </div>
          <div className="co-field">
            <label className="co-label">From</label>
            <input type="time" className="co-input" value={draft.start_time}
              onChange={(e) => setDraft((d) => ({ ...d, start_time: e.target.value }))} />
          </div>
          <div className="co-field">
            <label className="co-label">To</label>
            <input type="time" className="co-input" value={draft.end_time}
              onChange={(e) => setDraft((d) => ({ ...d, end_time: e.target.value }))} />
          </div>
          <button className="co-btn" disabled={busy} onClick={add}>Add</button>
        </div>
      </div>

      {slots === null ? (
        <div className="co-skel" style={{ height: 100 }} />
      ) : slots.length === 0 ? (
        <div className="co-empty">
          <div className="co-empty-title">No availability set</div>
          Until you add at least one window, students can't book you.
        </div>
      ) : (
        <div>
          {slots.map((s) => (
            <div key={s.id} className="co-avail-row">
              <b>{s.weekday_label || WEEKDAYS[s.weekday]}</b>
              <span>{s.start_time.slice(0, 5)} – {s.end_time.slice(0, 5)}</span>
              <button className="co-btn co-btn--danger co-btn--sm" onClick={() => remove(s.id)}>Remove</button>
            </div>
          ))}
        </div>
      )}

      <div className="co-card" style={{ marginTop: 22, marginBottom: 14 }}>
        <h3 className="co-sec-title">Time off</h3>
        <p className="co-sub" style={{ marginBottom: 12 }}>
          Days you're away. Students can't book them. Sessions already booked
          on those days stay booked — move or cancel them yourself.
        </p>
        <div className="co-avail-add">
          <div className="co-field">
            <label className="co-label">First day</label>
            <input type="date" className="co-input" min={today} value={offDraft.start_date}
              onChange={(e) => setOffDraft((d) => ({
                ...d, start_date: e.target.value,
                end_date: d.end_date < e.target.value ? e.target.value : d.end_date,
              }))} />
          </div>
          <div className="co-field">
            <label className="co-label">Last day</label>
            <input type="date" className="co-input" min={offDraft.start_date} value={offDraft.end_date}
              onChange={(e) => setOffDraft((d) => ({ ...d, end_date: e.target.value }))} />
          </div>
          <div className="co-field">
            <label className="co-label">Note (only you see it)</label>
            <input className="co-input" maxLength={120} placeholder="e.g. Travelling" value={offDraft.note}
              onChange={(e) => setOffDraft((d) => ({ ...d, note: e.target.value }))} />
          </div>
          <button className="co-btn" disabled={busy || !offDraft.start_date} onClick={addOff}>Add</button>
        </div>
      </div>

      {offs === null ? (
        <div className="co-skel" style={{ height: 60 }} />
      ) : offs.length === 0 ? (
        <div className="co-empty">
          <div className="co-empty-title">No time off coming up</div>
          Add the days you're away so nobody books them.
        </div>
      ) : (
        <div>
          {offs.map((t) => (
            <div key={t.id} className="co-avail-row co-avail-row--off">
              <b>
                {fmtDay(t.start_date)}
                {t.end_date !== t.start_date && <> – {fmtDay(t.end_date)}</>}
              </b>
              <span>
                {t.note || "Away"}
                {t.clashes?.length > 0 && (
                  <span className="co-off-clashes">
                    Still booked:{" "}
                    {t.clashes.map((c, i) => (
                      <React.Fragment key={c.id}>
                        {i > 0 && ", "}
                        <Link to={`/teacher/counsellor/appointments/${c.id}`}>
                          {c.learner} · {fmtWhen(c.scheduled_at)}
                        </Link>
                      </React.Fragment>
                    ))}
                  </span>
                )}
              </span>
              <button className="co-btn co-btn--danger co-btn--sm" onClick={() => removeOff(t.id)}>Remove</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
