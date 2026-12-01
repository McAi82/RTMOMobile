// rtmo-mobile/src/screens/ScheduleScreen.tsx
import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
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
  RefreshControl,
  ActivityIndicator,
  Platform,
  Pressable,
  Modal,
} from "react-native";
import DateTimePicker, {
  type DateTimePickerEvent,
} from "@react-native-community/datetimepicker";
import {
  Map as MapLibreMap,
  Camera,
  ViewAnnotation,
} from "@maplibre/maplibre-react-native";
import { useAuth } from "../contexts/AuthContext";
import { useOffline } from "../contexts/OfflineContext";
import {
  getEnforcerSchedules,
  updateScheduleStatus as updateScheduleStatusApi,
} from "../api/client";
import Card from "../components/Card";
import { Ionicons } from "@expo/vector-icons";
import {
  cacheSchedulesForWeek,
  getCachedSchedulesForWeek,
} from "../services/offlineStorage";
import type { Schedule } from "../types/api";

/* ------------------------------------------------------------------ */
/* Types & constants                                                   */
/* ------------------------------------------------------------------ */

type FilterStatus = "all" | "scheduled" | "in_progress" | "completed";
type ViewTab = "today" | "week" | "all";

const ALL_TAB_PAGE_SIZE = 15;

/**
 * Duties start automatically at start_time and end automatically at
 * end_time + this grace period, so the enforcer can still time out after
 * the shift's nominal end.
 */
const DUTY_END_GRACE_MS = 60 * 60 * 1000;
/** How often the screen re-evaluates which duties are live. */
const STATUS_TICK_MS = 30 * 1000;

const MAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const FALLBACK_CENTER: [number, number] = [121.0, 14.6];

const SHIFT_META: Record<
  string,
  { label: string; icon: keyof typeof Ionicons.glyphMap; color: string }
> = {
  morning: { label: "Morning", icon: "sunny-outline", color: "#92600A" },
  afternoon: {
    label: "Afternoon",
    icon: "partly-sunny-outline",
    color: "#C2541F",
  },
  night: { label: "Night", icon: "moon-outline", color: "#3B5170" },
  full: { label: "Full Day", icon: "calendar-outline", color: "#16233F" },
};

const STATUS_META: Record<
  string,
  {
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    color: string;
    bg: string;
  }
> = {
  scheduled: {
    label: "Scheduled",
    icon: "calendar-outline",
    color: "#16233F",
    bg: "#E9ECF2",
  },
  in_progress: {
    label: "In Progress",
    icon: "time-outline",
    color: "#92600A",
    bg: "#FBF1DC",
  },
  completed: {
    label: "Completed",
    icon: "checkmark-circle-outline",
    color: "#1E8449",
    bg: "#E5F2EA",
  },
  cancelled: {
    label: "Cancelled",
    icon: "close-circle-outline",
    color: "#C8202F",
    bg: "#FBE7E9",
  },
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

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

const getWeekStartSunday = (date: Date): Date => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  return d;
};

const addDays = (date: Date, n: number): Date => {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
};

const toDateKey = (date: Date): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const isSameDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

