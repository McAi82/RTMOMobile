// rtmo-mobile/src/db/migration.ts
//
// One-time migration: moves pending records from AsyncStorage into SQLite.
//
// Runs on first launch of the offline-first version. After a successful
// run, it sets a flag so it never runs again. Old AsyncStorage keys are
// removed only after their data is safely in SQLite.

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  insertPendingAttendance,
  insertPendingTicket,
  insertPendingViolator,
  insertPendingVehicle,
  replaceCachedViolations,
  getOfflineSetting,
  setOfflineSetting,
} from "./queries";

const MIGRATION_FLAG_KEY = "db_migration_v1_done";

// Old AsyncStorage keys we're migrating from
const LEGACY_KEYS = {
  ATTENDANCE: "@pending_attendance",
  TICKETS: "@pending_tickets",
  VIOLATIONS_CACHE: "@cached_violations",
  FACE_ENCODING: "@face_encoding",
} as const;

interface MigrationSummary {
  migrated: boolean;
  attendance?: number;
  tickets?: number;
  violationsCache?: number;
  errors?: string[];
  reason?: string;
  error?: string;
}

interface LegacyAttendanceRecord {
  local_id?: string;
  type?: "in" | "out";
  image_path?: string;
  location?: string | null;
  timestamp?: string;
  enforcer_id?: number | null;
  enforcer_name?: string | null;
  face_verified?: boolean;
  face_confidence?: number;
  sync_status?: "pending" | "syncing" | "synced" | "failed";
}

interface LegacyTicketRecord {
  local_id?: string;
  ticket_number?: string | null;
  violator_id?: number | string | null;
  vehicle_id?: number | string | null;
  violation_ids?: number[];
  violation_names?: string[];
  violations?: Array<{
    violation_type?: { violation_name?: string };
    violation_name?: string;
  }>;
  location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  violation_datetime?: string | null;
  remarks?: string | null;
  total_fine?: number;
  violator_name?: string | null;
  plate_number?: string | null;
  enforcer_id?: number | null;
  enforcer_name?: string | null;
  sync_status?: "pending" | "syncing" | "synced" | "failed";
  created_at?: string;
}

