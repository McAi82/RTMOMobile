// rtmo-mobile/src/screens/MyTicketsScreen.tsx
import React, { useState, useEffect, useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  TouchableOpacity,
  RefreshControl,
  Platform,
  Alert,
  Modal,
  ActivityIndicator,
  Share,
  ScrollView,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { router } from "expo-router";
import { getMyTickets } from "../api/client";
import {
  getPendingTickets,
  removePendingTicket,
} from "../services/offlineStorage";
import { Ionicons } from "@expo/vector-icons";
import { useOffline } from "../contexts/OfflineContext";
import QRCode from "react-native-qrcode-svg";
import { buildTicketUrl } from "../config/env";
import type { Ticket } from "../types/api";

/* ------------------------------------------------------------------ */
/* Palette (shared with DashboardScreen)                               */
/* ------------------------------------------------------------------ */
const BG = "#EEF0F4";
const SURFACE = "#FFFFFF";
const RAISED = "#E4E7EE";
const LINE = "#E1E4EB";
const TEXT = "#14171F";
const MUTED = "#5F6779";
const SIGN_YELLOW = "#FFC72C";
const ACCENT = "#8A6400";
const ACCENT_TINT = "#FFF1C2";
const ON_YELLOW = "#15171C";
const STOP_RED = "#E5483A";
const GO_GREEN = "#12A36B";
const NAVY = "#16233F";

const SHADOW = Platform.select({
  ios: {
    shadowColor: "#1B2559",
    shadowOpacity: 0.07,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  android: { elevation: 2 },
});

const TABULAR = { fontVariant: ["tabular-nums" as const] };
const HAZARD_STRIPES = Array.from({ length: 34 });
const MONO = Platform.OS === "ios" ? "Menlo" : "monospace";

/** A ticket saved on this device that hasn't reached the server yet. */
const isOfflineTicket = (t: Ticket): boolean => !!t.local_id && !t.ticket_id;

const formatWhen = (datetime?: string | null): string => {
  if (!datetime) return "N/A";
  const d = new Date(datetime);
  if (Number.isNaN(d.getTime())) return "N/A";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

/** Slanted caution stripe: marks tickets that are still waiting to sync. */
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

const MyTicketsScreen: React.FC = () => {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [offlineTickets, setOfflineTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [showQRModal, setShowQRModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [ticketToDelete, setTicketToDelete] = useState<Ticket | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const { isOfflineMode } = useOffline();

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  useEffect(() => {
    fetchTickets();
  }, []);

  const fetchTickets = async (): Promise<void> => {
    try {
      const response = await getMyTickets();
      setTickets(response?.data || []);

      const pending = await getPendingTickets();
      setOfflineTickets(pending as unknown as Ticket[]);
    } catch (error) {
      console.error("Error fetching tickets:", error);
      setTickets([]);
      const pending = await getPendingTickets();
      setOfflineTickets(pending as unknown as Ticket[]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const onRefresh = (): void => {
    setRefreshing(true);
    fetchTickets();
  };

  const getStatusColor = (status?: string): string => {
    if (!status) return MUTED;
    switch (status.toLowerCase()) {
      case "paid":
        return GO_GREEN;
      case "issued":
        return SIGN_YELLOW;
      case "dismissed":
        return STOP_RED;
      case "pending":
        return NAVY;
      default:
        return MUTED;
    }
  };

  const getStatusTextColor = (status?: string): string => {
    if (!status) return MUTED;
    switch (status.toLowerCase()) {
      case "paid":
        return "#0B7A50";
      case "issued":
        return ACCENT;
      case "dismissed":
        return "#C2321F";
      case "pending":
        return NAVY;
      default:
        return MUTED;
    }
  };

  const getStatusBg = (status?: string): string => {
    if (!status) return RAISED;
    switch (status.toLowerCase()) {
      case "paid":
        return "#DDF5E9";
      case "issued":
        return ACCENT_TINT;
      case "dismissed":
        return "#FCE0DD";
      case "pending":
        return "#E4E7EE";
      default:
        return RAISED;
    }
  };

  const getTotalFine = (ticket: Ticket | null): number => {
    if (!ticket) return 0;
    if (ticket.violations && ticket.violations.length > 0) {
      return ticket.violations.reduce(
        (sum, v) => sum + (parseFloat(String(v?.fine_amount)) || 0),
        0,
      );
    }
    if (ticket.total_fine) return parseFloat(String(ticket.total_fine)) || 0;
    return 0;
  };

  const getQRValue = (ticket: Ticket | null): string => {
    if (!ticket) return "";
    const ticketNumber = ticket.ticket_number || ticket.local_id || "N/A";
    return buildTicketUrl(ticketNumber);
  };

  const handleDeleteOfflineTicket = (ticket: Ticket): void => {
    setTicketToDelete(ticket);
    setShowDeleteModal(true);
  };

  const confirmDelete = async (): Promise<void> => {
    if (!ticketToDelete?.local_id) return;
    setIsDeleting(true);
    try {
      await removePendingTicket(ticketToDelete.local_id);
      await fetchTickets();
      Alert.alert("Success", "Offline ticket deleted successfully");
    } catch (error) {
      console.error("Delete error:", error);
      Alert.alert("Error", "Failed to delete ticket");
    } finally {
      setIsDeleting(false);
      setShowDeleteModal(false);
      setTicketToDelete(null);
    }
  };

  const openTicketDetail = (ticket: Ticket, isOffline: boolean): void => {
    const id = isOffline
      ? ticket.local_id ?? ticket.ticket_id
      : ticket.ticket_id ?? ticket.local_id;

    if (!id) {
      Alert.alert("Error", "This ticket has no ID and cannot be opened.");
      return;
    }

    router.push(
      `/ticket-detail?ticketId=${encodeURIComponent(
        String(id),
      )}&isOffline=${isOffline ? "true" : "false"}`,
    );
  };

  const matchesQuery = (t: Ticket, q: string): boolean => {
    if (!q) return true;
    const needle = q.trim().toLowerCase();

    const ticketNumber = (t.ticket_number ?? "").toLowerCase();
    if (ticketNumber.includes(needle)) return true;

    const violatorName = (
      t.violator
        ? `${t.violator.firstname ?? ""} ${t.violator.lastname ?? ""}`
        : t.violator_name ?? ""
    )
      .trim()
      .toLowerCase();
    if (violatorName.includes(needle)) return true;

    const plate = (
      t.vehicle?.platenumber ??
      t.plate_number ??
      ""
    ).toLowerCase();
    if (plate.includes(needle)) return true;

    return false;
  };

  /* ---------------- Cards ---------------- */

  const renderOfflineTicket = (item: Ticket): React.ReactElement | null => {
    if (!item) return null;
    const totalFine = getTotalFine(item);

    return (
      <View style={styles.ticketCard}>
        <TouchableOpacity
          style={styles.ticketClip}
          activeOpacity={0.85}
          onPress={() => openTicketDetail(item, true)}
        >
          <HazardStrip />
          <View style={styles.cardBody}>
            <View style={styles.cardTop}>
              <View style={styles.syncLabel}>
                <Ionicons name="sync-outline" size={15} color={ACCENT} />
                <Text style={styles.syncLabelText}>Waiting to sync</Text>
              </View>
              <Text style={styles.savedText}>Saved on this device</Text>
            </View>

            <View style={styles.whoRow}>
              {item.plate_number ? (
                <View style={styles.plate}>
                  <Text style={styles.plateText}>{item.plate_number}</Text>
                </View>
              ) : null}
              <Text style={styles.whoText} numberOfLines={1}>
                {item.violator_name || "Unknown violator"}
              </Text>
            </View>

            <View style={styles.metaRow}>
              <Ionicons name="location-outline" size={15} color={MUTED} />
              <Text style={styles.metaText} numberOfLines={1}>
                {item.location || "N/A"}
              </Text>
            </View>

            <View style={styles.cardFooter}>
              <View>
                <Text style={styles.fineLabel}>Fine</Text>
                <Text style={[styles.fineAmount, TABULAR]}>
                  ₱{totalFine.toLocaleString()}
                </Text>
              </View>
              <View style={styles.footerActions}>
                <TouchableOpacity
                  style={styles.deleteOfflineButton}
                  onPress={() => handleDeleteOfflineTicket(item)}
                  hitSlop={6}
                >
                  <Ionicons name="trash-outline" size={16} color="#C2321F" />
                  <Text style={styles.deleteOfflineText}>Delete</Text>
                </TouchableOpacity>
                <View style={styles.chevronButton}>
                  <Ionicons name="chevron-forward" size={18} color={TEXT} />
                </View>
              </View>
            </View>
          </View>
        </TouchableOpacity>
      </View>
    );
  };

  const renderTicket = (item: Ticket): React.ReactElement | null => {
    if (!item) return null;
    const totalFine = getTotalFine(item);
    const statusColor = getStatusColor(item.status);
    const statusBg = getStatusBg(item.status);
    const statusTextColor = getStatusTextColor(item.status);

    const violationName =
      item.violations?.[0]?.violation_type?.violation_name ||
      "Multiple violations";
    const extraViolations =
      item.violations && item.violations.length > 1
        ? item.violations.length - 1
        : 0;
    const violatorName =
      `${item.violator?.firstname || ""} ${item.violator?.lastname || ""}`.trim();
    const plate = item.vehicle?.platenumber;

    return (
      <View style={styles.ticketCard}>
        <TouchableOpacity
          style={styles.ticketClip}
          activeOpacity={0.85}
          onPress={() => openTicketDetail(item, false)}
        >
          <View style={styles.cardBody}>
            <View style={styles.cardTop}>
              <Text style={styles.ticketNumber} numberOfLines={1}>
                {item.ticket_number || "N/A"}
              </Text>
              <View style={[styles.statusChip, { backgroundColor: statusBg }]}>
                <View
                  style={[styles.statusChipDot, { backgroundColor: statusColor }]}
                />
                <Text style={[styles.statusChipText, { color: statusTextColor }]}>
                  {item.status || "Unknown"}
                </Text>
              </View>
            </View>

            <Text style={styles.violationTitle} numberOfLines={2}>
              {violationName}
              {extraViolations > 0 ? `  +${extraViolations} more` : ""}
            </Text>

            <View style={styles.whoRow}>
              {plate ? (
                <View style={styles.plate}>
                  <Text style={styles.plateText}>{plate}</Text>
                </View>
              ) : null}
              <Text style={styles.whoText} numberOfLines={1}>
                {violatorName || "Unknown violator"}
              </Text>
            </View>

            <View style={styles.metaRow}>
              <Ionicons name="location-outline" size={15} color={MUTED} />
              <Text style={styles.metaText} numberOfLines={1}>
                {item.location || "N/A"}
              </Text>
            </View>
            <View style={styles.metaRow}>
              <Ionicons name="time-outline" size={15} color={MUTED} />
              <Text style={styles.metaText}>
                {formatWhen(item.violation_datetime)}
              </Text>
            </View>

            <View style={styles.cardFooter}>
              <View>
                <Text style={styles.fineLabel}>Fine</Text>
                <Text style={[styles.fineAmount, TABULAR]}>
                  ₱{totalFine.toLocaleString()}
                </Text>
              </View>
              <View style={styles.footerActions}>
                <TouchableOpacity
                  style={styles.qrButton}
                  onPress={() => {
                    setSelectedTicket(item);
                    setShowQRModal(true);
                  }}
                  hitSlop={6}
                  accessibilityLabel="Show QR code"
                >
                  <Ionicons name="qr-code-outline" size={18} color={ACCENT} />
                </TouchableOpacity>
                <View style={styles.chevronButton}>
                  <Ionicons name="chevron-forward" size={18} color={TEXT} />
                </View>
              </View>
            </View>
          </View>
        </TouchableOpacity>
      </View>
    );
  };

  /* ---------------- Data ---------------- */

  const allTickets: Ticket[] = useMemo(
    () => [...offlineTickets, ...tickets],
    [offlineTickets, tickets],
  );

  // One chip per status that actually exists in the data.
  const filterChips = useMemo(() => {
    const counts: Record<string, number> = {};
    allTickets.forEach((t) => {
      if (isOfflineTicket(t)) return;
      const key = (t.status || "unknown").toLowerCase();
      counts[key] = (counts[key] || 0) + 1;
    });

    const chips = [{ key: "all", label: "All", count: allTickets.length }];
    if (offlineTickets.length > 0) {
      chips.push({
        key: "offline",
        label: "Waiting to sync",
        count: offlineTickets.length,
      });
    }
    Object.keys(counts).forEach((key) =>
      chips.push({
        key,
        label: key.charAt(0).toUpperCase() + key.slice(1),
        count: counts[key],
      }),
    );
    return chips;
  }, [allTickets, offlineTickets.length]);

  // If the active chip disappears (e.g. last offline ticket deleted), fall back to All.
  const activeFilter = filterChips.some((c) => c.key === statusFilter)
    ? statusFilter
    : "all";

  const filteredTickets = useMemo(() => {
    return allTickets.filter((t) => {
      if (activeFilter === "offline" && !isOfflineTicket(t)) return false;
      if (
        activeFilter !== "all" &&
        activeFilter !== "offline" &&
        (isOfflineTicket(t) ||
          (t.status || "unknown").toLowerCase() !== activeFilter)
      ) {
        return false;
      }
      return matchesQuery(t, searchQuery);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allTickets, searchQuery, activeFilter]);

  const isFiltering = searchQuery.trim().length > 0 || activeFilter !== "all";

  if (loading) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color={ON_YELLOW} />
        <Text style={styles.loadingText}>Loading tickets…</Text>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />
      <View style={styles.container}>
        {/* ---------- Header ---------- */}
        <View style={styles.header}>
          <Text style={styles.eyebrow}>RTMO</Text>
          <Text style={styles.headerTitle}>My Tickets</Text>
          <Text style={styles.headerSubtitle}>
            View all your issued tickets
          </Text>
        </View>

        {/* ---------- Search ---------- */}
        <View style={styles.searchWrap}>
          <View style={styles.searchBox}>
            <Ionicons name="search" size={18} color={MUTED} />
            <TextInput
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search name, plate or ticket #"
              placeholderTextColor={MUTED}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
            />
            {searchQuery.length > 0 ? (
              <TouchableOpacity
                onPress={() => setSearchQuery("")}
                hitSlop={8}
                accessibilityLabel="Clear search"
              >
                <Ionicons name="close-circle" size={18} color={MUTED} />
              </TouchableOpacity>
            ) : null}
          </View>
        </View>

        {/* ---------- Status filter ---------- */}
        {allTickets.length > 0 ? (
          <View style={styles.chipBar}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.chipScroll}
              contentContainerStyle={styles.chipRow}
              keyboardShouldPersistTaps="handled"
            >
              {filterChips.map((chip) => {
                const active = chip.key === activeFilter;
                return (
                  <TouchableOpacity
                    key={chip.key}
                    style={[styles.chip, active && styles.chipActive]}
                    onPress={() => setStatusFilter(chip.key)}
                    activeOpacity={0.8}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {chip.label}
                    </Text>
                    <Text
                      style={[
                        styles.chipCount,
                        TABULAR,
                        active && styles.chipCountActive,
                      ]}
                    >
                      {chip.count}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {isFiltering && allTickets.length > 0 ? (
          <Text style={styles.resultText}>
            {filteredTickets.length} of {allTickets.length} tickets
          </Text>
        ) : null}

        {/* ---------- List ---------- */}
        {allTickets.length === 0 ? (
          <View style={styles.emptyState}>
            <View style={styles.emptyIconWrap}>
              <Ionicons name="ticket-outline" size={36} color={MUTED} />
            </View>
            <Text style={styles.emptyText}>No tickets yet</Text>
            <Text style={styles.emptySubtext}>
              Tickets you issue will show up here.
            </Text>
            <TouchableOpacity
              style={styles.emptyButton}
              onPress={() => router.push("/encode-violation")}
              activeOpacity={0.85}
            >
              <Text style={styles.emptyButtonText}>Issue a ticket</Text>
            </TouchableOpacity>
          </View>
        ) : filteredTickets.length === 0 ? (
          <View style={styles.emptyState}>
            <View style={styles.emptyIconWrap}>
              <Ionicons name="search-outline" size={36} color={MUTED} />
            </View>
            <Text style={styles.emptyText}>No matching tickets</Text>
            <Text style={styles.emptySubtext}>
              Try a different name, plate or ticket number, or change the
              filter.
            </Text>
          </View>
        ) : (
          <FlatList
            data={filteredTickets}
            keyExtractor={(item, index) =>
              String(
                item?.ticket_id ??
                item?.local_id ??
                item?.ticket_number ??
                index,
              )
            }
            renderItem={({ item }) =>
              isOfflineTicket(item)
                ? renderOfflineTicket(item)
                : renderTicket(item)
            }
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor={ON_YELLOW}
                colors={[ON_YELLOW]}
                progressBackgroundColor={SIGN_YELLOW}
              />
            }
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          />
        )}

        {/* ---------- QR Modal ---------- */}
        <Modal
          visible={showQRModal}
          transparent
          animationType="fade"
          onRequestClose={() => setShowQRModal(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalContainer}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Ticket QR code</Text>
                <TouchableOpacity
                  onPress={() => setShowQRModal(false)}
                  style={styles.modalClose}
                  hitSlop={8}
                >
                  <Ionicons name="close" size={20} color={TEXT} />
                </TouchableOpacity>
              </View>

              <ScrollView
                contentContainerStyle={styles.qrContainer}
                showsVerticalScrollIndicator={false}
              >
                {selectedTicket ? (
                  <>
                    <View style={styles.qrFrame}>
                      <QRCode
                        value={getQRValue(selectedTicket)}
                        size={210}
                        color={NAVY}
                        backgroundColor="#ffffff"
                      />
                    </View>
                    <Text style={styles.qrTicketNumber}>
                      {selectedTicket.ticket_number || "N/A"}
                    </Text>
                    <Text style={styles.qrLabel}>
                      Scan to view the ticket online
                    </Text>
                    <Text style={styles.qrStatus}>
                      Status: {selectedTicket.status || "Unknown"}
                    </Text>
                    <Text style={styles.qrUrl} numberOfLines={2}>
                      {getQRValue(selectedTicket)}
                    </Text>
                  </>
                ) : null}
              </ScrollView>

              <View style={styles.modalActions}>
                <TouchableOpacity
                  style={[styles.modalActionButton, styles.closeQRButton]}
                  onPress={() => setShowQRModal(false)}
                >
                  <Text style={styles.closeQRText}>Close</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modalActionButton, styles.shareQRButton]}
                  onPress={() => {
                    if (selectedTicket) {
                      Share.share({
                        message: `Scan this QR or open this link to view ticket ${selectedTicket.ticket_number}:\n${getQRValue(selectedTicket)}`,
                        title: `Ticket QR Code - ${selectedTicket.ticket_number}`,
                      });
                    }
                  }}
                >
                  <Ionicons name="share-outline" size={18} color={SIGN_YELLOW} />
                  <Text style={styles.shareQRText}>Share QR</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* ---------- Delete Modal ---------- */}
        <Modal
          visible={showDeleteModal}
          transparent
          animationType="fade"
          onRequestClose={() => setShowDeleteModal(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.confirmModalContainer}>
              <View style={styles.confirmIconWrap}>
                <Ionicons name="trash-outline" size={28} color={STOP_RED} />
              </View>
              <Text style={styles.confirmModalTitle}>
                Delete offline ticket?
              </Text>
              <Text style={styles.confirmModalText}>
                This ticket hasn't synced to the server yet. Deleting it
                permanently removes the record.
              </Text>

              <View style={styles.confirmModalActions}>
                <TouchableOpacity
                  style={[
                    styles.confirmModalButton,
                    styles.confirmCancelButton,
                  ]}
                  onPress={() => setShowDeleteModal(false)}
                  disabled={isDeleting}
                >
                  <Text style={styles.confirmCancelText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.confirmModalButton,
                    styles.confirmDeleteButton,
                  ]}
                  onPress={confirmDelete}
                  disabled={isDeleting}
                >
                  {isDeleting ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Text style={styles.confirmDeleteText}>Delete</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      </View>
    </View>
  );
};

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

  /* Header */
  header: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 18,
    backgroundColor: NAVY,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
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

  /* Search */
  searchWrap: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 10 },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: SURFACE,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: Platform.OS === "ios" ? 12 : 6,
    borderWidth: 1,
    borderColor: LINE,
    ...SHADOW,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: TEXT,
    paddingVertical: 4,
  },

  /* Filter chips */
  // Fixed height + no shrink: without this the vertical list squeezes the
  // horizontal ScrollView and the chip text gets clipped.
  chipBar: { height: 50, flexGrow: 0, flexShrink: 0 },
  chipScroll: { flex: 1 },
  chipRow: { paddingHorizontal: 16, alignItems: "center", gap: 8 },
  chip: {
    flexShrink: 0,
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  chipActive: { backgroundColor: ON_YELLOW, borderColor: ON_YELLOW },
  chipText: { fontSize: 14, lineHeight: 18, fontWeight: "700", color: TEXT },
  chipTextActive: { color: "#FFFFFF" },
  chipCount: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
    color: MUTED,
    marginLeft: 6,
  },
  chipCountActive: { color: SIGN_YELLOW },
  resultText: {
    fontSize: 12,
    color: MUTED,
    marginTop: 4,
    marginLeft: 20,
  },

  listContent: { padding: 16, paddingBottom: 120 },

  /* Ticket card (outer view carries the shadow, inner clips the corners) */
  ticketCard: {
    borderRadius: 24,
    backgroundColor: SURFACE,
    marginBottom: 12,
    ...SHADOW,
  },
  ticketClip: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: LINE,
    overflow: "hidden",
    backgroundColor: SURFACE,
  },
  cardBody: { padding: 16 },
  cardTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  ticketNumber: {
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
    color: MUTED,
    fontFamily: MONO,
    marginRight: 10,
  },
  statusChip: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 999,
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  statusChipDot: { width: 6, height: 6, borderRadius: 3, marginRight: 6 },
  statusChipText: {
    fontSize: 12,
    fontWeight: "800",
    textTransform: "capitalize",
  },
  violationTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: TEXT,
    letterSpacing: -0.3,
    lineHeight: 23,
    marginBottom: 10,
  },

  /* Plate + violator */
  whoRow: { flexDirection: "row", alignItems: "center", marginBottom: 8 },
  plate: {
    backgroundColor: "#FAFAF5",
    borderWidth: 1.5,
    borderColor: TEXT,
    borderRadius: 7,
    paddingVertical: 3,
    paddingHorizontal: 9,
    marginRight: 10,
  },
  plateText: {
    fontSize: 14,
    fontWeight: "800",
    color: TEXT,
    letterSpacing: 1.5,
    fontFamily: MONO,
  },
  whoText: { flex: 1, fontSize: 14, fontWeight: "600", color: "#3A4153" },

  metaRow: { flexDirection: "row", alignItems: "center", gap: 7, marginTop: 4 },
  metaText: { flex: 1, fontSize: 13, color: MUTED },

  /* Footer */
  cardFooter: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  fineLabel: { fontSize: 12, color: MUTED },
  fineAmount: {
    fontSize: 24,
    fontWeight: "900",
    color: TEXT,
    letterSpacing: -0.8,
  },
  footerActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  qrButton: {
    width: 40,
    height: 40,
    borderRadius: 14,
    backgroundColor: ACCENT_TINT,
    alignItems: "center",
    justifyContent: "center",
  },
  chevronButton: {
    width: 40,
    height: 40,
    borderRadius: 14,
    backgroundColor: RAISED,
    alignItems: "center",
    justifyContent: "center",
  },

  /* Offline card */
  hazardStrip: { flexDirection: "row", height: 7, overflow: "hidden" },
  hazardBar: { width: 14, height: 7, transform: [{ skewX: "-35deg" }] },
  syncLabel: { flexDirection: "row", alignItems: "center", gap: 6 },
  syncLabelText: { fontSize: 14, fontWeight: "800", color: ACCENT },
  savedText: { fontSize: 12, color: MUTED },
  deleteOfflineButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 40,
    paddingHorizontal: 12,
    backgroundColor: "#FCE0DD",
    borderRadius: 14,
  },
  deleteOfflineText: { fontSize: 13, color: "#C2321F", fontWeight: "700" },

  /* Empty */
  emptyState: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 32,
    paddingBottom: 80,
  },
  emptyIconWrap: {
    width: 76,
    height: 76,
    borderRadius: 26,
    backgroundColor: RAISED,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  emptyText: { fontSize: 18, fontWeight: "800", color: TEXT, letterSpacing: -0.3 },
  emptySubtext: {
    fontSize: 14,
    color: MUTED,
    textAlign: "center",
    marginTop: 6,
    lineHeight: 20,
  },
  emptyButton: {
    marginTop: 18,
    backgroundColor: ON_YELLOW,
    borderRadius: 999,
    paddingVertical: 12,
    paddingHorizontal: 22,
  },
  emptyButtonText: { color: "#FFFFFF", fontSize: 14, fontWeight: "800" },

  /* Modals */
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(20, 23, 31, 0.55)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalContainer: {
    backgroundColor: SURFACE,
    borderRadius: 28,
    width: "88%",
    maxWidth: 380,
    maxHeight: "88%",
    padding: 20,
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  modalTitle: { fontSize: 18, fontWeight: "800", color: TEXT, letterSpacing: -0.3 },
  modalClose: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: RAISED,
    alignItems: "center",
    justifyContent: "center",
  },

  qrContainer: {
    alignItems: "center",
    justifyContent: "center",
    padding: 6,
  },
  qrFrame: {
    padding: 14,
    borderRadius: 22,
    borderWidth: 2,
    borderColor: SIGN_YELLOW,
    backgroundColor: "#FFFFFF",
  },
  qrTicketNumber: {
    fontSize: 15,
    fontWeight: "800",
    color: TEXT,
    marginTop: 14,
    fontFamily: MONO,
  },
  qrLabel: { fontSize: 13, color: MUTED, marginTop: 4 },
  qrStatus: {
    fontSize: 13,
    color: ACCENT,
    marginTop: 4,
    fontWeight: "700",
    textTransform: "capitalize",
  },
  qrUrl: {
    fontSize: 10,
    color: MUTED,
    marginTop: 8,
    textAlign: "center",
    fontFamily: MONO,
  },
  modalActions: { flexDirection: "row", gap: 10, marginTop: 16 },
  modalActionButton: {
    flex: 1,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 999,
  },
  closeQRButton: { backgroundColor: RAISED },
  closeQRText: { color: TEXT, fontSize: 14, fontWeight: "700" },
  shareQRButton: { backgroundColor: ON_YELLOW },
  shareQRText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" },

  confirmModalContainer: {
    backgroundColor: SURFACE,
    borderRadius: 28,
    width: "85%",
    maxWidth: 350,
    padding: 24,
    alignItems: "center",
  },
  confirmIconWrap: {
    width: 64,
    height: 64,
    borderRadius: 22,
    backgroundColor: "#FCE0DD",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  confirmModalTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: TEXT,
    letterSpacing: -0.3,
    marginBottom: 8,
  },
  confirmModalText: {
    fontSize: 14,
    color: MUTED,
    textAlign: "center",
    marginBottom: 20,
    lineHeight: 20,
  },
  confirmModalActions: { flexDirection: "row", gap: 12, width: "100%" },
  confirmModalButton: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 999,
    alignItems: "center",
  },
  confirmCancelButton: { backgroundColor: RAISED },
  confirmCancelText: { color: TEXT, fontSize: 14, fontWeight: "700" },
  confirmDeleteButton: { backgroundColor: STOP_RED },
  confirmDeleteText: { color: "#ffffff", fontSize: 14, fontWeight: "800" },
});

export default MyTicketsScreen;