/**
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │  GENERATED FILE — DO NOT EDIT HERE.                                         │
 * │  Canonical source: <workspace>/shared/src/shared/ProfileSwitcher.jsx        │
 * │  Edit the canonical copy, then run `npm run sync:shared` (any app) to        │
 * │  propagate. `npm run check:shared` fails if an app's copy has drifted.       │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * ProfileSwitcher — the account avatar dropdown shared by shiksha-frontend,
 * shiksha-teacher-dashboard and shiksha-student-dashboard.
 *
 * Structure: a pill trigger (avatar + name + context chip) that opens a card
 * with the Account header, Learn/Faculty/Expert context pills, a "Switch
 * profile · same email" list (tick on the active Profile), a "Teaching
 * tracks" list with one entry PER approved/pending Track (Academy Teacher /
 * Skill-Dev Teacher) or an empty-state "Become a teacher" invite, an optional
 * per-app Quick actions grid, and a footer (Manage profiles / Global settings
 * / Log out).
 *
 * Terminology (keep consistent — no "mode" / "context" in labels):
 *   Account · Profile · Track · Faculty (Academy) · Expert (Skill-Dev).
 *
 * Track data comes from useAuth().teacherInfo.tracks = { academy, skill }, each
 * "locked" | "pending" | "approved" (backend contract). Entering a Track from a
 * non-teaching context calls enterTeacherMode(pin, track) — with NO pin first,
 * prompting only if the server answers `bad_pin`, so an account without a
 * teaching PIN (the default) goes straight through with no modal. Flipping
 * between two already-held Tracks while teaching uses switchTrack(track).
 * Neither path asks for the account password any more; that is now only for
 * SETTING the PIN. Locked tracks are never surfaced here —
 * they're invisible until applied for (Settings → Teacher identity), matching
 * the app-wide rule that a rejected/locked track isn't a switch target.
 *
 * `quickActions` (optional prop, array of { icon, label, onClick }) lets each
 * app supply its own real destinations — the three apps have different route
 * trees (student: "/my-courses", teacher: "/teacher/classes", frontend: cross-
 * app links), so this component doesn't hardcode any of them. Omit the prop
 * (or pass []) to hide the Quick actions section entirely.
 */
