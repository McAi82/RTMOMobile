// rtmo-mobile/src/db/queries.ts
import * as SQLite from "expo-sqlite";
import { getDb, initDatabase } from "./database";
import type {
  PendingAttendance,
  PendingTicket,
  PendingViolator,
  PendingVehicle,
  SyncLogEntry,
  DatabaseStats,
} from "../types/offline";
import type { SyncStatus } from "../types/api";

const now = (): string => new Date().toISOString();

function safeJSON<T>(value: string | null, fallback: T): T {
  if (value == null) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function stringifyJSON(value: unknown): string | null {
  if (value == null) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

const ensureReady = async (): Promise<void> => {
  await initDatabase();
};

// ===========================================================================
// PENDING ATTENDANCE
// ===========================================================================

export async function insertPendingAttendance(
  record: Partial<PendingAttendance> & {
    type: "in" | "out";
    image_path: string;
  },
): Promise<string> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  const local_id =
    record.local_id ||
    `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  await db.runAsync(
    `INSERT OR REPLACE INTO pending_attendance
      (local_id, type, image_path, location, timestamp, enforcer_id, enforcer_name,
       face_verified, face_confidence, sync_status, sync_attempts, last_sync_error,
       server_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      local_id,
      record.type,
      record.image_path,
      record.location ?? null,
      record.timestamp ?? ts,
      record.enforcer_id ?? null,
      record.enforcer_name ?? null,
      record.face_verified ? 1 : 0,
      record.face_confidence ?? 0,
      record.sync_status ?? "pending",
      record.sync_attempts ?? 0,
      record.last_sync_error ?? null,
      record.server_id ?? null,
      record.created_at ?? ts,
      ts,
    ],
  );

  return local_id;
}

export async function getPendingAttendance(
  status: SyncStatus | "all" = "pending",
): Promise<PendingAttendance[]> {
  await ensureReady();
  const db = await getDb();
  if (status === "all") {
    return db.getAllAsync<PendingAttendance>(
      `SELECT * FROM pending_attendance ORDER BY created_at ASC`,
    );
  }
  return db.getAllAsync<PendingAttendance>(
    `SELECT * FROM pending_attendance WHERE sync_status = ? ORDER BY created_at ASC`,
    [status],
  );
}

export async function getAttendanceById(
  local_id: string,
): Promise<PendingAttendance | null> {
  await ensureReady();
  const db = await getDb();
  return db.getFirstAsync<PendingAttendance>(
    `SELECT * FROM pending_attendance WHERE local_id = ?`,
    [local_id],
  );
}

export async function updateAttendanceSyncStatus(
  local_id: string,
  status: SyncStatus,
  {
    error = null,
    serverId = null,
  }: { error?: string | null; serverId?: number | null } = {},
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(
    `UPDATE pending_attendance
     SET sync_status = ?,
         sync_attempts = sync_attempts + 1,
         last_sync_error = ?,
         server_id = COALESCE(?, server_id),
         updated_at = ?
     WHERE local_id = ?`,
    [status, error, serverId, now(), local_id],
  );
}

export async function deletePendingAttendance(local_id: string): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM pending_attendance WHERE local_id = ?`, [
    local_id,
  ]);
}

export async function clearAllPendingAttendance(): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM pending_attendance`);
}

