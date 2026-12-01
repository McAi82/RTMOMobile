// rtmo-mobile/src/services/SyncEngine.ts
import api, { timeIn, timeOut, createTicket, markFaceRegistered } from "../api/client";
import { readImageFromFileSystem } from "./offlineStorage";
import {
  getPendingViolators,
  updateViolatorSyncStatus,
  getPendingVehicles,
  updateVehicleSyncStatus,
  getPendingTickets,
  updateTicketSyncStatus,
  updateTicketNumber,
  getPendingAttendance,
  updateAttendanceSyncStatus,
  insertSyncLog,
  getOfflineSetting,
  setOfflineSetting,
} from "../db/queries";
import {
  // 🔧 FIX: import helpers for draining the pending face-flag write
  isFaceFlagPending,
  clearFaceFlagPending,
} from "../db/faceStore";
import type { SyncLogEntry } from "../types/offline";

const MAX_ATTEMPTS = 3;
const LOCAL_ID_MARKER = "local:";

const log = (
  type: SyncLogEntry["entity_type"],
  id: string,
  status: SyncLogEntry["status"],
  message: string | null = null,
): void => {
  insertSyncLog({
    entity_type: type,
    entity_local_id: id,
    status,
    message,
  }).catch(() => {});
};

const isLocalRef = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith(LOCAL_ID_MARKER);

const stripLocalPrefix = (value: string): string =>
  isLocalRef(value) ? value.slice(LOCAL_ID_MARKER.length) : value;

export interface SyncSummary {
  total: number;
  synced: number;
  failed: number;
  skipped: number;
}

export interface SyncAllResult {
  serverReachable: boolean;
  violators: SyncSummary;
  vehicles: SyncSummary;
  tickets: SyncSummary;
  attendance: SyncSummary;
  overall: SyncSummary;
  aborted: boolean;
  abortReason: string | null;
}

interface IdMap {
  violators: Record<string, number>;
  vehicles: Record<string, number>;
}

const MAP_KEY = "id_resolution_map_v1";

async function loadIdMap(): Promise<IdMap> {
  const raw = await getOfflineSetting(MAP_KEY, null);
  if (!raw) return { violators: {}, vehicles: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<IdMap>;
    return {
      violators: parsed.violators || {},
      vehicles: parsed.vehicles || {},
    };
  } catch {
    return { violators: {}, vehicles: {} };
  }
}

async function saveIdMap(map: IdMap): Promise<void> {
  await setOfflineSetting(MAP_KEY, JSON.stringify(map));
}

async function recordViolatorMapping(
  local_id: string,
  server_id: number,
): Promise<void> {
  const map = await loadIdMap();
  map.violators[local_id] = server_id;
  await saveIdMap(map);
}

async function recordVehicleMapping(
  local_id: string,
  server_id: number,
): Promise<void> {
  const map = await loadIdMap();
  map.vehicles[local_id] = server_id;
  await saveIdMap(map);
}

