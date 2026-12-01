// rtmo-mobile/src/types/offline.ts
//
// Types for rows stored in the offline SQLite database.

import type { SyncStatus } from "./api";

export interface PendingAttendance {
  local_id: string;
  type: "in" | "out";
  image_path: string;
  location: string | null;
  timestamp: string;
  enforcer_id: number | null;
  enforcer_name: string | null;
  face_verified: number; // 0 | 1
  face_confidence: number;
  sync_status: SyncStatus;
  sync_attempts: number;
  last_sync_error: string | null;
  server_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface PendingTicket {
  local_id: string;
  ticket_number: string | null;
  violator_id: number | string | null;
  vehicle_id: number | string | null;
  violation_ids: number[];
  violation_names: string[];
  location: string | null;
  latitude: number | null;
  longitude: number | null;
  violation_datetime: string | null;
  remarks: string | null;
  total_fine: number;
  violator_name: string | null;
  plate_number: string | null;
  enforcer_id: number | null;
  enforcer_name: string | null;
  is_offline: boolean;
  sync_status: SyncStatus;
  sync_attempts: number;
  last_sync_error: string | null;
  server_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface PendingViolator {
  local_id: string;
  firstname: string;
  middlename: string | null;
  lastname: string;
  license: string;
  expiry: string | null;
  birthday: string | null;
  gender: string | null;
  nationality: string | null;
  height: string | null;
  weight: string | null;
  prof_non_prof: string | null;
  restriction: string | null;
  email: string | null;
  contact_number: string | null;
  address: string | null;
  profile_photo_local: string | null;
  profile_photo_base64: string | null;
  sync_status: SyncStatus;
  sync_attempts: number;
  last_sync_error: string | null;
  server_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface PendingVehicle {
  local_id: string;
  platenumber: string;
  owner: string;
  address: string | null;
  make: string | null;
  model: string | null;
  color: string | null;
  marking: string | null;
  sync_status: SyncStatus;
  sync_attempts: number;
  last_sync_error: string | null;
  server_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface SyncLogEntry {
  id: number;
  entity_type: "attendance" | "ticket" | "violator" | "vehicle";
  entity_local_id: string;
  status: "success" | "failed" | "skipped";
  message: string | null;
  attempted_at: string;
}

export interface DatabaseStats {
  attendance: { total: number; pending: number; failed: number };
  tickets: { total: number; pending: number; failed: number };
  violators: { total: number; pending: number; failed: number };
  vehicles: { total: number; pending: number; failed: number };
  cache: {
  violations: number;
  violators: number;
  vehicles: number;
  dutyLocations: number;
  schedules: number;
  tickets: number;
  attendance: number;
};
  syncLog: number;
}