export async function getAttendanceCount(
  status: SyncStatus | null = null,
): Promise<number> {
  await ensureReady();
  const db = await getDb();
  if (status) {
    const row = await db.getFirstAsync<{ c: number }>(
      `SELECT COUNT(*) AS c FROM pending_attendance WHERE sync_status = ?`,
      [status],
    );
    return row?.c ?? 0;
  }
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM pending_attendance`,
  );
  return row?.c ?? 0;
}

// ===========================================================================
// PENDING TICKETS
// ===========================================================================

export async function insertPendingTicket(
  ticket: Partial<PendingTicket> & {
    violator_id?: number | string | null;
    vehicle_id?: number | string | null;
    violation_ids?: number[];
  },
): Promise<string> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  const local_id =
    ticket.local_id ||
    `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  await db.runAsync(
    `INSERT OR REPLACE INTO pending_tickets
      (local_id, ticket_number, violator_id, vehicle_id, violation_ids,
       violation_names, location, latitude, longitude, violation_datetime,
       remarks, total_fine, violator_name, plate_number, enforcer_id,
       enforcer_name, is_offline, sync_status, sync_attempts, last_sync_error,
       server_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      local_id,
      ticket.ticket_number ?? null,
      ticket.violator_id ?? null,
      ticket.vehicle_id ?? null,
      stringifyJSON(ticket.violation_ids || []),
      stringifyJSON(ticket.violation_names || []),
      ticket.location ?? null,
      ticket.latitude ?? null,
      ticket.longitude ?? null,
      ticket.violation_datetime ?? null,
      ticket.remarks ?? null,
      ticket.total_fine ?? 0,
      ticket.violator_name ?? null,
      ticket.plate_number ?? null,
      ticket.enforcer_id ?? null,
      ticket.enforcer_name ?? null,
      ticket.is_offline ? 1 : 0,
      ticket.sync_status ?? "pending",
      ticket.sync_attempts ?? 0,
      ticket.last_sync_error ?? null,
      ticket.server_id ?? null,
      ticket.created_at ?? ts,
      ts,
    ],
  );

  return local_id;
}

export async function getPendingTickets(
  status: SyncStatus | "all" = "pending",
): Promise<PendingTicket[]> {
  await ensureReady();
  const db = await getDb();

  let rows: any[];
  if (status === "all") {
    rows = await db.getAllAsync(
      `SELECT * FROM pending_tickets ORDER BY created_at DESC`,
    );
  } else {
    rows = await db.getAllAsync(
      `SELECT * FROM pending_tickets WHERE sync_status = ? ORDER BY created_at DESC`,
      [status],
    );
  }

  return rows.map((r: any) => ({
    ...r,
    violation_ids: safeJSON<number[]>(r.violation_ids, []),
    violation_names: safeJSON<string[]>(r.violation_names, []),
    is_offline: !!r.is_offline,
  }));
}

export async function getTicketById(
  local_id: string,
): Promise<PendingTicket | null> {
  await ensureReady();
  const db = await getDb();

  const row: any = await db.getFirstAsync(
    `SELECT * FROM pending_tickets WHERE local_id = ?`,
    [local_id],
  );

  if (!row) return null;

  return {
    ...row,
    violation_ids: safeJSON<number[]>(row.violation_ids, []),
    violation_names: safeJSON<string[]>(row.violation_names, []),
    is_offline: !!row.is_offline,
  };
}

export async function updateTicketSyncStatus(
  local_id: string,
  status: SyncStatus,
  {
    error = null,
    serverId = null,
  }: { error?: string | null; serverId?: number | null } = {},
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(
    `UPDATE pending_tickets
     SET sync_status = ?,
         sync_attempts = sync_attempts + 1,
         last_sync_error = ?,
         server_id = COALESCE(?, server_id),
         updated_at = ?
     WHERE local_id = ?`,
    [status, error, serverId, now(), local_id],
  );
}

export async function updateTicketNumber(
  local_id: string,
  ticket_number: string | null,
): Promise<void> {
  if (!ticket_number) return;
  await ensureReady();
  const db = await getDb();
  await db.runAsync(
    `UPDATE pending_tickets
     SET ticket_number = ?, updated_at = ?
     WHERE local_id = ?`,
    [ticket_number, now(), local_id],
  );
}

export async function deletePendingTicket(local_id: string): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM pending_tickets WHERE local_id = ?`, [
    local_id,
  ]);
}

