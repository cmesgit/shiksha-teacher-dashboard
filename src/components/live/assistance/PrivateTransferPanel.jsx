/* shared/src/components/live/assistance/PrivateTransferPanel.jsx — RC-018.
 * ─────────────────────────────────────────────────────────────────────────
 * The private half of the files tab: one file, to one person in this room,
 * browser to browser. The room's shared files (FilesPanel's own list) are
 * untouched and stay above it — this is an addition, never a replacement.
 *
 * 🔴 **Nothing is read, kept or opened without a decision.**
 *   • the sender picks a file; it is hashed locally and only 64 hex
 *     characters of it reach the server;
 *   • the recipient sees the name, the size, the type and any warning, and
 *     must press Accept before a byte is streamed;
 *   • the arrived file is verified against the offer, then waits for an
 *     explicit **Save**. It is never previewed and never auto-opened — an
 *     HTML or SVG file rendered inline would be script execution handed to
 *     whoever sent it.
 *
 * 🔴 **A warning is a warning, never a block.** The owner's decision
 * (2026-12-09): no file type is refused, risky ones carry a warning the
 * recipient reads before accepting. And a SHA-256 proves these are the bytes
 * that were offered — it proves nothing about whether they are safe. Every
 * surface here keeps saying so.
 *
 * 🔴 **Not while control is on.** The server refuses to start a stream
 * between two people while remote control is approved or active between them
 * (`transfers.py::_control_conflict`), and cancels a running one when
 * control is approved. This says so up front rather than letting the user
 * discover it as a 409.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useRoomContext } from "@livekit/components-react";

import { useAssistanceOptional } from "./AssistanceProvider";
/* 🔴 Imported HERE, not left to the classroom. Every route is a lazy chunk
 * with its own CSS, and a component that renders classes it did not import is
 * one hard refresh away from being unstyled — this codebase has shipped that
 * bug more than once. The import is idempotent; the classroom still imports
 * it too, for the dialogs. */
import "./assistance.css";

const KB = 1024;
function bytes(n) {
  if (!Number.isFinite(n)) return "";
  if (n < KB) return `${n} B`;
  if (n < KB * KB) return `${Math.round(n / KB)} KB`;
  return `${(n / (KB * KB)).toFixed(1)} MB`;
}

/* Why a transfer is no longer moving, in words. The machine reasons come
 * from the server (`reason`) and from this tab's own engine (`notes`); a
 * person should never be shown either one raw. */
const REASON_TEXT = Object.freeze({
  hash_mismatch: "The file that arrived was not the file that was offered. It was not saved.",
  size_mismatch: "The file that arrived was the wrong size. It was not saved.",
  too_large: "The sender tried to send more than the agreed size. It was stopped.",
  aborted: "The transfer stopped before the file was complete.",
  disconnected: "The other person left before the file finished.",
  timeout: "The file did not arrive in time.",
  user_cancel: "Cancelled.",
  stopped: "Stopped.",
  error: "Something went wrong with the transfer.",
  control_active: "Files cannot be sent while remote control is on between you.",
  busy: "One of you is already sending or receiving two files.",
  room_busy: "Too many files are moving in this room right now.",
  recipient_unreachable: "That person's page has not joined file transfers. Ask them to reload.",
  start_refused: "The transfer could not start.",
  receipt_refused: "The transfer was already over when the file arrived.",
});
const reasonText = (r) => REASON_TEXT[r] || null;

