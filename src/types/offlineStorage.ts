// rtmo-mobile/src/types/offlineStorage.ts

import type { PendingAttendance, PendingTicket } from "./offline";

export interface AttendanceDraft {
  type: "in" | "out";
  image_path: string;
  location: string | null;
  timestamp?: string;
  enforcer_id?: number;
  enforcer_name?: string;
  face_verified?: number;
  face_confidence?: number;
}

export interface TicketDraft {
  local_id?: string;
  ticket_number?: string | null;
  violator_id: number | string;
  vehicle_id: number | string;
  violation_ids: number[];
  violation_names?: string[];
  location: string;
  latitude?: number | null;
  longitude?: number | null;
  violation_datetime: string;
  remarks?: string;
  total_fine?: number;
  violator_name?: string;
  plate_number?: string;
  enforcer_id?: number;
  enforcer_name?: string;
  is_offline?: boolean;
}

export type PendingAttendanceRow = PendingAttendance;
export type PendingTicketRow = PendingTicket;
