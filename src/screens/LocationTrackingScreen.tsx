// rtmo-mobile/src/screens/LocationTrackingScreen.tsx
import React, { useState, useEffect, useMemo } from "react";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  RefreshControl,
  AppState,
} from "react-native";
import { useLocation } from "../contexts/LocationContext";
import { useAuth } from "../contexts/AuthContext";
import { useOffline } from "../contexts/OfflineContext";
import { Ionicons } from "@expo/vector-icons";
import type { LocationData } from "../services/LocationService";

const HISTORY_PAGE_SIZE = 10;

const LocationTrackingScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { isOfflineMode } = useOffline();
  const {
    isTracking,
    currentLocation,
    locationHistory,
    error,
    lastSentTime,
    sendInterval,
    offDuty,
    startTracking,
    stopTracking,
    sendLocationNow,
    clearHistory,
    getLocationHistory,
    refreshScheduleStatus,
  } = useLocation();

  const [refreshing, setRefreshing] = useState(false);
  const [history, setHistory] = useState<LocationData[]>([]);
  const [historyPage, setHistoryPage] = useState(1);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") handleRefresh();
    });
    return () => subscription.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (locationHistory) {
      setHistory(locationHistory);
      setHistoryPage(1);
    }
  }, [locationHistory]);

  const handleToggleTracking = async (): Promise<void> => {
    if (offDuty) {
      Alert.alert(
        "Off Duty Today",
        "You don't have a schedule today. Location tracking is disabled on off-duty days.",
        [{ text: "OK" }],
      );
      return;
    }

    if (isTracking) {
      Alert.alert(
        "Stop Tracking",
        "Are you sure you want to stop location tracking?",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Stop",
            style: "destructive",
            onPress: () => stopTracking(),
          },
        ],
      );
    } else {
      try {
        await startTracking();
      } catch (err: any) {
        Alert.alert(
          "Location Error",
          err.message || "Failed to start location tracking.",
          [{ text: "OK" }],
        );
      }
    }
  };

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true);
    // Ask the context to re-check the schedule and adjust tracking.
    await refreshScheduleStatus();
    const hist = getLocationHistory(100);
    setHistory(hist);
    setHistoryPage(1);
    setRefreshing(false);
  };

  const handleSendNow = async (): Promise<void> => {
    if (offDuty) {
      Alert.alert(
        "Off Duty",
        "You can't send location on an off-duty day.",
      );
      return;
    }
    await sendLocationNow();
    Alert.alert("Success", "Location sent to server");
  };

  const handleClearHistory = (): void => {
    Alert.alert(
      "Clear History",
      "Are you sure you want to clear location history?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: () => {
            clearHistory();
            setHistoryPage(1);
          },
        },
      ],
    );
  };

  const formatTime = (timestamp: number): string => {
    if (!timestamp) return "Never";
    return new Date(timestamp).toLocaleTimeString();
  };

  const formatDate = (timestamp: string): string => {
    if (!timestamp) return "Never";
    return new Date(timestamp).toLocaleString();
  };

  const getStatusColor = (): string =>
    offDuty ? "#94A3B8" : isTracking ? "#1E8449" : "#C8202F";
  const getStatusText = (): string =>
    offDuty ? "Off duty" : isTracking ? "Active" : "Inactive";

  const totalPages = Math.max(1, Math.ceil(history.length / HISTORY_PAGE_SIZE));

  const paginatedHistory = useMemo(() => {
    const start = (historyPage - 1) * HISTORY_PAGE_SIZE;
    return history.slice(start, start + HISTORY_PAGE_SIZE);
  }, [history, historyPage]);

  const canGoPrev = historyPage > 1;
  const canGoNext = historyPage < totalPages;

  if (user?.role !== "enforcer") {
    return (
      <View style={styles.container}>
        <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
        <View style={styles.header}>
          <Text style={styles.eyebrow}>RTMO</Text>
          <Text style={styles.headerTitle}>Location Tracking</Text>
          <Text style={styles.headerSubtitle}>Access Restricted</Text>
        </View>
        <View style={styles.noAccessContainer}>
          <Ionicons name="lock-closed-outline" size={56} color="#CBD5E1" />
          <Text style={styles.noAccessTitle}>Access Restricted</Text>
          <Text style={styles.noAccessText}>
            Location tracking is only available for enforcers.
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
      <ScrollView
        style={styles.container}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor="#F0B429"
            colors={["#16233F"]}
          />
        }
      >
        <View style={styles.header}>
          <Text style={styles.eyebrow}>RTMO</Text>
          <Text style={styles.headerTitle}>Location Tracking</Text>
          <Text style={styles.headerSubtitle}>
            Share your location with the command center
          </Text>
        </View>

        {/* ── Off-duty banner ── */}
        {offDuty ? (
          <View style={styles.offDutyBanner}>
            <Ionicons name="calendar-outline" size={20} color="#92600A" />
            <View style={{ flex: 1 }}>
              <Text style={styles.offDutyTitle}>Off duty today</Text>
              <Text style={styles.offDutyText}>
                Location tracking is disabled because you don't have a
                schedule today. Pull to refresh after being scheduled.
              </Text>
            </View>
          </View>
        ) : null}

        <View style={styles.statusCard}>
          <View style={styles.statusHeader}>
            <View
              style={[
                styles.statusPill,
                { backgroundColor: `${getStatusColor()}18` },
              ]}
            >
              <View
                style={[styles.statusDot, { backgroundColor: getStatusColor() }]}
              />
              <Text style={[styles.statusText, { color: getStatusColor() }]}>
                {getStatusText()}
              </Text>
            </View>

            <TouchableOpacity
              onPress={handleToggleTracking}
              activeOpacity={0.8}
              disabled={offDuty}
              style={[
                styles.toggleButton,
                isTracking && styles.toggleActive,
                offDuty && styles.toggleDisabled,
              ]}
            >
              <Ionicons
                name={
                  offDuty
                    ? "calendar-outline"
                    : isTracking
                      ? "stop-circle-outline"
                      : "play-circle-outline"
                }
                size={18}
                color={
                  offDuty
                    ? "#94A3B8"
                    : isTracking
                      ? "#C8202F"
                      : "#ffffff"
                }
              />
              <Text
                style={[
                  styles.toggleText,
                  isTracking && styles.toggleTextActive,
                  offDuty && { color: "#94A3B8" },
                ]}
              >
                {offDuty ? "Off duty" : isTracking ? "Stop" : "Start"}
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.locationHeading}>
            <Ionicons name="location-outline" size={16} color="#64748B" />
            <Text style={styles.infoLabel}>Current location</Text>
          </View>

          {currentLocation ? (
            <>
              <View style={styles.coordRow}>
                <View style={styles.coordTile}>
                  <Text style={styles.coordLabel}>Latitude</Text>
                  <Text style={styles.coordinateText}>
                    {currentLocation.latitude.toFixed(6)}
                  </Text>
                </View>
                <View style={styles.coordTile}>
                  <Text style={styles.coordLabel}>Longitude</Text>
                  <Text style={styles.coordinateText}>
                    {currentLocation.longitude.toFixed(6)}
                  </Text>
                </View>
              </View>

              <View style={styles.chipRow}>
                <View style={styles.chip}>
                  <Ionicons name="radio-outline" size={13} color="#16233F" />
                  <Text style={styles.chipText}>
                    {(currentLocation.accuracy ?? 0).toFixed(0)} m accuracy
                  </Text>
                </View>
                {currentLocation.speed !== undefined &&
                currentLocation.speed !== null ? (
                  <View style={styles.chip}>
                    <Ionicons
                      name="speedometer-outline"
                      size={13}
                      color="#16233F"
                    />
                    <Text style={styles.chipText}>
                      {(currentLocation.speed * 3.6).toFixed(1)} km/h
                    </Text>
                  </View>
                ) : null}
              </View>
            </>
          ) : (
            <Text style={styles.noLocationText}>No location data yet</Text>
          )}

          <View style={styles.locationFooter}>
            <View style={styles.footerItem}>
              <Ionicons name="time-outline" size={15} color="#64748B" />
              <Text style={styles.footerText}>
                Updated {formatTime(lastSentTime)}
              </Text>
            </View>
            <View style={styles.footerItem}>
              <Ionicons name="repeat-outline" size={15} color="#64748B" />
              <Text style={styles.footerText}>Every {sendInterval / 1000}s</Text>
            </View>
          </View>
        </View>

        {isOfflineMode ? (
          <View style={styles.offlineWarning}>
            <Ionicons name="wifi-outline" size={18} color="#92600A" />
            <Text style={styles.offlineWarningText}>
              Offline Mode - Location will be stored locally and synced later
            </Text>
          </View>
        ) : null}

        <View style={styles.actionsRow}>
          <TouchableOpacity
            style={[
              styles.actionButton,
              styles.sendButton,
              (!isTracking || offDuty) && styles.sendButtonDisabled,
            ]}
            onPress={handleSendNow}
            disabled={!isTracking || offDuty}
            activeOpacity={0.8}
          >
            <Ionicons
              name="cloud-upload-outline"
              size={18}
              color={!isTracking || offDuty ? "#94A3B8" : "#ffffff"}
            />
            <Text
              style={[
                styles.actionButtonText,
                (!isTracking || offDuty) && { color: "#94A3B8" },
              ]}
            >
              Send Now
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.actionButton, styles.historyButton]}
            onPress={handleClearHistory}
            activeOpacity={0.8}
          >
            <Ionicons name="trash-outline" size={18} color="#C8202F" />
            <Text style={[styles.actionButtonText, { color: "#C8202F" }]}>
              Clear History
            </Text>
          </TouchableOpacity>
        </View>

        <View style={styles.historyCard}>
          <View style={styles.historyHeader}>
            <Text style={styles.historyTitle}>Recent Locations</Text>
            <View style={styles.countPill}>
              <Text style={styles.historyCount}>{history.length} records</Text>
            </View>
          </View>

          {history.length === 0 ? (
            <View style={styles.emptyHistory}>
              <Ionicons name="location-outline" size={40} color="#CBD5E1" />
              <Text style={styles.emptyHistoryText}>No location history</Text>
              <Text style={styles.emptyHistorySubtext}>
                {offDuty
                  ? "Tracking resumes on your next scheduled day"
                  : "Start tracking to record your locations"}
              </Text>
            </View>
          ) : (
            <>
              {paginatedHistory.map((location, index) => (
                <View
                  key={index}
                  style={[
                    styles.historyItem,
                    index === paginatedHistory.length - 1 && {
                      borderBottomWidth: 0,
                    },
                  ]}
                >
                  <View style={styles.historyIcon}>
                    <Ionicons
                      name="navigate-outline"
                      size={16}
                      color="#16233F"
                    />
                  </View>
                  <View style={styles.historyContent}>
                    <Text style={styles.historyCoords}>
                      {location.latitude.toFixed(6)},{" "}
                      {location.longitude.toFixed(6)}
                    </Text>
                    <Text style={styles.historyTime}>
                      {formatDate(location.timestamp)}
                    </Text>
                  </View>
                </View>
              ))}

              {totalPages > 1 ? (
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
                    {historyPage} / {totalPages}
                  </Text>

                  <TouchableOpacity
                    style={[
                      styles.pageButton,
                      !canGoNext && styles.pageButtonDisabled,
                    ]}
                    onPress={() =>
                      canGoNext &&
                      setHistoryPage((p) => Math.min(totalPages, p + 1))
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

        {error ? (
          <View style={styles.errorContainer}>
            <Ionicons name="alert-circle-outline" size={20} color="#C8202F" />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}
      </ScrollView>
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
  container: { flex: 1, backgroundColor: "#F5F6F8" },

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

  noAccessContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
    gap: 8,
  },
  noAccessTitle: { fontSize: 18, fontWeight: "700", color: "#16233F" },
  noAccessText: { fontSize: 14, color: "#64748B", textAlign: "center" },

  /* Off-duty banner (sits directly under the header) */
  offDutyBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    backgroundColor: "#FBF1DC",
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginTop: -44,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: "#F0B429",
    zIndex: 10
  },
  offDutyTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: "#92600A",
    marginBottom: 2,
  },
  offDutyText: {
    fontSize: 12,
    color: "#92600A",
    lineHeight: 17,
  },

  statusCard: { ...CARD, marginTop: -44, padding: 18, marginBottom: 14 },
  statusHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 18,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 13, fontWeight: "700" },
  toggleButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#16233F",
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
  },
  toggleActive: { backgroundColor: "#FBE7E9" },
  toggleDisabled: { backgroundColor: "#F1F3F7" },
  toggleText: { fontSize: 14, fontWeight: "700", color: "#ffffff" },
  toggleTextActive: { color: "#C8202F" },

  locationHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 10,
  },
  infoLabel: { fontSize: 12, fontWeight: "600", color: "#64748B" },
  coordRow: { flexDirection: "row", gap: 10 },
  coordTile: {
    flex: 1,
    backgroundColor: "#F8F9FB",
    borderRadius: 14,
    padding: 12,
  },
  coordLabel: { fontSize: 11, color: "#94A3B8", fontWeight: "500" },
  coordinateText: {
    fontSize: 16,
    fontWeight: "700",
    color: "#16233F",
    marginTop: 4,
    fontVariant: ["tabular-nums"],
  },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#E9ECF2",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
  },
  chipText: { fontSize: 12, fontWeight: "600", color: "#16233F" },
  noLocationText: {
    fontSize: 14,
    color: "#94A3B8",
    textAlign: "center",
    paddingVertical: 18,
  },
  locationFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: "#F1F3F7",
  },
  footerItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  footerText: { fontSize: 12, color: "#64748B" },

  offlineWarning: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FBF1DC",
    marginHorizontal: 16,
    marginBottom: 14,
    padding: 12,
    borderRadius: 12,
  },
  offlineWarningText: { fontSize: 12, color: "#92600A", flex: 1 },

  actionsRow: {
    flexDirection: "row",
    gap: 10,
    marginHorizontal: 16,
    marginBottom: 14,
  },
  actionButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 14,
  },
  sendButton: { backgroundColor: "#16233F" },
  sendButtonDisabled: { backgroundColor: "#E9ECF2" },
  historyButton: { backgroundColor: "#FBE7E9" },
  actionButtonText: { fontSize: 14, fontWeight: "600", color: "#ffffff" },

  historyCard: { ...CARD, padding: 18, marginBottom: 14 },
  historyHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  historyTitle: { fontSize: 16, fontWeight: "700", color: "#16233F" },
  countPill: {
    backgroundColor: "#F5F6F8",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
  },
  historyCount: { fontSize: 11, fontWeight: "500", color: "#64748B" },
  historyItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F3F7",
  },
  historyIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    backgroundColor: "#E9ECF2",
    alignItems: "center",
    justifyContent: "center",
  },
  historyContent: { flex: 1 },
  historyCoords: {
    fontSize: 13,
    fontWeight: "600",
    color: "#16233F",
    fontVariant: ["tabular-nums"],
  },
  historyTime: { fontSize: 11, color: "#64748B", marginTop: 2 },
  emptyHistory: { alignItems: "center", paddingVertical: 36, gap: 8 },
  emptyHistoryText: { fontSize: 15, fontWeight: "600", color: "#94A3B8" },
  emptyHistorySubtext: { fontSize: 12, color: "#CBD5E1", textAlign: "center" },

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
  pageIndicator: { fontSize: 12, fontWeight: "600", color: "#64748B" },

  errorContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FBE7E9",
    marginHorizontal: 16,
    padding: 12,
    borderRadius: 12,
  },
  errorText: { fontSize: 13, color: "#C8202F", flex: 1 },
});

export default LocationTrackingScreen;