export async function clearAllPendingTickets(): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM pending_tickets`);
}

export async function getTicketCount(
  status: SyncStatus | null = null,
): Promise<number> {
  await ensureReady();
  const db = await getDb();
  if (status) {
    const row = await db.getFirstAsync<{ c: number }>(
      `SELECT COUNT(*) AS c FROM pending_tickets WHERE sync_status = ?`,
      [status],
    );
    return row?.c ?? 0;
  }
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM pending_tickets`,
  );
  return row?.c ?? 0;
}

// ===========================================================================
// PENDING VIOLATORS
// ===========================================================================

export async function insertPendingViolator(
  violator: Partial<PendingViolator> & {
    firstname: string;
    lastname: string;
    license: string;
  },
): Promise<string> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  const local_id =
    violator.local_id ||
    `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  await db.runAsync(
    `INSERT OR REPLACE INTO pending_violators
      (local_id, firstname, middlename, lastname, license, expiry, birthday,
       gender, nationality, height, weight, prof_non_prof, restriction,
       email, contact_number, address,
       profile_photo_local, profile_photo_base64, sync_status, sync_attempts,
       last_sync_error, server_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      local_id,
      violator.firstname,
      violator.middlename ?? null,
      violator.lastname,
      violator.license,
      violator.expiry ?? null,
      violator.birthday ?? null,
      violator.gender ?? null,
      violator.nationality ?? null,
      violator.height ?? null,
      violator.weight ?? null,
      violator.prof_non_prof ?? null,
      violator.restriction ?? null,
      violator.email ?? null,
      violator.contact_number ?? null,
      violator.address ?? null,
      violator.profile_photo_local ?? null,
      violator.profile_photo_base64 ?? null,
      violator.sync_status ?? "pending",
      violator.sync_attempts ?? 0,
      violator.last_sync_error ?? null,
      violator.server_id ?? null,
      violator.created_at ?? ts,
      ts,
    ],
  );

  return local_id;
}

export async function getPendingViolators(
  status: SyncStatus | "all" = "pending",
): Promise<PendingViolator[]> {
  await ensureReady();
  const db = await getDb();
  if (status === "all") {
    return db.getAllAsync<PendingViolator>(
      `SELECT * FROM pending_violators ORDER BY created_at DESC`,
    );
  }
  return db.getAllAsync<PendingViolator>(
    `SELECT * FROM pending_violators WHERE sync_status = ? ORDER BY created_at DESC`,
    [status],
  );
}

export async function getViolatorById(
  local_id: string,
): Promise<PendingViolator | null> {
  await ensureReady();
  const db = await getDb();
  return db.getFirstAsync<PendingViolator>(
    `SELECT * FROM pending_violators WHERE local_id = ?`,
    [local_id],
  );
}

export async function updateViolatorSyncStatus(
  local_id: string,
  status: SyncStatus,
  {
    error = null,
    serverId = null,
  }: { error?: string | null; serverId?: number | null } = {},
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(
    `UPDATE pending_violators
     SET sync_status = ?,
         sync_attempts = sync_attempts + 1,
         last_sync_error = ?,
         server_id = COALESCE(?, server_id),
         updated_at = ?
     WHERE local_id = ?`,
    [status, error, serverId, now(), local_id],
  );
}

export async function deletePendingViolator(local_id: string): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM pending_violators WHERE local_id = ?`, [
    local_id,
  ]);
}

export async function clearAllPendingViolators(): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM pending_violators`);
}

