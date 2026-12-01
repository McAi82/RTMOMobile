// rtmo-mobile/src/screens/ViolatorsScreen.tsx
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Image,
  type ListRenderItemInfo,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { getViolators, getTickets } from "../api/client";
import { useOffline } from "../contexts/OfflineContext";
import type { Ticket, Violator } from "../types/api";
import {
  DUE_META,
  summarizeCourtStatus,
  summarizeViolatorTickets,
  type DueState,
  type ViolatorCourtSummary,
  type ViolatorDueSummary,
} from "../lib/dueTime";

const PER_PAGE = 20;

type PageParams = { page: number; per_page: number; search?: string };
type FetchPage = (params: PageParams) => Promise<any>;

const defaultFetch: FetchPage = (params) => getViolators(params);

const parsePage = (res: any): { items: Violator[]; lastPage: number } => {
  const body = res?.data;
  const items: Violator[] = Array.isArray(body)
    ? body
    : Array.isArray(body?.data)
      ? body.data
      : Array.isArray(body?.data?.data)
        ? body.data.data
        : [];
  const meta =
    body?.meta ??
    (body?.data && !Array.isArray(body.data) ? body.data : null) ??
    body ??
    {};
  return { items, lastPage: Number(meta?.last_page ?? 1) || 1 };
};

const fullName = (v: Violator): string => {
  const mid = v.middlename ? ` ${v.middlename.charAt(0)}.` : "";
  return `${v.lastname}, ${v.firstname}${mid}`;
};

const initials = (v: Violator): string =>
  `${v.firstname?.charAt(0) ?? ""}${v.lastname?.charAt(0) ?? ""}`.toUpperCase();

const isExpired = (expiry?: string): boolean => {
  if (!expiry) return false;
  const d = new Date(expiry);
  return !isNaN(d.getTime()) && d.getTime() < Date.now();
};

const formatDate = (value?: string): string => {
  if (!value) return "—";
  const d = new Date(value);
  return isNaN(d.getTime()) ? value : d.toLocaleDateString();
};

/* ------------------------------------------------------------------ */
/* Status pill                                                         */
/* ------------------------------------------------------------------ */

interface PillProps {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  bg: string;
  fg: string;
  border: string;
}

const Pill: React.FC<PillProps> = ({ label, icon, bg, fg, border }) => (
  <View style={[styles.pill, { backgroundColor: bg, borderColor: border }]}>
    <Ionicons name={icon} size={11} color={fg} />
    <Text style={[styles.pillText, { color: fg }]}>{label}</Text>
  </View>
);

/* ------------------------------------------------------------------ */
/* Per-violator ticket summary cache                                   */
/* ------------------------------------------------------------------ */

interface ViolatorStatus {
  due: ViolatorDueSummary;
  court: ViolatorCourtSummary;
  loading: boolean;
}

const EMPTY_STATUS: ViolatorStatus = {
  due: {
    state: "unknown",
    worstTicket: null,
    overdueCount: 0,
    dueSoonCount: 0,
    earliestDueDate: null,
    totalBalance: 0,
  },
  court: { onCourt: false, label: null },
  loading: false,
};

const STATUS_ICONS: Record<DueState, keyof typeof Ionicons.glyphMap> = {
  overdue: "alert-circle",
  due_today: "alarm",
  due_soon: "time",
  ok: "checkmark-circle",
  paid: "checkmark-done-circle",
  unknown: "ellipse-outline",
};

const STATUS_BORDERS: Record<DueState, string> = {
  overdue: "#F3C6CB",
  due_today: "#F6D4BE",
  due_soon: "#F1E0B8",
  ok: "#C9E5D4",
  paid: "#C9E5D4",
  unknown: "#DCE2EC",
};

/* ------------------------------------------------------------------ */
/* Violator list screen                                                */
/* ------------------------------------------------------------------ */

interface ViolatorListScreenProps {
  eyebrow?: string;
  title?: string;
  subtitle?: string;
  emptyText?: string;
  fetchPage?: FetchPage;
  onPressViolator?: (violator: Violator) => void;
}

