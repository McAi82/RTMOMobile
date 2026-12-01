// rtmo-mobile/src/types/api.ts
//
// Shared API types used across screens and services.

export type UserRole = "admin" | "staff" | "enforcer";

export interface User {
  user_id: number;
  email: string;
  firstname: string;
  lastname: string;
  role: UserRole;
  has_web_access: boolean;
  has_mobile_access: boolean;
  profile_image_url: string | null;
  has_face_registered: boolean;
  face_encoding?: number[] | null;
}

export interface LoginResponse {
  message: string;
  user: User;
  token: string;
  token_type: string;
}

export interface TicketViolationType {
  violation_id: number;
  violation_code?: string;
  violation_name: string;
  description?: string;
  fine_amount: number;
  demerit_points?: number;
  category?: string;
}

export interface TicketViolation {
  ticket_violation_id?: number;
  ticket_id?: number;
  violation_id: number;
  fine_amount: number;
  demerit_points?: number;
  violation_type?: TicketViolationType;
  // Some offline payloads flatten these directly:
  name?: string;
  violation_name?: string;
  fine?: number;
}

export interface Violator {
  violator_id: number | string;
  local_id?: string;
  isOffline?: boolean;
  isCached?: boolean;
  firstname: string;
  middlename?: string | null;
  lastname: string;
  suffix?: string | null;
  license: string;
  expiry: string;
  birthday: string;
  gender?: string;
  nationality?: string;
  height?: string;
  weight?: string;
  prof_non_prof?: string;
  restriction?: string;
  email?: string | null;
  contact_number?: string | null;
  address?: string | null;
  profile_photo?: string | null;

  court_status?: "on_court" | "pending_court" | "cleared" | null;
  next_deadline?: string | null;
  overdue_count?: number | null;
}

export interface Vehicle {
  vehicle_id: number | string;
  local_id?: string;
  isOffline?: boolean;
  isCached?: boolean;
  platenumber: string;
  owner: string;
  address?: string;
  make?: string;
  model?: string;
  color?: string;
  marking?: string;
}

export interface Ticket {
  ticket_id: number | string;
  local_id?: string;
  ticket_number: string | null;
  violator_id?: number | string;
  vehicle_id?: number | string;
  enforcer_id?: number;
  location?: string;
  latitude?: number | null;
  longitude?: number | null;
  violation_datetime?: string;
  remarks?: string | null;
  status?:
    | "issued"
    | "paid"
    | "dismissed"
    | "partial_paid"
    | "pending";
  qr_code?: string | null;
  qr_code_url?: string | null;
  total_fine?: number;
  violator?: Violator;
  vehicle?: Vehicle;
  enforcer?: User;
  violations?: TicketViolation[];
  // Offline payload fields:
  violator_name?: string;
  plate_number?: string;
  enforcer_name?: string;
  violation_names?: string[];
  violation_ids?: number[];
  is_offline?: boolean;
  sync_status?: SyncStatus;
}

export interface Attendance {
  attendance_id: number;
  enforcer_id: number;
  date: string;
  time_in?: string | null;
  time_out?: string | null;
  time_in_photo?: string | null;
  time_out_photo?: string | null;
  time_in_location?: string | null;
  time_out_location?: string | null;
  time_in_photo_url?: string | null;
  time_out_photo_url?: string | null;
  status?: "present" | "absent" | "late" | "on_leave" | "half_day";
  late_minutes?: number;
  overtime_minutes?: number;
  enforcer?: User;
}

export interface ViolationType {
  violation_id: number;
  violation_code?: string;
  violation_name: string;
  description?: string;
  fine_amount: number;
  demerit_points?: number;
  category?: string;
}

export interface Schedule {
  schedule_id: number;
  enforcer_id: number;
  duty_location_id?: number | null;
  schedule_date: string;
  start_time: string;
  end_time: string;
  shift_type?: string;
  duties?: string;
  status: "scheduled" | "in_progress" | "completed" | "cancelled";
  notes?: string;
  duty_location?: {
    id: number;
    name: string;
    address?: string;
    latitude: number;
    longitude: number;
    radius?: number;
  };
  enforcer?: User;
}

export type SyncStatus = "pending" | "syncing" | "synced" | "failed";