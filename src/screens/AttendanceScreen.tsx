// rtmo-mobile/src/screens/AttendanceScreen.tsx
import React, {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useContext,
} from "react";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BottomTabBarHeightContext } from "@react-navigation/bottom-tabs";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
  Image,
} from "react-native";
import * as Location from "expo-location";
import { router, useFocusEffect } from "expo-router";
import { BiometricService } from "../services/BiometricService";
import {
  timeIn,
  timeOut,
  getTodayAttendance,
  getMyAttendanceHistory,
  getEnforcerSchedules,
} from "../api/client";
import { useAuth } from "../contexts/AuthContext";
import { Ionicons } from "@expo/vector-icons";
import {
  getPendingAttendance,
  removePendingAttendance,
  getLastSyncTime,
  setLastSyncTime,
  readImageFromFileSystem,
  clearAllPendingAttendance,
} from "../services/offlineStorage";
import api from "../api/client";
import { useOffline } from "../contexts/OfflineContext";
import FaceRecognitionService from "../services/FaceRecognitionService";
import { AttendanceBiometricFailureTracker } from "../services/AttendanceBiometricFailureTracker";
import type { Attendance, Schedule } from "../types/api";

const HISTORY_PAGE_SIZE = 10;

/**
 * Minutes after the shift's end_time during which time-out is still
 * accepted. Must match the backend's TIME_OUT_LATE_GRACE_MINUTES.
 */
const TIME_OUT_LATE_GRACE_MINUTES = 120;

/**
 * Minutes before the shift's start_time during which time-in is
 * accepted. Must match the backend's TIME_IN_EARLY_GRACE_MINUTES.
 */
const TIME_IN_EARLY_GRACE_MINUTES = 30;

/** "YYYY-MM-DD" for the device's LOCAL calendar day (never UTC). */
const localDateKey = (d: Date = new Date()): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

/**
 * Normalise whatever the API sends for a date column to "YYYY-MM-DD".
 *  "2026-11-19", "2026-11-19 00:00:00", "2026-11-19T00:00:00" -> as-is
 *  "2026-11-19T00:00:00.000Z"  (date sent as UTC midnight)    -> 2026-11-19
 *  "2026-11-18T16:00:00.000Z"  (local midnight sent as UTC)   -> 2026-11-19
 */
const normalizeDateKey = (value?: string | null): string => {
  if (!value) return "";
  const str = String(value).trim();
  const hasZone = str.includes("T") && /(Z|[+-]\d{2}:?\d{2})$/.test(str);
  if (hasZone) {
    if (/T00:00:00(\.0+)?(Z|\+00:?00)$/.test(str)) return str.slice(0, 10);
    const d = new Date(str);
    if (!isNaN(d.getTime())) return localDateKey(d);
  }
  return str.slice(0, 10);
};

/** Parse "YYYY-MM-DD" as a LOCAL date (new Date("YYYY-MM-DD") is UTC). */
const parseDateKey = (key: string): Date => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

type FaceBlockReason =
  | "no_face_on_server"
  | "no_face_on_device"
  | "offline_no_face"
  | "server_stale"
  | "unknown"
  | null;

/* ------------------------------------------------------------------ */
/* Schedule-derived availability                                       */
/* ------------------------------------------------------------------ */

interface TimeWindows {
  /** Earliest moment time-in is accepted. */
  timeInOpensAt: Date | null;
  /** Always null: time-in has no upper bound (can be late all day). */
  timeInClosesAt: Date | null;
  /** Earliest moment time-out is accepted. */
  timeOutOpensAt: Date | null;
  /** Latest moment time-out is accepted (end + grace). */
  timeOutClosesAt: Date | null;
}

const buildTimeWindows = (schedule: Schedule | null): TimeWindows => {
  if (!schedule) {
    return {
      timeInOpensAt: null,
      timeInClosesAt: null,
      timeOutOpensAt: null,
      timeOutClosesAt: null,
    };
  }

  // schedule_date comes as "YYYY-MM-DD"; start/end come as either
  // "YYYY-MM-DD HH:mm:ss" or "HH:mm:ss". Normalize both.
  const datePart = normalizeDateKey(String(schedule.schedule_date));

  const parseMoment = (value: string): Date | null => {
    if (!value) return null;
    // Full datetime already
    if (value.includes("T") || /\d{4}-\d{2}-\d{2}/.test(value)) {
      const d = new Date(value);
      return isNaN(d.getTime()) ? null : d;
    }
    // Bare time HH:mm or HH:mm:ss
    const d = new Date(`${datePart}T${value}`);
    return isNaN(d.getTime()) ? null : d;
  };

  const start = parseMoment(String(schedule.start_time ?? ""));
  const end = parseMoment(String(schedule.end_time ?? ""));

  if (!start || !end) {
    return {
      timeInOpensAt: null,
      timeInClosesAt: null,
      timeOutOpensAt: null,
      timeOutClosesAt: null,
    };
  }

  const timeInOpensAt = new Date(
    start.getTime() - TIME_IN_EARLY_GRACE_MINUTES * 60_000,
  );
  const timeOutOpensAt = start;
  const timeOutClosesAt = new Date(
    end.getTime() + TIME_OUT_LATE_GRACE_MINUTES * 60_000,
  );

  return {
    timeInOpensAt,
    timeInClosesAt: null, // no upper bound
    timeOutOpensAt,
    timeOutClosesAt,
  };
};