async function checkServerReachable(): Promise<boolean> {
  try {
    const response = await api.get("/profile", { timeout: 5000 });
    return response?.status === 200;
  } catch (err: any) {
    if (err?.response?.status === 401) return true;
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 🔧 NEW — drain the pending face-flag write                          */
/*                                                                     */
/* FaceRegistrationScreen queues this when `markFaceRegistered()`      */
/* fails (typically because the device was offline mid-registration).  */
/* We retry it once per sync, before anything else, so the server      */
/* flag is corrected as early as possible.                             */
/* ------------------------------------------------------------------ */

async function drainPendingFaceFlag(): Promise<void> {
  try {
    const pending = await isFaceFlagPending();
    if (!pending) return;

    await markFaceRegistered();
    await clearFaceFlagPending();

    // Log it so it shows up in the Offline Database → Log tab.
    log("attendance", "face_flag", "success", "Server face flag updated");
  } catch (err: any) {
    // Leave the flag set; the next sync will retry. Don't log as
    // failed — it's a background concern, not a user-visible failure.
    if (__DEV__) {
      console.log(
        "[SyncEngine] pending face flag could not be drained:",
        err?.message,
      );
    }
  }
}

function buildVehiclePayload(row: any): Record<string, unknown> {
  return {
    platenumber: row.platenumber,
    owner: row.owner,
    address: row.address || undefined,
    make: row.make || undefined,
    model: row.model || undefined,
    color: row.color || undefined,
    marking: row.marking || undefined,
  };
}

function buildViolatorPayload(row: any): {
  body: FormData | Record<string, unknown>;
  isMultipart: boolean;
} {
  if (!row.profile_photo_base64) {
    return {
      body: {
        firstname: row.firstname,
        middlename: row.middlename || "",
        lastname: row.lastname,
        license: row.license,
        expiry: row.expiry,
        birthday: row.birthday,
        gender: row.gender || "Male",
        nationality: row.nationality || "Filipino",
        height: row.height || undefined,
        weight: row.weight || undefined,
        prof_non_prof: row.prof_non_prof || "Professional",
        restriction: row.restriction || undefined,
        email: row.email || undefined,
        contact_number: row.contact_number || undefined,
        address: row.address || undefined,
      },
      isMultipart: false,
    };
  }

  const fd = new FormData();
  const fields = [
    "firstname",
    "middlename",
    "lastname",
    "license",
    "expiry",
    "birthday",
    "gender",
    "nationality",
    "height",
    "weight",
    "prof_non_prof",
    "restriction",
    "email",
    "contact_number",
    "address",
  ];
  fields.forEach((k) => {
    if (row[k] != null && row[k] !== "") fd.append(k, String(row[k]));
  });

  fd.append("profile_photo", {
    uri: `data:image/jpeg;base64,${row.profile_photo_base64}`,
    name: `violator_${row.local_id}.jpg`,
    type: "image/jpeg",
  } as unknown as Blob);

  return { body: fd, isMultipart: true };
}

export async function syncType(
  entityType: "violator" | "vehicle" | "ticket" | "attendance",
  onProgress?: (current: number, total: number, row: unknown) => void,
): Promise<SyncSummary> {
  switch (entityType) {
    case "violator":
      return syncViolators(onProgress);
    case "vehicle":
      return syncVehicles(onProgress);
    case "ticket":
      return syncTickets(onProgress);
    case "attendance":
      return syncAttendance(onProgress);
    default:
      return { total: 0, synced: 0, failed: 0, skipped: 0 };
  }
}

export async function syncAll({
  onProgress,
}: {
  onProgress?: (current: number, total: number, row: unknown) => void;
} = {}): Promise<SyncAllResult> {
  const result: SyncAllResult = {
    serverReachable: false,
    violators: { total: 0, synced: 0, failed: 0, skipped: 0 },
    vehicles: { total: 0, synced: 0, failed: 0, skipped: 0 },
    tickets: { total: 0, synced: 0, failed: 0, skipped: 0 },
    attendance: { total: 0, synced: 0, failed: 0, skipped: 0 },
    overall: { total: 0, synced: 0, failed: 0, skipped: 0 },
    aborted: false,
    abortReason: null,
  };

  const reachable = await checkServerReachable();
  result.serverReachable = reachable;
  if (!reachable) {
    result.aborted = true;
    result.abortReason = "Server not reachable";
    return result;
  }

  // 🔧 FIX: drain the pending face-flag write before the main sync
  // entities. It's a single POST and cheap; if it fails we silently
  // carry on and it retries next time.
  await drainPendingFaceFlag();

  result.violators = await syncViolators(onProgress);
  accumulate(result.overall, result.violators);

  result.vehicles = await syncVehicles(onProgress);
  accumulate(result.overall, result.vehicles);

  result.tickets = await syncTickets(onProgress);
  accumulate(result.overall, result.tickets);

  result.attendance = await syncAttendance(onProgress);
  accumulate(result.overall, result.attendance);

  return result;
}

function accumulate(target: SyncSummary, src: SyncSummary): void {
  target.total += src.total || 0;
  target.synced += src.synced || 0;
  target.failed += src.failed || 0;
  target.skipped += src.skipped || 0;
}

async function syncViolators(
  onProgress?: (current: number, total: number, row: unknown) => void,
): Promise<SyncSummary> {
  const summary: SyncSummary = { total: 0, synced: 0, failed: 0, skipped: 0 };
  let rows: any[] = [];

  try {
    rows = await getPendingViolators("pending");
    const failedRows = await getPendingViolators("failed");
    const retryable = failedRows.filter(
      (r) => (r.sync_attempts || 0) < MAX_ATTEMPTS,
    );
    rows = [...rows, ...retryable];
  } catch {
    return summary;
  }

  summary.total = rows.length;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      await updateViolatorSyncStatus(row.local_id, "syncing");
      const { body, isMultipart } = buildViolatorPayload(row);
      const response = isMultipart
        ? await api.post("/violators", body, {
            headers: { "Content-Type": "multipart/form-data" },
          })
        : await api.post("/violators", body);

      const serverId = (response?.data as any)?.violator?.violator_id;

      // Accept 201 (created) OR 200 (idempotent replay — server returned
      // the existing row instead of erroring).
      if (
        (response?.status === 201 || response?.status === 200) &&
        serverId
      ) {
        await updateViolatorSyncStatus(row.local_id, "synced", { serverId });
        await recordViolatorMapping(row.local_id, serverId);
        summary.synced++;
        await log(
          "violator",
          row.local_id,
          "success",
          `→ server#${serverId}`,
        );
      } else {
        throw new Error("Invalid server response");
      }
    } catch (err: any) {
      const message = extractError(err);
      await updateViolatorSyncStatus(row.local_id, "failed", {
        error: message,
      });
      summary.failed++;
      await log("violator", row.local_id, "failed", message);
    }
    onProgress?.(i + 1, rows.length, row);
  }

  return summary;
}

