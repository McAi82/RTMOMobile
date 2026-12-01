// rtmo-mobile/src/screens/OfflineDatabaseScreen.tsx
import React, { useState, useCallback, useEffect, useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  FlatList,
  RefreshControl,
  Modal,
  Platform,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { Ionicons } from "@expo/vector-icons";

import {
  getDatabaseStats,
  getPendingAttendance,
  deletePendingAttendance,
  getPendingTickets,
  deletePendingTicket,
  getPendingViolators,
  deletePendingViolator,
  getPendingVehicles,
  deletePendingVehicle,
  getSyncLog,
  clearSyncLog,
  resetFailedToPending,
  wipeAllPending,
} from "../db/queries";

import {
  syncAll,
  syncType,
  getFailedCounts,
  type SyncAllResult,
} from "../services/SyncEngine";
import { useAuth } from "../contexts/AuthContext";
import type {
  PendingAttendance,
  PendingTicket,
  PendingViolator,
  PendingVehicle,
  SyncLogEntry,
  DatabaseStats,
} from "../types/offline";

/* ------------------------------------------------------------------ */
/* Palette                                                             */
/* ------------------------------------------------------------------ */
const BG = "#F5F6F8";
const SURFACE = "#FFFFFF";
const RAISED = "#E4E7EE";
const LINE = "#E1E4EB";
const TEXT = "#14171F";
const MUTED = "#5F6779";
const SIGN_YELLOW = "#F0B429";
const ACCENT = "#92600A";
const ACCENT_TINT = "#FBF1DC";
const ON_YELLOW = "#16233F";
const STOP_RED = "#E5483A";
const GO_GREEN = "#12A36B";
const NAVY = "#16233F";

const SHADOW = Platform.select({
  ios: {
    shadowColor: "#16233F",
    shadowOpacity: 0.07,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  android: { elevation: 2 },
});

type TabKey = "attendance" | "tickets" | "violators" | "vehicles" | "log";

interface StatusStyle {
  color: string;
  bg: string;
  label: string;
}

const STATUS_STYLE: Record<string, StatusStyle> = {
  pending: { color: ACCENT, bg: ACCENT_TINT, label: "Pending Sync" },
  syncing: { color: NAVY, bg: RAISED, label: "Syncing…" },
  synced: { color: "#0B7A50", bg: "#DDF5E9", label: "Synced" },
  failed: { color: "#C2321F", bg: "#FCE0DD", label: "Failed" },
};

const LOG_STATUS_STYLE: Record<string, { color: string; bg: string }> = {
  success: { color: "#0B7A50", bg: "#DDF5E9" },
  failed: { color: "#C2321F", bg: "#FCE0DD" },
  skipped: { color: ACCENT, bg: ACCENT_TINT },
};

const ENTITY_LABEL: Record<string, string> = {
  attendance: "Attendance",
  ticket: "Ticket",
  violator: "Violator",
  vehicle: "Vehicle",
};

const formatDateTime = (value?: string | null): string => {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return String(value);
  }
};

const formatRelative = (value?: string | null): string => {
  if (!value) return "—";
  const d = new Date(value).getTime();
  const diff = Math.floor((Date.now() - d) / 1000);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(value).toLocaleDateString();
};

const OfflineDatabaseScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();

  const [activeTab, setActiveTab] = useState<TabKey>("attendance");
  const [stats, setStats] = useState<DatabaseStats | null>(null);
  const [attendance, setAttendance] = useState<PendingAttendance[]>([]);
  const [tickets, setTickets] = useState<PendingTicket[]>([]);
  const [violators, setViolators] = useState<PendingViolator[]>([]);
  const [vehicles, setVehicles] = useState<PendingVehicle[]>([]);
  const [syncLog, setSyncLog] = useState<SyncLogEntry[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<{
    type: string;
    current: number;
    total: number;
  } | null>(null);
  const [syncSummary, setSyncSummary] = useState<SyncAllResult | null>(null);
  const [showSummaryModal, setShowSummaryModal] = useState(false);

  const loadAll = useCallback(async (): Promise<void> => {
    try {
      const [s, a, t, v, ve, log] = await Promise.all([
        getDatabaseStats(),
        getPendingAttendance("all"),
        getPendingTickets("all"),
        getPendingViolators("all"),
        getPendingVehicles("all"),
        getSyncLog(200),
      ]);
      setStats(s);
      setAttendance(a);
      setTickets(t);
      setViolators(v);
      setVehicles(ve);
      setSyncLog(log);
    } catch (err) {
      console.warn("Failed to load offline DB data:", err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const onRefresh = (): void => {
    setRefreshing(true);
    loadAll();
  };

  const handleSyncAll = async (): Promise<void> => {
    if (syncing) return;

    const totalPending =
      (stats?.attendance?.pending || 0) +
      (stats?.tickets?.pending || 0) +
      (stats?.violators?.pending || 0) +
      (stats?.vehicles?.pending || 0);

    if (totalPending === 0) {
      Alert.alert("Nothing to Sync", "There are no pending items to sync.");
      return;
    }

    Alert.alert(
      "Sync All Pending Items",
      `This will attempt to sync ${totalPending} pending record(s) to the server.\n\nContinue?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sync Now",
          onPress: async () => {
            setSyncing(true);
            setSyncProgress({ type: "Starting", current: 0, total: 0 });
            try {
              const result = await syncAll({
                onProgress: (current, total) =>
                  setSyncProgress((prev) => ({
                    type: prev?.type || "Syncing",
                    current,
                    total,
                  })),
              });
              setSyncSummary(result);
              setShowSummaryModal(true);
              await loadAll();
            } catch (err: any) {
              Alert.alert("Sync Error", err?.message || "Unknown error");
            } finally {
              setSyncing(false);
              setSyncProgress(null);
            }
          },
        },
      ],
    );
  };

  const handleSyncType = async (
    type: "attendance" | "ticket" | "violator" | "vehicle",
  ): Promise<void> => {
    if (syncing) return;
    const key = type === "ticket" ? "tickets" : `${type}s`;
    const count = (stats as any)?.[key]?.pending || 0;
    if (count === 0) {
      Alert.alert("Nothing to Sync", `No pending ${type}(s).`);
      return;
    }

    setSyncing(true);
    setSyncProgress({
      type: `Syncing ${type}s`,
      current: 0,
      total: count,
    });
    try {
      const result = await syncType(type, (current, total) =>
        setSyncProgress((prev) => ({
          type: prev?.type || `Syncing ${type}s`,
          current,
          total,
        })),
      );
      Alert.alert(
        `${type[0].toUpperCase() + type.slice(1)} Sync Complete`,
        `${result.synced} synced\n${result.failed} failed\n${result.skipped} skipped`,
      );
      await loadAll();
    } catch (err: any) {
      Alert.alert("Sync Error", err?.message || "Unknown error");
    } finally {
      setSyncing(false);
      setSyncProgress(null);
    }
  };

  const confirmDelete = (label: string, onConfirm: () => void): void => {
    Alert.alert(
      "Delete Record",
      `Delete this ${label}? This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: onConfirm },
      ],
    );
  };

  const handleResetFailed = async (): Promise<void> => {
    const failed = await getFailedCounts();
    const totalFailed =
      failed.attendance + failed.tickets + failed.violators + failed.vehicles;

    if (totalFailed === 0) {
      Alert.alert("Nothing to Reset", "No failed items to retry.");
      return;
    }

    Alert.alert(
      "Reset Failed Items",
      `${totalFailed} failed item(s) will be marked as pending again so they retry on the next sync.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          onPress: async () => {
            await resetFailedToPending();
            await loadAll();
            Alert.alert("Done", "Failed items are now pending.");
          },
        },
      ],
    );
  };

  const handleClearAllPending = (): void => {
    Alert.alert(
      "Clear All Pending Data",
      "This will permanently delete EVERYTHING stored offline: attendance, tickets, violators, vehicles, and the sync log.\n\nThis cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete Everything",
          style: "destructive",
          onPress: async () => {
            await wipeAllPending();
            await loadAll();
            Alert.alert("Cleared", "All offline data has been removed.");
          },
        },
      ],
    );
  };

  const handleClearSyncLog = (): void => {
    Alert.alert("Clear Sync Log", "Remove all sync history entries?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear",
        style: "destructive",
        onPress: async () => {
          await clearSyncLog();
          await loadAll();
        },
      },
    ]);
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={ON_YELLOW} />
        <Text style={styles.loadingText}>Loading offline database…</Text>
      </View>
    );
  }

  const totalPending =
    (stats?.attendance?.pending || 0) +
    (stats?.tickets?.pending || 0) +
    (stats?.violators?.pending || 0) +
    (stats?.vehicles?.pending || 0);

  const totalFailed =
    (stats?.attendance?.failed || 0) +
    (stats?.tickets?.failed || 0) +
    (stats?.violators?.failed || 0) +
    (stats?.vehicles?.failed || 0);

  const totalCached =
    (stats?.cache?.violations || 0) +
    (stats?.cache?.violators || 0) +
    (stats?.cache?.vehicles || 0) +
    (stats?.cache?.dutyLocations || 0);

  return (
    <View style={styles.root}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
      <View style={styles.container}>
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.eyebrow}>RTMO</Text>
            <Text style={styles.headerTitle}>Offline Database</Text>
            <Text style={styles.headerSubtitle}>
              {user?.firstname ? `${user.firstname}'s ` : ""}local storage
            </Text>
          </View>
          <TouchableOpacity onPress={onRefresh} style={styles.headerIconBtn}>
            <Ionicons name="refresh" size={22} color={SIGN_YELLOW} />
          </TouchableOpacity>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={SIGN_YELLOW}
              colors={[NAVY]}
            />
          }
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: insets.bottom + 40 },
          ]}
        >
          {/* Stats row */}
          <View style={styles.statsRow}>
            <View style={[styles.statCard, { borderTopColor: SIGN_YELLOW }]}>
              <Ionicons
                name="cloud-upload-outline"
                size={20}
                color={ACCENT}
              />
              <Text style={styles.statValue}>{totalPending}</Text>
              <Text style={styles.statLabel}>Pending</Text>
            </View>
            <View style={[styles.statCard, { borderTopColor: STOP_RED }]}>
              <Ionicons
                name="alert-circle-outline"
                size={20}
                color="#C2321F"
              />
              <Text style={styles.statValue}>{totalFailed}</Text>
              <Text style={styles.statLabel}>Failed</Text>
            </View>
            <View style={[styles.statCard, { borderTopColor: GO_GREEN }]}>
              <Ionicons name="server-outline" size={20} color="#0B7A50" />
              <Text style={styles.statValue}>{totalCached}</Text>
              <Text style={styles.statLabel}>Cached</Text>
            </View>
            <View style={[styles.statCard, { borderTopColor: NAVY }]}>
              <Ionicons name="receipt-outline" size={20} color={NAVY} />
              <Text style={styles.statValue}>{stats?.syncLog || 0}</Text>
              <Text style={styles.statLabel}>Log</Text>
            </View>
          </View>

          {/* Action row */}
          <View style={styles.actionRow}>
            <TouchableOpacity
              style={[styles.actionBtn, styles.actionBtnPrimary]}
              onPress={handleSyncAll}
              disabled={syncing}
            >
              {syncing ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <Ionicons
                  name="cloud-upload"
                  size={18}
                  color="#ffffff"
                />
              )}
              <Text style={styles.actionBtnText}>Sync All</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.actionBtn, styles.actionBtnOutline]}
              onPress={handleResetFailed}
            >
              <Ionicons name="refresh-outline" size={18} color={NAVY} />
              <Text style={[styles.actionBtnText, { color: NAVY }]}>
                Reset Failed
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.actionBtn, styles.actionBtnDanger]}
              onPress={handleClearAllPending}
            >
              <Ionicons name="trash-outline" size={18} color="#ffffff" />
              <Text style={styles.actionBtnText}>Clear All</Text>
            </TouchableOpacity>
          </View>

          {syncing && syncProgress ? (
            <View style={styles.progressBox}>
              <Text style={styles.progressTitle}>
                {syncProgress.type}… {syncProgress.current}/
                {syncProgress.total}
              </Text>
              <View style={styles.progressBar}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      width: `${syncProgress.total > 0
                        ? (syncProgress.current / syncProgress.total) *
                        100
                        : 0
                        }%`,
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}

          {/* Tabs */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.tabsRow}
          >
            <TabButton
              label="Attendance"
              count={attendance.length}
              active={activeTab === "attendance"}
              onPress={() => setActiveTab("attendance")}
            />
            <TabButton
              label="Tickets"
              count={tickets.length}
              active={activeTab === "tickets"}
              onPress={() => setActiveTab("tickets")}
            />
            <TabButton
              label="Violators"
              count={violators.length}
              active={activeTab === "violators"}
              onPress={() => setActiveTab("violators")}
            />
            <TabButton
              label="Vehicles"
              count={vehicles.length}
              active={activeTab === "vehicles"}
              onPress={() => setActiveTab("vehicles")}
            />
            <TabButton
              label="Log"
              count={syncLog.length}
              active={activeTab === "log"}
              onPress={() => setActiveTab("log")}
            />
          </ScrollView>

          <View style={styles.listWrap}>
            {activeTab === "attendance" ? (
              <EntityList<PendingAttendance>
                rows={attendance}
                emptyText="No attendance records stored offline."
                onDelete={(row) =>
                  confirmDelete("attendance record", async () => {
                    await deletePendingAttendance(row.local_id);
                    await loadAll();
                  })
                }
                renderTitle={(row) =>
                  row.type === "in" ? "Time In" : "Time Out"
                }
                renderSubtitle={(row) => formatDateTime(row.timestamp)}
                renderMeta={(row) => row.location || "No location"}
                renderStatus={(row) =>
                  STATUS_STYLE[row.sync_status] || STATUS_STYLE.pending
                }
                syncType="attendance"
                onSyncType={() => handleSyncType("attendance")}
                syncDisabled={syncing}
              />
            ) : null}

            {activeTab === "tickets" ? (
              <EntityList<PendingTicket>
                rows={tickets}
                emptyText="No tickets stored offline."
                onDelete={(row) =>
                  confirmDelete("ticket", async () => {
                    await deletePendingTicket(row.local_id);
                    await loadAll();
                  })
                }
                renderTitle={(row) => row.violator_name || "Unknown Violator"}
                renderSubtitle={(row) =>
                  `${row.plate_number || "N/A"}  ·  ₱${row.total_fine ? row.total_fine.toLocaleString() : "0"
                  }`
                }
                renderMeta={(row) =>
                  formatDateTime(row.violation_datetime || row.created_at)
                }
                renderStatus={(row) =>
                  STATUS_STYLE[row.sync_status] || STATUS_STYLE.pending
                }
                syncType="ticket"
                onSyncType={() => handleSyncType("ticket")}
                syncDisabled={syncing}
              />
            ) : null}

            {activeTab === "violators" ? (
              <EntityList<PendingViolator>
                rows={violators}
                emptyText="No violators stored offline."
                onDelete={(row) =>
                  confirmDelete("violator", async () => {
                    await deletePendingViolator(row.local_id);
                    await loadAll();
                  })
                }
                renderTitle={(row) =>
                  `${row.firstname || ""} ${row.lastname || ""}`.trim() ||
                  "Unnamed"
                }
                renderSubtitle={(row) => `License: ${row.license || "N/A"}`}
                renderMeta={(row) =>
                  row.expiry
                    ? `Expires ${new Date(row.expiry).toLocaleDateString()}`
                    : "No expiry"
                }
                renderStatus={(row) =>
                  STATUS_STYLE[row.sync_status] || STATUS_STYLE.pending
                }
                syncType="violator"
                onSyncType={() => handleSyncType("violator")}
                syncDisabled={syncing}
              />
            ) : null}

            {activeTab === "vehicles" ? (
              <EntityList<PendingVehicle>
                rows={vehicles}
                emptyText="No vehicles stored offline."
                onDelete={(row) =>
                  confirmDelete("vehicle", async () => {
                    await deletePendingVehicle(row.local_id);
                    await loadAll();
                  })
                }
                renderTitle={(row) => row.platenumber || "No plate"}
                renderSubtitle={(row) => row.owner || "No owner"}
                renderMeta={(row) =>
                  `${row.make || ""} ${row.model || ""}`.trim() ||
                  "No make/model"
                }
                renderStatus={(row) =>
                  STATUS_STYLE[row.sync_status] || STATUS_STYLE.pending
                }
                syncType="vehicle"
                onSyncType={() => handleSyncType("vehicle")}
                syncDisabled={syncing}
              />
            ) : null}

            {activeTab === "log" ? (
              <SyncLogList rows={syncLog} onClear={handleClearSyncLog} />
            ) : null}
          </View>
        </ScrollView>

        <Modal
          visible={showSummaryModal}
          transparent
          animationType="fade"
          onRequestClose={() => setShowSummaryModal(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalCard}>
              <View style={styles.summaryIconWrap}>
                <Ionicons name="checkmark" size={32} color="#0B7A50" />
              </View>
              <Text style={styles.modalTitle}>Sync Complete</Text>
              <Text style={styles.modalSub}>
                {syncSummary?.overall?.synced || 0} synced,{" "}
                {syncSummary?.overall?.failed || 0} failed,{" "}
                {syncSummary?.overall?.skipped || 0} skipped
              </Text>

              <View style={styles.summaryGrid}>
                <SummaryRow
                  label="Violators"
                  data={syncSummary?.violators}
                />
                <SummaryRow label="Vehicles" data={syncSummary?.vehicles} />
                <SummaryRow label="Tickets" data={syncSummary?.tickets} />
                <SummaryRow
                  label="Attendance"
                  data={syncSummary?.attendance}
                />
              </View>

              <TouchableOpacity
                style={styles.modalBtn}
                onPress={() => setShowSummaryModal(false)}
              >
                <Text style={styles.modalBtnText}>Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      </View>
    </View>
  );
};

