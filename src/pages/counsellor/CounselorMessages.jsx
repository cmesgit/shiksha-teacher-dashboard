// The counsellor's side of the case thread (decision D2). The server owns
// every rule — this renders `closed_reason` and refusals verbatim.

import { useCallback, useEffect, useRef, useState } from "react";
import { getCaseMessages, sendCaseMessage } from "../../api/counselorService";

const fmt = (iso) => new Date(iso).toLocaleString("en-IN", {
  day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
});

export default function CounselorMessages({ appointmentId }) {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef(null);

  const load = useCallback(() => getCaseMessages(appointmentId)
    .then(setData)
    .catch((e) => setError(e?.response?.data?.detail || "Couldn't load messages.")), [appointmentId]);

  useEffect(() => {
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "nearest" }); }, [data?.results?.length]);

  const send = async () => {
    const body = draft.trim();
    if (!body) return;
    setBusy(true); setError("");
    try {
      const msg = await sendCaseMessage(appointmentId, body);
      setData((d) => ({ ...d, results: [...(d?.results || []), msg] }));
      setDraft("");
    } catch (e) {
      setError(e?.response?.data?.detail || "Couldn't send — please try again.");
    }
    setBusy(false);
  };

  if (data === null && !error) return <div className="co-skel" style={{ height: 80 }} />;
  const list = data?.results || [];
  return (
    <div className="co-msgs">
      <div className="co-msgs-list">
        {list.length === 0 && <p className="co-sub">No messages yet.</p>}
        {list.map((m) => (
          <div key={m.id} className={`co-msg${m.mine ? " co-msg--mine" : ""}`}>
            <div className="co-msg-body">{m.body}</div>
            <div className="co-msg-meta">{fmt(m.created_at)}{m.mine && m.read_at ? " · read" : ""}</div>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {error && <div className="co-error">{error}</div>}
      {data?.closed_reason ? (
        <p className="co-sub">{data.closed_reason}</p>
      ) : (
        <div className="co-msgs-compose">
          <textarea className="co-textarea" rows={2} maxLength={2000} value={draft}
            placeholder={`Message ${data?.counterpart || "the student"}`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); }} />
          <button className="co-btn co-btn--sm" disabled={busy || !draft.trim()} onClick={send}>
            {busy ? "Sending…" : "Send"}
          </button>
        </div>
      )}
    </div>
  );
}