export default function PrivateTransferPanel() {
  const assistance = useAssistanceOptional();
  const room = useRoomContext();

  /* The 1:1 classroom mounts FilesPanel with no provider at all, and both
   * feature flags default off. Absent is not broken: render nothing. */
  const live = assistance?.available && assistance?.enabled && assistance?.bindingId;

  const ft = assistance?.fileTransfers;
  const transfers = assistance?.transfers || [];
  const me = assistance?.currentUserId || null;

  const [people, setPeople] = useState([]);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const fileRef = useRef(null);

  /* The recipient list is the room's own participant list — the same people
   * the user can already see. It is not an authorization list: the server
   * decides whether an offer is allowed, every time. */
  useEffect(() => {
    if (!room) return undefined;
    const read = () => {
      const out = [];
      room.remoteParticipants?.forEach((p) => {
        out.push({ identity: p.identity, name: p.name || p.identity });
      });
      out.sort((a, b) => a.name.localeCompare(b.name));
      setPeople(out);
    };
    read();
    const events = ["participantConnected", "participantDisconnected", "participantNameChanged"];
    events.forEach((e) => room.on(e, read));
    return () => events.forEach((e) => room.off(e, read));
  }, [room]);

  useEffect(() => {
    if (to && !people.some((p) => p.identity === to)) setTo("");
  }, [people, to]);

  /* 🔴 The same guard the server applies, shown before the click rather than
   * after it. A grant in ANY live state between the two counts: approved is
   * already enough for the server to refuse and to cancel a running stream. */
  const blockedBy = useMemo(() => {
    const grants = assistance?.liveGrants || [];
    const ids = new Set();
    for (const g of grants) {
      if (g.controller?.user_id && g.controller.user_id !== me) ids.add(g.controller.user_id);
      if (g.target?.user_id && g.target.user_id !== me) ids.add(g.target.user_id);
    }
    return ids;
  }, [assistance?.liveGrants, me]);

  if (!live || !ft) return null;

  const mine = transfers.filter((t) => t.sender?.user_id === me);
  const theirs = transfers.filter((t) => t.recipient?.user_id === me);
  const ready = ft.ready || {};
  const readyIds = Object.keys(ready);

  const controlBlocked = (userId) => blockedBy.has(userId);

  const send = async () => {
    const file = fileRef.current?.files?.[0];
    setProblem("");
    if (!file) { setProblem("Choose a file first."); return; }
    if (!to) { setProblem("Choose who to send it to."); return; }
    if (file.size > ft.maxBytes) {
      setProblem(`That file is ${bytes(file.size)}. The limit for sending in a meeting is ${bytes(ft.maxBytes)}.`);
      return;
    }
    if (file.size === 0) { setProblem("That file is empty."); return; }
    setBusy("Preparing the file…");
    try {
      await ft.offerFile({ file, recipientIdentity: to });
      if (fileRef.current) fileRef.current.value = "";
    } catch (err) {
      setProblem(reasonText(err?.code) || reasonText(err?.message)
        || err?.detail || "The file could not be offered.");
    } finally {
      setBusy("");
    }
  };

  const Bar = ({ id, total }) => {
    const n = ft.progress?.[id] || 0;
    const pct = total ? Math.min(100, Math.round((n / total) * 100)) : 0;
    return (
      <div className="pt-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
        <em>{pct}%</em>
      </div>
    );
  };

  return (
    <section className="pt-wrap" aria-label="Send a file privately">
      <h4 className="pt-title">Send privately</h4>
      <p className="pt-note">
        Goes straight to one person in this meeting. It is not added to the
        meeting&apos;s files and nobody else can see it.
      </p>

      <div className="pt-compose">
        <label className="pt-field">
          <span>To</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose a person…</option>
            {people.map((p) => (
              <option key={p.identity} value={p.identity}>{p.name}</option>
            ))}
          </select>
        </label>
        <input ref={fileRef} type="file" className="pt-file" aria-label="File to send" />
        <button type="button" className="pt-send" onClick={send} disabled={!!busy}>
          {busy || "Send"}
        </button>
      </div>
      <p className="pt-limit">Up to {bytes(ft.maxBytes)}, one person at a time.</p>
      {problem && <p className="pt-problem" role="alert">{problem}</p>}

      {theirs.map((t) => (
        <article key={t.id} className="pt-card pt-card--in">
          <h5>{t.name}</h5>
          <p className="pt-meta">
            {bytes(t.size_bytes)} · from {t.sender?.display_name || "someone in this meeting"}
          </p>
          {t.warning && (
            <p className="pt-warn" role="alert">
              <strong>Be careful.</strong> {t.warning.detail}
            </p>
          )}
          {t.state === "offered" && (
            <>
              <p className="pt-scan">
                Files sent here are not checked for viruses. Only accept files
                from people you trust.
              </p>
              <div className="pt-actions">
                <button
                  type="button"
                  className="pt-accept"
                  onClick={() => assistance.actions.decideTransfer(t.id, true, t.version)}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className="pt-decline"
                  onClick={() => assistance.actions.decideTransfer(t.id, false, t.version)}
                >
                  Decline
                </button>
              </div>
            </>
          )}
          {t.state === "accepted" && <p className="pt-meta">Waiting for the file…</p>}
          {t.state === "sending" && (
            <>
              <Bar id={t.id} total={t.size_bytes} />
              <button type="button" className="pt-decline" onClick={() => ft.cancel(t.id)}>
                Stop
              </button>
            </>
          )}
          {reasonText(ft.notes?.[t.id]) && (
            <p className="pt-problem">{reasonText(ft.notes[t.id])}</p>
          )}
        </article>
      ))}

      {mine.map((t) => (
        <article key={t.id} className="pt-card">
          <h5>{t.name}</h5>
          <p className="pt-meta">
            {bytes(t.size_bytes)} · to {t.recipient?.display_name || "someone in this meeting"}
          </p>
          {controlBlocked(t.recipient?.user_id) && (
            <p className="pt-warn">{REASON_TEXT.control_active}</p>
          )}
          {t.state === "offered" && <p className="pt-meta">Waiting for them to accept…</p>}
          {t.state === "accepted" && !ft.canSend(t.id) && (
            <p className="pt-problem">
              They accepted, but this file was chosen in another tab. Send it again from there.
            </p>
          )}
          {(t.state === "sending" || (t.state === "accepted" && ft.canSend(t.id))) && (
            <Bar id={t.id} total={t.size_bytes} />
          )}
          <button type="button" className="pt-decline" onClick={() => ft.cancel(t.id)}>
            Cancel
          </button>
          {reasonText(ft.notes?.[t.id]) && (
            <p className="pt-problem">{reasonText(ft.notes[t.id])}</p>
          )}
        </article>
      ))}

      {readyIds.map((id) => (
        <article key={id} className="pt-card pt-card--done">
          <h5>{ready[id].name}</h5>
          <p className="pt-meta">{bytes(ready[id].size)} · arrived complete and unchanged</p>
          <p className="pt-scan">
            Checked against what the sender offered — not checked for viruses.
          </p>
          <div className="pt-actions">
            <button type="button" className="pt-accept" onClick={() => ft.save(id)}>
              Save
            </button>
            <button type="button" className="pt-decline" onClick={() => ft.discard(id)}>
              Discard
            </button>
          </div>
        </article>
      ))}
    </section>
  );
}