const formatClock = (d: Date | null): string => {
  if (!d) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

const AttendanceScreen: React.FC = () => {
  const { user, checkServerFaceStatus } = useAuth();
  const insets = useSafeAreaInsets();
  const tabBarHeight = useContext(BottomTabBarHeightContext) ?? 0;
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [todayAttendance, setTodayAttendance] = useState<Attendance | null>(
    null,
  );
  const [attendanceHistory, setAttendanceHistory] = useState<Attendance[]>([]);
  const [location, setLocation] = useState<Location.LocationObject | null>(
    null,
  );
  const [locationAddress, setLocationAddress] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [hasFaceRegistered, setHasFaceRegistered] = useState(false);
  const [faceBlockReason, setFaceBlockReason] =
    useState<FaceBlockReason>(null);
  const [localTimeIn, setLocalTimeIn] = useState(false);
  const [localTimeOut, setLocalTimeOut] = useState(false);
  const [localStatus, setLocalStatus] = useState<string | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [isLoadingLocation, setIsLoadingLocation] = useState(false);
  const { isOfflineMode, isOnline, isServerReachable } = useOffline();

  // ── Today's schedule state ──
  const [todaySchedule, setTodaySchedule] = useState<Schedule | null>(null);
  const [loadingSchedule, setLoadingSchedule] = useState(true);

  const [selectedAttendance, setSelectedAttendance] =
    useState<Attendance | null>(null);
  const [showPhotoModal, setShowPhotoModal] = useState(false);
  const [photoType, setPhotoType] = useState<"in" | "out" | null>(null);
  const [currentImageUrl, setCurrentImageUrl] = useState("");
  const [imageLoading, setImageLoading] = useState(false);

  const [historyPage, setHistoryPage] = useState(1);

  // Tick once a minute so the time-window availability stays fresh.
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  useFocusEffect(
    useCallback(() => {
      requestPermissions();
      checkLocalAttendance();
      fetchAllData();
      loadPendingCount();
      checkFaceRegistration();
      fetchTodaySchedule();
      setNow(new Date());
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  const fetchTodaySchedule = async (): Promise<void> => {
    try {
      setLoadingSchedule(true);
      if (!user?.user_id) {
        setTodaySchedule(null);
        return;
      }
      const today = localDateKey();
      const res = await getEnforcerSchedules(user.user_id, { date: today });
      const list: Schedule[] = Array.isArray(res?.data) ? res.data : [];
      const active = list.find(
        (s) => s.status === "scheduled" || s.status === "in_progress",
      );
      setTodaySchedule(active ?? null);
    } catch (err) {
      console.warn("[Attendance] failed to load today's schedule:", err);
      setTodaySchedule(null);
    } finally {
      setLoadingSchedule(false);
    }
  };

  const checkLocalAttendance = async (): Promise<void> => {
    try {
      const pending = await getPendingAttendance();
      const today = localDateKey();
      const todayRecords = pending.filter((record) => {
        const recordDate = localDateKey(new Date(record.timestamp));
        return recordDate === today;
      });
      const hasTimeIn = todayRecords.some((r) => r.type === "in");
      const hasTimeOut = todayRecords.some((r) => r.type === "out");
      setLocalTimeIn(hasTimeIn);
      setLocalTimeOut(hasTimeOut);
      if (hasTimeIn && !todayAttendance?.time_in)
        setLocalStatus("pending_local");
      else if (todayAttendance?.time_in) setLocalStatus("synced");
    } catch (error) {
      console.error("Error checking local attendance:", error);
    }
  };

  const checkFaceRegistration = async (): Promise<void> => {
    try {
      await FaceRecognitionService.ensureInitialized();

      const uid = user?.user_id != null ? String(user.user_id) : undefined;
      const online = isOnline && isServerReachable && !isOfflineMode;

      let hasLocalFace = FaceRecognitionService.hasAnyRegisteredFace(uid);
      let serverSays: boolean | null = null;

      if (online) {
        serverSays = await checkServerFaceStatus();

        // The server is the source of truth. If it has our face but this
        // device does not, download the templates instead of blocking.
        if (serverSays === true && !hasLocalFace && uid) {
          const name =
            `${user?.firstname || ""} ${user?.lastname || ""}`.trim() ||
            "Enforcer";
          const result = await FaceRecognitionService.syncMyFaceFromServer(
            uid,
            name,
          );
          if (__DEV__) console.log("[Attendance] face sync:", result);

          hasLocalFace = FaceRecognitionService.hasAnyRegisteredFace(uid);
          if (!hasLocalFace && result === "server_stale") {
            setHasFaceRegistered(false);
            setFaceBlockReason("server_stale");
            return;
          }
        }
      }

      const canTimeIn = online
        ? hasLocalFace && serverSays === true
        : hasLocalFace;

      setHasFaceRegistered(canTimeIn);

      if (canTimeIn) {
        setFaceBlockReason(null);
      } else if (online && serverSays === false) {
        setFaceBlockReason("no_face_on_server");
      } else if (!hasLocalFace) {
        setFaceBlockReason(online ? "no_face_on_device" : "offline_no_face");
      } else {
        // Online, local face present, but the server status was unreachable.
        setHasFaceRegistered(true);
        setFaceBlockReason(null);
      }
    } catch (error) {
      console.error("Error checking face registration:", error);
      setHasFaceRegistered(false);
      setFaceBlockReason("unknown");
    }
  };

  const requestPermissions = async (): Promise<void> => {
    try {
      setIsLoadingLocation(true);
      setLocationError(null);
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        setLocationError("Location permission denied");
        setLocationAddress("Location unavailable");
        return;
      }

      try {
        const currentLocation = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        setLocation(currentLocation);

        try {
          const address = await Location.reverseGeocodeAsync({
            latitude: currentLocation.coords.latitude,
            longitude: currentLocation.coords.longitude,
          });
          if (address && address[0]) {
            const addr = address[0];
            const addressStr = [
              addr.street,
              addr.city,
              addr.region,
              addr.country,
            ]
              .filter(Boolean)
              .join(", ");
            setLocationAddress(addressStr || "Unknown location");
          } else {
            setLocationAddress("Location found, but no address available");
          }
        } catch {
          setLocationAddress(
            `Lat: ${currentLocation.coords.latitude.toFixed(6)}, Lng: ${currentLocation.coords.longitude.toFixed(6)}`,
          );
          setLocationError("Address lookup unavailable");
        }
      } catch {
        setLocationError("Unable to get GPS location");
        setLocationAddress("Location unavailable");
      }
    } catch (error: any) {
      setLocationError(error.message || "Location service unavailable");
      setLocationAddress("Location unavailable");
    } finally {
      setIsLoadingLocation(false);
    }
  };

  const fetchAllData = async (): Promise<void> => {
    await Promise.all([fetchTodayAttendance(), fetchAttendanceHistory()]);
  };

  const fetchTodayAttendance = async (): Promise<void> => {
    try {
      const response = await getTodayAttendance();
      const data = response.data ?? null;
      setTodayAttendance(data);

      if (data && (data.time_in || data.time_out)) {
        try {
          await AttendanceBiometricFailureTracker.reset();
        } catch (e) {
          console.warn("[Attendance] failed to reset biometric count:", e);
        }
      }
    } catch (error: any) {
      if (error.response?.status === 404) setTodayAttendance(null);
    }
  };

  const fetchAttendanceHistory = async (): Promise<void> => {
    try {
      const response = await getMyAttendanceHistory();
      setAttendanceHistory(Array.isArray(response.data) ? response.data : []);
      setHistoryPage(1);
    } catch {
      setAttendanceHistory([]);
    }
  };

  const loadPendingCount = async (): Promise<void> => {
    const pending = await getPendingAttendance();
    setPendingCount(pending.length);
  };

  const onRefresh = async (): Promise<void> => {
    setRefreshing(true);
    setNow(new Date());
    await checkLocalAttendance();
    await fetchAllData();
    await loadPendingCount();
    await checkFaceRegistration();
    await fetchTodaySchedule();
    await requestPermissions();
    setRefreshing(false);
  };

  /* ---------------- Time-window state ---------------- */

  const windows = useMemo(() => buildTimeWindows(todaySchedule), [
    todaySchedule,
  ]);

  const timeInOpensYet =
    !windows.timeInOpensAt || now.getTime() >= windows.timeInOpensAt.getTime();

  const timeOutWithinWindow =
    !!windows.timeOutOpensAt &&
    !!windows.timeOutClosesAt &&
    now.getTime() >= windows.timeOutOpensAt.getTime() &&
    now.getTime() <= windows.timeOutClosesAt.getTime();

  const timeOutClosed =
    !!windows.timeOutClosesAt &&
    now.getTime() > windows.timeOutClosesAt.getTime();

  /* ---------------- Derived permission flags ---------------- */

  const hasSchedule = !!todaySchedule;
  const timeInDone = !!(todayAttendance?.time_in || localTimeIn);
  const timeOutDone = !!(todayAttendance?.time_out || localTimeOut);

  // Time-in: allowed whenever a schedule exists AND not already timed in
  // AND we're past the "too early" gate (or the gate can't be computed).
  const canTimeIn =
    hasSchedule && !timeInDone && hasFaceRegistered && timeInOpensYet;

  // Time-out: allowed if already timed in, not timed out, and within the
  // schedule's grace window.
  const canTimeOut =
    hasSchedule &&
    timeInDone &&
    !timeOutDone &&
    hasFaceRegistered &&
    timeOutWithinWindow;

  /**
   * Resolve a usable GPS fix right now. Returns null if permission is
   * denied or no fix could be obtained, so the caller can block the flow
   * instead of sending an empty location to the server.
   */
  const resolveLocationForAttendance =
    async (): Promise<Location.LocationObject | null> => {
      // Reuse the fix we already have if it's recent (< 2 minutes old).
      if (
        location?.coords &&
        Date.now() - (location.timestamp ?? 0) < 2 * 60 * 1000
      ) {
        return location;
      }

      try {
        let { status } = await Location.getForegroundPermissionsAsync();
        if (status !== "granted") {
          ({ status } = await Location.requestForegroundPermissionsAsync());
        }
        if (status !== "granted") return null;

        try {
          const fresh = await Promise.race([
            Location.getCurrentPositionAsync({
              accuracy: Location.Accuracy.Balanced,
            }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error("gps_timeout")), 12000),
            ),
          ]);
          setLocation(fresh);
          return fresh;
        } catch {
          // Fall back to the last known position (indoors / slow GPS).
          const last = await Location.getLastKnownPositionAsync();
          if (last?.coords) {
            setLocation(last);
            return last;
          }
          return null;
        }
      } catch {
        return null;
      }
    };

  const navigateToCamera = async (type: "in" | "out"): Promise<void> => {
    // ── Schedule gate (client side, mirrors server) ──
    if (!todaySchedule) {
      Alert.alert(
        "No Schedule Today",
        "You don't have a schedule today. Only enforcers with a duty schedule can log attendance.",
        [{ text: "OK" }],
      );
      return;
    }

    // ── Time-in specific: too early ──
    if (type === "in") {
      if (!timeInOpensYet && windows.timeInOpensAt) {
        const minutesLeft = Math.max(
          0,
          Math.ceil(
            (windows.timeInOpensAt.getTime() - now.getTime()) / 60_000,
          ),
        );
        Alert.alert(
          "Too Early to Time In",
          `Your shift starts at ${formatClock(
            windows.timeOutOpensAt,
          )}. You can time in from ${formatClock(
            windows.timeInOpensAt,
          )} (${minutesLeft} minute${minutesLeft === 1 ? "" : "s"} from now).`,
          [{ text: "OK" }],
        );
        return;
      }
    }

    // ── Time-out specific: before window opens / after window closes ──
    if (type === "out") {
      if (!windows.timeOutOpensAt) {
        Alert.alert(
          "Time Out Unavailable",
          "We couldn't determine your shift's time-out window. Please contact your supervisor.",
          [{ text: "OK" }],
        );
        return;
      }
      if (now.getTime() < windows.timeOutOpensAt.getTime()) {
        Alert.alert(
          "Cannot Time Out Yet",
          `You can't time out before your shift starts at ${formatClock(
            windows.timeOutOpensAt,
          )}.`,
          [{ text: "OK" }],
        );
        return;
      }
      if (timeOutClosed && windows.timeOutClosesAt) {
        Alert.alert(
          "Time-Out Window Closed",
          `Your shift ended at ${formatClock(
            windows.timeOutOpensAt && windows.timeOutClosesAt
              ? new Date(
                  windows.timeOutClosesAt.getTime() -
                    TIME_OUT_LATE_GRACE_MINUTES * 60_000,
                )
              : null,
          )}. The time-out window closed at ${formatClock(
            windows.timeOutClosesAt,
          )}. Please contact your supervisor to correct this.`,
          [{ text: "OK" }],
        );
        return;
      }
    }

    if (!hasFaceRegistered) {
      const reason = faceBlockReason ?? "unknown";

      if (reason === "server_stale") {
        Alert.alert(
          "Re-register Your Face",
          "Your saved face was created with an older version of the face scanner and can no longer be used.\n\nPlease re-register your face.",
          [
            {
              text: "Register Now",
              onPress: () => router.push("/face-registration"),
            },
            { text: "Cancel", style: "cancel" },
          ],
        );
        return;
      }

      if (reason === "no_face_on_server") {
        Alert.alert(
          "Face Not Registered",
          "The server does not have a face on record for your account.\n\nPlease register your face before timing in or out.",
          [
            {
              text: "Register Now",
              onPress: () => router.push("/face-registration"),
            },
            { text: "Cancel", style: "cancel" },
          ],
        );
        return;
      }

      if (reason === "no_face_on_device") {
        Alert.alert(
          "Register Face on This Device",
          "Your account has a face registered, but it was registered on a different device. For security, face verification runs locally.\n\nPlease register your face on this device to continue.",
          [
            {
              text: "Register Now",
              onPress: () => router.push("/face-registration"),
            },
            { text: "Cancel", style: "cancel" },
          ],
        );
        return;
      }

      if (reason === "offline_no_face") {
        Alert.alert(
          "Face Not Registered Offline",
          "You're offline and there's no face registered on this device. Please go online and register your face first, or ask an administrator for help.",
          [{ text: "OK" }],
        );
        return;
      }

      Alert.alert(
        "Face Not Registered",
        "Please register your face from the Dashboard before timing in or out.",
        [
          {
            text: "Go to Dashboard",
            onPress: () => router.push("/dashboard"),
          },
          { text: "Cancel", style: "cancel" },
        ],
      );
      return;
    }

    const loc = await resolveLocationForAttendance();
    if (
      !loc?.coords ||
      !Number.isFinite(loc.coords.latitude) ||
      !Number.isFinite(loc.coords.longitude)
    ) {
      Alert.alert(
        "Location Required",
        "We couldn't get your GPS location. Turn on Location Services, allow location access for this app, then try again.",
        [{ text: "OK" }],
      );
      return;
    }

    const locationStr = `${loc.coords.latitude},${loc.coords.longitude}`;

    router.push({
      pathname: "/recognize-face",
      params: {
        returnTo: "Attendance",
        type,
        locationStr,
      },
    });
  };

  const syncPendingAttendance = async (): Promise<void> => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      const pending = await getPendingAttendance();
      if (pending.length === 0) {
        Alert.alert("Sync", "No pending attendance records to sync.");
        return;
      }
      try {
        await api.get("/profile");
      } catch {
        Alert.alert(
          "No Internet",
          "Cannot sync. Please check your connection.",
        );
        return;
      }
      let syncedCount = 0;
      for (const record of pending) {
        try {
          const base64Image = await readImageFromFileSystem(record.image_path);
          if (!base64Image) {
            await removePendingAttendance(record.local_id);
            continue;
          }
          if (!record.location || !String(record.location).includes(",")) {
            // Would always be rejected with 422 LOCATION_MISSING.
            console.warn("Skipping pending record without GPS:", record.local_id);
            continue;
          }
          if (record.type === "in") await timeIn(base64Image, record.location);
          else await timeOut(base64Image, record.location);
          await removePendingAttendance(record.local_id);
          syncedCount++;
        } catch (syncError) {
          console.error("Sync error for record", record.local_id);
        }
      }
      await setLastSyncTime(Date.now());
      await loadPendingCount();
      Alert.alert(
        "Sync Complete",
        `${syncedCount} records synced successfully. ${pending.length - syncedCount} failed.`,
      );
      await fetchAllData();
      await checkLocalAttendance();
    } catch {
      Alert.alert("Sync Error", "Failed to sync attendance records.");
    } finally {
      setIsSyncing(false);
    }
  };

  const clearPendingAttendance = async (): Promise<void> => {
    const pending = await getPendingAttendance();
    if (pending.length === 0) {
      Alert.alert("Clear Sync", "No pending attendance records to clear.");
      return;
    }
    Alert.alert(
      "Clear Pending Records",
      `You have ${pending.length} pending attendance record(s) that will be deleted. This action cannot be undone.\n\nAre you sure you want to continue?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear All",
          style: "destructive",
          onPress: async () => {
            try {
              await clearAllPendingAttendance();
              await loadPendingCount();
              await checkLocalAttendance();
              Alert.alert(
                "Success",
                "All pending attendance records have been cleared.",
              );
            } catch {
              Alert.alert("Error", "Failed to clear pending records.");
            }
          },
        },
      ],
    );
  };

  const handleTimeIn = (): void => {
    if (todayAttendance?.time_in || localTimeIn) {
      Alert.alert(
        "Already Timed In",
        `You already timed in at ${formatTime(todayAttendance?.time_in ?? null)}`,
      );
      return;
    }
    if (!timeInOpensYet && windows.timeInOpensAt) {
      const minutesLeft = Math.max(
        0,
        Math.ceil(
          (windows.timeInOpensAt.getTime() - now.getTime()) / 60_000,
        ),
      );
      Alert.alert(
        "Too Early to Time In",
        `Your shift starts at ${formatClock(
          windows.timeOutOpensAt,
        )}. You can time in from ${formatClock(
          windows.timeInOpensAt,
        )} (${minutesLeft} minute${minutesLeft === 1 ? "" : "s"} from now).`,
      );
      return;
    }
    navigateToCamera("in");
  };

  const handleTimeOut = (): void => {
    if (!todayAttendance?.time_in && !localTimeIn) {
      Alert.alert("Not Timed In", "Please time in first");
      return;
    }
    if (todayAttendance?.time_out || localTimeOut) {
      Alert.alert(
        "Already Timed Out",
        `You already timed out at ${formatTime(todayAttendance?.time_out ?? null)}`,
      );
      return;
    }
    if (timeOutClosed && windows.timeOutClosesAt) {
      Alert.alert(
        "Time-Out Window Closed",
        `The time-out window closed at ${formatClock(
          windows.timeOutClosesAt,
        )}. Please contact your supervisor to correct this.`,
      );
      return;
    }
    if (
      windows.timeOutOpensAt &&
      now.getTime() < windows.timeOutOpensAt.getTime()
    ) {
      Alert.alert(
        "Cannot Time Out Yet",
        `You can't time out before your shift starts at ${formatClock(
          windows.timeOutOpensAt,
        )}.`,
      );
      return;
    }
    navigateToCamera("out");
  };

  const handleViewPhoto = (
    attendance: Attendance,
    type: "in" | "out",
  ): void => {
    setSelectedAttendance(attendance);
    setPhotoType(type);

    const photoPath =
      type === "in" ? attendance.time_in_photo : attendance.time_out_photo;

    if (!photoPath) {
      Alert.alert("Info", "No photo available for this attendance record.");
      return;
    }

    const fullUrl = `${api.defaults.baseURL?.replace("/api", "")}/storage/${photoPath}`;
    setCurrentImageUrl(fullUrl);
    setImageLoading(true);
    setShowPhotoModal(true);
  };

  const getStatusColor = (status?: string): string => {
    switch (status) {
      case "present":
        return "#1E8449";
      case "late":
        return "#92600A";
      case "absent":
        return "#C8202F";
      default:
        return "#6b7280";
    }
  };

  const getStatusText = (status?: string): string => {
    switch (status) {
      case "present":
        return "Present";
      case "late":
        return "Late";
      case "absent":
        return "Absent";
      default:
        return status?.toUpperCase() || "—";
    }
  };

  const formatTime = (datetime?: string | null): string => {
    if (!datetime) return "—";
    try {
      return new Date(datetime).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return "—";
    }
  };

  const formatDate = (dateString?: string | null): string => {
    if (!dateString) return "—";
    try {
      return new Date(dateString).toLocaleDateString();
    } catch {
      return "—";
    }
  };

  const formatLocationDisplay = (locationStr?: string | null): string => {
    if (!locationStr || locationStr === "N/A") return "N/A";
    if (locationStr.includes(",")) {
      const [lat, lng] = locationStr.split(",").map(Number);
      return `📍 ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    }
    return `📍 ${locationStr}`;
  };

  const formatDateTime = (datetime?: string | null): string => {
    if (!datetime) return "—";
    try {
      return new Date(datetime).toLocaleString();
    } catch {
      return "—";
    }
  };

  const isTimeInDisabled = (): boolean =>
    !!(todayAttendance?.time_in || localTimeIn) ||
    !todaySchedule ||
    !timeInOpensYet;

  const isTimeOutDisabled = (): boolean => {
    if (!(todayAttendance?.time_in || localTimeIn)) return true;
    if (!!(todayAttendance?.time_out || localTimeOut)) return true;
    if (!todaySchedule) return true;
    if (timeOutClosed) return true;
    if (
      windows.timeOutOpensAt &&
      now.getTime() < windows.timeOutOpensAt.getTime()
    ) {
      return true;
    }
    return false;
  };

  const totalHistoryPages = Math.max(
    1,
    Math.ceil(attendanceHistory.length / HISTORY_PAGE_SIZE),
  );

  const paginatedHistory = useMemo(() => {
    const start = (historyPage - 1) * HISTORY_PAGE_SIZE;
    return attendanceHistory.slice(start, start + HISTORY_PAGE_SIZE);
  }, [attendanceHistory, historyPage]);

  const canGoPrev = historyPage > 1;
  const canGoNext = historyPage < totalHistoryPages;

  const lastSync = (() => {
    try {
      const t = getLastSyncTime() as unknown as number;
      return t ? new Date(t).toLocaleTimeString() : "Never";
    } catch {
      return "Never";
    }
  })();

  /* ---------------- Time-in hint ---------------- */

  const timeInHint = (() => {
    if (timeInDone) return null;
    if (!hasSchedule) return null;
    if (!timeInOpensYet && windows.timeInOpensAt) {
      return `Time-in opens at ${formatClock(windows.timeInOpensAt)}`;
    }
    return `You can time in now — late arrivals are still accepted for the whole day.`;
  })();

  /* ---------------- Time-out hint ---------------- */

  const timeOutHint = (() => {
    if (!timeInDone || timeOutDone) return null;
    if (!windows.timeOutOpensAt || !windows.timeOutClosesAt) return null;
    if (timeOutClosed) {
      return `Time-out window closed at ${formatClock(
        windows.timeOutClosesAt,
      )}. Contact your supervisor.`;
    }
    if (now.getTime() < windows.timeOutOpensAt.getTime()) {
      return `Time-out opens at ${formatClock(windows.timeOutOpensAt)}.`;
    }
    return `Time-out available until ${formatClock(
      windows.timeOutClosesAt,
    )}.`;
  })();

  const renderPunch = (
    kind: "in" | "out",
    done: boolean,
    disabled: boolean,
    value: string,
    extra: React.ReactNode,
    onPress: () => void,
  ) => (
    <View style={styles.punchTile}>
      <View style={styles.punchTop}>
        <View
          style={[
            styles.punchIcon,
            { backgroundColor: kind === "in" ? "#E3F3E9" : "#FBE7E9" },
          ]}
        >
          <Ionicons
            name={kind === "in" ? "log-in-outline" : "log-out-outline"}
            size={18}
            color={kind === "in" ? "#1E8449" : "#C8202F"}
          />
        </View>
        <Text style={styles.punchLabel}>
          {kind === "in" ? "Time In" : "Time Out"}
        </Text>
      </View>
      <Text style={styles.punchValue}>{value}</Text>
      <View style={styles.punchExtra}>{extra}</View>
      <TouchableOpacity
        style={[
          styles.punchButton,
          disabled || !hasFaceRegistered
            ? styles.punchButtonDisabled
            : styles.punchButtonActive,
        ]}
        onPress={onPress}
        disabled={disabled || loading || !hasFaceRegistered}
        activeOpacity={0.8}
      >
        <Ionicons
          name={done ? "checkmark-circle" : "camera-outline"}
          size={16}
          color={disabled || !hasFaceRegistered ? "#94A3B8" : "#ffffff"}
        />
        <Text
          style={[
            styles.punchButtonText,
            (disabled || !hasFaceRegistered) && { color: "#94A3B8" },
          ]}
        >
          {done ? "Completed" : kind === "in" ? "Time In" : "Time Out"}
        </Text>
      </TouchableOpacity>
    </View>
  );

  return (
    <View style={styles.root}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
      <ScrollView
        style={styles.container}
        contentContainerStyle={{ paddingBottom: Math.max(tabBarHeight, insets.bottom) + 24 }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="#F0B429"
          />
        }
      >
        <View style={styles.header}>
          <Text style={styles.eyebrow}>RTMO</Text>
          <Text style={styles.headerTitle}>Attendance Monitoring</Text>
          <Text style={styles.headerSubtitle}>Track your daily attendance</Text>
        </View>

        <View style={styles.heroCard}>
          <View style={styles.cardHeader}>
            <Text style={styles.sectionTitle}>Today's Attendance</Text>
            <View style={styles.dateBadge}>
              <Ionicons name="calendar-outline" size={12} color="#64748B" />
              <Text style={styles.dateText}>
                {new Date().toLocaleDateString()}
              </Text>
            </View>
          </View>

          {/* ── No-schedule banner ── */}
          {!loadingSchedule && !todaySchedule ? (
            <View style={styles.noScheduleBanner}>
              <Ionicons name="calendar-outline" size={18} color="#92600A" />
              <Text style={styles.noScheduleText}>
                No schedule today. Contact your supervisor to be scheduled for
                duty.
              </Text>
            </View>
          ) : null}

          {/* ── Schedule summary when available ── */}
          {todaySchedule ? (
            <View style={styles.scheduleSummary}>
              <View style={styles.scheduleRow}>
                <Ionicons name="time-outline" size={16} color="#16233F" />
                <Text style={styles.scheduleLabel}>Shift</Text>
                <Text style={styles.scheduleValue}>
                  {formatTime(todaySchedule.start_time)} –{" "}
                  {formatTime(todaySchedule.end_time)}
                </Text>
              </View>
              {todaySchedule.duty_location ? (
                <View style={styles.scheduleRow}>
                  <Ionicons name="location-outline" size={16} color="#1E8449" />
                  <Text style={styles.scheduleLabel}>Location</Text>
                  <Text style={styles.scheduleValue} numberOfLines={1}>
                    {todaySchedule.duty_location.name}
                    {todaySchedule.duty_location.radius
                      ? `  ·  within ${todaySchedule.duty_location.radius}m`
                      : ""}
                  </Text>
                </View>
              ) : null}
              <View style={styles.scheduleRow}>
                <Ionicons name="alarm-outline" size={16} color="#92600A" />
                <Text style={styles.scheduleLabel}>Time-in</Text>
                <Text style={styles.scheduleValue} numberOfLines={2}>
                  Opens {formatClock(windows.timeInOpensAt)} · no late cutoff
                </Text>
              </View>
              <View style={styles.scheduleRow}>
                <Ionicons name="alarm-outline" size={16} color="#C8202F" />
                <Text style={styles.scheduleLabel}>Time-out</Text>
                <Text style={styles.scheduleValue} numberOfLines={2}>
                  {formatClock(windows.timeOutOpensAt)} –{" "}
                  {formatClock(windows.timeOutClosesAt)}
                </Text>
              </View>
            </View>
          ) : null}

          <View style={styles.punchRow}>
            {renderPunch(
              "in",
              timeInDone,
              isTimeInDisabled(),
              todayAttendance?.time_in
                ? formatTime(todayAttendance.time_in)
                : localTimeIn
                  ? "Pending"
                  : "--:--",
              <>
                {todayAttendance?.late_minutes &&
                  todayAttendance.late_minutes > 0 ? (
                  <Text style={styles.lateText}>
                    Late by {todayAttendance.late_minutes} min
                  </Text>
                ) : null}
                {localTimeIn && !todayAttendance?.time_in ? (
                  <Text style={styles.pendingText}>Waiting to sync</Text>
                ) : null}
                {!timeInDone && timeInHint ? (
                  <Text style={styles.hintInline} numberOfLines={2}>
                    {timeInHint}
                  </Text>
                ) : null}
              </>,
              handleTimeIn,
            )}
            {renderPunch(
              "out",
              timeOutDone,
              isTimeOutDisabled(),
              todayAttendance?.time_out
                ? formatTime(todayAttendance.time_out)
                : localTimeOut
                  ? "Pending"
                  : "--:--",
              <>
                {todayAttendance?.overtime_minutes &&
                  todayAttendance.overtime_minutes > 0 ? (
                  <Text style={styles.overtimeText}>
                    Overtime {todayAttendance.overtime_minutes} min
                  </Text>
                ) : null}
                {localTimeOut && !todayAttendance?.time_out ? (
                  <Text style={styles.pendingText}>Waiting to sync</Text>
                ) : null}
                {!timeOutDone && timeOutHint ? (
                  <Text
                    style={[
                      styles.hintInline,
                      timeOutClosed && { color: "#C8202F" },
                    ]}
                    numberOfLines={2}
                  >
                    {timeOutHint}
                  </Text>
                ) : null}
              </>,
              handleTimeOut,
            )}
          </View>

          {todayAttendance?.status ? (
            <View
              style={[
                styles.statusBox,
                {
                  backgroundColor: `${getStatusColor(todayAttendance.status)}15`,
                },
              ]}
            >
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: getStatusColor(todayAttendance.status) },
                ]}
              />
              <Text
                style={[
                  styles.statusText,
                  { color: getStatusColor(todayAttendance.status) },
                ]}
              >
                Status: {getStatusText(todayAttendance.status)}
              </Text>
            </View>
          ) : null}

          {!todayAttendance && !localTimeIn && todaySchedule ? (
            <Text style={styles.hintText}>
              {timeInOpensYet
                ? 'Tap "Time In" to verify your face and start your day'
                : `Time-in opens at ${formatClock(windows.timeInOpensAt)}`}
            </Text>
          ) : null}

          {localTimeIn && !todayAttendance?.time_in ? (
            <View style={styles.pendingContainer}>
              <Ionicons name="sync-outline" size={18} color="#92600A" />
              <Text style={styles.pendingContainerText}>
                You have a pending Time In record. Sync to confirm.
              </Text>
            </View>
          ) : null}
        </View>

        {/* Face + location */}
        <View style={styles.infoCard}>
          <View style={styles.infoRow}>
            <View
              style={[
                styles.infoIcon,
                { backgroundColor: hasFaceRegistered ? "#E3F3E9" : "#FBF1DC" },
              ]}
            >
              <Ionicons
                name={hasFaceRegistered ? "checkmark-circle" : "alert-circle"}
                size={18}
                color={hasFaceRegistered ? "#1E8449" : "#92600A"}
              />
            </View>
            <View style={styles.infoBody}>
              <Text style={styles.infoLabel}>Face recognition</Text>
              <Text
                style={[
                  styles.infoValue,
                  { color: hasFaceRegistered ? "#1E8449" : "#92600A" },
                ]}
              >
                {hasFaceRegistered
                  ? "Registered"
                  : faceBlockReason === "server_stale"
                    ? "Re-register required"
                    : faceBlockReason === "no_face_on_server"
                    ? "Not registered on server"
                    : faceBlockReason === "no_face_on_device"
                      ? "Register on this device"
                      : faceBlockReason === "offline_no_face"
                        ? "Not registered (offline)"
                        : "Not registered"}
              </Text>
            </View>
            {!hasFaceRegistered ? (
              <TouchableOpacity
                style={styles.smallButton}
                onPress={() => router.push("/face-registration")}
              >
                <Text style={styles.smallButtonText}>Register Face</Text>
              </TouchableOpacity>
            ) : null}
            {localStatus === "pending_local" ? (
              <View style={styles.pendingBadge}>
                <Ionicons name="sync-outline" size={12} color="#92600A" />
                <Text style={styles.pendingBadgeText}>Pending Sync</Text>
              </View>
            ) : null}
          </View>

          <View style={styles.infoDivider} />

          <View style={styles.infoRow}>
            <View
              style={[
                styles.infoIcon,
                {
                  backgroundColor: locationError
                    ? "#FBE7E9"
                    : isLoadingLocation
                      ? "#FBF1DC"
                      : "#E3F3E9",
                },
              ]}
            >
              <Ionicons
                name={
                  isLoadingLocation
                    ? "reload-outline"
                    : locationError
                      ? "warning-outline"
                      : "location-outline"
                }
                size={18}
                color={
                  locationError
                    ? "#C8202F"
                    : isLoadingLocation
                      ? "#92600A"
                      : "#1E8449"
                }
              />
            </View>
            <View style={styles.infoBody}>
              <Text style={styles.infoLabel}>Current location</Text>
              <Text
                style={[
                  styles.infoValue,
                  { color: locationError ? "#C8202F" : "#16233F" },
                ]}
                numberOfLines={1}
              >
                {isLoadingLocation
                  ? "Getting location..."
                  : locationError
                    ? "Location unavailable"
                    : locationAddress || "No location"}
              </Text>
            </View>
            {locationError ? (
              <TouchableOpacity
                onPress={requestPermissions}
                style={styles.smallButton}
              >
                <Text style={styles.smallButtonText}>Retry</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>

        {/* Sync */}
        <View style={styles.infoCard}>
          <View style={styles.syncTop}>
            <View style={styles.infoBody}>
              <Text style={styles.infoLabel}>Offline records</Text>
              <Text style={styles.infoValue}>
                {pendingCount} pending · Last sync {lastSync}
              </Text>
            </View>
          </View>
          <View style={styles.syncActions}>
            <TouchableOpacity
              style={[styles.syncButton, isSyncing && { opacity: 0.6 }]}
              onPress={syncPendingAttendance}
              disabled={isSyncing}
              activeOpacity={0.8}
            >
              <Ionicons name="cloud-upload-outline" size={18} color="#ffffff" />
              <Text style={styles.syncButtonText}>
                {isSyncing ? "Syncing..." : "Sync now"}
              </Text>
            </TouchableOpacity>
            {pendingCount > 0 ? (
              <TouchableOpacity
                style={styles.clearButton}
                onPress={clearPendingAttendance}
                activeOpacity={0.8}
              >
                <Ionicons name="trash-outline" size={18} color="#C8202F" />
                <Text style={styles.clearButtonText}>Clear</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>

        {/* History */}
        <View style={styles.historyCard}>
          <View style={styles.historyHeader}>
            <Text style={styles.sectionTitle}>Attendance History</Text>
            <View style={styles.countPill}>
              <Text style={styles.historyCount}>
                {attendanceHistory.length} records
              </Text>
            </View>
          </View>

          {attendanceHistory.length === 0 ? (
            <View style={styles.emptyState}>
              <Ionicons name="document-text-outline" size={40} color="#CBD5E1" />
              <Text style={styles.emptyText}>No records found</Text>
              <Text style={styles.emptySubtext}>
                Your attendance history will appear here
              </Text>
            </View>
          ) : (
            <>
              {paginatedHistory.map((record, idx) => (
                <TouchableOpacity
                  key={record.attendance_id}
                  style={[
                    styles.historyItem,
                    idx === paginatedHistory.length - 1 && {
                      borderBottomWidth: 0,
                    },
                  ]}
                  onPress={() => {
                    if (record.time_in_photo) handleViewPhoto(record, "in");
                    else if (record.time_out_photo)
                      handleViewPhoto(record, "out");
                  }}
                  activeOpacity={0.7}
                >
                  <View
                    style={[
                      styles.historyBar,
                      { backgroundColor: getStatusColor(record.status) },
                    ]}
                  />
                  <View style={styles.historyLeft}>
                    <Text style={styles.historyDate}>
                      {formatDate(record.date)}
                    </Text>
                    <View style={styles.historyTimes}>
                      <View style={styles.historyTimeItem}>
                        <Ionicons
                          name="log-in-outline"
                          size={13}
                          color="#1E8449"
                        />
                        <Text style={styles.historyTimeIn}>
                          {formatTime(record.time_in)}
                        </Text>
                      </View>
                      <View style={styles.historyTimeItem}>
                        <Ionicons
                          name="log-out-outline"
                          size={13}
                          color="#C8202F"
                        />
                        <Text style={styles.historyTimeOut}>
                          {formatTime(record.time_out) || "—"}
                        </Text>
                      </View>
                    </View>
                    {record.time_in_location ? (
                      <View style={styles.historyLocationItem}>
                        <Ionicons
                          name="location-outline"
                          size={12}
                          color="#64748B"
                        />
                        <Text
                          style={styles.historyLocationText}
                          numberOfLines={1}
                        >
                          {formatLocationDisplay(record.time_in_location)}
                        </Text>
                      </View>
                    ) : null}
                    {record.time_out_location ? (
                      <View style={styles.historyLocationItem}>
                        <Ionicons
                          name="location-outline"
                          size={12}
                          color="#64748B"
                        />
                        <Text
                          style={styles.historyLocationText}
                          numberOfLines={1}
                        >
                          {formatLocationDisplay(record.time_out_location)}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <View
                    style={[
                      styles.historyStatus,
                      { backgroundColor: `${getStatusColor(record.status)}15` },
                    ]}
                  >
                    <Text
                      style={[
                        styles.historyStatusText,
                        { color: getStatusColor(record.status) },
                      ]}
                    >
                      {getStatusText(record.status)}
                    </Text>
                  </View>
                </TouchableOpacity>
              ))}

              {totalHistoryPages > 1 ? (
                <View style={styles.paginationRow}>
                  <TouchableOpacity
                    style={[
                      styles.pageButton,
                      !canGoPrev && styles.pageButtonDisabled,
                    ]}
                    onPress={() =>
                      canGoPrev && setHistoryPage((p) => Math.max(1, p - 1))
                    }
                    disabled={!canGoPrev}
                  >
                    <Ionicons
                      name="chevron-back"
                      size={16}
                      color={canGoPrev ? "#16233F" : "#CBD5E1"}
                    />
                    <Text
                      style={[
                        styles.pageButtonText,
                        !canGoPrev && styles.pageButtonTextDisabled,
                      ]}
                    >
                      Prev
                    </Text>
                  </TouchableOpacity>

                  <Text style={styles.pageIndicator}>
                    {historyPage} / {totalHistoryPages}
                  </Text>

                  <TouchableOpacity
                    style={[
                      styles.pageButton,
                      !canGoNext && styles.pageButtonDisabled,
                    ]}
                    onPress={() =>
                      canGoNext &&
                      setHistoryPage((p) => Math.min(totalHistoryPages, p + 1))
                    }
                    disabled={!canGoNext}
                  >
                    <Text
                      style={[
                        styles.pageButtonText,
                        !canGoNext && styles.pageButtonTextDisabled,
                      ]}
                    >
                      Next
                    </Text>
                    <Ionicons
                      name="chevron-forward"
                      size={16}
                      color={canGoNext ? "#16233F" : "#CBD5E1"}
                    />
                  </TouchableOpacity>
                </View>
              ) : null}
            </>
          )}
        </View>
      </ScrollView>

      {showPhotoModal && selectedAttendance ? (
        <View style={styles.modalOverlay}>
          <View style={styles.modalContainer}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {photoType === "in" ? "Time In Photo" : "Time Out Photo"}
              </Text>
              <TouchableOpacity
                onPress={() => {
                  setShowPhotoModal(false);
                  setImageLoading(false);
                }}
              >
                <Ionicons name="close" size={24} color="#1F2937" />
              </TouchableOpacity>
            </View>

            <View style={styles.modalContent}>
              {currentImageUrl ? (
                <>
                  <Image
                    source={{ uri: currentImageUrl }}
                    style={styles.modalImage}
                    resizeMode="contain"
                    onLoadStart={() => setImageLoading(true)}
                    onLoadEnd={() => setImageLoading(false)}
                    onError={() => {
                      setImageLoading(false);
                      setCurrentImageUrl("");
                      Alert.alert("Error", "Photo not found on server.");
                    }}
                  />
                  {imageLoading ? (
                    <View style={styles.modalLoadingOverlay}>
                      <ActivityIndicator size="large" color="#16233F" />
                      <Text style={styles.modalLoadingText}>
                        Loading photo...
                      </Text>
                    </View>
                  ) : null}
                  <View style={styles.modalInfoCard}>
                    <Text style={styles.modalInfoLabel}>Time</Text>
                    <Text style={styles.modalInfoValue}>
                      {formatDateTime(
                        photoType === "in"
                          ? selectedAttendance.time_in
                          : selectedAttendance.time_out,
                      )}
                    </Text>
                    <Text style={styles.modalInfoLabel}>Date</Text>
                    <Text style={styles.modalInfoValue}>
                      {new Date(selectedAttendance.date).toLocaleDateString()}
                    </Text>
                    <Text style={styles.modalInfoLabel}>Enforcer</Text>
                    <Text style={styles.modalInfoValue}>
                      {selectedAttendance.enforcer?.firstname}{" "}
                      {selectedAttendance.enforcer?.lastname}
                    </Text>
                  </View>
                </>
              ) : (
                <View style={styles.modalError}>
                  <Ionicons name="image-outline" size={48} color="#d1d5db" />
                  <Text style={styles.modalErrorText}>No image available</Text>
                </View>
              )}
            </View>

            <TouchableOpacity
              style={styles.modalCloseButton}
              onPress={() => {
                setShowPhotoModal(false);
                setImageLoading(false);
              }}
            >
              <Text style={styles.modalCloseButtonText}>Close</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator size="large" color="#ffffff" />
          <Text style={styles.loadingOverlayText}>Processing...</Text>
        </View>
      ) : null}
    </View>
  );
};

const CARD = {
  backgroundColor: "#ffffff",
  borderRadius: 18,
  marginHorizontal: 16,
  shadowColor: "#16233F",
  shadowOffset: { width: 0, height: 4 },
  shadowOpacity: 0.06,
  shadowRadius: 12,
  elevation: 3,
} as const;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#F5F6F8" },
  container: { flex: 1, backgroundColor: "#F5F6F8" },

  /* Header */
  header: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 64,
    backgroundColor: "#16233F",
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    color: "#F0B429",
    marginBottom: 4,
  },
  headerTitle: { fontSize: 24, fontWeight: "bold", color: "#ffffff" },
  headerSubtitle: { fontSize: 14, color: "#A9B3C9", marginTop: 4 },

  /* Hero */
  heroCard: { ...CARD, marginTop: -44, padding: 18, marginBottom: 14 },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  sectionTitle: { fontSize: 16, fontWeight: "700", color: "#16233F" },
  dateBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F5F6F8",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    gap: 5,
  },
  dateText: { fontSize: 12, color: "#64748B" },

  noScheduleBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FBF1DC",
    padding: 12,
    borderRadius: 12,
    marginBottom: 14,
  },
  noScheduleText: { fontSize: 13, color: "#92600A", flex: 1 },

  scheduleSummary: {
    backgroundColor: "#F8F9FB",
    padding: 12,
    borderRadius: 12,
    gap: 8,
    marginBottom: 14,
  },
  scheduleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  scheduleLabel: {
    fontSize: 11,
    color: "#64748B",
    fontWeight: "600",
    width: 70,
  },
  scheduleValue: {
    flex: 1,
    fontSize: 13,
    color: "#16233F",
    fontWeight: "600",
  },

  punchRow: { flexDirection: "row", gap: 12 },
  punchTile: {
    flex: 1,
    backgroundColor: "#F8F9FB",
    borderRadius: 14,
    padding: 14,
  },
  punchTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  punchIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  punchLabel: { fontSize: 13, fontWeight: "600", color: "#64748B" },
  punchValue: {
    fontSize: 26,
    fontWeight: "bold",
    color: "#16233F",
    marginTop: 12,
  },
  punchExtra: { minHeight: 18, marginTop: 2 },
  lateText: { fontSize: 11, color: "#92600A" },
  overtimeText: { fontSize: 11, color: "#3B5170" },
  pendingText: { fontSize: 11, color: "#92600A" },
  hintInline: {
    fontSize: 10,
    color: "#94A3B8",
    marginTop: 2,
    lineHeight: 13,
  },
  punchButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    marginTop: 10,
  },
  punchButtonActive: { backgroundColor: "#16233F" },
  punchButtonDisabled: { backgroundColor: "#E9ECF2" },
  punchButtonText: { fontSize: 13, fontWeight: "600", color: "#ffffff" },

  statusBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    padding: 10,
    borderRadius: 12,
    marginTop: 14,
    gap: 8,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 12, fontWeight: "600" },
  hintText: {
    fontSize: 12,
    color: "#94A3B8",
    textAlign: "center",
    marginTop: 14,
  },
  pendingContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FBF1DC",
    padding: 12,
    borderRadius: 12,
    marginTop: 14,
    gap: 8,
  },
  pendingContainerText: { fontSize: 13, color: "#92600A", flex: 1 },

  infoCard: { ...CARD, padding: 14, marginBottom: 14 },
  infoRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  infoIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  infoBody: { flex: 1 },
  infoLabel: { fontSize: 11, color: "#94A3B8", fontWeight: "500" },
  infoValue: {
    fontSize: 13,
    fontWeight: "600",
    color: "#16233F",
    marginTop: 2,
  },
  infoDivider: { height: 1, backgroundColor: "#F1F3F7", marginVertical: 12 },
  smallButton: {
    backgroundColor: "#16233F",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
  },
  smallButtonText: { color: "#ffffff", fontSize: 11, fontWeight: "600" },
  pendingBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FBF1DC",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    gap: 4,
  },
  pendingBadgeText: { fontSize: 10, color: "#92600A", fontWeight: "600" },

  syncTop: { flexDirection: "row", alignItems: "center" },
  syncActions: { flexDirection: "row", gap: 10, marginTop: 12 },
  syncButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#16233F",
    paddingVertical: 11,
    borderRadius: 12,
    gap: 8,
  },
  syncButtonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
  clearButton: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FBE7E9",
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 12,
    gap: 6,
  },
  clearButtonText: { color: "#C8202F", fontSize: 13, fontWeight: "600" },

  historyCard: { ...CARD, padding: 18 },
  historyHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  countPill: {
    backgroundColor: "#F5F6F8",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  historyCount: { fontSize: 11, color: "#64748B", fontWeight: "500" },
  historyItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F3F7",
    gap: 12,
  },
  historyBar: { width: 4, alignSelf: "stretch", borderRadius: 2 },
  historyLeft: { flex: 1 },
  historyDate: {
    fontSize: 14,
    fontWeight: "700",
    color: "#16233F",
    marginBottom: 6,
  },
  historyTimes: { flexDirection: "row", gap: 16 },
  historyTimeItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  historyTimeIn: { fontSize: 13, color: "#1E8449", fontWeight: "500" },
  historyTimeOut: { fontSize: 13, color: "#C8202F", fontWeight: "500" },
  historyLocationItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 3,
  },
  historyLocationText: { fontSize: 11, color: "#64748B", flex: 1 },
  historyStatus: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
  },
  historyStatusText: { fontSize: 11, fontWeight: "700" },
  emptyState: { alignItems: "center", paddingVertical: 36, gap: 8 },
  emptyText: { fontSize: 15, fontWeight: "600", color: "#94A3B8" },
  emptySubtext: { fontSize: 12, color: "#CBD5E1", textAlign: "center" },

  paginationRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: "#F1F3F7",
  },
  pageButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: "#E9ECF2",
  },
  pageButtonDisabled: { backgroundColor: "#F5F6F8" },
  pageButtonText: { fontSize: 12, fontWeight: "600", color: "#16233F" },
  pageButtonTextDisabled: { color: "#CBD5E1" },
  pageIndicator: { fontSize: 12, color: "#64748B", fontWeight: "600" },

  loadingOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
    zIndex: 999,
  },
  loadingOverlayText: { color: "#ffffff", marginTop: 12, fontSize: 16 },
  modalOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
    zIndex: 1000,
  },
  modalContainer: {
    backgroundColor: "#ffffff",
    borderRadius: 20,
    width: "90%",
    maxHeight: "90%",
    padding: 20,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 16,
  },
  modalTitle: { fontSize: 18, fontWeight: "bold", color: "#16233F" },
  modalContent: { alignItems: "center", maxHeight: "80%" },
  modalLoadingText: { marginTop: 12, color: "#64748B" },
  modalLoadingOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 300,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(255,255,255,0.8)",
    borderRadius: 8,
  },
  modalImage: {
    width: "100%",
    height: 300,
    borderRadius: 12,
    marginBottom: 16,
    backgroundColor: "#F5F6F8",
  },
  modalInfoCard: {
    width: "100%",
    backgroundColor: "#F5F6F8",
    padding: 16,
    borderRadius: 12,
    gap: 4,
  },
  modalInfoLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: "#94A3B8",
    marginTop: 6,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  modalInfoValue: { fontSize: 14, color: "#16233F" },
  modalError: { paddingVertical: 40, alignItems: "center" },
  modalErrorText: { marginTop: 12, color: "#64748B", fontSize: 14 },
  modalCloseButton: {
    marginTop: 16,
    backgroundColor: "#16233F",
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: "center",
    width: "100%",
  },
  modalCloseButtonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
});

export default AttendanceScreen;