export async function getViolatorCount(
  status: SyncStatus | null = null,
): Promise<number> {
  await ensureReady();
  const db = await getDb();
  if (status) {
    const row = await db.getFirstAsync<{ c: number }>(
      `SELECT COUNT(*) AS c FROM pending_violators WHERE sync_status = ?`,
      [status],
    );
    return row?.c ?? 0;
  }
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM pending_violators`,
  );
  return row?.c ?? 0;
}

// ===========================================================================
// PENDING VEHICLES
// ===========================================================================

export async function insertPendingVehicle(
  vehicle: Partial<PendingVehicle> & { platenumber: string; owner: string },
): Promise<string> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  const local_id =
    vehicle.local_id ||
    `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  await db.runAsync(
    `INSERT OR REPLACE INTO pending_vehicles
      (local_id, platenumber, owner, address, make, model, color, marking,
       sync_status, sync_attempts, last_sync_error, server_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      local_id,
      vehicle.platenumber,
      vehicle.owner,
      vehicle.address ?? null,
      vehicle.make ?? null,
      vehicle.model ?? null,
      vehicle.color ?? null,
      vehicle.marking ?? null,
      vehicle.sync_status ?? "pending",
      vehicle.sync_attempts ?? 0,
      vehicle.last_sync_error ?? null,
      vehicle.server_id ?? null,
      vehicle.created_at ?? ts,
      ts,
    ],
  );

  return local_id;
}

export async function getPendingVehicles(
  status: SyncStatus | "all" = "pending",
): Promise<PendingVehicle[]> {
  await ensureReady();
  const db = await getDb();
  if (status === "all") {
    return db.getAllAsync<PendingVehicle>(
      `SELECT * FROM pending_vehicles ORDER BY created_at DESC`,
    );
  }
  return db.getAllAsync<PendingVehicle>(
    `SELECT * FROM pending_vehicles WHERE sync_status = ? ORDER BY created_at DESC`,
    [status],
  );
}

export async function getVehicleById(
  local_id: string,
): Promise<PendingVehicle | null> {
  await ensureReady();
  const db = await getDb();
  return db.getFirstAsync<PendingVehicle>(
    `SELECT * FROM pending_vehicles WHERE local_id = ?`,
    [local_id],
  );
}

export async function updateVehicleSyncStatus(
  local_id: string,
  status: SyncStatus,
  {
    error = null,
    serverId = null,
  }: { error?: string | null; serverId?: number | null } = {},
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(
    `UPDATE pending_vehicles
     SET sync_status = ?,
         sync_attempts = sync_attempts + 1,
         last_sync_error = ?,
         server_id = COALESCE(?, server_id),
         updated_at = ?
     WHERE local_id = ?`,
    [status, error, serverId, now(), local_id],
  );
}

export async function deletePendingVehicle(local_id: string): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM pending_vehicles WHERE local_id = ?`, [
    local_id,
  ]);
}

export async function clearAllPendingVehicles(): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM pending_vehicles`);
}

export async function getVehicleCount(
  status: SyncStatus | null = null,
): Promise<number> {
  await ensureReady();
  const db = await getDb();
  if (status) {
    const row = await db.getFirstAsync<{ c: number }>(
      `SELECT COUNT(*) AS c FROM pending_vehicles WHERE sync_status = ?`,
      [status],
    );
    return row?.c ?? 0;
  }
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM pending_vehicles`,
  );
  return row?.c ?? 0;
}

// ===========================================================================
// CACHED VIOLATIONS
// ===========================================================================

export interface CachedViolation {
  violation_id: number;
  violation_code?: string | null;
  violation_name: string;
  description?: string | null;
  fine_amount: number;
  demerit_points?: number;
  category?: string | null;
}

export async function replaceCachedViolations(
  violations: CachedViolation[],
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  const ts = now();

  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM cached_violations`);
    for (const v of violations) {
      await db.runAsync(
        `INSERT OR REPLACE INTO cached_violations
          (violation_id, violation_code, violation_name, description,
           fine_amount, demerit_points, category, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.violation_id,
          v.violation_code ?? null,
          v.violation_name ?? "Unknown",
          v.description ?? null,
          v.fine_amount ?? 0,
          v.demerit_points ?? 0,
          v.category ?? null,
          ts,
        ],
      );
    }
  });
}