export const ViolatorListScreen: React.FC<ViolatorListScreenProps> = ({
  eyebrow = "RTMO",
  title = "Violators",
  subtitle = "Registered violators",
  emptyText = "No violators found",
  fetchPage = defaultFetch,
  onPressViolator,
}) => {
  const { isOfflineMode, isOnline, isServerReachable } = useOffline();
  const isActuallyOnline = isOnline && isServerReachable && !isOfflineMode;

  const [items, setItems] = useState<Violator[]>([]);
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const requestId = useRef(0);

  const [statusMap, setStatusMap] = useState<Record<string, ViolatorStatus>>(
    {},
  );
  const inFlight = useRef<Set<string>>(new Set());

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(
    async (nextPage: number, mode: "initial" | "refresh" | "more") => {
      const id = ++requestId.current;
      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      if (mode === "more") setLoadingMore(true);
      try {
        const res = await fetchPage({
          page: nextPage,
          per_page: PER_PAGE,
          search: debouncedSearch || undefined,
        });
        if (id !== requestId.current) return;
        const { items: batch, lastPage: lp } = parsePage(res);
        setItems((prev) =>
          nextPage === 1
            ? batch
            : [
                ...prev,
                ...batch.filter(
                  (b) => !prev.some((p) => p.violator_id === b.violator_id),
                ),
              ],
        );
        setPage(nextPage);
        setLastPage(lp);
        setError(null);
      } catch (e: any) {
        if (id !== requestId.current) return;
        setError(
          e?.response?.data?.message ||
            "Could not load violators. Check your connection and try again.",
        );
      } finally {
        if (id === requestId.current) {
          setLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [fetchPage, debouncedSearch],
  );

  useEffect(() => {
    load(1, "initial");
  }, [load]);

  const fetchStatusFor = useCallback(async (violatorId: number | string) => {
    const key = String(violatorId);
    if (inFlight.current.has(key)) return;
    if (typeof violatorId === "string" && violatorId.startsWith("local:")) {
      return;
    }

    inFlight.current.add(key);
    setStatusMap((m) => ({
      ...m,
      [key]: { ...EMPTY_STATUS, loading: true },
    }));

    try {
      const res = await getTickets(1, 50, { violator_id: violatorId });
      const body = res?.data;
      const tickets: Ticket[] = Array.isArray(body)
        ? body
        : Array.isArray(body?.data)
          ? body.data
          : Array.isArray(body?.data?.data)
            ? body.data.data
            : [];

      setStatusMap((m) => ({
        ...m,
        [key]: {
          due: summarizeViolatorTickets(tickets),
          court: summarizeCourtStatus(tickets),
          loading: false,
        },
      }));
    } catch {
      setStatusMap((m) => ({
        ...m,
        [key]: { ...EMPTY_STATUS },
      }));
    } finally {
      inFlight.current.delete(key);
    }
  }, []);

  // Kick off status fetches AFTER render, once per visible item.
  useEffect(() => {
    if (!isActuallyOnline) return;
    for (const item of items) {
      const key = String(item.violator_id);
      if (statusMap[key] || inFlight.current.has(key)) continue;
      if (
        typeof item.violator_id === "string" &&
        item.violator_id.startsWith("local:")
      ) {
        continue;
      }
      fetchStatusFor(item.violator_id);
    }
  }, [items, isActuallyOnline, statusMap, fetchStatusFor]);

  const onEndReached = () => {
    if (loading || loadingMore || refreshing || error) return;
    if (page < lastPage) load(page + 1, "more");
  };

  const renderItem = ({ item }: ListRenderItemInfo<Violator>) => {
    const expired = isExpired(item.expiry);
    const hasPhoto =
      typeof item.profile_photo === "string" &&
      item.profile_photo.startsWith("http");

    const key = String(item.violator_id);
    const status = statusMap[key];
    const due: ViolatorDueSummary | null = status?.due ?? null;
    const court: ViolatorCourtSummary | null = status?.court ?? null;

    const dueMeta = due ? DUE_META[due.state] : null;
    const showDue =
      dueMeta && due && due.state !== "paid" && due.state !== "unknown";

    return (
      <TouchableOpacity
        style={styles.row}
        activeOpacity={onPressViolator ? 0.6 : 1}
        onPress={() => onPressViolator?.(item)}
      >
        {hasPhoto ? (
          <Image
            source={{ uri: item.profile_photo as string }}
            style={styles.rowAvatar}
          />
        ) : (
          <View style={[styles.rowAvatar, styles.rowAvatarFallback]}>
            <Text style={styles.rowAvatarText}>{initials(item)}</Text>
          </View>
        )}

        <View style={styles.rowBody}>
          <Text style={styles.rowName} numberOfLines={1}>
            {fullName(item)}
          </Text>

          <View style={styles.rowMetaLine}>
            <Ionicons name="card-outline" size={12} color="#64748B" />
            <Text style={styles.rowMetaText} numberOfLines={1}>
              {item.license || "No license"}
            </Text>
            <Text style={styles.rowDot}>•</Text>
            <Text
              style={[
                styles.rowMetaText,
                expired && styles.rowMetaTextDanger,
              ]}
              numberOfLines={1}
            >
              {expired ? "Expired" : "Exp."} {formatDate(item.expiry)}
            </Text>
          </View>

          {item.contact_number ? (
            <View style={styles.rowMetaLine}>
              <Ionicons name="call-outline" size={12} color="#64748B" />
              <Text style={styles.rowMetaText} numberOfLines={1}>
                {item.contact_number}
              </Text>
            </View>
          ) : null}

          {(showDue || (court && court.label)) && (
            <View style={styles.statusRow}>
              {showDue && dueMeta && due ? (
                <Pill
                  label={
                    due.state === "overdue"
                      ? `Overdue · ${due.overdueCount} ticket${due.overdueCount === 1 ? "" : "s"}`
                      : due.state === "due_today"
                        ? "Due today"
                        : due.state === "due_soon" && due.earliestDueDate
                          ? `Due ${formatDate(due.earliestDueDate.toISOString())}`
                          : dueMeta.label
                  }
                  icon={STATUS_ICONS[due.state]}
                  bg={dueMeta.bg}
                  fg={dueMeta.text}
                  border={STATUS_BORDERS[due.state]}
                />
              ) : null}

              {court?.onCourt ? (
                <Pill
                  label={court.label || "On court"}
                  icon="business"
                  bg="#FBE7E9"
                  fg="#C8202F"
                  border="#F3C6CB"
                />
              ) : court?.label ? (
                <Pill
                  label={court.label}
                  icon="checkmark-circle"
                  bg="#EEF1F6"
                  fg="#475569"
                  border="#DCE2EC"
                />
              ) : null}
            </View>
          )}

          {status?.loading ? (
            <View style={styles.statusLoading}>
              <ActivityIndicator size="small" color="#94A3B8" />
              <Text style={styles.statusLoadingText}>Checking tickets…</Text>
            </View>
          ) : null}
        </View>

        {onPressViolator ? (
          <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
        ) : null}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["top", "left", "right"]}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
      <View style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.eyebrow}>{eyebrow}</Text>
          <Text style={styles.headerTitle}>{title}</Text>
          <Text style={styles.headerSubtitle}>{subtitle}</Text>
        </View>

        {!isActuallyOnline ? (
          <View style={styles.offlineBanner}>
            <Ionicons name="wifi-outline" size={18} color="#F0B429" />
            <Text style={styles.offlineBannerText}>
              You're offline. This list needs a connection to load.
            </Text>
          </View>
        ) : null}

        <View style={styles.searchWrap}>
          <Ionicons name="search-outline" size={18} color="#94A3B8" />
          <TextInput
            style={styles.searchInput}
            placeholder="Search name or license"
            placeholderTextColor="#94A3B8"
            value={search}
            onChangeText={setSearch}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
        </View>

        {loading ? (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color="#16233F" />
          </View>
        ) : error && items.length === 0 ? (
          <View style={styles.centered}>
            <Ionicons name="alert-circle-outline" size={36} color="#C8202F" />
            <Text style={styles.stateText}>{error}</Text>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={() => load(1, "initial")}
            >
              <Text style={styles.retryText}>Try again</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <FlatList
            data={items}
            keyExtractor={(v) => String(v.violator_id)}
            renderItem={renderItem}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            onEndReached={onEndReached}
            onEndReachedThreshold={0.4}
            ItemSeparatorComponent={() => <View style={styles.separator} />}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => {
                  setStatusMap({});
                  inFlight.current.clear();
                  load(1, "refresh");
                }}
                tintColor="#16233F"
              />
            }
            ListEmptyComponent={
              <View style={styles.centered}>
                <Ionicons name="people-outline" size={36} color="#94A3B8" />
                <Text style={styles.stateText}>
                  {debouncedSearch ? "No results for your search" : emptyText}
                </Text>
              </View>
            }
            ListFooterComponent={
              loadingMore ? (
                <ActivityIndicator style={styles.footer} color="#16233F" />
              ) : null
            }
          />
        )}
      </View>
    </SafeAreaView>
  );
};