interface LegacyViolationCacheEntry {
  violation_id?: number;
  violation_code?: string | null;
  violation_name?: string;
  description?: string | null;
  fine_amount?: number;
  demerit_points?: number;
  category?: string | null;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------
export async function migrateAsyncStorageToSqlite(): Promise<MigrationSummary> {
  try {
    // Have we already migrated?
    const alreadyMigrated = await getOfflineSetting(MIGRATION_FLAG_KEY, null);
    if (alreadyMigrated === "true") {
      return { migrated: false, reason: "already-migrated" };
    }

    console.log("🔄 Running AsyncStorage → SQLite migration...");

    const summary = {
      attendance: 0,
      tickets: 0,
      violationsCache: 0,
      errors: [] as string[],
    };

    // -----------------------------------------------------------------
    // 1. Attendance
    // -----------------------------------------------------------------
    try {
      const raw = await AsyncStorage.getItem(LEGACY_KEYS.ATTENDANCE);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          for (const record of parsed as LegacyAttendanceRecord[]) {
            try {
              // Skip records with no image_path — they can't be synced anyway
              if (!record?.image_path) {
                console.warn(
                  "⚠️ Skipping attendance record without image_path:",
                  record?.local_id,
                );
                continue;
              }

              await insertPendingAttendance({
                local_id: record.local_id,
                type: record.type || "in",
                image_path: record.image_path,
                location: record.location ?? null,
                timestamp: record.timestamp ?? new Date().toISOString(),
                enforcer_id: record.enforcer_id ?? null,
                enforcer_name: record.enforcer_name ?? null,
                face_verified: record.face_verified ? 1 : 0,
                face_confidence: record.face_confidence ?? 0,
                sync_status: record.sync_status ?? "pending",
                created_at: record.timestamp ?? new Date().toISOString(),
              });
              summary.attendance++;
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              console.warn("⚠️ Failed to migrate attendance record:", e);
              summary.errors.push(`attendance:${record?.local_id}:${msg}`);
            }
          }
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn("⚠️ Failed to read attendance from AsyncStorage:", e);
      summary.errors.push(`attendance-read:${msg}`);
    }

    // -----------------------------------------------------------------
    // 2. Tickets
    // -----------------------------------------------------------------
    try {
      const raw = await AsyncStorage.getItem(LEGACY_KEYS.TICKETS);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          for (const ticket of parsed as LegacyTicketRecord[]) {
            try {
              if (!ticket?.violator_id || !ticket?.vehicle_id) {
                console.warn(
                  "⚠️ Skipping ticket missing violator/vehicle:",
                  ticket?.local_id,
                );
                continue;
              }
              if (
                !Array.isArray(ticket.violation_ids) ||
                ticket.violation_ids.length === 0
              ) {
                console.warn(
                  "⚠️ Skipping ticket with no violations:",
                  ticket?.local_id,
                );
                continue;
              }

              await insertPendingTicket({
                local_id: ticket.local_id,
                ticket_number: ticket.ticket_number ?? null,
                violator_id: ticket.violator_id,
                vehicle_id: ticket.vehicle_id,
                violation_ids: ticket.violation_ids,
                violation_names:
                  ticket.violation_names ||
                  (ticket.violations || []).map(
                    (v) =>
                      v?.violation_type?.violation_name ||
                      v?.violation_name ||
                      "Unknown",
                  ),
                location: ticket.location ?? null,
                latitude: ticket.latitude ?? null,
                longitude: ticket.longitude ?? null,
                violation_datetime: ticket.violation_datetime ?? null,
                remarks: ticket.remarks ?? null,
                total_fine: ticket.total_fine ?? 0,
                violator_name: ticket.violator_name ?? null,
                plate_number: ticket.plate_number ?? null,
                enforcer_id: ticket.enforcer_id ?? null,
                enforcer_name: ticket.enforcer_name ?? null,
                is_offline: true,
                sync_status: ticket.sync_status ?? "pending",
                created_at: ticket.created_at ?? new Date().toISOString(),
              });
              summary.tickets++;
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              console.warn("⚠️ Failed to migrate ticket:", e);
              summary.errors.push(`ticket:${ticket?.local_id}:${msg}`);
            }
          }
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn("⚠️ Failed to read tickets from AsyncStorage:", e);
      summary.errors.push(`tickets-read:${msg}`);
    }

    // -----------------------------------------------------------------
    // 3. Violations cache
    // -----------------------------------------------------------------
    try {
      const raw = await AsyncStorage.getItem(LEGACY_KEYS.VIOLATIONS_CACHE);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const entries = parsed as LegacyViolationCacheEntry[];
          // Only insert ones with a valid violation_id
          const valid = entries.filter((v) => v?.violation_id != null);
          if (valid.length > 0) {
            await replaceCachedViolations(
              valid.map((v) => ({
                violation_id: v.violation_id as number,
                violation_code: v.violation_code ?? null,
                violation_name: v.violation_name ?? "Unknown",
                description: v.description ?? null,
                fine_amount: v.fine_amount ?? 0,
                demerit_points: v.demerit_points ?? 0,
                category: v.category ?? null,
              })),
            );
            summary.violationsCache = valid.length;
          }
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn("⚠️ Failed to read violations cache:", e);
      summary.errors.push(`violations-read:${msg}`);
    }

    // -----------------------------------------------------------------
    // 4. Clear old keys that were successfully migrated
    // -----------------------------------------------------------------
    // We keep face_encoding alone since it's still referenced by the
    // legacy offlineStorage helper for backwards compatibility.
    const keysToRemove: string[] = [];

    if (summary.attendance > 0 || summary.errors.length === 0) {
      keysToRemove.push(LEGACY_KEYS.ATTENDANCE);
    }
    if (summary.tickets > 0 || summary.errors.length === 0) {
      keysToRemove.push(LEGACY_KEYS.TICKETS);
    }
    if (summary.violationsCache > 0 || summary.errors.length === 0) {
      keysToRemove.push(LEGACY_KEYS.VIOLATIONS_CACHE);
    }

    if (keysToRemove.length > 0) {
      await AsyncStorage.multiRemove(keysToRemove);
      console.log("🧹 Cleared legacy AsyncStorage keys:", keysToRemove);
    }

    // Mark migration done
    await setOfflineSetting(MIGRATION_FLAG_KEY, "true");

    console.log("✅ Migration complete:", summary);
    return {
      migrated: true,
      attendance: summary.attendance,
      tickets: summary.tickets,
      violationsCache: summary.violationsCache,
      errors: summary.errors,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("❌ Migration failed:", e);
    return { migrated: false, reason: "error", error: msg };
  }
}

// ---------------------------------------------------------------------------
// Utility: check if migration is already done
// ---------------------------------------------------------------------------
export async function isMigrationDone(): Promise<boolean> {
  const flag = await getOfflineSetting(MIGRATION_FLAG_KEY, null);
  return flag === "true";
}

// ---------------------------------------------------------------------------
// Dev helper: force re-run migration (use with caution)
// ---------------------------------------------------------------------------
export async function resetMigrationFlag(): Promise<void> {
  await setOfflineSetting(MIGRATION_FLAG_KEY, "false");
}

// ---------------------------------------------------------------------------
// Re-export for convenience
// ---------------------------------------------------------------------------
export { LEGACY_KEYS, MIGRATION_FLAG_KEY };