/* ------------------------------------------------------------------ */
/* Sub-components                                                      */
/* ------------------------------------------------------------------ */

interface TabButtonProps {
  label: string;
  count: number;
  active: boolean;
  onPress: () => void;
}

const TabButton: React.FC<TabButtonProps> = ({
  label,
  count,
  active,
  onPress,
}) => (
  <TouchableOpacity
    style={[styles.tabBtn, active && styles.tabBtnActive]}
    onPress={onPress}
    activeOpacity={0.7}
  >
    <Text style={[styles.tabText, active && styles.tabTextActive]}>
      {label}
    </Text>
    {count > 0 ? (
      <View style={[styles.tabBadge, active && styles.tabBadgeActive]}>
        <Text
          style={[styles.tabBadgeText, active && styles.tabBadgeTextActive]}
        >
          {count}
        </Text>
      </View>
    ) : null}
  </TouchableOpacity>
);

interface SummaryRowProps {
  label: string;
  data?: { synced: number; failed: number; skipped: number };
}

const SummaryRow: React.FC<SummaryRowProps> = ({ label, data }) => {
  if (!data) return null;
  return (
    <View style={styles.summaryRow}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={styles.summaryValue}>
        {data.synced} ✓ {data.failed} ✗ {data.skipped} ↷
      </Text>
    </View>
  );
};

