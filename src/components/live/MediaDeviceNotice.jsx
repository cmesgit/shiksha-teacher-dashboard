import React from "react";

/* A non-blocking notice for a microphone/camera that could not start (see mediaDeviceError.js).
 * It sits over the top of the room and can be dismissed; the session carries on underneath. */
export default function MediaDeviceNotice({ message, onDismiss }) {
  if (!message) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "fixed", top: 12, left: "50%", transform: "translateX(-50%)",
        zIndex: 60, maxWidth: "min(560px, calc(100vw - 24px))",
        display: "flex", alignItems: "flex-start", gap: 12,
        background: "#fffbeb", color: "#78350f", border: "1px solid #fcd34d",
        borderRadius: 10, padding: "10px 14px", fontSize: 13, lineHeight: 1.45,
        boxShadow: "0 6px 20px rgba(0,0,0,0.18)",
      }}
    >
      <span aria-hidden="true" style={{ fontWeight: 700 }}>!</span>
      <span style={{ flex: 1 }}>{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        style={{ background: "none", border: "none", color: "#78350f", cursor: "pointer", fontWeight: 600, fontSize: 13 }}
      >
        Dismiss
      </button>
    </div>
  );
}
