// rtmo-mobile/src/services/offlineStorage.ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import {
  insertPendingAttendance as dbInsertAttendance,
  getPendingAttendance as dbGetAttendance,
  deletePendingAttendance as dbDeleteAttendance,
  insertPendingTicket as dbInsertTicket,
  getPendingTickets as dbGetTickets,
  deletePendingTicket as dbDeleteTicket,
} from "../db/queries";
import type { AttendanceDraft, TicketDraft } from "../types/offlineStorage";
import type { PendingAttendance, PendingTicket } from "../types/offline";

const STORAGE_KEYS = {
  FACE_ENCODING: "@face_encoding",
  PENDING_ATTENDANCE: "@pending_attendance",
  PENDING_TICKETS: "@pending_tickets",
} as const;

const SCHEDULE_CACHE_PREFIX = "@schedule_cache_";

// ---------- FACE ENCODING (legacy — kept for backwards compat) ----------
export const saveFaceEncoding = async (
  encoding: number[] | null,
): Promise<void> => {
  try {
    if (!encoding) {
      await clearFaceEncoding();
      return;
    }
    await AsyncStorage.setItem(
      STORAGE_KEYS.FACE_ENCODING,
      JSON.stringify(encoding),
    );
  } catch (e) {
    console.error("Failed to save face encoding:", e);
  }
};

export const getFaceEncoding = async (): Promise<number[] | null> => {
  try {
    const data = await AsyncStorage.getItem(STORAGE_KEYS.FACE_ENCODING);
    if (!data) return null;
    return JSON.parse(data) as number[];
  } catch (e) {
    console.error("Failed to get face encoding:", e);
    return null;
  }
};

export const clearFaceEncoding = async (): Promise<void> => {
  try {
    await AsyncStorage.removeItem(STORAGE_KEYS.FACE_ENCODING);
  } catch (e) {
    console.error("Failed to clear face encoding:", e);
  }
};

// ---------- ATTENDANCE ----------
export const savePendingAttendance = async (
  record: AttendanceDraft,
): Promise<string | null> => {
  try {
    return await dbInsertAttendance(record as any);
  } catch (e) {
    console.error("savePendingAttendance failed:", e);
    return null;
  }
};

export const getPendingAttendance = async (): Promise<PendingAttendance[]> => {
  try {
    return (await dbGetAttendance("all")) as PendingAttendance[];
  } catch (e) {
    console.error("getPendingAttendance failed:", e);
    return [];
  }
};

export const removePendingAttendance = async (
  localId: string,
): Promise<void> => {
  try {
    await dbDeleteAttendance(localId);
  } catch (e) {
    console.error("removePendingAttendance failed:", e);
  }
};

export const clearAllPendingAttendance = async (): Promise<void> => {
  try {
    const rows = await dbGetAttendance("all");
    for (const r of rows) await dbDeleteAttendance(r.local_id);
  } catch (e) {
    console.error("clearAllPendingAttendance failed:", e);
  }
};

// ---------- TICKETS ----------
export const savePendingTicket = async (
  ticket: TicketDraft,
): Promise<string | null> => {
  try {
    return await dbInsertTicket(ticket as any);
  } catch (e) {
    console.error("savePendingTicket failed:", e);
    return null;
  }
};

export const getPendingTickets = async (): Promise<PendingTicket[]> => {
  try {
    return (await dbGetTickets("all")) as PendingTicket[];
  } catch (e) {
    console.error("getPendingTickets failed:", e);
    return [];
  }
};

export const removePendingTicket = async (localId: string): Promise<void> => {
  try {
    await dbDeleteTicket(localId);
  } catch (e) {
    console.error("removePendingTicket failed:", e);
  }
};

export const clearAllPendingTickets = async (): Promise<void> => {
  try {
    const rows = await dbGetTickets("all");
    for (const r of rows) await dbDeleteTicket(r.local_id);
  } catch (e) {
    console.error("clearAllPendingTickets failed:", e);
  }
};

export const getPendingTicketsCount = async (): Promise<number> => {
  const rows = await dbGetTickets("all");
  return rows.length;
};

// ---------- SYNC STATUS ----------
export const getLastSyncTime = async (): Promise<number> => {
  try {
    const key = "@last_sync_time";
    const raw = await AsyncStorage.getItem(key);
    return raw ? Number(raw) : 0;
  } catch {
    return 0;
  }
};

export const setLastSyncTime = async (ts: number): Promise<void> => {
  try {
    await AsyncStorage.setItem("@last_sync_time", String(ts));
  } catch (e) {
    console.error("setLastSyncTime failed:", e);
  }
};

// ---------- HELPER ----------
export const generateLocalId = (): string =>
  `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

// ---------- IMAGE HELPERS ----------
export const saveImageToFileSystem = async (
  base64Data: string,
  type: "in" | "out",
): Promise<string | null> => {
  try {
    if (!base64Data) {
      console.error("saveImageToFileSystem: base64Data is empty");
      return null;
    }

    const date = new Date();
    const filename = `attendance_${type}_${date.getFullYear()}${String(
      date.getMonth() + 1,
    ).padStart(2, "0")}${String(date.getDate()).padStart(
      2,
      "0",
    )}_${date.getTime()}.jpg`;
    const directory = `${FileSystem.documentDirectory}attendance/`;

    const dirInfo = await FileSystem.getInfoAsync(directory);
    if (!dirInfo.exists) {
      await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    }

    const filePath = directory + filename;
    await FileSystem.writeAsStringAsync(filePath, base64Data, {
      encoding: FileSystem.EncodingType.Base64,
    });

    return filePath;
  } catch (error) {
    console.error("Error saving photo locally:", error);
    return null;
  }
};

export const readImageFromFileSystem = async (
  filePath: string,
): Promise<string | null> => {
  try {
    if (!filePath) {
      console.error("readImageFromFileSystem: filePath is empty");
      return null;
    }

    const fileInfo = await FileSystem.getInfoAsync(filePath);
    if (!fileInfo.exists) {
      console.error("File does not exist:", filePath);
      return null;
    }
    return await FileSystem.readAsStringAsync(filePath, {
      encoding: FileSystem.EncodingType.Base64,
    });
  } catch (error) {
    console.error("Error reading photo from file system:", error);
    return null;
  }
};

// ---------- SCHEDULE CACHE (for offline reads) ----------
//
// Schedules are cached as JSON per week, keyed by (startDate_endDate).
// They are read-only from the cache — nothing here is ever synced back.

export const cacheSchedulesForWeek = async (
  startKey: string,
  endKey: string,
  schedules: unknown[],
): Promise<void> => {
  try {
    await AsyncStorage.setItem(
      `${SCHEDULE_CACHE_PREFIX}${startKey}_${endKey}`,
      JSON.stringify({ cachedAt: Date.now(), schedules }),
    );
  } catch (e) {
    console.warn("cacheSchedulesForWeek failed:", e);
  }
};

export const getCachedSchedulesForWeek = async (
  startKey: string,
  endKey: string,
): Promise<any[] | null> => {
  try {
    const raw = await AsyncStorage.getItem(
      `${SCHEDULE_CACHE_PREFIX}${startKey}_${endKey}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.schedules) ? parsed.schedules : null;
  } catch {
    return null;
  }
};

export const clearScheduleCache = async (): Promise<void> => {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const scheduleKeys = keys.filter((k) =>
      k.startsWith(SCHEDULE_CACHE_PREFIX),
    );
    if (scheduleKeys.length > 0) {
      await AsyncStorage.multiRemove(scheduleKeys);
    }
  } catch (e) {
    console.warn("clearScheduleCache failed:", e);
  }
};