interface EntityListProps<T> {
  rows: T[];
  emptyText: string;
  onDelete: (row: T) => void;
  renderTitle: (row: T) => string;
  renderSubtitle: (row: T) => string;
  renderMeta: (row: T) => string;
  renderStatus: (row: T) => StatusStyle;
  syncType: string;
  onSyncType: () => void;
  syncDisabled: boolean;
}

function EntityList<
  T extends {
    local_id: string;
    sync_status: string;
    sync_attempts: number;
    last_sync_error: string | null;
    server_id: number | null;
  },
>(props: EntityListProps<T>): React.ReactElement {
  const {
    rows,
    emptyText,
    onDelete,
    renderTitle,
    renderSubtitle,
    renderMeta,
    renderStatus,
    syncType,
    onSyncType,
    syncDisabled,
  } = props;

  const pendingCount = useMemo(
    () => rows.filter((r) => r.sync_status === "pending").length,
    [rows],
  );

  if (rows.length === 0) {
    return (
      <View style={styles.emptyBox}>
        <View style={styles.emptyIconWrap}>
          <Ionicons name="folder-open-outline" size={36} color={MUTED} />
        </View>
        <Text style={styles.emptyText}>{emptyText}</Text>
      </View>
    );
  }

  return (
    <View>
      {pendingCount > 0 ? (
        <TouchableOpacity
          style={styles.syncTypeBtn}
          onPress={onSyncType}
          disabled={syncDisabled}
        >
          {syncDisabled ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <Ionicons
              name="cloud-upload-outline"
              size={16}
              color="#ffffff"
            />
          )}
          <Text style={styles.syncTypeText}>
            Sync {pendingCount} {syncType}(s)
          </Text>
        </TouchableOpacity>
      ) : null}

      <FlatList
        data={rows}
        scrollEnabled={false}
        keyExtractor={(item) => item.local_id}
        renderItem={({ item }) => {
          const st = renderStatus(item);
          const isFailed = item.sync_status === "failed";
          return (
            <View style={styles.rowCard}>
              <View style={styles.rowTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {renderTitle(item)}
                  </Text>
                  <Text style={styles.rowSubtitle} numberOfLines={1}>
                    {renderSubtitle(item)}
                  </Text>
                  <Text style={styles.rowMeta} numberOfLines={1}>
                    {renderMeta(item)}
                  </Text>
                </View>

                <View style={styles.rowRight}>
                  <View
                    style={[
                      styles.statusPill,
                      { backgroundColor: st?.bg || RAISED },
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusPillText,
                        { color: st?.color || MUTED },
                      ]}
                    >
                      {st?.label || item.sync_status}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => onDelete(item)}
                    style={styles.deleteBtn}
                  >
                    <Ionicons
                      name="trash-outline"
                      size={16}
                      color="#C2321F"
                    />
                  </TouchableOpacity>
                </View>
              </View>

              {isFailed && item.last_sync_error ? (
                <View style={styles.errorBox}>
                  <Ionicons
                    name="alert-circle-outline"
                    size={14}
                    color="#C2321F"
                  />
                  <Text style={styles.errorText} numberOfLines={3}>
                    {item.last_sync_error}
                  </Text>
                </View>
              ) : null}

              {item.sync_attempts > 0 ? (
                <Text style={styles.attemptsText}>
                  Attempts: {item.sync_attempts}
                  {item.server_id ? `  ·  Server #${item.server_id}` : ""}
                </Text>
              ) : null}
            </View>
          );
        }}
      />
    </View>
  );
}