export async function getCachedViolations(): Promise<CachedViolation[]> {
  await ensureReady();
  const db = await getDb();
  return db.getAllAsync<CachedViolation>(
    `SELECT * FROM cached_violations ORDER BY violation_name ASC`,
  );
}

export async function getCachedViolationCount(): Promise<number> {
  await ensureReady();
  const db = await getDb();
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM cached_violations`,
  );
  return row?.c ?? 0;
}

// ===========================================================================
// CACHED VIOLATORS + VEHICLES
// ===========================================================================

export interface CachedViolator {
  violator_id: number;
  firstname?: string | null;
  middlename?: string | null;
  lastname?: string | null;
  license?: string | null;
  expiry?: string | null;
  birthday?: string | null;
  gender?: string | null;
  nationality?: string | null;
  email?: string | null;
  contact_number?: string | null;
  address?: string | null;
  profile_photo?: string | null;
}

export interface CachedVehicle {
  vehicle_id: number;
  platenumber?: string | null;
  owner?: string | null;
  address?: string | null;
  make?: string | null;
  model?: string | null;
  color?: string | null;
  marking?: string | null;
}

export async function replaceCachedViolators(
  violators: CachedViolator[],
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM cached_violators`);
    for (const v of violators) {
      await db.runAsync(
        `INSERT OR REPLACE INTO cached_violators
          (violator_id, firstname, middlename, lastname, license, expiry,
           birthday, gender, nationality, email, contact_number, address,
           profile_photo, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.violator_id,
          v.firstname ?? null,
          v.middlename ?? null,
          v.lastname ?? null,
          v.license ?? null,
          v.expiry ?? null,
          v.birthday ?? null,
          v.gender ?? null,
          v.nationality ?? null,
          v.email ?? null,
          v.contact_number ?? null,
          v.address ?? null,
          v.profile_photo ?? null,
          ts,
        ],
      );
    }
  });
}

export async function searchCachedViolatorByLicense(
  license: string,
): Promise<CachedViolator[]> {
  await ensureReady();
  const db = await getDb();
  return db.getAllAsync<CachedViolator>(
    `SELECT * FROM cached_violators WHERE license LIKE ? LIMIT 20`,
    [`%${license}%`],
  );
}

export async function replaceCachedVehicles(
  vehicles: CachedVehicle[],
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM cached_vehicles`);
    for (const v of vehicles) {
      await db.runAsync(
        `INSERT OR REPLACE INTO cached_vehicles
          (vehicle_id, platenumber, owner, address, make, model, color,
           marking, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.vehicle_id,
          v.platenumber ?? null,
          v.owner ?? null,
          v.address ?? null,
          v.make ?? null,
          v.model ?? null,
          v.color ?? null,
          v.marking ?? null,
          ts,
        ],
      );
    }
  });
}

export async function searchCachedVehicleByPlate(
  plate: string,
): Promise<CachedVehicle[]> {
  await ensureReady();
  const db = await getDb();
  return db.getAllAsync<CachedVehicle>(
    `SELECT * FROM cached_vehicles WHERE platenumber LIKE ? LIMIT 20`,
    [`%${plate}%`],
  );
}

// ===========================================================================
// SYNC LOG
// ===========================================================================

export async function insertSyncLog(entry: {
  entity_type: SyncLogEntry["entity_type"];
  entity_local_id: string;
  status: SyncLogEntry["status"];
  message?: string | null;
}): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO sync_log (entity_type, entity_local_id, status, message, attempted_at)
     VALUES (?, ?, ?, ?, ?)`,
    [
      entry.entity_type,
      entry.entity_local_id,
      entry.status,
      entry.message ?? null,
      now(),
    ],
  );
}

export async function getSyncLog(limit = 200): Promise<SyncLogEntry[]> {
  await ensureReady();
  const db = await getDb();
  return db.getAllAsync<SyncLogEntry>(
    `SELECT * FROM sync_log ORDER BY attempted_at DESC LIMIT ?`,
    [limit],
  );
}

export async function clearSyncLog(): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(`DELETE FROM sync_log`);
}

