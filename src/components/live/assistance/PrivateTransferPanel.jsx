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
 * **Large files (RC-019).** Over 10 MB a file goes the durable way: the
 * sender's tab uploads it after Accept, the server checks it for viruses,
 * and the recipient gets a Download button only once it is clean. Those are
 * the ONLY files this panel ever calls virus-checked — the realtime ones keep
 * saying they are not.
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

const until = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
  });
};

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
  /* Durable (RC-019) */
  unsupported_mode: "Files over 10 MB can't be sent in this meeting.",
  large_unavailable: "Files can be at most 10 MB for now.",
  quota_exceeded: "You have too many large files waiting to be collected. Withdraw one first.",
  upload_failed: "The upload stopped before it finished.",
  part_upload_failed: "Part of the file could not be uploaded.",
  dependency_unavailable: "File storage is unavailable right now. Try again in a while.",
  not_ready: "It is still being checked for viruses.",
  gone: "This file is no longer available.",
  expired: "The upload took too long and was stopped.",
});
const reasonText = (r) => REASON_TEXT[r] || null;

/* 🔴 How a transfer ENDED, in the words the person needs — one line each,
 * and never the machine state. The sender is told whether the file arrived;
 * the recipient is told what became of one they were offered. A transfer
 * that ended is gone from the server's live window (see `outcomes` in
 * useFileTransfers.js), so this is the only place either of them finds out. */
export const OUTCOME_TEXT = Object.freeze({
  /* 🔴 Only the SENDER is told about a success. The recipient already has a
   * card of their own for a file that arrived, with Save and Discard on it —
   * and once they have chosen, this tab does not know which they picked, so
   * any verdict here would be a guess. `received` means the bytes were
   * verified, not that anybody kept them. */
  received: {
    mine: (who) => `Delivered to ${who}. They have the file.`,
    theirs: null,
    tone: "ok",
  },
  /* 🔴 `rejected`, not "declined" — the server's own word
   * (`transfers.py::REJECTED`). A key that is not one of the eight states in
   * TRANSITIONS silently renders nothing, which is how declining a file
   * showed the recipient an empty panel. Every terminal state is spelled
   * here, from that module, and nothing else. */
  rejected: {
    mine: (who) => `${who} declined it. Nothing was sent.`,
    theirs: () => "You declined it. Nothing was sent.",
    tone: "no",
  },
  cancelled: {
    mine: () => "Cancelled. The file did not arrive.",
    theirs: () => "Cancelled before it arrived.",
    tone: "no",
  },
  failed: {
    mine: (who) => `It did not reach ${who} — the file was not what they received. Try again.`,
    theirs: () => "What arrived did not match what was offered, so it was thrown away.",
    tone: "bad",
  },
  expired: {
    mine: (who) => `${who} did not answer in time. Nothing was sent.`,
    theirs: () => "The offer expired before you answered.",
    tone: "no",
  },
});

/* The eight states in transfers.py::TRANSITIONS, minus the three live ones.
 * A state missing here renders nothing at all, so it is checked by a test. */
export const TERMINAL_STATES = Object.freeze(
  ["rejected", "received", "failed", "cancelled", "expired"],
);

/* 🔴 A durable file can end in ways a realtime one cannot, and "the file was
 * not what they received" would be false for most of them. These win over
 * OUTCOME_TEXT for durable transfers; every reason the server can write for a
 * durable end (transfers.py `_SCAN_FAILURES`, `_due`, complete_upload) is
 * spelled here, and a test checks that. */
export const DURABLE_OUTCOME_TEXT = Object.freeze({
  malware_found: {
    mine: (who) => `Blocked: the virus check found a threat. ${who} did not get it.`,
    theirs: () => "Blocked: the virus check found a threat. It was not delivered.",
    tone: "bad",
  },
  scan_failed: {
    mine: (who) => `It could not be checked for viruses, so ${who} did not get it.`,
    theirs: () => "It could not be checked for viruses, so it was not delivered.",
    tone: "bad",
  },
  scan_unavailable: {
    mine: (who) => `The virus check was unavailable for too long, so ${who} did not get it.`,
    theirs: () => "The virus check was unavailable for too long, so it was not delivered.",
    tone: "bad",
  },
  hash_mismatch: {
    mine: () => "What was uploaded was not the file you chose. Nothing was delivered.",
    theirs: () => "The upload did not match what was offered. Nothing was delivered.",
    tone: "bad",
  },
  size_mismatch: {
    mine: () => "The upload was the wrong size. Nothing was delivered.",
    theirs: () => "The upload was the wrong size. Nothing was delivered.",
    tone: "bad",
  },
  storage_lost: {
    mine: () => "The uploaded file was lost before it could be checked. Send it again.",
    theirs: () => "The file was lost before it could be checked.",
    tone: "bad",
  },
  upload_timeout: {
    mine: () => "The upload took longer than an hour and was stopped.",
    theirs: () => "The upload took too long and was stopped.",
    tone: "no",
  },
  retention: {
    mine: (who) => `The download period ended. ${who} can no longer get it.`,
    theirs: () => "The download period ended. The file has been deleted.",
    tone: "no",
  },
  disconnected: {
    mine: () => "You left before the upload finished. Nothing was delivered.",
    theirs: (who) => `${who} left before the upload finished.`,
    tone: "no",
  },
});

/* 🔴 Found in a real browser: a durable file that was scanned clean, offered
 * for download and THEN withdrawn or discarded was reported as "Cancelled
 * before it arrived" — false; it had arrived, and may have been downloaded.
 * A clean scan on a cancelled durable transfer means exactly that case. */
