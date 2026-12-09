// /teacher/counsellor/room/:id — full-screen counselling room, outside the
// console chrome like the other live rooms (decision D1). The shared
// component is identical to the student app's copy.

import { useCallback } from "react";
import { useNavigate, useParams } from "react-router-dom";
import CounsellingRoom from "../../components/live/CounsellingRoom";
import { joinCounsellingRoom } from "../../api/counselorService";

export default function CounselorRoomPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const join = useCallback(() => joinCounsellingRoom(id), [id]);
  return (
    <CounsellingRoom
      join={join}
      title="Counselling session"
      onLeave={() => navigate(`/teacher/counsellor/appointments/${id}`)}
    />
  );
}