export async function getSyncLogCount(): Promise<number> {
  await ensureReady();
  const db = await getDb();
  const row = await db.getFirstAsync<{ c: number }>(
    `SELECT COUNT(*) AS c FROM sync_log`,
  );
  return row?.c ?? 0;
}

// ===========================================================================
// OFFLINE SETTINGS
// ===========================================================================

export async function setOfflineSetting(
  key: string,
  value: string,
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(
    `INSERT OR REPLACE INTO offline_settings (key, value, updated_at)
     VALUES (?, ?, ?)`,
    [key, String(value), now()],
  );
}

export async function getOfflineSetting(
  key: string,
  fallback: string | null = null,
): Promise<string | null> {
  await ensureReady();
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM offline_settings WHERE key = ?`,
    [key],
  );
  return row?.value ?? fallback;
}

// ===========================================================================
// STATS + MAINTENANCE
// ===========================================================================

export async function getDatabaseStats(): Promise<DatabaseStats> {
  await ensureReady();
  const db = await getDb();

  const count = async (
    sql: string,
    params: SQLite.SQLiteBindValue[] = [],
  ) => {
    const row = await db.getFirstAsync<{ c: number }>(sql, params);
    return row?.c ?? 0;
  };

  return {
    attendance: {
      total: await count(`SELECT COUNT(*) AS c FROM pending_attendance`),
      pending: await count(
        `SELECT COUNT(*) AS c FROM pending_attendance WHERE sync_status='pending'`,
      ),
      failed: await count(
        `SELECT COUNT(*) AS c FROM pending_attendance WHERE sync_status='failed'`,
      ),
    },
    tickets: {
      total: await count(`SELECT COUNT(*) AS c FROM pending_tickets`),
      pending: await count(
        `SELECT COUNT(*) AS c FROM pending_tickets WHERE sync_status='pending'`,
      ),
      failed: await count(
        `SELECT COUNT(*) AS c FROM pending_tickets WHERE sync_status='failed'`,
      ),
    },
    violators: {
      total: await count(`SELECT COUNT(*) AS c FROM pending_violators`),
      pending: await count(
        `SELECT COUNT(*) AS c FROM pending_violators WHERE sync_status='pending'`,
      ),
      failed: await count(
        `SELECT COUNT(*) AS c FROM pending_violators WHERE sync_status='failed'`,
      ),
    },
    vehicles: {
      total: await count(`SELECT COUNT(*) AS c FROM pending_vehicles`),
      pending: await count(
        `SELECT COUNT(*) AS c FROM pending_vehicles WHERE sync_status='pending'`,
      ),
      failed: await count(
        `SELECT COUNT(*) AS c FROM pending_vehicles WHERE sync_status='failed'`,
      ),
    },
    cache: {
      violations: await count(`SELECT COUNT(*) AS c FROM cached_violations`),
      violators: await count(`SELECT COUNT(*) AS c FROM cached_violators`),
      vehicles: await count(`SELECT COUNT(*) AS c FROM cached_vehicles`),
      dutyLocations: await count(
        `SELECT COUNT(*) AS c FROM cached_duty_locations`,
      ),
      schedules: await count(`SELECT COUNT(*) AS c FROM cached_schedules`),
      tickets: await count(`SELECT COUNT(*) AS c FROM cached_tickets`),
      attendance: await count(`SELECT COUNT(*) AS c FROM cached_attendance`),
    },
    syncLog: await count(`SELECT COUNT(*) AS c FROM sync_log`),
  };
}

export async function resetFailedToPending(): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.runAsync(
    `UPDATE pending_attendance
     SET sync_status='pending', last_sync_error=NULL
     WHERE sync_status='failed'`,
  );
  await db.runAsync(
    `UPDATE pending_tickets
     SET sync_status='pending', last_sync_error=NULL
     WHERE sync_status='failed'`,
  );
  await db.runAsync(
    `UPDATE pending_violators
     SET sync_status='pending', last_sync_error=NULL
     WHERE sync_status='failed'`,
  );
  await db.runAsync(
    `UPDATE pending_vehicles
     SET sync_status='pending', last_sync_error=NULL
     WHERE sync_status='failed'`,
  );
}

export async function wipeAllPending(): Promise<void> {
  await ensureReady();
  const db = await getDb();
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM pending_attendance`);
    await db.runAsync(`DELETE FROM pending_tickets`);
    await db.runAsync(`DELETE FROM pending_violators`);
    await db.runAsync(`DELETE FROM pending_vehicles`);
    await db.runAsync(`DELETE FROM sync_log`);
  });
}