const formatTime = (time?: string): string => {
  if (!time) return "";
  try {
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(time)) {
      const d = new Date(`2000-01-01T${time}`);
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    const d = new Date(time);
    if (!isNaN(d.getTime())) {
      return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
  } catch {
    /* fallthrough */
  }
  return time;
};

/** Minutes after midnight from "HH:MM[:SS]" or an ISO date-time. */
const timeToMinutes = (time?: string | null): number | null => {
  if (!time) return null;
  const m = /^(\d{2}):(\d{2})/.exec(time);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const d = new Date(time);
  if (isNaN(d.getTime())) return null;
  return d.getHours() * 60 + d.getMinutes();
};

/**
 * The real start / end of a duty as timestamps. An end time at or before
 * the start time is an overnight shift and falls on the next day.
 * `graceEnd` is when the duty actually closes (end + DUTY_END_GRACE_MS).
 */
const getScheduleWindow = (
  s: Schedule,
): { start: number; end: number; graceEnd: number } | null => {
  const key = normalizeDateKey(s.schedule_date);
  const startMin = timeToMinutes(s.start_time);
  const endMin = timeToMinutes(s.end_time);
  if (!key || startMin === null || endMin === null) return null;

  const day = parseDateKey(key);
  const start = new Date(day);
  start.setHours(0, startMin, 0, 0);
  const end = new Date(day);
  end.setHours(0, endMin, 0, 0);
  if (end.getTime() <= start.getTime()) end.setDate(end.getDate() + 1);

  return {
    start: start.getTime(),
    end: end.getTime(),
    graceEnd: end.getTime() + DUTY_END_GRACE_MS,
  };
};

/**
 * Status shown to the user. Cancelled / completed are final. Everything
 * else follows the clock: scheduled before start_time, in progress until
 * end_time + 1 hour, completed after that.
 */
const getEffectiveStatus = (s: Schedule, nowMs: number): string => {
  if (s.status === "cancelled" || s.status === "completed") return s.status;
  const w = getScheduleWindow(s);
  if (!w) return s.status;
  if (nowMs < w.start) return "scheduled";
  if (nowMs < w.graceEnd) return "in_progress";
  return "completed";
};

const getDayStatus = (items: Schedule[]) => {
  if (items.length === 0) {
    return {
      text: "Off",
      color: "#94A3B8",
      bg: "#F1F5F9",
      icon: "remove-circle-outline" as const,
    };
  }
  if (items.some((s) => s.status === "in_progress")) {
    return {
      text: "Active",
      color: "#92600A",
      bg: "#FBF1DC",
      icon: "time-outline" as const,
    };
  }
  if (items.every((s) => s.status === "completed")) {
    return {
      text: "Done",
      color: "#1E8449",
      bg: "#E5F2EA",
      icon: "checkmark-circle-outline" as const,
    };
  }
  if (items.some((s) => s.status === "scheduled")) {
    return {
      text: "Booked",
      color: "#16233F",
      bg: "#E9ECF2",
      icon: "calendar-outline" as const,
    };
  }
  return {
    text: "Cancelled",
    color: "#C8202F",
    bg: "#FBE7E9",
    icon: "close-circle-outline" as const,
  };
};

const getDutyCoords = (schedule: Schedule): [number, number] | null => {
  const loc = schedule.duty_location;
  if (!loc) return null;
  const lat = Number(loc.latitude);
  const lng = Number(loc.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat === 0 && lng === 0) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return [lng, lat];
};

/* ------------------------------------------------------------------ */
/* Sub-components                                                      */
/* ------------------------------------------------------------------ */

const StatusChip: React.FC<{ status: string }> = ({ status }) => {
  const meta = STATUS_META[status] ?? STATUS_META.scheduled;
  return (
    <View style={[styles.statusChip, { backgroundColor: meta.bg }]}>
      <Ionicons name={meta.icon} size={13} color={meta.color} />
      <Text style={[styles.statusChipText, { color: meta.color }]}>
        {meta.label}
      </Text>
    </View>
  );
};

const InfoRow: React.FC<{
  icon: keyof typeof Ionicons.glyphMap;
  text: string;
  muted?: boolean;
  numberOfLines?: number;
}> = ({ icon, text, muted, numberOfLines = 2 }) => (
  <View style={styles.infoRow}>
    <Ionicons name={icon} size={16} color={muted ? "#94A3B8" : "#64748B"} />
    <Text
      style={[
        styles.infoText,
        muted && { color: "#94A3B8", fontStyle: "italic" },
      ]}
      numberOfLines={numberOfLines}
    >
      {text}
    </Text>
  </View>
);

const EmptyState: React.FC<{ date?: Date; nextDate?: Date | null; text?: string; hint?: string }> = ({
  date,
  nextDate,
  text,
  hint,
}) => (
  <View style={styles.emptyState}>
    <View style={styles.emptyIconWrap}>
      <Ionicons name="calendar-clear-outline" size={40} color="#94A3B8" />
    </View>
    <Text style={styles.emptyTitle}>{text ?? "No duty scheduled"}</Text>
    {date ? (
      <Text style={styles.emptySubtitle}>
        {date.toLocaleDateString("en-US", {
          weekday: "long",
          month: "long",
          day: "numeric",
        })}
      </Text>
    ) : null}
    {hint ? <Text style={styles.emptyHint}>{hint}</Text> : null}
    {!hint && nextDate ? (
      <Text style={styles.emptyHint}>
        Next duty:{" "}
        {nextDate.toLocaleDateString("en-US", {
          weekday: "short",
          month: "short",
          day: "numeric",
        })}
      </Text>
    ) : null}
  </View>
);

/* ---------- Schedule card ---------- */

interface ScheduleCardProps {
  schedule: Schedule;
  onStatusChange: (
    scheduleId: number,
    newStatus: string,
    previousStatus: string,
  ) => void;
  onShowLocation: (schedule: Schedule) => void;
  showDate?: boolean;
}

const ScheduleCard: React.FC<ScheduleCardProps> = ({
  schedule,
  onStatusChange,
  onShowLocation,
  showDate = false,
}) => {
  const shift = schedule.shift_type
    ? SHIFT_META[schedule.shift_type]
    : undefined;

  const start = formatTime(schedule.start_time);
  const end = formatTime(schedule.end_time);
  const hasCoords = getDutyCoords(schedule) !== null;

  const windowInfo = getScheduleWindow(schedule);
  const timeOutUntil = windowInfo
    ? formatTime(new Date(windowInfo.graceEnd).toISOString())
    : "";

  const handleCancel = () => {
    Alert.alert(
      "Cancel Shift?",
      "This will mark the shift as cancelled. You can undo for a few seconds afterwards.",
      [
        { text: "Keep", style: "cancel" },
        {
          text: "Cancel Shift",
          style: "destructive",
          onPress: () =>
            onStatusChange(schedule.schedule_id, "cancelled", schedule.status),
        },
      ],
    );
  };

  const isTerminal =
    schedule.status === "completed" || schedule.status === "cancelled";

  return (
    <Card style={styles.card}>
      <View style={styles.cardTop}>
        <View style={styles.timeBlock}>
          <Ionicons name="time-outline" size={18} color="#16233F" />
          <Text style={styles.timeText}>
            {start} – {end}
          </Text>
        </View>
        <StatusChip status={schedule.status} />
      </View>

      {showDate ? (
        <Text style={styles.cardDateLabel}>
          {parseDateKey(normalizeDateKey(schedule.schedule_date)).toLocaleDateString("en-US", {
            weekday: "long",
            month: "short",
            day: "numeric",
            year: "numeric",
          })}
        </Text>
      ) : null}

      <View style={styles.cardBody}>
        {shift ? <InfoRow icon={shift.icon} text={shift.label} /> : null}

        {schedule.duty_location ? (
  <Pressable
    onPress={() => hasCoords && onShowLocation(schedule)}
    disabled={!hasCoords}
    style={styles.locationRow}
  >
    <Ionicons
      name="location-outline"
      size={16}
      color={hasCoords ? "#1E8449" : "#64748B"}
    />
    <View style={{ flex: 1 }}>
      <Text
        style={[
          styles.infoText,
          hasCoords && styles.locationTextTappable,
        ]}
        numberOfLines={1}
      >
        {schedule.duty_location.name || "Unnamed location"}
      </Text>
      {schedule.duty_location.radius ? (
        <Text style={styles.radiusHint}>
          Must be within {schedule.duty_location.radius} m to time in
        </Text>
      ) : null}
    </View>
    {hasCoords ? (
      <Ionicons
        name="map-outline"
        size={16}
        color="#1E8449"
        style={{ marginLeft: 4 }}
      />
    ) : null}
  </Pressable>
) : (
  <InfoRow icon="location-outline" text="No location set" muted />
)}

        {schedule.duties ? (
          <InfoRow icon="list-outline" text={schedule.duties} />
        ) : null}

        {schedule.notes ? (
          <InfoRow icon="document-text-outline" text={schedule.notes} muted />
        ) : null}

        {schedule.status === "in_progress" && timeOutUntil ? (
          <InfoRow
            icon="timer-outline"
            text={`Duty started automatically · time out until ${timeOutUntil}`}
            muted
          />
        ) : null}
      </View>

      {!isTerminal ? (
        <View style={styles.cardActions}>
          <Pressable onPress={handleCancel} style={styles.ghostAction}>
            <Ionicons name="close" size={16} color="#C8202F" />
            <Text style={styles.ghostActionText}>Cancel</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.terminalRow}>
          <Ionicons
            name={
              schedule.status === "completed"
                ? "checkmark-circle"
                : "close-circle"
            }
            size={18}
            color={schedule.status === "completed" ? "#1E8449" : "#C8202F"}
          />
          <Text
            style={[
              styles.terminalText,
              {
                color:
                  schedule.status === "completed" ? "#1E8449" : "#C8202F",
              },
            ]}
          >
            {schedule.status === "completed"
              ? "Duty completed"
              : "Duty cancelled"}
          </Text>
        </View>
      )}
    </Card>
  );
};