interface SyncLogListProps {
  rows: SyncLogEntry[];
  onClear: () => void;
}

const SyncLogList: React.FC<SyncLogListProps> = ({ rows, onClear }) => {
  if (rows.length === 0) {
    return (
      <View style={styles.emptyBox}>
        <View style={styles.emptyIconWrap}>
          <Ionicons name="document-text-outline" size={36} color={MUTED} />
        </View>
        <Text style={styles.emptyText}>No sync history yet.</Text>
      </View>
    );
  }

  return (
    <View>
      <TouchableOpacity style={styles.syncTypeBtn} onPress={onClear}>
        <Ionicons name="trash-outline" size={16} color="#ffffff" />
        <Text style={styles.syncTypeText}>Clear Log</Text>
      </TouchableOpacity>

      {rows.map((log) => {
        const st = LOG_STATUS_STYLE[log.status] || LOG_STATUS_STYLE.success;
        return (
          <View key={log.id} style={styles.logCard}>
            <View style={styles.logTop}>
              <View style={[styles.logBadge, { backgroundColor: st.bg }]}>
                <Text style={[styles.logBadgeText, { color: st.color }]}>
                  {log.status.toUpperCase()}
                </Text>
              </View>
              <Text style={styles.logEntity}>
                {ENTITY_LABEL[log.entity_type] || log.entity_type}
              </Text>
              <Text style={styles.logTime}>
                {formatRelative(log.attempted_at)}
              </Text>
            </View>
            <Text style={styles.logId} numberOfLines={1}>
              ID: {log.entity_local_id}
            </Text>
            {log.message ? (
              <Text style={styles.logMessage} numberOfLines={2}>
                {log.message}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
};

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BG },
  container: { flex: 1, backgroundColor: BG },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: BG,
  },
  loadingText: { marginTop: 12, color: MUTED },

  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 24,
    backgroundColor: NAVY,
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
    gap: 8,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    color: SIGN_YELLOW,
    marginBottom: 4,
  },
  headerTitle: { fontSize: 24, fontWeight: "bold", color: "#ffffff" },
  headerSubtitle: { fontSize: 14, color: "#A9B3C9", marginTop: 4 },
  headerIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.08)",
  },

  scrollContent: { paddingBottom: 120 },

  /* Stats */
  statsRow: {
    flexDirection: "row",
    paddingHorizontal: 12,
    marginTop: 16,
    gap: 8,
  },
  statCard: {
    flex: 1,
    backgroundColor: SURFACE,
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 6,
    borderTopWidth: 3,
    alignItems: "center",
    gap: 2,
    ...SHADOW,
  },
  statValue: {
    fontSize: 20,
    fontWeight: "900",
    color: TEXT,
    letterSpacing: -0.5,
  },
  statLabel: { fontSize: 10, color: MUTED, fontWeight: "600" },

  /* Actions */
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: 12,
    marginTop: 12,
    gap: 8,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    flexGrow: 1,
    justifyContent: "center",
  },
  actionBtnPrimary: { backgroundColor: NAVY },
  actionBtnOutline: {
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: NAVY,
  },
  actionBtnDanger: { backgroundColor: STOP_RED },
  actionBtnText: { color: "#ffffff", fontSize: 13, fontWeight: "700" },

  progressBox: {
    marginHorizontal: 12,
    marginTop: 12,
    padding: 14,
    backgroundColor: SURFACE,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LINE,
    ...SHADOW,
  },
  progressTitle: {
    fontSize: 12,
    color: TEXT,
    marginBottom: 8,
    fontWeight: "700",
  },
  progressBar: {
    height: 8,
    backgroundColor: RAISED,
    borderRadius: 4,
    overflow: "hidden",
  },
  progressFill: { height: "100%", backgroundColor: SIGN_YELLOW },

  /* Tabs */
  tabsRow: {
    paddingHorizontal: 12,
    paddingVertical: 16,
    gap: 8,
  },
  tabBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
  },
  tabBtnActive: {
    backgroundColor: NAVY,
    borderColor: NAVY,
  },
  tabText: { fontSize: 12, color: MUTED, fontWeight: "700" },
  tabTextActive: { color: "#ffffff" },
  tabBadge: {
    minWidth: 20,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 10,
    backgroundColor: RAISED,
    alignItems: "center",
  },
  tabBadgeActive: { backgroundColor: SIGN_YELLOW },
  tabBadgeText: {
    fontSize: 10,
    color: NAVY,
    fontWeight: "800",
  },
  tabBadgeTextActive: { color: ON_YELLOW },

  listWrap: { paddingHorizontal: 12, paddingBottom: 40 },

  syncTypeBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: NAVY,
    paddingVertical: 12,
    borderRadius: 14,
    marginBottom: 12,
  },
  syncTypeText: { color: "#ffffff", fontSize: 13, fontWeight: "700" },

  rowCard: {
    backgroundColor: SURFACE,
    borderRadius: 20,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: LINE,
    ...SHADOW,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: "800",
    color: TEXT,
  },
  rowSubtitle: {
    fontSize: 12,
    color: "#3A4153",
    marginTop: 2,
  },
  rowMeta: { fontSize: 11, color: MUTED, marginTop: 2 },
  rowRight: { alignItems: "flex-end", gap: 6 },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  statusPillText: { fontSize: 10, fontWeight: "800", letterSpacing: 0.2 },
  deleteBtn: {
    padding: 6,
    borderRadius: 10,
    backgroundColor: "#FCE0DD",
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: 10,
    padding: 10,
    backgroundColor: "#FCE0DD",
    borderRadius: 12,
  },
  errorText: {
    flex: 1,
    fontSize: 11,
    color: "#C2321F",
    lineHeight: 15,
  },
  attemptsText: { fontSize: 10, color: MUTED, marginTop: 6 },

  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 40,
  },
  emptyIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: RAISED,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  emptyText: { fontSize: 13, color: MUTED, textAlign: "center" },

  logCard: {
    backgroundColor: SURFACE,
    borderRadius: 16,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: LINE,
    ...SHADOW,
  },
  logTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  logBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  logBadgeText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.3 },
  logEntity: {
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
    color: TEXT,
  },
  logTime: { fontSize: 10, color: MUTED, fontWeight: "600" },
  logId: {
    fontSize: 10,
    color: MUTED,
    marginTop: 6,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
  logMessage: { fontSize: 11, color: "#3A4153", marginTop: 4 },

  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(20, 23, 31, 0.55)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalCard: {
    backgroundColor: SURFACE,
    borderRadius: 24,
    padding: 24,
    width: "85%",
    maxWidth: 400,
  },
  summaryIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#DDF5E9",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    marginBottom: 14,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: TEXT,
    textAlign: "center",
  },
  modalSub: {
    fontSize: 13,
    color: MUTED,
    textAlign: "center",
    marginTop: 6,
    marginBottom: 16,
  },
  summaryGrid: { gap: 8, marginBottom: 20 },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },
  summaryLabel: { fontSize: 13, color: "#3A4153", fontWeight: "600" },
  summaryValue: {
    fontSize: 13,
    color: TEXT,
    fontWeight: "700",
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
  modalBtn: {
    backgroundColor: NAVY,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
  },
  modalBtnText: { color: "#ffffff", fontSize: 14, fontWeight: "700" },
});

export default OfflineDatabaseScreen;