export async function exportDatabaseAsJson(): Promise<Record<string, unknown>> {
  await ensureReady();
  const db = await getDb();

  const attendance = await db.getAllAsync(`SELECT * FROM pending_attendance`);
  const tickets: any[] = await db.getAllAsync(`SELECT * FROM pending_tickets`);
  const violators = await db.getAllAsync(`SELECT * FROM pending_violators`);
  const vehicles = await db.getAllAsync(`SELECT * FROM pending_vehicles`);
  const syncLog = await db.getAllAsync(
    `SELECT * FROM sync_log ORDER BY attempted_at DESC LIMIT 500`,
  );

  const versionRow = await db.getFirstAsync<{ version: number }>(
    `SELECT version FROM schema_version WHERE id = 1`,
  );

  return {
    exported_at: new Date().toISOString(),
    schema_version: versionRow?.version ?? 0,
    attendance,
    tickets: tickets.map((t: any) => ({
      ...t,
      violation_ids: safeJSON<number[]>(t.violation_ids, []),
      violation_names: safeJSON<string[]>(t.violation_names, []),
    })),
    violators,
    vehicles,
    sync_log: syncLog,
  };
}

// ===========================================================================
// CACHED DUTY LOCATIONS
// ===========================================================================

export interface CachedDutyLocation {
  id: number;
  name: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  radius?: number;
  enforcer_id?: number | null;
  schedule?: string | null;
  is_active?: boolean;
}

export async function replaceCachedDutyLocations(
  locations: CachedDutyLocation[],
): Promise<void> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM cached_duty_locations`);
    for (const l of locations) {
      await db.runAsync(
        `INSERT OR REPLACE INTO cached_duty_locations
          (id, name, address, latitude, longitude, radius, enforcer_id,
           schedule, is_active, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          l.id,
          l.name ?? null,
          l.address ?? null,
          l.latitude ?? null,
          l.longitude ?? null,
          l.radius ?? 100,
          l.enforcer_id ?? null,
          l.schedule ?? null,
          l.is_active ? 1 : 0,
          ts,
        ],
      );
    }
  });
}

export async function getCachedDutyLocations(): Promise<CachedDutyLocation[]> {
  await ensureReady();
  const db = await getDb();
  return db.getAllAsync<CachedDutyLocation>(
    `SELECT * FROM cached_duty_locations ORDER BY name ASC`,
  );
}

// ===========================================================================
// CACHED SCHEDULES / TICKETS / ATTENDANCE  (v3)
// ===========================================================================

export async function replaceCachedSchedules(schedules: any[]): Promise<void> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM cached_schedules`);
    for (const s of schedules) {
      await db.runAsync(
        `INSERT OR REPLACE INTO cached_schedules
          (schedule_id, enforcer_id, duty_location_id, schedule_date,
           start_time, end_time, shift_type, duties, status, notes,
           duty_location_json, enforcer_json, payload_json, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          s.schedule_id,
          s.enforcer_id ?? null,
          s.duty_location_id ?? null,
          s.schedule_date ?? null,
          s.start_time ?? null,
          s.end_time ?? null,
          s.shift_type ?? null,
          s.duties ?? null,
          s.status ?? null,
          s.notes ?? null,
          s.duty_location ? JSON.stringify(s.duty_location) : null,
          s.enforcer ? JSON.stringify(s.enforcer) : null,
          JSON.stringify(s),
          ts,
        ],
      );
    }
  });
}