/* ---------- Duty Location Map Modal ---------- */

interface DutyMapModalProps {
  visible: boolean;
  onClose: () => void;
  schedules: Schedule[];
}

const DutyMapModal: React.FC<DutyMapModalProps> = ({
  visible,
  onClose,
  schedules,
}) => {
  const pins = useMemo(
    () =>
      schedules
        .map((s) => ({ schedule: s, coords: getDutyCoords(s) }))
        .filter(
          (p): p is { schedule: Schedule; coords: [number, number] } =>
            p.coords !== null,
        ),
    [schedules],
  );

  const centerCoord: [number, number] =
    pins.length > 0 ? pins[0].coords : FALLBACK_CENTER;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <View style={styles.mapModalOverlay}>
        <View style={styles.mapModalContent}>
          <View style={styles.mapModalHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.mapModalTitle}>Duty Locations</Text>
              <Text style={styles.mapModalSubtitle}>
                {pins.length} location{pins.length === 1 ? "" : "s"}
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={24} color="#16233F" />
            </Pressable>
          </View>

          {pins.length === 0 ? (
            <View style={styles.mapEmptyState}>
              <Ionicons name="location-outline" size={48} color="#CBD5E1" />
              <Text style={styles.mapEmptyText}>
                No duty locations set for this day
              </Text>
            </View>
          ) : (
            <MapLibreMap
              style={styles.map}
              mapStyle={MAP_STYLE_URL}
              logo={false}
              attribution={false}
            >
              <Camera initialViewState={{ center: centerCoord, zoom: 15 }} />
              {pins.map(({ schedule, coords }) => (
                <ViewAnnotation
                  key={schedule.schedule_id}
                  id={String(schedule.schedule_id)}
                  lngLat={coords}
                  anchor="bottom"
                >
                  <View style={styles.markerWrap}>
                    <View style={styles.markerPin}>
                      <Ionicons name="location" size={16} color="#ffffff" />
                    </View>
                    <View style={styles.markerLabelWrap}>
                      <Text style={styles.markerLabel} numberOfLines={1}>
                        {schedule.duty_location?.name ?? "Duty"}
                      </Text>
                    </View>
                  </View>
                </ViewAnnotation>
              ))}
            </MapLibreMap>
          )}
        </View>
      </View>
    </Modal>
  );
};

/* ------------------------------------------------------------------ */
/* Main screen                                                         */
/* ------------------------------------------------------------------ */

const ScheduleScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const tabBarHeight = useContext(BottomTabBarHeightContext) ?? 0;
  const { user } = useAuth();
  const { isOfflineMode } = useOffline();
  const enforcerId = user?.user_id;

  const [viewTab, setViewTab] = useState<ViewTab>("week");
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [weekStart, setWeekStart] = useState<Date>(() =>
    getWeekStartSunday(new Date()),
  );

  const [weekSchedules, setWeekSchedules] = useState<Schedule[]>([]);
  const [allSchedules, setAllSchedules] = useState<Schedule[]>([]);

  // Clock that drives automatic start / end of duties.
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), STATUS_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filterStatus, setFilterStatus] = useState<FilterStatus>("all");

  const [undoState, setUndoState] = useState<{
    scheduleId: number;
    previousStatus: string;
    visible: boolean;
  } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showMap, setShowMap] = useState(false);

  // Pagination for "All" tab
  const [allPage, setAllPage] = useState(1);

  /* -------------------------- Data fetch -------------------------- */

  const fetchWeek = useCallback(
    async (anchor: Date, isRefresh: boolean) => {
      if (!enforcerId) return;
      if (!isRefresh) setLoading(true);

      const start = getWeekStartSunday(anchor);
      const end = addDays(start, 6);
      const startKey = toDateKey(start);
      const endKey = toDateKey(end);

      if (!isOfflineMode) {
        try {
          const response = await getEnforcerSchedules(enforcerId, {
            start_date: startKey,
            end_date: endKey,
          });
          const list: Schedule[] = Array.isArray(response?.data)
            ? response.data
            : [];
          setWeekSchedules(list);
          await cacheSchedulesForWeek(startKey, endKey, list);
          setLoading(false);
          setRefreshing(false);
          return;
        } catch (error: any) {
          console.warn("[Schedule] week fetch failed:", error?.message);
        }
      }

      const cached = await getCachedSchedulesForWeek(startKey, endKey);
      if (cached) {
        setWeekSchedules(cached as Schedule[]);
      } else if (!isRefresh) {
        setWeekSchedules([]);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [enforcerId, isOfflineMode],
  );

  /**
   * "All" tab: fetch a very wide date range so we can paginate through
   * past + future schedules. We use the same endpoint with a wide range.
   */
  const fetchAll = useCallback(
    async (isRefresh: boolean) => {
      if (!enforcerId) return;
      if (!isRefresh) setLoading(true);

      const start = addDays(new Date(), -180);
      const end = addDays(new Date(), 180);
      const startKey = toDateKey(start);
      const endKey = toDateKey(end);

      if (!isOfflineMode) {
        try {
          const response = await getEnforcerSchedules(enforcerId, {
            start_date: startKey,
            end_date: endKey,
          });
          const list: Schedule[] = Array.isArray(response?.data)
            ? response.data
            : [];
          // Show most recent first.
          list.sort((a, b) =>
            normalizeDateKey(b.schedule_date).localeCompare(
              normalizeDateKey(a.schedule_date),
            ),
          );
          setAllSchedules(list);
          setLoading(false);
          setRefreshing(false);
          return;
        } catch (error: any) {
          console.warn("[Schedule] all fetch failed:", error?.message);
        }
      }

      // Offline: reuse whatever week cache we have, flattened.
      const weeks: Schedule[] = [];
      for (let w = -12; w <= 12; w++) {
        const anchor = addDays(weekStart, w * 7);
        const s = toDateKey(getWeekStartSunday(anchor));
        const e = toDateKey(addDays(getWeekStartSunday(anchor), 6));
        const cached = await getCachedSchedulesForWeek(s, e);
        if (cached) weeks.push(...(cached as Schedule[]));
      }
      weeks.sort((a, b) =>
        normalizeDateKey(b.schedule_date).localeCompare(
              normalizeDateKey(a.schedule_date),
            ),
      );
      setAllSchedules(weeks);
      setLoading(false);
      setRefreshing(false);
    },
    [enforcerId, isOfflineMode, weekStart],
  );

  useEffect(() => {
    if (!enforcerId) {
      setLoading(false);
      return;
    }
    if (viewTab === "all") {
      fetchAll(false);
    } else {
      fetchWeek(weekStart, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enforcerId, weekStart, isOfflineMode, viewTab]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  // Reset pagination when tab changes.
  useEffect(() => {
    setAllPage(1);
  }, [viewTab]);

  /* -------------------------- Derived -------------------------- */

  const weekDays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart],
  );

  // Same schedules, with the status worked out from the clock.
  const liveWeekSchedules = useMemo(
    () =>
      weekSchedules.map((s) => ({
        ...s,
        status: getEffectiveStatus(s, nowMs) as Schedule["status"],
      })),
    [weekSchedules, nowMs],
  );
  const liveAllSchedules = useMemo(
    () =>
      allSchedules.map((s) => ({
        ...s,
        status: getEffectiveStatus(s, nowMs) as Schedule["status"],
      })),
    [allSchedules, nowMs],
  );

  const schedulesByDay = useMemo(() => {
    const map = new Map<string, Schedule[]>();
    for (const s of liveWeekSchedules) {
      const key = normalizeDateKey(s.schedule_date);
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(s);
    }
    return map;
  }, [liveWeekSchedules]);

  const selectedKey = toDateKey(selectedDate);

  const todaySchedules = useMemo(() => {
    const key = toDateKey(new Date());
    const all = schedulesByDay.get(key) ?? [];
    return [...all].sort((a, b) =>
      (a.start_time || "").localeCompare(b.start_time || ""),
    );
  }, [schedulesByDay]);

  const selectedDaySchedules = useMemo(() => {
    const all = schedulesByDay.get(selectedKey) ?? [];
    const sorted = [...all].sort((a, b) =>
      (a.start_time || "").localeCompare(b.start_time || ""),
    );
    if (filterStatus === "all") return sorted;
    return sorted.filter((s) => s.status === filterStatus);
  }, [schedulesByDay, selectedKey, filterStatus]);

  const filterCounts = useMemo(() => {
    const all = schedulesByDay.get(selectedKey) ?? [];
    return {
      all: all.length,
      scheduled: all.filter((s) => s.status === "scheduled").length,
      in_progress: all.filter((s) => s.status === "in_progress").length,
      completed: all.filter((s) => s.status === "completed").length,
    };
  }, [schedulesByDay, selectedKey]);

  const nextScheduledDate = useMemo(() => {
    const start = new Date(selectedDate);
    start.setHours(0, 0, 0, 0);
    for (let i = 1; i <= 90; i++) {
      const d = addDays(start, i);
      const items = schedulesByDay.get(toDateKey(d));
      if (items && items.some((s) => s.status === "scheduled")) return d;
    }
    return null;
  }, [selectedDate, schedulesByDay]);

  const dayHasAnyLocation = useMemo(
    () => selectedDaySchedules.some((s) => getDutyCoords(s) !== null),
    [selectedDaySchedules],
  );

  // Pagination for All tab.
  const totalAllPages = Math.max(
    1,
    Math.ceil(allSchedules.length / ALL_TAB_PAGE_SIZE),
  );

  const paginatedAllSchedules = useMemo(() => {
    const start = (allPage - 1) * ALL_TAB_PAGE_SIZE;
    return liveAllSchedules.slice(start, start + ALL_TAB_PAGE_SIZE);
  }, [liveAllSchedules, allPage]);

  const canGoPrevAll = allPage > 1;
  const canGoNextAll = allPage < totalAllPages;

  /* -------------------------- Actions -------------------------- */

  const handleRefresh = useCallback(() => {
    if (isOfflineMode) {
      Alert.alert(
        "Offline Mode",
        "Schedule data can't be refreshed while offline. Turn off offline mode to sync.",
      );
      setRefreshing(false);
      return;
    }
    setRefreshing(true);
    if (viewTab === "all") {
      fetchAll(true);
    } else {
      fetchWeek(weekStart, true);
    }
  }, [fetchAll, fetchWeek, weekStart, isOfflineMode, viewTab]);

  const showUndoBanner = useCallback(
    (scheduleId: number, previousStatus: string) => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      setUndoState({ scheduleId, previousStatus, visible: true });
      undoTimerRef.current = setTimeout(() => {
        setUndoState((s) => (s ? { ...s, visible: false } : s));
      }, 5000);
    },
    [],
  );

  const applyStatusLocally = useCallback(
    (scheduleId: number, newStatus: string) => {
      setWeekSchedules((prev) =>
        prev.map((s) =>
          s.schedule_id === scheduleId
            ? { ...s, status: newStatus as any }
            : s,
        ),
      );
      setAllSchedules((prev) =>
        prev.map((s) =>
          s.schedule_id === scheduleId
            ? { ...s, status: newStatus as any }
            : s,
        ),
      );
    },
    [],
  );

  const handleStatusChange = useCallback(
    async (scheduleId: number, newStatus: string, shownStatus: string) => {
      // The card shows a clock-derived status; undo must restore what the
      // server actually had.
      const stored = [...weekSchedules, ...allSchedules].find(
        (s) => s.schedule_id === scheduleId,
      );
      const previousStatus = stored?.status ?? shownStatus;
      applyStatusLocally(scheduleId, newStatus);
      try {
        await updateScheduleStatusApi(scheduleId, newStatus);
        showUndoBanner(scheduleId, previousStatus);
      } catch (err: any) {
        applyStatusLocally(scheduleId, previousStatus);
        Alert.alert(
          "Update Failed",
          err?.response?.data?.message ||
          "Could not update the schedule. Please try again.",
        );
      }
    },
    [applyStatusLocally, showUndoBanner, weekSchedules, allSchedules],
  );

  const handleUndo = useCallback(async () => {
    if (!undoState) return;
    const { scheduleId, previousStatus } = undoState;
    applyStatusLocally(scheduleId, previousStatus);
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoState(null);
    try {
      await updateScheduleStatusApi(scheduleId, previousStatus);
    } catch {
      fetchWeek(weekStart, true);
      Alert.alert("Undo Failed", "The change could not be reverted.");
    }
  }, [undoState, applyStatusLocally, fetchWeek, weekStart]);

  const goToWeek = (offsetWeeks: number) => {
    const next = addDays(weekStart, offsetWeeks * 7);
    setWeekStart(next);
    if (selectedDate < next || selectedDate > addDays(next, 6)) {
      setSelectedDate(next);
    }
  };

  const goToToday = () => {
    const today = new Date();
    setWeekStart(getWeekStartSunday(today));
    setSelectedDate(today);
    setViewTab("today");
  };

  const onDatePicked = (_event: DateTimePickerEvent, date?: Date): void => {
    if (Platform.OS === "android") setShowDatePicker(false);
    if (date) {
      setSelectedDate(date);
      if (date < weekStart || date > addDays(weekStart, 6)) {
        setWeekStart(getWeekStartSunday(date));
      }
      setViewTab("week");
    }
  };

  const handleShowLocation = useCallback((_schedule: Schedule) => {
    setShowMap(true);
  }, []);

  /* -------------------------- Render -------------------------- */

  if (loading && weekSchedules.length === 0 && allSchedules.length === 0) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#16233F" />
        <Text style={styles.loadingText}>Loading your schedules…</Text>
      </View>
    );
  }

  const isThisWeek =
    toDateKey(weekStart) === toDateKey(getWeekStartSunday(new Date()));

  const weekRangeLabel = `${weekDays[0].toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  })} – ${weekDays[6].toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  })}`;

  return (
    <View style={styles.container}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
      <View style={styles.container}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.eyebrow}>RTMO</Text>
            <Text style={styles.headerTitle}>My Schedule</Text>
            <Text style={styles.headerSubtitle} numberOfLines={1}>
              {user?.firstname} {user?.lastname}
            </Text>
          </View>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {user?.firstname?.charAt(0) ?? "E"}
              {user?.lastname?.charAt(0) ?? ""}
            </Text>
          </View>
        </View>

        {isOfflineMode ? (
          <View style={styles.offlineBanner}>
            <Ionicons name="wifi-outline" size={14} color="#92600A" />
            <Text style={styles.offlineBannerText}>
              Offline mode — showing cached schedules
            </Text>
          </View>
        ) : null}

        {/* ---------- View tab selector ---------- */}
        <View style={styles.tabRow}>
          <Pressable
            onPress={() => setViewTab("today")}
            style={[styles.tabBtn, viewTab === "today" && styles.tabBtnActive]}
          >
            <Ionicons
              name="today-outline"
              size={15}
              color={viewTab === "today" ? "#ffffff" : "#64748B"}
            />
            <Text
              style={[
                styles.tabBtnText,
                viewTab === "today" && styles.tabBtnTextActive,
              ]}
            >
              Today
            </Text>
            {todaySchedules.length > 0 ? (
              <View
                style={[
                  styles.tabCount,
                  viewTab === "today" && styles.tabCountActive,
                ]}
              >
                <Text
                  style={[
                    styles.tabCountText,
                    viewTab === "today" && styles.tabCountTextActive,
                  ]}
                >
                  {todaySchedules.length}
                </Text>
              </View>
            ) : null}
          </Pressable>

          <Pressable
            onPress={() => setViewTab("week")}
            style={[styles.tabBtn, viewTab === "week" && styles.tabBtnActive]}
          >
            <Ionicons
              name="calendar-outline"
              size={15}
              color={viewTab === "week" ? "#ffffff" : "#64748B"}
            />
            <Text
              style={[
                styles.tabBtnText,
                viewTab === "week" && styles.tabBtnTextActive,
              ]}
            >
              This Week
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setViewTab("all")}
            style={[styles.tabBtn, viewTab === "all" && styles.tabBtnActive]}
          >
            <Ionicons
              name="albums-outline"
              size={15}
              color={viewTab === "all" ? "#ffffff" : "#64748B"}
            />
            <Text
              style={[
                styles.tabBtnText,
                viewTab === "all" && styles.tabBtnTextActive,
              ]}
            >
              All
            </Text>
            {allSchedules.length > 0 ? (
              <View
                style={[
                  styles.tabCount,
                  viewTab === "all" && styles.tabCountActive,
                ]}
              >
                <Text
                  style={[
                    styles.tabCountText,
                    viewTab === "all" && styles.tabCountTextActive,
                  ]}
                >
                  {allSchedules.length}
                </Text>
              </View>
            ) : null}
          </Pressable>
        </View>

        {/* ================= TODAY TAB ================= */}
        {viewTab === "today" ? (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={[
              styles.listContent,
              { paddingBottom: Math.max(tabBarHeight, insets.bottom) + 40 },
            ]}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleRefresh}
                tintColor="#16233F"
              />
            }
            showsVerticalScrollIndicator={false}
          >
            <Text style={styles.todayHeader}>
              {new Date().toLocaleDateString("en-US", {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
            </Text>
            {todaySchedules.length === 0 ? (
              <EmptyState
                text="Nothing scheduled today"
                hint="Enjoy your day off."
              />
            ) : (
              todaySchedules.map((s) => (
                <ScheduleCard
                  key={s.schedule_id}
                  schedule={s}
                  onStatusChange={handleStatusChange}
                  onShowLocation={handleShowLocation}
                />
              ))
            )}
          </ScrollView>
        ) : null}

        {/* ================= WEEK TAB ================= */}
        {viewTab === "week" ? (
          <>
            <View style={styles.weekNav}>
              <Pressable
                onPress={() => goToWeek(-1)}
                style={styles.weekNavBtn}
                hitSlop={10}
              >
                <Ionicons name="chevron-back" size={22} color="#16233F" />
              </Pressable>

              <View style={styles.weekNavCenter}>
                <Text style={styles.weekNavRange}>{weekRangeLabel}</Text>
                {!isThisWeek ? (
                  <Pressable onPress={goToToday}>
                    <Text style={styles.thisWeekLink}>Jump to this week</Text>
                  </Pressable>
                ) : (
                  <Text style={styles.thisWeekLabel}>This week</Text>
                )}
              </View>

              <Pressable
                onPress={() => goToWeek(1)}
                style={styles.weekNavBtn}
                hitSlop={10}
              >
                <Ionicons name="chevron-forward" size={22} color="#16233F" />
              </Pressable>
            </View>

            <View style={styles.weekStrip}>
              {weekDays.map((day) => {
                const key = toDateKey(day);
                const items = schedulesByDay.get(key) ?? [];
                const status = getDayStatus(items);
                const isSelected = isSameDay(day, selectedDate);
                const isToday = isSameDay(day, new Date());

                return (
                  <Pressable
                    key={key}
                    onPress={() => setSelectedDate(day)}
                    style={[
                      styles.dayCell,
                      isToday && styles.dayCellToday,
                      isSelected && styles.dayCellSelected,
                    ]}
                  >
                    <Text
                      style={[
                        styles.dayName,
                        isSelected && styles.dayNameSelected,
                      ]}
                    >
                      {day.toLocaleDateString("en-US", { weekday: "short" })}
                    </Text>
                    <Text
                      style={[
                        styles.dayNumber,
                        isSelected && styles.dayNumberSelected,
                      ]}
                    >
                      {day.getDate()}
                    </Text>
                    <View
                      style={[
                        styles.dayDot,
                        {
                          backgroundColor: items.length
                            ? status.color
                            : "transparent",
                        },
                      ]}
                    />
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.dayHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.dayHeaderDate}>
                  {selectedDate.toLocaleDateString("en-US", {
                    weekday: "long",
                    month: "long",
                    day: "numeric",
                  })}
                </Text>
                <Text style={styles.dayHeaderCount}>
                  {filterCounts.all === 0
                    ? "No duties scheduled"
                    : `${filterCounts.all} ${filterCounts.all === 1 ? "duty" : "duties"
                    } scheduled`}
                </Text>
              </View>
              {dayHasAnyLocation ? (
                <Pressable
                  onPress={() => setShowMap(true)}
                  style={styles.mapBtn}
                  hitSlop={8}
                >
                  <Ionicons name="map-outline" size={16} color="#92600A" />
                  <Text style={styles.mapBtnText}>Map</Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => setShowDatePicker(true)}
                style={styles.jumpBtn}
                hitSlop={8}
              >
                <Ionicons name="calendar-outline" size={16} color="#16233F" />
                <Text style={styles.jumpBtnText}>Jump</Text>
              </Pressable>
            </View>

            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={[
                styles.listContent,
                { paddingBottom: Math.max(tabBarHeight, insets.bottom) + 40 },
              ]}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={handleRefresh}
                  tintColor="#16233F"
                />
              }
              showsVerticalScrollIndicator={false}
            >
              {selectedDaySchedules.length === 0 ? (
                <EmptyState date={selectedDate} nextDate={nextScheduledDate} />
              ) : (
                selectedDaySchedules.map((s) => (
                  <ScheduleCard
                    key={s.schedule_id}
                    schedule={s}
                    onStatusChange={handleStatusChange}
                    onShowLocation={handleShowLocation}
                  />
                ))
              )}
            </ScrollView>
          </>
        ) : null}

        {/* ================= ALL TAB ================= */}
        {viewTab === "all" ? (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={[
              styles.listContent,
              { paddingBottom: Math.max(tabBarHeight, insets.bottom) + 40 },
            ]}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleRefresh}
                tintColor="#16233F"
              />
            }
            showsVerticalScrollIndicator={false}
          >
            {allSchedules.length === 0 ? (
              <EmptyState
                text="No schedules on record"
                hint="Your duty history and upcoming shifts will appear here."
              />
            ) : (
              <>
                {paginatedAllSchedules.map((s) => (
                  <ScheduleCard
                    key={s.schedule_id}
                    schedule={s}
                    onStatusChange={handleStatusChange}
                    onShowLocation={handleShowLocation}
                    showDate
                  />
                ))}

                {/* ---------- Pagination ---------- */}
                {totalAllPages > 1 ? (
                  <View style={styles.paginationRow}>
                    <Pressable
                      style={[
                        styles.pageButton,
                        !canGoPrevAll && styles.pageButtonDisabled,
                      ]}
                      onPress={() =>
                        canGoPrevAll && setAllPage((p) => Math.max(1, p - 1))
                      }
                      disabled={!canGoPrevAll}
                    >
                      <Ionicons
                        name="chevron-back"
                        size={16}
                        color={canGoPrevAll ? "#16233F" : "#CBD5E1"}
                      />
                      <Text
                        style={[
                          styles.pageButtonText,
                          !canGoPrevAll && styles.pageButtonTextDisabled,
                        ]}
                      >
                        Prev
                      </Text>
                    </Pressable>

                    <Text style={styles.pageIndicator}>
                      Page {allPage} of {totalAllPages}
                    </Text>

                    <Pressable
                      style={[
                        styles.pageButton,
                        !canGoNextAll && styles.pageButtonDisabled,
                      ]}
                      onPress={() =>
                        canGoNextAll &&
                        setAllPage((p) => Math.min(totalAllPages, p + 1))
                      }
                      disabled={!canGoNextAll}
                    >
                      <Text
                        style={[
                          styles.pageButtonText,
                          !canGoNextAll && styles.pageButtonTextDisabled,
                        ]}
                      >
                        Next
                      </Text>
                      <Ionicons
                        name="chevron-forward"
                        size={16}
                        color={canGoNextAll ? "#16233F" : "#CBD5E1"}
                      />
                    </Pressable>
                  </View>
                ) : null}
              </>
            )}
          </ScrollView>
        ) : null}

        {undoState?.visible ? (
          <View style={styles.undoBanner}>
            <Ionicons name="checkmark-circle" size={18} color="#1E8449" />
            <Text style={styles.undoText}>Status updated</Text>
            <Pressable onPress={handleUndo} hitSlop={8}>
              <Text style={styles.undoAction}>UNDO</Text>
            </Pressable>
          </View>
        ) : null}

        {showDatePicker && Platform.OS === "android" ? (
          <DateTimePicker
            value={selectedDate}
            mode="date"
            display="default"
            onChange={onDatePicked}
          />
        ) : null}
        {Platform.OS === "ios" && showDatePicker ? (
          <View style={styles.iosPickerSheet}>
            <View style={styles.iosPickerHeader}>
              <Pressable onPress={() => setShowDatePicker(false)}>
                <Text style={styles.iosPickerDone}>Done</Text>
              </Pressable>
            </View>
            <DateTimePicker
              value={selectedDate}
              mode="date"
              display="spinner"
              onChange={onDatePicked}
            />
          </View>
        ) : null}

        <DutyMapModal
          visible={showMap}
          onClose={() => setShowMap(false)}
          schedules={
            viewTab === "today"
              ? todaySchedules
              : viewTab === "week"
                ? selectedDaySchedules
                : paginatedAllSchedules
          }
        />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F5F6F8" },

  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F5F6F8",
  },
  loadingText: { marginTop: 12, color: "#64748B", fontSize: 13 },

  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 24,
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
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#F0B429",
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 12,
  },
  avatarText: { fontSize: 18, fontWeight: "bold", color: "#16233F" },

  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#FBF1DC",
    marginHorizontal: 16,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  offlineBannerText: { fontSize: 12, color: "#92600A", flex: 1 },

  /* ---------- Tab selector ---------- */
  tabRow: {
    flexDirection: "row",
    marginHorizontal: 16,
    marginTop: 14,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    padding: 4,
    gap: 4,
    shadowColor: "#16233F",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.06,
    shadowRadius: 12,
    elevation: 3,
  },
  tabBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 10,
    borderRadius: 8,
  },
  tabBtnActive: { backgroundColor: "#16233F" },
  tabBtnText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#64748B",
  },
  tabBtnTextActive: { color: "#ffffff" },
  tabCount: {
    minWidth: 18,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 9,
    backgroundColor: "#E9ECF2",
    alignItems: "center",
    marginLeft: 2,
  },
  tabCountActive: { backgroundColor: "#F0B429" },
  tabCountText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#16233F",
  },
  tabCountTextActive: { color: "#16233F" },

  /* ---------- Today tab ---------- */
  todayHeader: {
    fontSize: 13,
    fontWeight: "600",
    color: "#64748B",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginBottom: 12,
    marginTop: 4,
  },

  /* ---------- Week nav ---------- */
  weekNav: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 8,
    paddingVertical: 8,
    backgroundColor: "#ffffff",
    borderRadius: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  weekNavBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  weekNavCenter: { alignItems: "center", flex: 1 },
  weekNavRange: { fontSize: 14, fontWeight: "600", color: "#16233F" },
  thisWeekLabel: { fontSize: 11, color: "#94A3B8", marginTop: 2 },
  thisWeekLink: {
    fontSize: 11,
    color: "#1E8449",
    fontWeight: "600",
    marginTop: 2,
  },

  weekStrip: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginHorizontal: 12,
    marginTop: 12,
    paddingHorizontal: 4,
    paddingVertical: 8,
    backgroundColor: "#ffffff",
    borderRadius: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  dayCell: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    marginHorizontal: 2,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: "transparent",
  },
  dayCellToday: { backgroundColor: "#F5F6F8" },
  dayCellSelected: {
    backgroundColor: "#16233F",
    borderColor: "#16233F",
  },
  dayName: {
    fontSize: 11,
    color: "#94A3B8",
    fontWeight: "600",
  },
  dayNameSelected: { color: "#F0B429" },
  dayNumber: {
    fontSize: 17,
    fontWeight: "700",
    color: "#1F2937",
    marginTop: 2,
  },
  dayNumberSelected: { color: "#ffffff" },
  dayDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginTop: 5,
  },

  dayHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 18,
    marginHorizontal: 20,
  },
  dayHeaderDate: { fontSize: 16, fontWeight: "700", color: "#16233F" },
  dayHeaderCount: { fontSize: 12, color: "#64748B", marginTop: 2 },
  jumpBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "#E9ECF2",
    marginLeft: 6,
  },
  jumpBtnText: { fontSize: 12, color: "#16233F", fontWeight: "600" },

  mapBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "#FBF1DC",
    marginLeft: 6,
  },
  mapBtnText: { fontSize: 12, color: "#92600A", fontWeight: "600" },

  listContent: { padding: 16, paddingTop: 8, paddingBottom: 40 },

  card: { padding: 16, marginBottom: 12 },
  cardTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  timeBlock: { flexDirection: "row", alignItems: "center", gap: 6 },
  timeText: { fontSize: 15, fontWeight: "700", color: "#16233F" },
  cardDateLabel: {
    fontSize: 12,
    color: "#64748B",
    marginTop: 8,
    fontWeight: "500",
  },
  statusChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  statusChipText: { fontSize: 11, fontWeight: "700" },
  cardBody: { paddingTop: 12, gap: 8 },
  infoRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  infoText: { flex: 1, fontSize: 13, color: "#334155", lineHeight: 18 },

  locationRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 4,
  },
  locationTextTappable: {
    color: "#1E8449",
    textDecorationLine: "underline",
    fontWeight: "600",
  },

  cardActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
  },
  primaryAction: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: 10,
  },
  startAction: { backgroundColor: "#16233F" },
  completeAction: { backgroundColor: "#1E8449" },
  primaryActionText: { color: "#ffffff", fontSize: 13, fontWeight: "700" },
  ghostAction: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: "#FBE7E9",
  },
  ghostActionText: { color: "#C8202F", fontSize: 13, fontWeight: "700" },
  terminalRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: "#F1F5F9",
  },
  terminalText: { fontSize: 13, fontWeight: "600" },

  emptyState: {
    alignItems: "center",
    paddingVertical: 48,
    paddingHorizontal: 20,
  },
  emptyIconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  emptyTitle: { fontSize: 16, fontWeight: "700", color: "#334155" },
  emptySubtitle: { fontSize: 13, color: "#64748B", marginTop: 4 },
  emptyHint: {
    fontSize: 12,
    color: "#94A3B8",
    marginTop: 12,
    textAlign: "center",
  },

  /* ---------- Pagination ---------- */
  paginationRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 8,
    marginBottom: 8,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: "#E9ECF2",
  },
  radiusHint: {
  fontSize: 11,
  color: '#92600A',
  marginTop: 2,
},
  pageButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: "#E9ECF2",
  },
  pageButtonDisabled: { backgroundColor: "#F5F6F8" },
  pageButtonText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#16233F",
  },
  pageButtonTextDisabled: { color: "#CBD5E1" },
  pageIndicator: { fontSize: 12, color: "#64748B", fontWeight: "600" },

  undoBanner: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#16233F",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 5,
  },
  undoText: { color: "#ffffff", fontSize: 13, flex: 1, fontWeight: "500" },
  undoAction: {
    color: "#F0B429",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.5,
  },

  iosPickerSheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 24,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 8,
  },
  iosPickerHeader: {
    flexDirection: "row",
    justifyContent: "flex-end",
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  iosPickerDone: { color: "#1E8449", fontWeight: "700", fontSize: 14 },

  mapModalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  mapModalContent: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    width: "92%",
    height: "70%",
    overflow: "hidden",
  },
  mapModalHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#E9ECF2",
  },
  mapModalTitle: { fontSize: 16, fontWeight: "700", color: "#16233F" },
  mapModalSubtitle: { fontSize: 12, color: "#64748B", marginTop: 2 },
  map: { flex: 1 },
  mapEmptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  mapEmptyText: {
    marginTop: 12,
    fontSize: 13,
    color: "#94A3B8",
    textAlign: "center",
  },

  markerWrap: { alignItems: "center" },
  markerPin: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#16233F",
    borderWidth: 2,
    borderColor: "#F0B429",
    alignItems: "center",
    justifyContent: "center",
  },
  markerLabelWrap: {
    marginTop: 2,
    backgroundColor: "#ffffff",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    maxWidth: 120,
    borderWidth: 1,
    borderColor: "#E9ECF2",
  },
  markerLabel: {
    fontSize: 10,
    fontWeight: "700",
    color: "#16233F",
  },
});

export default ScheduleScreen;