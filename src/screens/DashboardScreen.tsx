// rtmo-mobile/src/screens/DashboardScreen.tsx
import React, {
  useEffect,
  useState,
  useRef,
  useCallback,
  useContext,
} from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BottomTabBarHeightContext } from "@react-navigation/bottom-tabs";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  RefreshControl,
  Platform,
  ActivityIndicator,
  Image,
  Switch,
  Animated,
} from "react-native";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "../contexts/AuthContext";
import { useOffline } from "../contexts/OfflineContext";
import { getMyTickets, getTodayAttendance } from "../api/client";
import { Ionicons } from "@expo/vector-icons";
import api from "../api/client";
import FaceRecognitionService from "../services/FaceRecognitionService";
import { getDatabaseStats } from "../db/queries";
import type { Ticket, Attendance } from "../types/api";
import type { DatabaseStats } from "../types/offline";

interface MenuItem {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
  description: string;
  onPress: () => void;
  badge?: number;
  badgeColor?: string;
  alert?: boolean; // needs the user's attention
}

/* ------------------------------------------------------------------ */
/*  Palette: road paper, ink, sign yellow, signal red/green            */
/* ------------------------------------------------------------------ */
const BG = "#F5F6F8";
const SURFACE = "#FFFFFF";
const RAISED = "#E4E7EE";
const LINE = "#E1E4EB";
const TEXT = "#14171F";
const MUTED = "#5F6779";
const SIGN_YELLOW = "#F0B429";
const ACCENT = "#16233F"; // yellow that stays readable as text/icons on white
const ACCENT_TINT = "#E9ECF2";
const ON_YELLOW = "#16233F";
const STOP_RED = "#E5483A";
const GO_GREEN = "#12A36B";
const LAMP_AMBER = "#F2A900";