export async function getCachedSchedules(filter?: {
  enforcerId?: number;
  date?: string;
}): Promise<any[]> {
  await ensureReady();
  const db = await getDb();
  const where: string[] = [];
  const params: SQLite.SQLiteBindValue[] = [];
  if (filter?.enforcerId != null) {
    where.push("enforcer_id = ?");
    params.push(filter.enforcerId);
  }
  if (filter?.date) {
    where.push("schedule_date = ?");
    params.push(filter.date);
  }
  const sql =
    `SELECT payload_json FROM cached_schedules` +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    ` ORDER BY schedule_date DESC, start_time ASC`;
  const rows = await db.getAllAsync<{ payload_json: string }>(sql, params);
  return rows.map((r) => safeJSON<any>(r.payload_json, null)).filter(Boolean);
}

export async function replaceCachedTickets(tickets: any[]): Promise<void> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM cached_tickets`);
    for (const t of tickets) {
      await db.runAsync(
        `INSERT OR REPLACE INTO cached_tickets
          (ticket_id, ticket_number, violator_id, vehicle_id, enforcer_id,
           status, violation_datetime, total_fine, payload_json, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          t.ticket_id,
          t.ticket_number ?? null,
          t.violator_id ?? null,
          t.vehicle_id ?? null,
          t.enforcer_id ?? null,
          t.status ?? null,
          t.violation_datetime ?? null,
          t.total_fine ?? 0,
          JSON.stringify(t),
          ts,
        ],
      );
    }
  });
}

export async function getCachedTickets(filter?: {
  enforcerId?: number;
  status?: string;
}): Promise<any[]> {
  await ensureReady();
  const db = await getDb();
  const where: string[] = [];
  const params: SQLite.SQLiteBindValue[] = [];
  if (filter?.enforcerId != null) {
    where.push("enforcer_id = ?");
    params.push(filter.enforcerId);
  }
  if (filter?.status) {
    where.push("status = ?");
    params.push(filter.status);
  }
  const sql =
    `SELECT payload_json FROM cached_tickets` +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    ` ORDER BY violation_datetime DESC`;
  const rows = await db.getAllAsync<{ payload_json: string }>(sql, params);
  return rows.map((r) => safeJSON<any>(r.payload_json, null)).filter(Boolean);
}

export async function replaceCachedAttendance(records: any[]): Promise<void> {
  await ensureReady();
  const db = await getDb();
  const ts = now();
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM cached_attendance`);
    for (const a of records) {
      await db.runAsync(
        `INSERT OR REPLACE INTO cached_attendance
          (attendance_id, enforcer_id, date, status, payload_json, cached_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          a.attendance_id,
          a.enforcer_id ?? null,
          a.date ?? null,
          a.status ?? null,
          JSON.stringify(a),
          ts,
        ],
      );
    }
  });
}

export async function getCachedAttendance(filter?: {
  enforcerId?: number;
}): Promise<any[]> {
  await ensureReady();
  const db = await getDb();
  const where = filter?.enforcerId != null ? "WHERE enforcer_id = ?" : "";
  const params: SQLite.SQLiteBindValue[] =
    filter?.enforcerId != null ? [filter.enforcerId] : [];
  const rows = await db.getAllAsync<{ payload_json: string }>(
    `SELECT payload_json FROM cached_attendance ${where} ORDER BY date DESC`,
    params,
  );
  return rows.map((r) => safeJSON<any>(r.payload_json, null)).filter(Boolean);
}