import { useState, useRef, useEffect, lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import {
  RiGroupLine, RiLogoutBoxRLine, RiCheckLine, RiLockLine, RiSettings3Line,
  RiArrowDownSLine, RiAddLine, RiQuestionLine,
} from "react-icons/ri";
import { FiBookOpen, FiEye, FiEyeOff, FiZap } from "react-icons/fi";
import { PiGraduationCap } from "react-icons/pi";
import { useAuth } from "../contexts/AuthContext";
import "./ProfileSwitcher.css";
import { settingsSectionFromUrl, clearStaleSettingsParam } from "./settingsUrl";

/* Settings is loaded on demand: it is ~80 KB unminified and this header is on
   every page, so importing it statically put it in each app's first download.
   It is fetched when the account menu opens (so a click on a Settings item is
   normally instant) or when a ?settings= deep link opens it, and once loaded
   it stays mounted — the same lifetime it had as a static import. */
const loadSettingsModal = () => import("./SettingsModal");
const SettingsModal = lazy(loadSettingsModal);
import { useTour } from "../tour/useTour";

/* Fallback glyph when a profile has neither an avatar nor a usable name.
   Was a literal 📚; an icon keeps the switcher consistent with the rest of
   the chrome and renders identically across platforms. */
const DefaultAvatarIcon = FiBookOpen;
const initials = (name) =>
  (name || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

/* ── Teaching-track catalogue ──
 * The two teaching identities an account can hold, surfaced as distinct entries.
 * `role` is the user-facing identity name (Faculty / Expert); `dest` is the
 * landing path within the teacher app after the switch. `accent`/`tint` give
 * each track its own identity color in pills, badges and icon tiles. */
const TRACKS = [
  { key: "academy", label: "Academy Teacher",   role: "Faculty", Icon: PiGraduationCap, dest: "/teacher/dashboard",       accent: "#425f7f", tint: "rgba(66,95,127,.14)" },
  { key: "skill",   label: "Skill-Dev Teacher", role: "Expert",  Icon: FiZap,           dest: "/teacher/expert/profile", accent: "#b45309", tint: "rgba(180,83,9,.12)" },
];
const trackByKey = (key) => TRACKS.find((t) => t.key === key);
const trackLabel = (key) => trackByKey(key)?.label || "Teaching";

const LEARN_ACCENT = "#015865";
const LEARN_TINT   = "rgba(19,137,155,.13)";

/* ── Avatar (image / emoji / initials) ── */
function Avatar({ profile, size = 36, fallback }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  if (profile?.avatar_type === "image" && profile.avatar) {
    return <img src={profile.avatar} alt="" className="ps-av ps-av--img" style={style} />;
  }
  if (profile?.avatar_type === "emoji" && profile.avatar) {
    return <span className="ps-av ps-av--emoji" style={style}>{profile.avatar}</span>;
  }
  return (
    <span className="ps-av ps-av--initials" style={style}>
      {fallback || initials(profile?.display_name) || <DefaultAvatarIcon aria-hidden="true" />}
    </span>
  );
}

/* ── PIN modal (with account-password "forgot PIN" escape hatch) ── */
function PinModal({ profile, onConfirm, onCancel, onForgot, loading, error }) {
  const [pin, setPin] = useState("");
  const inputs = useRef([]);
  useEffect(() => { inputs.current[0]?.focus(); }, []);
  const handleKey = (i, e) => {
    if (e.key === "Backspace") {
      if (pin[i]) setPin(pin.slice(0, i) + pin.slice(i + 1));
      else if (i > 0) { inputs.current[i - 1]?.focus(); setPin(pin.slice(0, i - 1) + pin.slice(i)); }
    }
  };
  const handleChange = (i, e) => {
    const ch = e.target.value.replace(/\D/g, "").slice(-1);
    const next = pin.slice(0, i) + ch + pin.slice(i + 1);
    setPin(next);
    if (ch && i < 3) inputs.current[i + 1]?.focus();
    if (next.length === 4) onConfirm(next);
  };
  // Portalled to document.body: the header this lives under has
  // backdrop-filter, which makes it the containing block for any
  // position:fixed descendant and would clip the overlay to the header's box.
  return createPortal(
    <div className="ps-modal-overlay" onClick={onCancel}>
      <div className="ps-modal" onClick={(e) => e.stopPropagation()}>
        <Avatar profile={profile} size={56} />
        <h3 className="ps-modal__title">{profile.display_name}</h3>
        <p className="ps-modal__sub">Enter PIN</p>
        <div className={`ps-pin ${error ? "ps-pin--error" : ""}`}>
          {[0,1,2,3].map((i) => (
            <input key={i} ref={(el) => (inputs.current[i] = el)}
              type="password" inputMode="numeric" maxLength={1}
              value={pin[i] || ""} onChange={(e) => handleChange(i, e)}
              onKeyDown={(e) => handleKey(i, e)} className="ps-pin__cell" />
          ))}
        </div>
        {error && <p className="ps-modal__error">{error}</p>}
        {loading && <p className="ps-modal__sub">Checking…</p>}
        {onForgot && (
          <button type="button" className="ps-modal__link" onClick={onForgot}>
            Forgot PIN?
          </button>
        )}
        <button className="ps-modal__cancel" onClick={onCancel}>Cancel</button>
      </div>
    </div>,
    document.body
  );
}

/* ── Reset PIN via account password (forgot-PIN path — no old PIN needed) ── */
function ResetPinModal({ profile, onConfirm, onCancel, loading, error }) {
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const submit = () => {
    if (!/^\d{4,6}$/.test(pin)) return;
    if (!password) return;
    onConfirm(pin, password);
  };
  // Portalled to document.body — same header backdrop-filter clipping issue
  // as PinModal above.
  return createPortal(
    <div className="ps-modal-overlay" onClick={onCancel}>
      <div className="ps-modal" onClick={(e) => e.stopPropagation()}>
        <Avatar profile={profile} size={56} />
        <h3 className="ps-modal__title">{profile.display_name}</h3>
        <p className="ps-modal__sub">Reset PIN with your account password</p>
        <div className="ps-pw-wrap">
          <input ref={ref} className="ps-pw-input" type="password" inputMode="numeric" maxLength={6}
            placeholder="New 4–6 digit PIN" value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
        </div>
        <div className="ps-pw-wrap">
          <input className="ps-pw-input" type="password" autoComplete="current-password"
            placeholder="Account password" value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />
        </div>
        {error && <p className="ps-modal__error">{error}</p>}
        {loading && <p className="ps-modal__sub">Saving…</p>}
        <button className="ps-modal__confirm" onClick={submit}
          disabled={loading || !/^\d{4,6}$/.test(pin) || !password}>
          Reset &amp; continue
        </button>
        <button className="ps-modal__cancel" onClick={onCancel}>Cancel</button>
      </div>
    </div>,
    document.body
  );
}

/* ── Teacher-mode PIN prompt (enter a teaching track) ──
   Only mounts when the account actually has a teacher PIN set. Most teachers
   never see it: entry is attempted with no PIN first and this appears only if
   the server answers `bad_pin`.

   CHANGED 2026-09-06: this used to ask for the full ACCOUNT PASSWORD on every
   entry into teacher mode. That protected nothing — the person is already
   signed in and typed that password at login — while being the most
   friction-heavy moment on the teacher path. The PIN replaced it because one
   account can hold a teacher and their own children, so a shared family
   device does need *something*. Setting the PIN still takes the account
   password; that lives in Settings, not here. */
function TeacherPinModal({ title, onConfirm, onCancel, loading, error }) {
  const [pin, setPin] = useState("");
  const [show, setShow] = useState(false);
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const valid = /^\d{4,6}$/.test(pin);
  // Portalled to document.body — same header backdrop-filter clipping issue
  // as PinModal above.
  return createPortal(
    <div className="ps-modal-overlay" onClick={onCancel}>
      <div className="ps-modal" onClick={(e) => e.stopPropagation()}>
        <span className="ps-av ps-av--icon" style={{ width: 56, height: 56, fontSize: 28 }}><PiGraduationCap aria-hidden="true" /></span>
        <h3 className="ps-modal__title">{title || "Enter teaching track"}</h3>
        <p style={{ fontSize: 12, color: "#8a8a8a", margin: "4px 0 10px", lineHeight: 1.5 }}>
          This account has a <b>teaching PIN</b>. Enter it to open your teaching dashboard.
        </p>
        <p className="ps-modal__sub">Teaching PIN</p>
        <div className="ps-pw-wrap">
          <input ref={ref} type={show ? "text" : "password"} value={pin}
            inputMode="numeric" maxLength={6} autoComplete="off"
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            className="ps-pw-input" placeholder="4–6 digits"
            onKeyDown={(e) => e.key === "Enter" && valid && onConfirm(pin)} />
          <button type="button" className="ps-pw-eye" onClick={() => setShow((v) => !v)}>
            {show ? <FiEyeOff aria-hidden="true" /> : <FiEye aria-hidden="true" />}
          </button>
        </div>
        {error && <p className="ps-modal__error">{error}</p>}
        <button className="ps-modal__confirm" onClick={() => onConfirm(pin)} disabled={loading || !valid}>
          {loading ? "Entering…" : "Continue"}
        </button>
        <button className="ps-modal__cancel" onClick={onCancel}>Cancel</button>
      </div>
    </div>,
    document.body
  );
}

/* ── Main ── */
/* `compact` — collapse the trigger to avatar-only on narrow screens (≤600px).
   Opt-in, NOT automatic, because the two mount contexts want opposite things:
   the dashboard headers sit in a crowded flex row (track switcher + messages +
   bell + this) that overflows a 375px phone, so there the name/role text has to
   go; shiksha-frontend's Navbar hides its top-bar copy below 640px entirely and
   re-mounts this inside the mobile DRAWER, where there is plenty of room and
   the account name is the whole point. A bare viewport media query would strip
   the name in the drawer too. */
export default function ProfileSwitcher({ teacherSignupUrl, learnUrl, teachUrl, quickActions = [], compact = false, onBeforeLogout }) {
  const {
    user, profiles, activeProfile, teacherInfo,
    isTeacherContext, selectProfile, setProfilePin, enterTeacherMode, switchTrack, logout,
  } = useAuth();
  // `tour.state` is null outside a mounted TourProvider (useTour()'s
  // fallback) — the "Help & tours" row below is gated on it so this
  // component doesn't show a dead button in apps that haven't mounted the
  // tour engine yet (TOUR_BUILD_GUIDE.md's phased rollout — student only
  // so far).
  const tour = useTour();

  const [open, setOpen] = useState(false);
  const [pinTarget, setPinTarget] = useState(null);
  const [forgotTarget, setForgotTarget] = useState(null);  // reset-PIN-via-password
  const [showPinModal, setShowPinModal] = useState(false);
  // Deep link: land on /anything?settings=billing and Settings opens there.
  // Read during the FIRST RENDER, not in an effect: SettingsModal is a child,
  // and child effects run before the parent's, so its "clear the param while
  // closed" effect would wipe `?settings` before a mount effect here could see
  // it. A lazy useState initialiser runs earlier than any effect.
  const [settingsOpen, setSettingsOpen] = useState(() => !!settingsSectionFromUrl());
  // Which Settings section to land on. The redesigned SettingsModal is a
  // sidebar of routable-by-name sections, so the dropdown deep-links straight
  // to the relevant one instead of the old two-tab guess.
  const [settingsSection, setSettingsSection] = useState(
    () => settingsSectionFromUrl() || "profiles",
  );
  // Mounted from the first open onwards, never unmounted (see loadSettingsModal).
  const [settingsMounted, setSettingsMounted] = useState(settingsOpen);
  const openSettings = (sectionKey = "profiles") => {
    setOpen(false); setSettingsSection(sectionKey); setSettingsOpen(true);
    setSettingsMounted(true);
  };
  // Until the modal is mounted its own "drop ?settings while closed" effect
  // cannot run; do the same here so an unknown ?settings=… does not linger.
  useEffect(() => {
    if (!settingsMounted) clearStaleSettingsParam();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [modalError, setModalError] = useState("");
  const [modalLoading, setModalLoading] = useState(false);
  // A failed PIN-free select (e.g. the profile was deleted server-side) used
  // to fail completely silently: handleSelectProfile closes the dropdown
  // before doSelect's catch runs, and modalError only ever rendered inside
  // the three PIN/password modals — none of which mount for this path. This
  // toast is anchored to .ps-root so it shows regardless of open/modal state.
  const [selectError, setSelectError] = useState("");
  useEffect(() => {
    if (!selectError) return;
    const t = setTimeout(() => setSelectError(""), 5000);
    return () => clearTimeout(t);
  }, [selectError]);
  const ref = useRef(null);
  const triggerRef = useRef(null);

  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Esc closes the panel and returns focus to the trigger (outside-click
  // already lands focus naturally on whatever was clicked).
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") { setOpen(false); triggerRef.current?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const closeAll = () => { setOpen(false); setPinTarget(null); setForgotTarget(null); setShowPinModal(false); setModalError(""); };

  // Forgot PIN → reset with the account password (no old PIN), then switch in.
  const doResetPin = async (newPin, password) => {
    setModalLoading(true); setModalError("");
    try {
      await setProfilePin(forgotTarget.id, newPin, password);
      const id = forgotTarget.id;
      setForgotTarget(null);
      await doSelect(id, newPin);
    } catch (err) {
      setModalError(err.message || "Could not reset PIN.");
    } finally { setModalLoading(false); }
  };

  const handleSelectProfile = (p) => {
    setOpen(false);
    if (p.requires_pin) { setModalError(""); setPinTarget(p); }
    else { setSelectError(""); doSelect(p.id, "", { silent: true }); }
  };
  const doSelect = async (id, pin, { silent } = {}) => {
    setModalLoading(true); setModalError("");
    try {
      await selectProfile(id, pin || undefined);
      closeAll();
      if (learnUrl && isTeacherContext) window.location.href = learnUrl;
    } catch (err) {
      const message = err.message || "Wrong PIN.";
      // silent (no PIN/password modal mounted to show modalError in) → surface
      // it as the standalone toast instead of dropping it on the floor.
      if (silent) setSelectError(message);
      else setModalError(message);
    }
    finally { setModalLoading(false); }
  };

  // Destination after a successful track switch: resolve `dest` against the
  // teacher app origin (teachUrl), falling back to teachUrl itself.
  const destUrl = (dest) => {
    const base = teachUrl || "";
    if (!dest) return base;
    const origin = base ? new URL(base, window.location.href).origin : "";
    return origin + dest;
  };

  const [pendingTrack, setPendingTrack] = useState(null);
  const [pendingDest,  setPendingDest]  = useState("");

  // Entry point for a track button. While already teaching we flip tracks
  // directly. From a non-teaching context we attempt entry with no PIN first
  // and only prompt if the server says one is set — so the overwhelming
  // majority of teachers, who have no PIN, go straight through with no modal
  // and no extra round trip. Previously this always opened a password modal.
  const goToTrack = (track, dest) => {
    setOpen(false); setModalError("");
    if (isTeacherContext) { doSwitchTrack(track, dest); return; }
    setPendingTrack(track); setPendingDest(dest);
    doEnterTeacher("", { track, dest, silent: true });
  };

  const doSwitchTrack = async (track, dest) => {
    try {
      const res = await switchTrack(track);
      if (res.ok) { closeAll(); window.location.href = destUrl(dest); }
    } catch { /* already-teaching flip failed (rare race) — leave view as-is */ }
  };

  // `silent` marks the no-PIN first attempt: a `bad_pin` answer there is not an
  // error the user should see, it is simply how we discover a PIN exists. Any
  // OTHER failure still has to surface, and there is no modal mounted yet to
  // show it in — hence the alert-free fallbacks below open the modal so the
  // message has somewhere to land.
  const doEnterTeacher = async (pin, opts = {}) => {
    const track  = opts.track ?? pendingTrack;
    const dest   = opts.dest  ?? pendingDest;
    const silent = !!opts.silent;

    setModalLoading(true);
    if (!silent) setModalError("");
    try {
      const result = await enterTeacherMode(pin, track || undefined);
      if (result.ok) { closeAll(); window.location.href = destUrl(dest); return; }

      if (result.badPin) {
        // Expected on the silent probe — this account has a PIN. Ask for it.
        setShowPinModal(true);
        setModalError(silent ? "" : "Incorrect PIN.");
        return;
      }
      if (result.needsSignup) {
        closeAll();
        // `teacherSignupUrl` now points at /become-a-teacher, which is an
        // ordinary authenticated page — so none of the old ?add_track=
        // machinery is needed. That parameter existed purely to bypass
        // App.jsx's "signup is for logged-out visitors" guard, because adding
        // a track meant re-entering SIGNUP while already signed in. It does
        // not any more, and passing ?track= is only a convenience hint.
        if (teacherSignupUrl) {
          const sep = teacherSignupUrl.includes("?") ? "&" : "?";
          window.location.href = track
            ? `${teacherSignupUrl}${sep}track=${track}`
            : teacherSignupUrl;
        }
        return;
      }
      // These three can now arrive on the silent probe, before any modal is
      // mounted. Open it so the explanation is visible instead of the click
      // appearing to do nothing.
      if (result.notApproved)  { setShowPinModal(true); setModalError("Your teacher account is awaiting admin approval."); return; }
      if (result.trackPending) { setShowPinModal(true); setModalError("This track is awaiting approval — you'll get access once it's reviewed."); return; }
      if (result.trackLocked)  { setShowPinModal(true); setModalError("This track isn't enabled on your account yet. Apply from Settings → Teacher identity."); return; }
    } catch (err) {
      setShowPinModal(true);
      setModalError(err.message || "Couldn't open your teaching dashboard.");
    } finally { setModalLoading(false); }
  };

  const accountName  = activeProfile?.display_name || user?.username || "Account";
  const accountEmail = user?.email || "";
  const activeTrackKey = teacherInfo?.active_track || null;
  const activeTrackDef = isTeacherContext ? trackByKey(activeTrackKey) : null;
  const TeacherIcon  = activeTrackDef?.Icon || PiGraduationCap;
  const headerName   = isTeacherContext ? trackLabel(activeTrackKey) : accountName;
  const subFor = (p) => (p.relationship === "DEPENDENT" ? "Child profile" : "Primary");

  // Context accent (drives trigger + header chip + active pill color).
  const ctxAccent = activeTrackDef?.accent || LEARN_ACCENT;
  const ctxTint   = activeTrackDef?.tint   || LEARN_TINT;
  const ctxChip   = activeTrackDef?.role   || "Learner";

  // Tracks worth showing: the ones the account actually holds (approved or in
  // review). Locked tracks are hidden — the account can apply from Settings.
  const tracks = teacherInfo?.tracks || {};
  const heldTracks = teacherInfo
    ? TRACKS.filter((t) => tracks[t.key] === "approved" || tracks[t.key] === "pending")
    : [];
  const noTracks = heldTracks.length === 0;

  // "Learn" pill: jump back to the active (or default) learner profile. A no-op
  // while already learning — just closes the panel like any other pill tap.
  const clickLearnPill = () => {
    if (!isTeacherContext) { setOpen(false); return; }
    const fallback = profiles.find((p) => p.is_default) || profiles[0];
    const target = activeProfile || fallback;
    if (target) handleSelectProfile(target);
    else setOpen(false);
  };

  // Track pill: switches straight in when approved and not already active.
  // Pending tracks have nothing to do yet (badge in the list below explains
  // why) — same "wait for approval" rule the track-list rows already use.
  const clickTrackPill = (t) => {
    const status = tracks[t.key];
    const active = isTeacherContext && activeTrackKey === t.key;
    if (active) { setOpen(false); return; }
    if (status === "approved") goToTrack(t.key, t.dest);
    else setOpen(false);
  };

  return (
    <>
      <div className={`ps-root${compact ? " ps-root--compact" : ""}`} ref={ref}>
        <button
          ref={triggerRef}
          className={`ps-trigger ${open ? "ps-trigger--open" : ""}`}
          onClick={() => { if (!open) loadSettingsModal(); setOpen((v) => !v); }}
          aria-haspopup="menu" aria-expanded={open} title="Account & profiles"
          data-tour="header.profile-switcher"
        >
          <span className="ps-av ps-av--initials ps-trigger__av" style={{ background: ctxTint, color: ctxAccent }}>
            {isTeacherContext ? <TeacherIcon aria-hidden="true" /> : initials(accountName)}
          </span>
          <span className="ps-trigger__txt">
            <span className="ps-trigger__nm">{headerName}</span>
            <span className="ps-trigger__chip" style={{ color: ctxAccent }}>{ctxChip}</span>
          </span>
          <RiArrowDownSLine className="ps-trigger__chevron" />
        </button>

        {selectError && (
          <div className="ps-select-toast" role="alert">{selectError}</div>
        )}

        {open && (
          <div className="ps-prof ps-scroll" role="menu">
            <div className="ps-prof-head">
              <span className="ps-prof-head__av" style={{ background: ctxAccent }}>
                {isTeacherContext ? <TeacherIcon aria-hidden="true" /> : initials(accountName)}
              </span>
              <div className="ps-prof-head__txt">
                <div className="ps-prof-head__nm">{headerName}</div>
                {accountEmail && <div className="ps-prof-head__em">{accountEmail}</div>}
              </div>
              <span className="ps-prof-head__chip" style={{ background: ctxTint, color: ctxAccent }}>{ctxChip}</span>
            </div>

            {!noTracks && (
              <div className="ps-pills">
                <button
                  className={`ps-pill ${!isTeacherContext ? "ps-pill--active" : ""}`}
                  style={!isTeacherContext ? { borderColor: LEARN_ACCENT, background: LEARN_TINT, color: LEARN_ACCENT } : undefined}
                  onClick={clickLearnPill}
                >
                  <span className="ps-pill__icon"><FiBookOpen aria-hidden="true" /></span>
                  <span className="ps-pill__lbl">Learn</span>
                </button>
                {heldTracks.map((t) => {
                  const active = isTeacherContext && activeTrackKey === t.key;
                  return (
                    <button
                      key={t.key}
                      className={`ps-pill ${active ? "ps-pill--active" : ""}`}
                      style={active ? { borderColor: t.accent, background: t.tint, color: t.accent } : undefined}
                      onClick={() => clickTrackPill(t)}
                    >
                      <span className="ps-pill__icon"><t.Icon aria-hidden="true" /></span>
                      <span className="ps-pill__lbl">{t.role}</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="ps-prof-sec">Switch profile · same email</div>
            {profiles.map((p) => {
              const active = !isTeacherContext && activeProfile?.id === p.id;
              return (
                <button key={p.id} className={`ps-prof-item ${active ? "active" : ""}`}
                  onClick={() => handleSelectProfile(p)} role="menuitem">
                  <Avatar profile={p} size={30} />
                  <div className="ps-prof-item__txt">
                    <div className="ps-prof-item__nm">{p.display_name}</div>
                    <div className="ps-prof-item__sub">{subFor(p)}</div>
                  </div>
                  {p.requires_pin && <RiLockLine className="ps-prof-item__lock" />}
                  {active && <span className="ps-prof-item__tick"><RiCheckLine /></span>}
                </button>
              );
            })}

            {!noTracks && (
              <>
                <div className="ps-prof-sec ps-prof-sec--divider">Teaching tracks</div>
                {heldTracks.map((t) => {
                  const status  = tracks[t.key];            // "approved" | "pending"
                  const active  = isTeacherContext && activeTrackKey === t.key;
                  const pending = status === "pending";
                  const disabled = active || pending;        // not a switch target
                  const badgeLabel = active ? "Active" : pending ? "Under review" : "Approved";
                  const badgeClass = active ? "ps-badge--active" : pending ? "ps-badge--pending" : "ps-badge--approved";
                  return (
                    <button
                      key={t.key}
                      className={`ps-prof-item ${active ? "active" : ""}`}
                      onClick={disabled ? undefined : () => goToTrack(t.key, t.dest)}
                      disabled={disabled}
                      role="menuitem"
                    >
                      <span className="ps-prof-item__av ps-prof-item__av--tile" style={{ background: t.tint, color: t.accent }}>
                        <t.Icon aria-hidden="true" />
                      </span>
                      <div className="ps-prof-item__txt">
                        <div className="ps-prof-item__nm">{t.label}</div>
                        <div className="ps-prof-item__sub">
                          {active ? "Current track"
                            : pending ? `${t.role} · awaiting approval`
                            : t.role}
                        </div>
                      </div>
                      <span className={`ps-badge ${badgeClass}`}>{badgeLabel}</span>
                    </button>
                  );
                })}
              </>
            )}
            {noTracks && (
              <div className="ps-empty-tracks">
                <div className="ps-empty-tracks__icon"><PiGraduationCap aria-hidden="true" /></div>
                <div className="ps-empty-tracks__title">No teaching tracks yet</div>
                <p className="ps-empty-tracks__body">
                  Teach academic classes as <b>Faculty</b> or run skill sessions as an <b>Expert</b> — all under this account.
                </p>
                <button className="ps-empty-tracks__cta" onClick={() => openSettings("teacher")}>
                  <RiAddLine /> Become a teacher
                </button>
              </div>
            )}

            {quickActions.length > 0 && (
              <>
                <div className="ps-prof-sec ps-prof-sec--divider">Quick actions</div>
                <div className="ps-qa-grid">
                  {quickActions.map((qa, i) => (
                    <button key={i} className="ps-qa" onClick={() => { setOpen(false); qa.onClick(); }}>
                      <span className="ps-qa__icon">{qa.icon}</span>
                      <span className="ps-qa__lbl">{qa.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="ps-prof-menu">
              <button className="ps-mi" onClick={() => openSettings("profiles")} role="menuitem">
                <RiGroupLine /> Manage profiles
              </button>
              <button className="ps-mi" onClick={() => openSettings("security")} role="menuitem">
                <RiSettings3Line /> Account settings
              </button>
              {tour.state && (
                <button className="ps-mi" onClick={() => { setOpen(false); tour.openHelp(); }} role="menuitem" data-tour="header.help-tours">
                  <RiQuestionLine /> Help &amp; tours
                </button>
              )}
              <button className="ps-mi ps-mi--logout" onClick={() => { onBeforeLogout?.(); logout(); }} role="menuitem">
                <RiLogoutBoxRLine /> Log out
              </button>
            </div>
          </div>
        )}
      </div>

      {pinTarget && (
        <PinModal profile={pinTarget}
          onConfirm={(pin) => doSelect(pinTarget.id, pin)}
          onForgot={() => { const t = pinTarget; setPinTarget(null); setModalError(""); setForgotTarget(t); }}
          onCancel={() => { setPinTarget(null); setModalError(""); }}
          loading={modalLoading} error={modalError} />
      )}
      {forgotTarget && (
        <ResetPinModal profile={forgotTarget}
          onConfirm={doResetPin}
          onCancel={() => { setForgotTarget(null); setModalError(""); }}
          loading={modalLoading} error={modalError} />
      )}
      {showPinModal && (
        <TeacherPinModal
          title={`Switch to ${trackLabel(pendingTrack)}`}
          onConfirm={(pin) => doEnterTeacher(pin)}
          onCancel={() => { setShowPinModal(false); setModalError(""); }}
          loading={modalLoading} error={modalError} />
      )}

      {settingsMounted && (
        <Suspense fallback={null}>
          <SettingsModal open={settingsOpen} section={settingsSection}
            onClose={() => setSettingsOpen(false)}
            teacherSignupUrl={teacherSignupUrl} teachUrl={teachUrl}
            onManageTrack={(track, dest) => { setSettingsOpen(false); goToTrack(track, dest); }} />
        </Suspense>
      )}
    </>
  );
}