async function syncVehicles(
  onProgress?: (current: number, total: number, row: unknown) => void,
): Promise<SyncSummary> {
  const summary: SyncSummary = { total: 0, synced: 0, failed: 0, skipped: 0 };
  let rows: any[] = [];

  try {
    rows = await getPendingVehicles("pending");
    const failedRows = await getPendingVehicles("failed");
    const retryable = failedRows.filter(
      (r) => (r.sync_attempts || 0) < MAX_ATTEMPTS,
    );
    rows = [...rows, ...retryable];
  } catch {
    return summary;
  }

  summary.total = rows.length;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      await updateVehicleSyncStatus(row.local_id, "syncing");
      const response = await api.post("/vehicles", buildVehiclePayload(row));
      const serverId = (response?.data as any)?.vehicle?.vehicle_id;

      // Accept 201 (created) OR 200 (idempotent replay).
      if (
        (response?.status === 201 || response?.status === 200) &&
        serverId
      ) {
        await updateVehicleSyncStatus(row.local_id, "synced", { serverId });
        await recordVehicleMapping(row.local_id, serverId);
        summary.synced++;
        await log(
          "vehicle",
          row.local_id,
          "success",
          `→ server#${serverId}`,
        );
      } else {
        throw new Error("Invalid server response");
      }
    } catch (err: any) {
      const message = extractError(err);
      await updateVehicleSyncStatus(row.local_id, "failed", {
        error: message,
      });
      summary.failed++;
      await log("vehicle", row.local_id, "failed", message);
    }
    onProgress?.(i + 1, rows.length, row);
  }

  return summary;
}

async function syncTickets(
  onProgress?: (current: number, total: number, row: unknown) => void,
): Promise<SyncSummary> {
  const summary: SyncSummary = { total: 0, synced: 0, failed: 0, skipped: 0 };
  let rows: any[] = [];

  try {
    rows = await getPendingTickets("pending");
    const failedRows = await getPendingTickets("failed");
    const retryable = failedRows.filter(
      (r) => (r.sync_attempts || 0) < MAX_ATTEMPTS,
    );
    rows = [...rows, ...retryable];
  } catch {
    return summary;
  }

  summary.total = rows.length;
  const map = await loadIdMap();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      const resolvedViolatorId = resolveId(row.violator_id, map.violators);
      if (!resolvedViolatorId) {
        summary.skipped++;
        await log("ticket", row.local_id, "skipped", "Violator not yet synced");
        continue;
      }

      const resolvedVehicleId = resolveId(row.vehicle_id, map.vehicles);
      if (!resolvedVehicleId) {
        summary.skipped++;
        await log("ticket", row.local_id, "skipped", "Vehicle not yet synced");
        continue;
      }

      await updateTicketSyncStatus(row.local_id, "syncing");

      const payload = {
        violator_id: resolvedViolatorId,
        vehicle_id: resolvedVehicleId,
        violation_ids: row.violation_ids || [],
        location: row.location || "",
        latitude: row.latitude ?? null,
        longitude: row.longitude ?? null,
        violation_datetime: row.violation_datetime || new Date().toISOString(),
        remarks: row.remarks || "",
        // Stable across retries — server uses this to dedupe.
        idempotency_key: row.local_id,
      };

      const response = await createTicket(payload);
      const serverTicket = (response?.data as any)?.ticket;
      const serverId = serverTicket?.ticket_id;
      const serverTicketNumber = serverTicket?.ticket_number;

      // Accept 201 (created) OR 200 (idempotent replay).
      if (
        (response?.status === 201 || response?.status === 200) &&
        serverId
      ) {
        await updateTicketSyncStatus(row.local_id, "synced", { serverId });
        // Write the server-generated ticket number back into SQLite.
        await updateTicketNumber(row.local_id, serverTicketNumber || null);
        summary.synced++;
        await log(
          "ticket",
          row.local_id,
          "success",
          `→ ${serverTicketNumber || `server#${serverId}`}`,
        );
      } else {
        throw new Error("Invalid server response");
      }
    } catch (err: any) {
      const message = extractError(err);
      await updateTicketSyncStatus(row.local_id, "failed", { error: message });
      summary.failed++;
      await log("ticket", row.local_id, "failed", message);
    }
    onProgress?.(i + 1, rows.length, row);
  }

  return summary;
}

