// PLACEMENT: src/api/counselorService.js   (NEW FILE — teacher dashboard app)
//
// Counselor-console slice of the counseling API (/api/counseling/).
// Everything here requires an APPROVED CounselorProfile except apply/me.

import api from "../shared/apiClient";

// onboarding / profile
export async function applyCounselor(payload) {
  return (await api.post("/counseling/counselor/apply/", payload)).data;
}
export async function getMe() {
  return (await api.get("/counseling/counselor/me/")).data; // 404 = no profile yet
}
export async function updateMe(payload) {
  return (await api.put("/counseling/counselor/me/", payload)).data;
}
// rejected → pending. Its own endpoint because `status` is read-only on the
// profile serializer (so nobody can approve themselves with a PUT), which
// left a rejected applicant able to edit forever and never re-enter the
// admin queue. Refuses every other transition — suspended especially.
export async function reapplyCounselor() {
  return (await api.post("/counseling/counselor/reapply/")).data;
}
export async function getSpecializations() {
  return (await api.get("/counseling/specializations/")).data;
}

// availability
export async function getAvailability() {
  return (await api.get("/counseling/counselor/availability/")).data;
}
export async function addAvailability(slot) {
  // {weekday: 0-6, start_time: "09:00", end_time: "12:00"}
  return (await api.post("/counseling/counselor/availability/", slot)).data;
}
export async function deleteAvailability(id) {
  return (await api.delete(`/counseling/counselor/availability/${id}/`)).data;
}

// sessions
// Whole days away (inclusive). Response rows carry `clashes`: sessions still
// booked inside the range — they are NOT cancelled for you.
export async function getTimeOff() {
  return (await api.get("/counseling/counselor/time-off/")).data; // {results}
}
export async function addTimeOff(payload) {
  return (await api.post("/counseling/counselor/time-off/", payload)).data;
}
export async function deleteTimeOff(id) {
  return (await api.delete(`/counseling/counselor/time-off/${id}/`)).data;
}
// Your own open slots (works even while you're unlisted) — for rescheduling.
export async function getOwnSlots(days = 21) {
  return (await api.get("/counseling/counselor/slots/", { params: { days } })).data;
}
export async function rescheduleAppointment(appointmentId, scheduled_at, reason = "") {
  return (await api.patch(`/counseling/counselor/appointments/${appointmentId}/reschedule/`,
    { scheduled_at, reason })).data;
}

export async function getAppointments(params = {}) {
  return (await api.get("/counseling/counselor/appointments/", { params })).data;
}
export async function getStudentFile(appointmentId) {
  return (await api.get(`/counseling/counselor/appointments/${appointmentId}/student/`)).data;
}
export async function setMeetingLink(appointmentId, meeting_link) {
  return (await api.post(`/counseling/counselor/appointments/${appointmentId}/meeting-link/`, { meeting_link })).data;
}
export async function completeAppointment(appointmentId, noShow = false) {
  return (await api.post(`/counseling/counselor/appointments/${appointmentId}/complete/`, { no_show: noShow })).data;
}
export async function cancelAppointment(appointmentId, reason = "") {
  return (await api.post(`/counseling/appointments/${appointmentId}/cancel/`, { reason })).data;
}

// notes & report
export async function getNotes(appointmentId) {
  return (await api.get(`/counseling/counselor/appointments/${appointmentId}/notes/`)).data;
}
export async function getNotesIndex() {
  return (await api.get("/counseling/counselor/notes/")).data;
}
export async function addNote(appointmentId, content) {
  return (await api.post(`/counseling/counselor/appointments/${appointmentId}/notes/`, { content })).data;
}
export async function getReport(appointmentId) {
  return (await api.get(`/counseling/counselor/appointments/${appointmentId}/report/`)).data; // 404 = none yet
}
export async function saveReport(appointmentId, payload, publish = false) {
  return (await api.put(`/counseling/counselor/appointments/${appointmentId}/report/`,
    publish ? { ...payload, publish: true } : payload)).data;
}

// ── Booking requests + reviews (workflow §11) ───────────────────────────

export async function actOnRequest(appointmentId, action, reason = "") {
  // action: "approve" | "decline". Decline requires a reason server-side.
  return (await api.post(
    `/counseling/counselor/appointments/${appointmentId}/${action}/request/`,
    action === "decline" ? { reason } : {},
  )).data;
}

export async function getCounselorReviews(counselorId) {
  return (await api.get(`/counseling/counselors/${counselorId}/reviews/`)).data;
}

export async function getCounselorUnreadCount() {
  const { data } = await api.get("/notifications/", {
    params: { role: "COUNSELOR", verb_prefix: "counseling.", unread: 1, page_size: 1 },
  });
  return data.count || 0;
}

// ── In-app room + messages (decisions D1, D2) ───────────────────────────

export async function joinCounsellingRoom(appointmentId) {
  // 403 with a readable `detail` outside the join window — show it as-is.
  return (await api.post(`/counseling/counselor/appointments/${appointmentId}/join/`)).data;
}
export async function getCaseMessages(appointmentId) {
  return (await api.get(`/counseling/counselor/appointments/${appointmentId}/messages/`)).data;
}
export async function sendCaseMessage(appointmentId, body) {
  return (await api.post(`/counseling/counselor/appointments/${appointmentId}/messages/`, { body })).data;
}