const ViolatorsScreen: React.FC = () => <ViolatorListScreen />;

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: "#16233F" },
  container: { flex: 1, backgroundColor: "#F5F6F8" },

  header: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
    backgroundColor: "#16233F",
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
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

  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FBF1DC",
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginHorizontal: 16,
    marginTop: 12,
    borderRadius: 10,
    gap: 8,
  },
  offlineBannerText: {
    flex: 1,
    fontSize: 12,
    color: "#92600A",
    fontWeight: "500",
  },

  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#ffffff",
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 14,
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E9ECF2",
  },
  searchInput: { flex: 1, fontSize: 14, color: "#16233F", paddingVertical: 0 },

  listContent: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 32,
    flexGrow: 1,
  },
  separator: { height: 1, backgroundColor: "#E9ECF2" },

  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#ffffff",
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  rowAvatar: { width: 44, height: 44, borderRadius: 22 },
  rowAvatarFallback: {
    backgroundColor: "#16233F",
    alignItems: "center",
    justifyContent: "center",
  },
  rowAvatarText: { color: "#F0B429", fontSize: 15, fontWeight: "700" },
  rowBody: { flex: 1, gap: 3 },
  rowName: { fontSize: 15, fontWeight: "700", color: "#16233F" },
  rowMetaLine: { flexDirection: "row", alignItems: "center", gap: 5 },
  rowMetaText: { fontSize: 12, color: "#64748B" },
  rowMetaTextDanger: { color: "#C8202F", fontWeight: "600" },
  rowDot: { fontSize: 12, color: "#94A3B8", marginHorizontal: 1 },

  statusRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  pillText: { fontSize: 10, fontWeight: "700" },

  statusLoading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
  },
  statusLoadingText: { fontSize: 10, color: "#94A3B8" },

  centered: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 60,
    gap: 10,
    paddingHorizontal: 32,
  },
  stateText: { fontSize: 14, color: "#64748B", textAlign: "center" },
  retryBtn: {
    backgroundColor: "#16233F",
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 10,
    marginTop: 4,
  },
  retryText: { color: "#ffffff", fontWeight: "600" },
  footer: { paddingVertical: 16 },
});

export default ViolatorsScreen;