const HAZARD_STRIPES = Array.from({ length: 40 });
const TABULAR = { fontVariant: ["tabular-nums" as const] };
const SHADOW = Platform.select({
  ios: {
    shadowColor: "#1B2559",
    shadowOpacity: 0.07,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  android: { elevation: 2 },
});

type SignalState = "red" | "amber" | "green";

const SIGNAL_COLOR: Record<SignalState, string> = {
  red: STOP_RED,
  amber: LAMP_AMBER,
  green: GO_GREEN,
};

/** A single signal lamp. The red lamp blinks to say "something is wrong". */
const Lamp: React.FC<{ color: string; flash?: boolean }> = ({
  color,
  flash = false,
}) => {
  const blink = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!flash) {
      blink.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(blink, { toValue: 0.15, duration: 500, useNativeDriver: true }),
        Animated.timing(blink, { toValue: 1, duration: 500, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [flash, blink]);

  return (
    <View style={styles.lampSlot}>
      <Animated.View
        style={[
          styles.lampHalo,
          { backgroundColor: color, opacity: Animated.multiply(blink, 0.35) },
        ]}
      />
      <Animated.View style={[styles.lamp, { backgroundColor: color, opacity: blink }]} />
    </View>
  );
};

const ConnectionChip: React.FC<{ state: SignalState; label: string }> = ({
  state,
  label,
}) => (
  <View style={styles.connChip}>
    <Lamp color={SIGNAL_COLOR[state]} flash={state === "red"} />
    <Text style={styles.connChipText}>{label}</Text>
  </View>
);

/** Slanted caution stripe, used only on the "needs attention" banner. */
const HazardStrip: React.FC = () => (
  <View style={styles.hazardStrip} pointerEvents="none">
    {HAZARD_STRIPES.map((_, i) => (
      <View
        key={i}
        style={[
          styles.hazardBar,
          { backgroundColor: i % 2 === 0 ? SIGN_YELLOW : ON_YELLOW },
        ]}
      />
    ))}
  </View>
);

const DashboardScreen: React.FC = () => {
  const { user, logout } = useAuth();
  const insets = useSafeAreaInsets();
  const tabBarHeight = useContext(BottomTabBarHeightContext) ?? 0;
  const {
    isOfflineMode,
    isOnline,
    isServerReachable,
    toggleOfflineMode,
    refreshServerStatus,
  } = useOffline();

  const [ticketCount, setTicketCount] = useState(0);
  const [recentTickets, setRecentTickets] = useState<Ticket[]>([]);
  const [todayAttendance, setTodayAttendance] = useState<Attendance | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasFaceEncoding, setHasFaceEncoding] = useState(false);
  const [profileImageError, setProfileImageError] = useState(false);
  const [profileImageUrl, setProfileImageUrl] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [dbStats, setDbStats] = useState<DatabaseStats | null>(null);
  const [now, setNow] = useState(() => Date.now()); // drives the shift timer

  const isActuallyOnline = isOnline && isServerReachable && !isOfflineMode;
  const isMounted = useRef(true);

  useEffect(() => {
    return () => {
      isMounted.current = false;
    };
  }, []);

  // Tick every 30s so the on-duty timer stays current.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);

  const loadDbStats = useCallback(async (): Promise<void> => {
    try {
      const s = await getDatabaseStats();
      if (isMounted.current) setDbStats(s);
    } catch (e) {
      console.warn("Dashboard: DB stats failed", e);
    }
  }, []);

  useEffect(() => {
    if (isLoggingOut) return;
    if (!user) {
      setLoading(false);
      return;
    }
    fetchData();
    checkFaceEncoding();
    buildProfileImageUrl();
    loadDbStats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const buildProfileImageUrl = (): void => {
    if (!isMounted.current) return;

    if (!user?.profile_image_url) {
      setProfileImageUrl(null);
      return;
    }
    let url = user.profile_image_url;
    if (url.startsWith("/")) {
      const baseUrl = (api.defaults.baseURL ?? "").replace("/api", "");
      url = baseUrl + url;
    }
    setProfileImageUrl(url);
  };

  const checkFaceEncoding = async (): Promise<void> => {
    try {
      await FaceRecognitionService.ensureInitialized();
      const hasFace = FaceRecognitionService.hasAnyRegisteredFace();
      if (isMounted.current) {
        setHasFaceEncoding(hasFace);
      }
    } catch (error) {
      console.error("Error checking face registration:", error);
      if (isMounted.current) {
        setHasFaceEncoding(false);
      }
    }
  };

  const fetchData = async (): Promise<void> => {
    if (isLoggingOut) return;

    // Bail out if the user has already been cleared (logout).
    if (!user) {
      if (isMounted.current) {
        setLoading(false);
        setRefreshing(false);
      }
      return;
    }

    try {
      const ticketsPromise = getMyTickets();
      const attendancePromise = getTodayAttendance().catch(() => ({
        data: null,
      }));

      const [ticketsRes, attendanceRes] = await Promise.all([
        ticketsPromise,
        attendancePromise,
      ]);

      if (isMounted.current) {
        setTicketCount(ticketsRes.data?.length || 0);
        setRecentTickets(ticketsRes.data?.slice(0, 5) || []);
        setTodayAttendance(attendanceRes.data ?? null);
      }
    } catch (error: any) {
      // Swallow 401 — it's expected during logout.
      if (error?.response?.status === 401) {
        return;
      }
      console.error("Error fetching dashboard data:", error);
    } finally {
      if (isMounted.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  const onRefresh = (): void => {
    if (isLoggingOut) return;
    setRefreshing(true);
    fetchData();
    checkFaceEncoding();
    buildProfileImageUrl();
    loadDbStats();
  };

  const handleLogout = (): void => {
    Alert.alert("Logout", "Are you sure you want to logout?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Logout",
        style: "destructive",
        onPress: async () => {
          if (isLoggingOut) return;
          setIsLoggingOut(true);

          try {
            await logout(); // bounded by its own timeout in AuthContext
          } catch (e) {
            console.error("[Dashboard] logout threw:", e);
          } finally {
            // Always leave the dashboard, whatever happened above.
            router.replace("/login");
            if (isMounted.current) {
              setIsLoggingOut(false);
              setLoading(false);
            }
          }
        },
      },
    ]);
  };

  const handleToggleMode = async (): Promise<void> => {
    await toggleOfflineMode();
  };

  const handleRefreshServerStatus = async (): Promise<void> => {
    const reachable = await refreshServerStatus();
    Alert.alert(
      "Connection Status",
      `Network: ${isOnline ? "Connected" : "Disconnected"}\nServer: ${reachable ? "Reachable" : "Unreachable"
      }\nMode: ${isOfflineMode ? "Offline" : "Online"}`,
    );
  };

  const offlinePendingTotal =
    (dbStats?.attendance?.pending || 0) +
    (dbStats?.tickets?.pending || 0) +
    (dbStats?.violators?.pending || 0) +
    (dbStats?.vehicles?.pending || 0);

  const offlineFailedTotal =
    (dbStats?.attendance?.failed || 0) +
    (dbStats?.tickets?.failed || 0) +
    (dbStats?.violators?.failed || 0) +
    (dbStats?.vehicles?.failed || 0);

  const menuItems: MenuItem[] = [
    {
      title: "Encode Violation",
      icon: "create-outline",
      color: "#16233F",
      description: "Issue new traffic ticket",
      onPress: () => router.push("/encode-violation"),
    },
    {
      title: "Bluetooth Print",
      icon: "print-outline",
      color: "#1E8449",
      description: "Print tickets via Bluetooth",
      onPress: () => router.push("/bluetooth-print"),
    },
    {
      title: "Attendance",
      icon: "calendar-outline",
      color: "#3B5170",
      description: "Time in / Time out",
      onPress: () => router.push("/attendance"),
    },
    {
      title: hasFaceEncoding ? "Re-register Face" : "Register Face",
      icon: "scan-outline",
      color: hasFaceEncoding ? "#3B5170" : "#C2541F",
      description: hasFaceEncoding
        ? "Update your registered face"
        : "Register your face (required)",
      onPress: () => router.push("/face-registration"),
      alert: !hasFaceEncoding,
    },
  ];

  // The main job gets the big button; a missing face registration gets a
  // banner; everything else sits in the grid.
  const primaryAction = menuItems[0];
  const alertItem = menuItems.find((i) => i.alert);
  const gridItems = menuItems.slice(1).filter((i) => !i.alert);

  const getStatusColor = (status?: string): string => {
    switch (status) {
      case "present":
        return GO_GREEN;
      case "late":
        return SIGN_YELLOW;
      case "absent":
        return STOP_RED;
      default:
        return MUTED;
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

  const formatDuration = (ms: number): string => {
    const totalMinutes = Math.max(0, Math.floor(ms / 60000));
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  };

  const getTicketStatusColor = (status?: string): string => {
    switch (status) {
      case "paid":
        return GO_GREEN;
      case "issued":
        return SIGN_YELLOW;
      default:
        return MUTED;
    }
  };

  const getTicketStatusTextColor = (status?: string): string => {
    switch (status) {
      case "paid":
        return "#0B7A50";
      case "issued":
        return ACCENT;
      default:
        return MUTED;
    }
  };

  if (loading || isLoggingOut) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color={ON_YELLOW} />
        <Text style={styles.loadingText}>
          {isLoggingOut ? "Logging out…" : "Loading dashboard…"}
        </Text>
      </View>
    );
  }

  const signalState: SignalState = isOfflineMode
    ? "amber"
    : isActuallyOnline
      ? "green"
      : "red";

  const modeTitle = isOfflineMode
    ? "Offline mode"
    : isActuallyOnline
      ? "Online mode"
      : "Disconnected";

  const chipLabel = isOfflineMode
    ? "Offline"
    : isActuallyOnline
      ? "Online"
      : "No signal";

  /* ---- Shift (duty card) ---- */
  const timeInMs = todayAttendance?.time_in
    ? new Date(todayAttendance.time_in).getTime()
    : NaN;
  const timeOutMs = todayAttendance?.time_out
    ? new Date(todayAttendance.time_out).getTime()
    : NaN;
  const hasTimedIn = !!todayAttendance?.time_in && !Number.isNaN(timeInMs);
  const hasTimedOut = hasTimedIn && !Number.isNaN(timeOutMs);

  const shiftLabel = !hasTimedIn
    ? "Off duty"
    : hasTimedOut
      ? "Shift done"
      : "On duty";

  const shiftHeadline = !hasTimedIn
    ? "Not timed in"
    : formatDuration((hasTimedOut ? timeOutMs : now) - timeInMs);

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
            tintColor={SIGN_YELLOW}
            colors={[ON_YELLOW]}
            progressBackgroundColor={SIGN_YELLOW}
          />
        }
      >
        {/* ---------------- Header ---------------- */}
        <View style={styles.header}>
          <View style={styles.headerTop}>
            <View style={styles.headerTitleWrap}>
              <Text style={styles.eyebrow}>RTMO</Text>
              <Text style={styles.headerTitle}>Dashboard</Text>
              <Text style={styles.headerSubtitle}>
                Welcome back{user?.firstname ? `, ${user.firstname}` : ""}
              </Text>
            </View>
            <ConnectionChip state={signalState} label={chipLabel} />
            <TouchableOpacity
              onPress={handleLogout}
              style={styles.iconButton}
              hitSlop={8}
            >
              <Ionicons name="log-out-outline" size={20} color="#ffffff" />
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={styles.profileRow}
            onPress={() => router.push("/profile")}
            activeOpacity={0.8}
          >
            {profileImageUrl ? (
              <Image
                source={{ uri: profileImageUrl }}
                style={styles.avatar}
                onError={() => setProfileImageError(true)}
                onLoad={() => setProfileImageError(false)}
              />
            ) : (
              <View style={[styles.avatar, styles.avatarPlaceholder]}>
                <Ionicons name="person-outline" size={22} color="#A9B3C9" />
              </View>
            )}
            <View style={styles.headerText}>
              <Text style={styles.name} numberOfLines={1}>
                {user?.firstname} {user?.lastname}
              </Text>
              <Text style={styles.role}>{user?.role}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color="#A9B3C9" />
          </TouchableOpacity>
        </View>

        {profileImageError ? (
          <View style={styles.errorBanner}>
            <Ionicons name="warning-outline" size={16} color={STOP_RED} />
            <Text style={styles.errorBannerText}>
              Could not load profile image.
            </Text>
          </View>
        ) : null}

        {/* ---------------- Duty card (overlaps header) ---------------- */}
        <View style={styles.duty}>
          <View style={styles.dutyTop}>
            <View style={styles.dutyLabelRow}>
              <View
                style={[
                  styles.dutyDot,
                  {
                    backgroundColor:
                      hasTimedIn && !hasTimedOut ? GO_GREEN : "#94A3B8",
                  },
                ]}
              />
              <Text style={styles.dutyLabel}>{shiftLabel}</Text>
            </View>
            {todayAttendance?.status ? (
              <View style={styles.dutyStatus}>
                <View
                  style={[
                    styles.dutyStatusDot,
                    { backgroundColor: getStatusColor(todayAttendance.status) },
                  ]}
                />
                <Text style={styles.dutyStatusText}>
                  {todayAttendance.status}
                </Text>
              </View>
            ) : null}
          </View>

          <Text
            style={[styles.dutyHeadline, !hasTimedIn && styles.dutyHeadlineIdle]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {shiftHeadline}
          </Text>

          {hasTimedIn ? (
            <Text style={styles.dutySub}>
              In at {formatTime(todayAttendance?.time_in)}
              {hasTimedOut
                ? `  ·  Out at ${formatTime(todayAttendance?.time_out)}`
                : ""}
            </Text>
          ) : (
            <TouchableOpacity
              style={styles.dutyButton}
              onPress={() => router.push("/attendance")}
              activeOpacity={0.85}
            >
              <Text style={styles.dutyButtonText}>Time in</Text>
              <Ionicons name="arrow-forward" size={16} color={SIGN_YELLOW} />
            </TouchableOpacity>
          )}

          <View style={styles.dutyStats}>
            <View style={styles.dutyStat}>
              <Text style={[styles.dutyStatNumber, TABULAR]}>{ticketCount}</Text>
              <Text style={styles.dutyStatLabel}>Tickets issued</Text>
            </View>
            <View style={styles.dutyStatDivider} />
            <View style={styles.dutyStat}>
              <Text style={[styles.dutyStatNumber, TABULAR]}>
                {offlinePendingTotal}
              </Text>
              <Text style={styles.dutyStatLabel}>
                {offlineFailedTotal > 0
                  ? `Waiting to sync, ${offlineFailedTotal} failed`
                  : "Waiting to sync"}
              </Text>
            </View>
          </View>
        </View>

        {/* ---------------- Primary action ---------------- */}
        <TouchableOpacity
          style={styles.primary}
          onPress={primaryAction.onPress}
          activeOpacity={0.85}
        >
          <View style={styles.primaryIcon}>
            <Ionicons name={primaryAction.icon} size={24} color="#ffffff" />
          </View>
          <View style={styles.primaryText}>
            <Text style={styles.primaryTitle}>Issue a ticket</Text>
            <Text style={styles.primarySub}>{primaryAction.description}</Text>
          </View>
          <Ionicons name="chevron-forward" size={22} color="#9AA1B5" />
        </TouchableOpacity>

        {/* ---------------- Needs attention ---------------- */}
        {alertItem ? (
          <TouchableOpacity
            style={styles.alertCard}
            onPress={alertItem.onPress}
            activeOpacity={0.85}
          >
            <HazardStrip />
            <View style={styles.alertBody}>
              <View style={styles.alertIcon}>
                <Ionicons name="scan-outline" size={22} color={ON_YELLOW} />
              </View>
              <View style={styles.alertText}>
                <Text style={styles.alertTitle}>Register your face</Text>
                <Text style={styles.alertSub}>
                  Required before you can time in.
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={MUTED} />
            </View>
          </TouchableOpacity>
        ) : null}

        {/* ---------------- Tools ---------------- */}
        <Text style={styles.sectionLabel}>Tools</Text>
        <View style={styles.grid}>
          {gridItems.map((item, index) => (
            <TouchableOpacity
              key={index}
              style={styles.tile}
              onPress={item.onPress}
              activeOpacity={0.8}
            >
              <View style={styles.tileTop}>
                <View style={styles.tileIcon}>
                  <Ionicons name={item.icon} size={20} color={ACCENT} />
                </View>
                {item.badge && item.badge > 0 ? (
                  <View
                    style={[
                      styles.tileBadge,
                      { backgroundColor: item.badgeColor || SIGN_YELLOW },
                    ]}
                  >
                    <Text
                      style={[
                        styles.tileBadgeText,
                        item.badgeColor !== STOP_RED && { color: ON_YELLOW },
                      ]}
                    >
                      {item.badge}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.tileTitle}>{item.title}</Text>
              <Text style={styles.tileDescription} numberOfLines={2}>
                {item.description}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ---------------- Connection ---------------- */}
        <View style={styles.card}>
          <View style={styles.modeToggle}>
            <View style={styles.modeLabel}>
              <View style={styles.modeIcon}>
                <Ionicons
                  name={
                    isOfflineMode
                      ? "wifi-outline"
                      : isActuallyOnline
                        ? "cloud-outline"
                        : "cloud-offline-outline"
                  }
                  size={18}
                  color={ACCENT}
                />
              </View>
              <Text style={styles.modeText}>{modeTitle}</Text>
            </View>
            <Switch
              value={isOfflineMode}
              onValueChange={handleToggleMode}
              trackColor={{ false: "#D5D9E2", true: SIGN_YELLOW }}
              thumbColor="#FFFFFF"
              ios_backgroundColor="#D5D9E2"
            />
          </View>

          <View style={styles.statusIndicators}>
            <View style={styles.statusIndicator}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: isOnline ? GO_GREEN : STOP_RED },
                ]}
              />
              <Text style={styles.statusIndicatorText}>
                Network {isOnline ? "connected" : "disconnected"}
              </Text>
            </View>
            <View style={styles.statusIndicator}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: isServerReachable ? GO_GREEN : STOP_RED },
                ]}
              />
              <Text style={styles.statusIndicatorText}>
                Server {isServerReachable ? "reachable" : "unreachable"}
              </Text>
            </View>
          </View>

          <Text style={styles.modeDescription}>
            {isOfflineMode
              ? "Working offline. Data stays on this device until you sync from the Offline Database screen."
              : isActuallyOnline
                ? "Connected to server. Writes will go online."
                : isOnline
                  ? "Network connected but server unreachable. Switch to offline mode."
                  : "No internet. Switch to offline mode."}
          </Text>

          <TouchableOpacity
            style={styles.refreshStatusButton}
            onPress={handleRefreshServerStatus}
          >
            <Ionicons name="refresh-outline" size={16} color={ACCENT} />
            <Text style={styles.refreshStatusText}>Check connection</Text>
          </TouchableOpacity>
        </View>

        {/* ---------------- Recent tickets ---------------- */}
        {recentTickets.length > 0 ? (
          <View style={styles.recent}>
            <View style={styles.recentHeader}>
              <Text style={styles.sectionLabelInline}>Recent tickets</Text>
              <TouchableOpacity onPress={() => router.push("/my-tickets")}>
                <Text style={styles.viewAllText}>View all</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.card}>
              {recentTickets.map((ticket, i) => {
                const statusColor = getTicketStatusColor(ticket.status);
                return (
                  <TouchableOpacity
                    key={ticket.ticket_id}
                    style={[
                      styles.ticketItem,
                      i < recentTickets.length - 1 && styles.ticketItemDivider,
                    ]}
                    onPress={() =>
                      router.push(`/ticket-detail?ticketId=${ticket.ticket_id}`)
                    }
                  >
                    <View style={styles.ticketInfo}>
                      <Text style={styles.ticketNumber}>
                        {ticket.ticket_number}
                      </Text>
                      <Text style={styles.ticketViolation} numberOfLines={1}>
                        {ticket.violations?.[0]?.violation_type?.violation_name ||
                          "Violation"}
                      </Text>
                      <Text style={styles.ticketLocation} numberOfLines={1}>
                        {ticket.location}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.ticketChip,
                        { backgroundColor: `${statusColor}24` },
                      ]}
                    >
                      <View
                        style={[styles.ticketChipDot, { backgroundColor: statusColor }]}
                      />
                      <Text
                        style={[
                          styles.ticketChipText,
                          { color: getTicketStatusTextColor(ticket.status) },
                        ]}
                      >
                        {ticket.status}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
};

const CARD = {
  backgroundColor: SURFACE,
  borderRadius: 18,
  marginHorizontal: 16,
  shadowColor: "#16233F",
  shadowOffset: { width: 0, height: 4 },
  shadowOpacity: 0.06,
  shadowRadius: 12,
  elevation: 3,
} as const;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BG },
  container: { flex: 1, backgroundColor: BG },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: BG,
  },
  loadingText: { marginTop: 12, color: MUTED, fontSize: 14 },

  /* Signal lamp */
  lampSlot: {
    width: 12,
    height: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  lamp: { width: 8, height: 8, borderRadius: 4 },
  lampHalo: { position: "absolute", width: 18, height: 18, borderRadius: 9 },

  /* Header */
  header: {
    paddingTop: 20,
    paddingHorizontal: 20,
    paddingBottom: 64,
    backgroundColor: "#16233F",
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
  },
  headerTop: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  headerTitleWrap: { flex: 1 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    color: SIGN_YELLOW,
    marginBottom: 4,
  },
  headerTitle: { fontSize: 24, fontWeight: "bold", color: "#ffffff" },
  headerSubtitle: { fontSize: 14, color: "#A9B3C9", marginTop: 4 },
  connChip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(255,255,255,0.12)",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
  },
  connChipText: { fontSize: 12, fontWeight: "700", color: "#ffffff", marginLeft: 6 },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  profileRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(255,255,255,0.08)",
    borderRadius: 16,
    padding: 10,
    marginTop: 18,
    gap: 12,
  },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: "#2A3A5C" },
  avatarPlaceholder: { alignItems: "center", justifyContent: "center" },
  headerText: { flex: 1 },
  name: { fontSize: 15, fontWeight: "700", color: "#ffffff" },
  role: {
    fontSize: 12,
    color: "#A9B3C9",
    marginTop: 2,
    textTransform: "capitalize",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FDECEA",
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginHorizontal: 16,
    marginTop: 12,
  },
  errorBannerText: { fontSize: 13, color: "#B3261E", flex: 1, marginLeft: 8 },

  /* Duty card */
  duty: { ...CARD, marginTop: -44, padding: 20, marginBottom: 14 },
  dutyTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  dutyLabelRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  dutyDot: { width: 8, height: 8, borderRadius: 4 },
  dutyLabel: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
    color: MUTED,
  },
  dutyStatus: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: BG,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
    gap: 6,
  },
  dutyStatusDot: { width: 6, height: 6, borderRadius: 3 },
  dutyStatusText: {
    fontSize: 11,
    fontWeight: "700",
    color: TEXT,
    textTransform: "capitalize",
  },
  dutyHeadline: {
    fontSize: 38,
    fontWeight: "800",
    color: "#16233F",
    marginTop: 10,
  },
  dutyHeadlineIdle: { fontSize: 26, color: "#94A3B8" },
  dutySub: { fontSize: 13, color: MUTED, marginTop: 4 },
  dutyButton: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: "#16233F",
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
    marginTop: 12,
    gap: 8,
  },
  dutyButtonText: { color: "#ffffff", fontSize: 14, fontWeight: "700" },
  dutyStats: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 18,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  dutyStat: { flex: 1 },
  dutyStatDivider: {
    width: 1,
    alignSelf: "stretch",
    backgroundColor: LINE,
    marginHorizontal: 14,
  },
  dutyStatNumber: { fontSize: 22, fontWeight: "800", color: "#16233F" },
  dutyStatLabel: { fontSize: 11, color: MUTED, marginTop: 2 },

  /* Primary action */
  primary: {
    ...CARD,
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    marginBottom: 14,
    gap: 14,
  },
  primaryIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: "#16233F",
    alignItems: "center",
    justifyContent: "center",
  },
  primaryText: { flex: 1 },
  primaryTitle: { fontSize: 16, fontWeight: "700", color: TEXT },
  primarySub: { fontSize: 12, color: MUTED, marginTop: 2 },

  /* Alert */
  alertCard: {
    ...CARD,
    overflow: "hidden",
    marginBottom: 14,
  },
  hazardStrip: { flexDirection: "row", height: 8, overflow: "hidden" },
  hazardBar: { width: 14, height: 8, transform: [{ skewX: "-35deg" }] },
  alertBody: { flexDirection: "row", alignItems: "center", padding: 14, gap: 12 },
  alertIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: ACCENT_TINT,
    alignItems: "center",
    justifyContent: "center",
  },
  alertText: { flex: 1 },
  alertTitle: { fontSize: 14, fontWeight: "700", color: TEXT },
  alertSub: { fontSize: 12, color: MUTED, marginTop: 2 },

  /* Tools */
  sectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
    color: MUTED,
    marginHorizontal: 20,
    marginBottom: 10,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: 16,
    gap: 12,
    marginBottom: 14,
  },
  tile: {
    width: "48%",
    flexGrow: 1,
    backgroundColor: SURFACE,
    borderRadius: 18,
    padding: 14,
    shadowColor: "#16233F",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.06,
    shadowRadius: 12,
    elevation: 3,
  },
  tileTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 12,
  },
  tileIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: ACCENT_TINT,
    alignItems: "center",
    justifyContent: "center",
  },
  tileBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  tileBadgeText: { fontSize: 11, fontWeight: "700", color: "#ffffff" },
  tileTitle: { fontSize: 14, fontWeight: "700", color: TEXT },
  tileDescription: { fontSize: 11, color: MUTED, marginTop: 2 },

  /* Connection */
  card: { ...CARD, padding: 16, marginBottom: 14 },
  modeToggle: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  modeLabel: { flexDirection: "row", alignItems: "center", gap: 10 },
  modeIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: ACCENT_TINT,
    alignItems: "center",
    justifyContent: "center",
  },
  modeText: { fontSize: 15, fontWeight: "700", color: TEXT },
  statusIndicators: { marginTop: 14, gap: 8 },
  statusIndicator: { flexDirection: "row", alignItems: "center", gap: 8 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusIndicatorText: { fontSize: 12, color: MUTED },
  modeDescription: { fontSize: 12, color: MUTED, marginTop: 12, lineHeight: 18 },
  refreshStatusButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: ACCENT_TINT,
    paddingVertical: 10,
    borderRadius: 12,
    marginTop: 14,
    gap: 6,
  },
  refreshStatusText: { fontSize: 13, fontWeight: "600", color: ACCENT },

  /* Recent tickets */
  recent: { marginBottom: 4 },
  recentHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginHorizontal: 20,
    marginBottom: 10,
  },
  sectionLabelInline: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
    color: MUTED,
  },
  viewAllText: { fontSize: 13, fontWeight: "600", color: ACCENT },
  ticketItem: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    gap: 12,
  },
  ticketItemDivider: { borderBottomWidth: 1, borderBottomColor: LINE },
  ticketInfo: { flex: 1 },
  ticketNumber: { fontSize: 14, fontWeight: "700", color: TEXT },
  ticketViolation: { fontSize: 13, color: TEXT, marginTop: 2 },
  ticketLocation: { fontSize: 11, color: MUTED, marginTop: 2 },
  ticketChip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    gap: 6,
  },
  ticketChipDot: { width: 6, height: 6, borderRadius: 3 },
  ticketChipText: { fontSize: 11, fontWeight: "700", textTransform: "capitalize" },
});

export default DashboardScreen;