async function syncAttendance(
  onProgress?: (current: number, total: number, row: unknown) => void,
): Promise<SyncSummary> {
  const summary: SyncSummary = { total: 0, synced: 0, failed: 0, skipped: 0 };
  let rows: any[] = [];

  try {
    rows = await getPendingAttendance("pending");
    const failedRows = await getPendingAttendance("failed");
    const retryable = failedRows.filter(
      (r) => (r.sync_attempts || 0) < MAX_ATTEMPTS,
    );
    rows = [...rows, ...retryable];
  } catch {
    return summary;
  }

  summary.total = rows.length;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    try {
      let base64: string | null = null;
      if (row.image_path)
        base64 = await readImageFromFileSystem(row.image_path);
      if (!base64) {
        summary.skipped++;
        await log("attendance", row.local_id, "skipped", "Image file missing");
        continue;
      }

      await updateAttendanceSyncStatus(row.local_id, "syncing");
      const response =
        row.type === "in"
          ? await timeIn(base64, row.location)
          : await timeOut(base64, row.location);

      if (response?.status === 200 || response?.status === 201) {
        const serverId =
          (response?.data as any)?.attendance?.attendance_id ?? null;
        await updateAttendanceSyncStatus(row.local_id, "synced", { serverId });
        summary.synced++;
        await log("attendance", row.local_id, "success");
      } else {
        throw new Error("Invalid server response");
      }
    } catch (err: any) {
      const message = extractError(err);
      const status = err?.response?.status;
      const alreadyExists =
        status === 400 && /already/i.test(err?.response?.data?.message || "");

      if (alreadyExists) {
        await updateAttendanceSyncStatus(row.local_id, "synced", {
          error: "Already recorded on server",
        });
        summary.skipped++;
        await log(
          "attendance",
          row.local_id,
          "skipped",
          "Already recorded on server",
        );
      } else {
        await updateAttendanceSyncStatus(row.local_id, "failed", {
          error: message,
        });
        summary.failed++;
        await log("attendance", row.local_id, "failed", message);
      }
    }
    onProgress?.(i + 1, rows.length, row);
  }

  return summary;
}

function resolveId(
  value: unknown,
  map: Record<string, number>,
): number | null {
  if (value == null) return null;
  if (typeof value === "number" && value > 0) return value;
  if (isLocalRef(value)) {
    const localId = stripLocalPrefix(value);
    return map[localId] || null;
  }
  const num = parseInt(String(value), 10);
  if (!isNaN(num) && num > 0) return num;
  return null;
}

function extractError(err: any): string {
  if (err?.message === "Network Error") return "Network error";
  if (err?.code === "ECONNABORTED") return "Request timed out";

  const data = err?.response?.data;
  if (!data) return err?.message || "Unknown error";
  if (data.message) return data.message;

  if (data.errors) {
    const firstKey = Object.keys(data.errors)[0];
    const firstMsg = data.errors[firstKey];
    return Array.isArray(firstMsg) ? firstMsg[0] : String(firstMsg);
  }

  return `HTTP ${err.response.status}`;
}

export async function getFailedCounts(): Promise<{
  violators: number;
  vehicles: number;
  tickets: number;
  attendance: number;
}> {
  const [v, ve, t, a] = await Promise.all([
    getPendingViolators("failed"),
    getPendingVehicles("failed"),
    getPendingTickets("failed"),
    getPendingAttendance("failed"),
  ]);
  return {
    violators: v.length,
    vehicles: ve.length,
    tickets: t.length,
    attendance: a.length,
  };
}

export const LOCAL_ID_MARKER_PUBLIC = LOCAL_ID_MARKER;
export const makeLocalRef = (localId: string): string =>
  `${LOCAL_ID_MARKER}${localId}`;