export const REMOVED_AFTER_READY = Object.freeze({
  mine: (who) => `Removed. ${who} can no longer download it.`,
  theirs: () => "Removed. It can no longer be downloaded.",
  tone: "no",
});

const outcomeLine = (o) => {
  const removed = o?.mode === "durable" && o.state === "cancelled" && o.scanState === "clean";
  const special = removed ? REMOVED_AFTER_READY
    : o?.mode === "durable" ? DURABLE_OUTCOME_TEXT[o.reason] : null;
  if (special) {
    const say = o.mine ? special.mine : special.theirs;
    return { text: say(o.other || "them"), tone: special.tone };
  }
  const spec = OUTCOME_TEXT[o?.state];
  if (!spec) return null;
  const say = o.mine ? spec.mine : spec.theirs;
  if (!say) return null;
  return { text: say(o.other || "them"), tone: spec.tone };
};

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
  const outcomes = ft.outcomes || {};
  /* A file still waiting to be saved says more than the verdict that put it
   * there, so the verdict waits its turn. */
  const outcomeIds = Object.keys(outcomes).filter((id) => !(id in ready));

  const controlBlocked = (userId) => blockedBy.has(userId);

  const send = async () => {
    const file = fileRef.current?.files?.[0];
    setProblem("");
    if (!file) { setProblem("Choose a file first."); return; }
    if (!to) { setProblem("Choose who to send it to."); return; }
    if (file.size === 0) { setProblem("That file is empty."); return; }
    setBusy(file.size > ft.maxBytes ? "Preparing a large file…" : "Preparing the file…");
    try {
      await ft.offerFile({ file, recipientIdentity: to });
      if (fileRef.current) fileRef.current.value = "";
    } catch (err) {
      if (err?.message === "large_too_big") {
        setProblem(`Files can be at most ${bytes(ft.largeMaxBytes)}.`);
        return;
      }
      // The server's own words for a size refusal carry its real limit.
      setProblem((err?.code === "too_large" && err?.detail) || reasonText(err?.code)
        || reasonText(err?.message) || err?.detail || "The file could not be offered.");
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
      <p className="pt-limit">
        {ft.largeFiles === false
          ? <>Files up to {bytes(ft.maxBytes)}.</>
          : ft.largeFiles && ft.largeMaxBytes
            ? <>Up to {bytes(ft.maxBytes)} goes instantly. Larger files, up to
                {" "}{bytes(ft.largeMaxBytes)}, are uploaded and checked for viruses first.</>
            : <>Up to {bytes(ft.maxBytes)} goes instantly. Larger files, where this
                meeting allows them, are uploaded and checked for viruses first.</>}
      </p>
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
                {ft.isDurable(t)
                  ? "A large file: it will be checked for viruses before you can download it."
                  : "Files sent here are not checked for viruses. Only accept files from people you trust."}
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
          {t.state === "uploading" && (
            <p className="pt-meta">{t.sender?.display_name || "The sender"} is uploading it…</p>
          )}
          {t.state === "scanning" && <p className="pt-meta">Checking it for viruses…</p>}
          {/* 🔴 Found in a real browser: a sender whose tab crashed leaves no
            * page-leave behind, so nothing ends the upload until its one-hour
            * deadline. The recipient must not be stuck watching it. */}
          {ft.isDurable(t) && ["accepted", "uploading", "scanning"].includes(t.state) && (
            <button type="button" className="pt-decline" onClick={() => ft.cancel(t.id)}>
              Stop
            </button>
          )}
          {t.state === "ready" && (
            <>
              <p className="pt-scan pt-scan--ok">
                Checked for viruses — nothing found. You can download it until {until(t.expires_at)}.
              </p>
              <div className="pt-actions">
                <button type="button" className="pt-accept" onClick={() => ft.download(t.id)}>
                  Download
                </button>
                <button type="button" className="pt-decline" onClick={() => ft.cancel(t.id)}>
                  Discard
                </button>
              </div>
            </>
          )}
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
          {(t.state === "sending" || t.state === "uploading"
            || (t.state === "accepted" && ft.canSend(t.id))) && (
            <Bar id={t.id} total={t.size_bytes} />
          )}
          {t.state === "uploading" && !ft.canSend(t.id) && !ft.progress?.[t.id] && (
            <p className="pt-problem">This upload was started in another tab.</p>
          )}
          {t.state === "scanning" && (
            <p className="pt-meta">Uploaded. Checking it for viruses before they can download it…</p>
          )}
          {t.state === "ready" && (
            <p className="pt-scan pt-scan--ok">
              Checked for viruses — nothing found. {t.recipient?.display_name || "They"} can
              download it until {until(t.expires_at)}.
            </p>
          )}
          <button type="button" className="pt-decline" onClick={() => ft.cancel(t.id)}>
            {t.state === "ready" ? "Withdraw" : "Cancel"}
          </button>
          {reasonText(ft.notes?.[t.id]) && (
            <p className="pt-problem">{reasonText(ft.notes[t.id])}</p>
          )}
        </article>
      ))}

      {outcomeIds.map((id) => {
        const line = outcomeLine(outcomes[id]);
        if (!line) return null;
        return (
          <article key={id} className={`pt-card pt-card--${line.tone}`}>
            <h5>{outcomes[id].name}</h5>
            <p className="pt-meta">{line.text}</p>
            <button
              type="button"
              className="pt-decline"
              onClick={() => ft.dismissOutcome(id)}
            >
              Dismiss
            </button>
          </article>
        );
      })}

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
