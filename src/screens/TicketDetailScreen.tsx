// rtmo-mobile/src/screens/TicketDetailScreen.tsx
import React, { useState, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  TouchableOpacity,
  Platform,
  Modal,
  Share,
  ActivityIndicator,
} from "react-native";
import { router } from "expo-router";
import { getTicket } from "../api/client";
import { getPendingTickets } from "../services/offlineStorage";
import LoadingSpinner from "../components/LoadingSpinner";
import { Ionicons } from "@expo/vector-icons";
import QRCode from "react-native-qrcode-svg";
import BluetoothService from "../services/BluetoothService";
import QRGenerator from "../components/QRGenerator";
import { buildTicketUrl } from "../config/env";
import type { Ticket } from "../types/api";

/* ------------------------------------------------------------------ */
/* Palette (shared with DashboardScreen and MyTicketsScreen)           */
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
const GO_GREEN_TEXT = "#0B7A50";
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
const MONO = Platform.OS === "ios" ? "Menlo" : "monospace";
const HAZARD_STRIPES = Array.from({ length: 34 });

/** Slanted caution stripe: marks a ticket that hasn't synced yet. */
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

/** Card with a small icon + title, used for each block of ticket info. */
const Section: React.FC<{
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  children: React.ReactNode;
}> = ({ icon, title, children }) => (
  <View style={styles.section}>
    <View style={styles.sectionHeader}>
      <View style={styles.sectionIcon}>
        <Ionicons name={icon} size={17} color={ACCENT} />
      </View>
      <Text style={styles.sectionTitle}>{title}</Text>
    </View>
    {children}
  </View>
);

const InfoRow: React.FC<{
  label: string;
  value: string;
  mono?: boolean;
  last?: boolean;
}> = ({ label, value, mono = false, last = false }) => (
  <View style={[styles.infoRow, !last && styles.infoRowDivider]}>
    <Text style={styles.infoLabel}>{label}</Text>
    <Text style={[styles.infoValue, mono && styles.infoValueMono]}>{value}</Text>
  </View>
);

interface TicketDetailScreenProps {
  ticketId: string | number;
  isOffline?: boolean;
}

interface ViolationLine {
  id: number | string | undefined;
  name: string;
  fine: number;
}

const TicketDetailScreen: React.FC<TicketDetailScreenProps> = ({
  ticketId,
  isOffline: isOfflineParam,
}) => {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loading, setLoading] = useState(true);
  const [showQRModal, setShowQRModal] = useState(false);
  const [isOfflineTicket, setIsOfflineTicket] = useState(
    Boolean(isOfflineParam),
  );
  const [isPrinting, setIsPrinting] = useState(false);
  const [qrCodeImage, setQrCodeImage] = useState<string | null>(null);

  useEffect(() => {
    if (!ticketId) {
      Alert.alert("Error", "No ticket ID provided");
      setLoading(false);
      return;
    }
    fetchTicket();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId]);

  const fetchTicket = async (): Promise<void> => {
    try {
      try {
        const response = await getTicket(ticketId);
        if (response?.data) {
          setTicket(response.data);
          setIsOfflineTicket(false);

          if (response.data.qr_code_url) {
            await fetchQRCodeImage(response.data.qr_code_url);
          }

          setLoading(false);
          return;
        }
      } catch (serverError) {
        console.log(
          "Server fetch failed, checking offline tickets:",
          serverError,
        );
      }

      const pendingTickets = await getPendingTickets();
      const offlineTicket = (pendingTickets as unknown as Ticket[]).find(
        (t) => t.ticket_id === ticketId || t.local_id === ticketId,
      );

      if (offlineTicket) {
        setTicket(offlineTicket);
        setIsOfflineTicket(true);
        setLoading(false);
        return;
      }

      Alert.alert("Error", "Ticket not found");
      setLoading(false);
    } catch (error) {
      console.error("Error fetching ticket:", error);
      Alert.alert("Error", "Failed to load ticket details");
      setLoading(false);
    }
  };

  const fetchQRCodeImage = async (url: string): Promise<void> => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const base64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
      });

      let rawBase64 = base64;
      if (base64.startsWith("data:image/png;base64,")) {
        rawBase64 = base64.replace("data:image/png;base64,", "");
      }

      setQrCodeImage(rawBase64);
    } catch (error) {
      console.warn("Failed to fetch QR code image:", error);
    }
  };

  const handleQRGenerated = async (qrImageBase64: string): Promise<void> => {
    if (qrImageBase64 && qrImageBase64.length > 100) {
      setQrCodeImage(qrImageBase64);
      Alert.alert("Success", "QR Code generated and saved!");
      await fetchTicket();
    } else {
      Alert.alert("Error", "Failed to generate valid QR code");
    }
  };

  const getViolationsList = (): ViolationLine[] => {
    if (!ticket) return [];

    if (
      ticket.violations &&
      Array.isArray(ticket.violations) &&
      ticket.violations.length > 0
    ) {
      return ticket.violations.map((v) => {
        let name = "Unknown";
        if (v?.violation_type?.violation_name) {
          name = v.violation_type.violation_name;
        } else if (v?.violation_name) {
          name = v.violation_name;
        } else if (v?.name) {
          name = v.name;
        }
        return {
          id: v.violation_id,
          name,
          fine: parseFloat(String(v?.fine_amount || v?.fine || 0)),
        };
      });
    }

    return [];
  };

  const handlePrint = async (): Promise<void> => {
    if (!ticket) {
      Alert.alert("Error", "No ticket data to print");
      return;
    }

    if (!qrCodeImage && !isOfflineTicket) {
      Alert.alert(
        "QR Code Not Found",
        "This ticket does not have a QR code yet. Would you like to generate one?",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Generate QR", onPress: () => setShowQRModal(true) },
        ],
      );
      return;
    }

    try {
      const isConnected = BluetoothService.isPrinterConnected();

      if (!isConnected) {
        Alert.alert(
          "Printer Not Connected",
          "Please connect to a Bluetooth printer first.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Connect Printer",
              onPress: () =>
                router.push(
                  `/bluetooth-print?ticketId=${
                    ticket.ticket_id || ticket.local_id
                  }`,
                ),
            },
          ],
        );
        return;
      }

      setIsPrinting(true);

      const violationsList = getViolationsList();

      const ticketData = {
        ticket_number: String(ticket.ticket_number || ticket.local_id || "N/A"),
        violator_name: getViolatorName(),
        plate_number: getPlateNumber(),
        violations: violationsList.map((v) => ({
          name: v.name,
          fine_amount: v.fine,
        })),
        total_fine: getTotalFine(),
        location: ticket.location || "N/A",
        date: ticket.violation_datetime
          ? new Date(ticket.violation_datetime).toLocaleString()
          : new Date().toLocaleString(),
        enforcer_name: getEnforcerName(),
      };

      const printed = await BluetoothService.printTicket(ticketData);

      if (printed) {
        Alert.alert("Success", "Ticket printed successfully");
      }
    } catch (error: any) {
      console.error("Print error:", error);
      Alert.alert("Error", "Failed to print ticket: " + error.message);
    } finally {
      setIsPrinting(false);
    }
  };

  const handleSharePDF = async (): Promise<void> => {
    if (!ticket) {
      Alert.alert("Error", "No ticket data to share");
      return;
    }

    try {
      const totalFine = getTotalFine();
      const violatorName = getViolatorName();
      const publicUrl = buildTicketUrl(ticket.ticket_number || ticket.local_id);

      let violationsList = "";
      if (ticket.violations && Array.isArray(ticket.violations)) {
        violationsList = ticket.violations
          .map((v, i) => {
            const name =
              v?.violation_type?.violation_name || v?.name || "Unknown";
            const fine = v?.fine_amount || v?.fine || 0;
            return `${i + 1}. ${name} - ₱${fine.toLocaleString()}`;
          })
          .join("\n");
      } else {
        violationsList = "No violations listed";
      }

      const ticketData = `
RTMO Traffic Ticket
═══════════════════════════
Ticket Number: ${ticket.ticket_number || ticket.local_id || "N/A"}
Status: ${
        isOfflineTicket
          ? "PENDING SYNC"
          : ticket.status?.toUpperCase() || "UNKNOWN"
      }
${isOfflineTicket ? "⚠️ This ticket is offline and waiting to sync" : ""}
═══════════════════════════

View online: ${publicUrl}

VIOLATOR INFORMATION
───────────────────
Name: ${violatorName}
License: ${ticket.violator?.license || "N/A"}
Expiry: ${
        ticket.violator?.expiry
          ? new Date(ticket.violator.expiry).toLocaleDateString()
          : "N/A"
      }

VEHICLE INFORMATION
───────────────────
Plate Number: ${getPlateNumber()}
Owner: ${ticket.vehicle?.owner || "N/A"}
Make/Model: ${ticket.vehicle?.make || ""} ${ticket.vehicle?.model || ""}

VIOLATION DETAILS
───────────────────
${violationsList}

Total Fine: ₱${totalFine.toLocaleString()}
Location: ${ticket.location || "N/A"}
Date & Time: ${
        ticket.violation_datetime
          ? new Date(ticket.violation_datetime).toLocaleString()
          : "N/A"
      }

ENFORCER
───────────────────
Name: ${getEnforcerName()}
Email: ${ticket.enforcer?.email || "N/A"}

═══════════════════════════
Official RTMO Traffic System
      `;

      await Share.share({
        message: ticketData,
        title: `Ticket ${ticket.ticket_number || ticket.local_id || "N/A"}`,
      });
    } catch (error) {
      console.error("Error sharing ticket:", error);
      Alert.alert("Error", "Failed to share ticket");
    }
  };

  const getStatusColor = (status?: string): string => {
    if (isOfflineTicket) return SIGN_YELLOW;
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
    if (isOfflineTicket) return ACCENT;
    if (!status) return MUTED;
    switch (status.toLowerCase()) {
      case "paid":
        return GO_GREEN_TEXT;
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
    if (isOfflineTicket) return ACCENT_TINT;
    if (!status) return RAISED;
    switch (status.toLowerCase()) {
      case "paid":
        return "#DDF5E9";
      case "issued":
        return ACCENT_TINT;
      case "dismissed":
        return "#FCE0DD";
      case "pending":
        return RAISED;
      default:
        return RAISED;
    }
  };

  const getStatusText = (): string => {
    if (isOfflineTicket) return "Waiting to sync";
    return ticket?.status || "Unknown";
  };

  const getTotalFine = (): number => {
    if (!ticket) return 0;
    if (
      ticket.violations &&
      Array.isArray(ticket.violations) &&
      ticket.violations.length > 0
    ) {
      return ticket.violations.reduce((sum, v) => {
        const fine = v?.fine_amount || v?.fine || 0;
        return sum + parseFloat(String(fine));
      }, 0);
    }
    if (ticket.total_fine) return parseFloat(String(ticket.total_fine)) || 0;
    return 0;
  };

  const getViolatorName = (): string => {
    if (!ticket) return "Unknown";
    if (ticket.violator) {
      return (
        `${ticket.violator.firstname || ""} ${
          ticket.violator.lastname || ""
        }`.trim() || "Unknown"
      );
    }
    return ticket.violator_name || "Unknown";
  };

  const getPlateNumber = (): string => {
    if (!ticket) return "N/A";
    if (ticket.vehicle) return ticket.vehicle.platenumber || "N/A";
    return ticket.plate_number || "N/A";
  };

  const getEnforcerName = (): string => {
    if (!ticket) return "Unknown";
    if (ticket.enforcer) {
      return (
        `${ticket.enforcer.firstname || ""} ${
          ticket.enforcer.lastname || ""
        }`.trim() || "Unknown"
      );
    }
    return ticket.enforcer_name || "Unknown";
  };

  const getQRCodeValue = (): string => {
    if (!ticket) return "";
    const ticketNumber = ticket.ticket_number || ticket.local_id || "N/A";
    return buildTicketUrl(ticketNumber);
  };

  const isConnected = BluetoothService.isPrinterConnected();

  if (loading) return <LoadingSpinner />;

  if (!ticket) {
    return (
      <View style={styles.errorContainer}>
        <View style={styles.errorIcon}>
          <Ionicons name="alert-circle-outline" size={36} color={STOP_RED} />
        </View>
        <Text style={styles.errorText}>Ticket not found</Text>
        <Text style={styles.errorSubtext}>
          It may have been removed, or it hasn't synced to this device yet.
        </Text>
      </View>
    );
  }

  const totalFine = getTotalFine();
  const violatorName = getViolatorName();
  const plateNumber = getPlateNumber();
  const statusColor = getStatusColor(ticket.status);
  const statusBg = getStatusBg(ticket.status);
  const statusTextColor = getStatusTextColor(ticket.status);

  const goConnectPrinter = (): void => {
    router.push(
      `/bluetooth-print?ticketId=${ticket.ticket_id || ticket.local_id}`,
    );
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      {/* ---------------- Header ---------------- */}
      <View style={styles.header}>
        <Text style={styles.eyebrow}>RTMO</Text>
        <Text style={styles.headerTitle}>Ticket Details</Text>
        <Text style={styles.headerSubtitle}>View ticket information</Text>
      </View>

      <View style={styles.body}>
        {/* ---------------- Ticket stub ---------------- */}
        <View style={styles.stub}>
          {isOfflineTicket ? (
            <View style={styles.stubStrip}>
              <HazardStrip />
            </View>
          ) : null}

          <View style={styles.stubTop}>
            <View style={styles.stubTopRow}>
              <Text style={styles.ticketNumber} numberOfLines={1}>
                {ticket.ticket_number || ticket.local_id || "N/A"}
              </Text>
              <View style={[styles.statusChip, { backgroundColor: statusBg }]}>
                <View
                  style={[styles.statusChipDot, { backgroundColor: statusColor }]}
                />
                <Text style={[styles.statusChipText, { color: statusTextColor }]}>
                  {getStatusText()}
                </Text>
              </View>
            </View>

            <Text style={styles.fineLabel}>Total fine</Text>
            <Text
              style={[styles.fineAmount, TABULAR]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              ₱{totalFine.toLocaleString()}
            </Text>
          </View>

          <View style={styles.perforation} pointerEvents="none">
            <View style={[styles.notch, styles.notchLeft]} />
            <View style={styles.perfLine} />
            <View style={[styles.notch, styles.notchRight]} />
          </View>

          <View style={styles.stubBottom}>
            <View style={styles.plate}>
              <Text style={styles.plateText}>{plateNumber}</Text>
            </View>
            <Text style={styles.stubName} numberOfLines={1}>
              {violatorName || "Unknown violator"}
            </Text>
          </View>
        </View>

        {isOfflineTicket ? (
          <View style={styles.offlineBanner}>
            <Ionicons name="sync-outline" size={18} color={ACCENT} />
            <Text style={styles.offlineBannerText}>
              Saved on this device. It will sync when you're back online.
            </Text>
          </View>
        ) : null}

        {/* ---------------- Actions ---------------- */}
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={() => setShowQRModal(true)}
            activeOpacity={0.85}
          >
            <Ionicons name="qr-code-outline" size={22} color={ACCENT} />
            <Text style={styles.actionButtonText}>QR code</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={handleSharePDF}
            activeOpacity={0.85}
          >
            <Ionicons name="share-outline" size={22} color={ACCENT} />
            <Text style={styles.actionButtonText}>Share</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.actionButton,
              styles.printButton,
              isPrinting && styles.actionButtonDisabled,
            ]}
            onPress={handlePrint}
            disabled={isPrinting}
            activeOpacity={0.85}
          >
            {isPrinting ? (
              <ActivityIndicator size="small" color={SIGN_YELLOW} />
            ) : (
              <>
                <Ionicons name="print-outline" size={22} color={SIGN_YELLOW} />
                <Text style={[styles.actionButtonText, styles.printButtonText]}>
                  Print
                </Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {/* ---------------- Readiness ---------------- */}
        <View style={styles.readyRow}>
          <View style={styles.readyCard}>
            <Ionicons
              name={isConnected ? "bluetooth" : "bluetooth-outline"}
              size={18}
              color={isConnected ? GO_GREEN_TEXT : MUTED}
            />
            <View style={styles.readyText}>
              <Text style={styles.readyLabel}>Printer</Text>
              <Text
                style={[
                  styles.readyValue,
                  { color: isConnected ? GO_GREEN_TEXT : MUTED },
                ]}
              >
                {isConnected ? "Connected" : "Not connected"}
              </Text>
            </View>
            {!isConnected ? (
              <TouchableOpacity onPress={goConnectPrinter} hitSlop={8}>
                <Text style={styles.readyAction}>Connect</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {!isOfflineTicket ? (
            <View style={styles.readyCard}>
              <Ionicons
                name={qrCodeImage ? "qr-code" : "qr-code-outline"}
                size={18}
                color={qrCodeImage ? GO_GREEN_TEXT : ACCENT}
              />
              <View style={styles.readyText}>
                <Text style={styles.readyLabel}>QR code</Text>
                <Text
                  style={[
                    styles.readyValue,
                    { color: qrCodeImage ? GO_GREEN_TEXT : ACCENT },
                  ]}
                >
                  {qrCodeImage ? "Available" : "Not generated"}
                </Text>
              </View>
              {!qrCodeImage ? (
                <TouchableOpacity
                  onPress={() => setShowQRModal(true)}
                  hitSlop={8}
                >
                  <Text style={styles.readyAction}>Generate</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
        </View>

        {/* ---------------- Violations ---------------- */}
        <Section icon="alert-circle-outline" title="Violations">
          {ticket.violations && ticket.violations.length > 0 ? (
            ticket.violations.map((violation, index) => (
              <View
                key={index}
                style={[
                  styles.violationItem,
                  index < (ticket.violations?.length ?? 0) - 1 &&
                    styles.violationDivider,
                ]}
              >
                <View style={styles.violationHeader}>
                  <Text style={styles.violationName}>
                    {violation?.violation_type?.violation_name ||
                      violation?.name ||
                      "Unknown"}
                  </Text>
                  <Text style={[styles.violationFine, TABULAR]}>
                    ₱
                    {(
                      parseFloat(
                        String(violation?.fine_amount || violation?.fine || 0),
                      ) || 0
                    ).toLocaleString()}
                  </Text>
                </View>
                {violation?.violation_type?.description ? (
                  <Text style={styles.violationDesc}>
                    {violation.violation_type.description}
                  </Text>
                ) : null}
              </View>
            ))
          ) : (
            <Text style={styles.noViolationsText}>
              No violation details available
            </Text>
          )}
          <View style={styles.totalContainer}>
            <Text style={styles.totalLabel}>Total fine</Text>
            <Text style={[styles.totalAmount, TABULAR]}>
              ₱{totalFine.toLocaleString()}
            </Text>
          </View>
        </Section>

        {/* ---------------- Where and when ---------------- */}
        <Section icon="location-outline" title="Where and when">
          <InfoRow label="Location" value={ticket.location || "N/A"} />
          <InfoRow
            label="Date and time"
            value={
              ticket.violation_datetime
                ? new Date(ticket.violation_datetime).toLocaleString()
                : "N/A"
            }
            last={!ticket.remarks}
          />
          {ticket.remarks ? (
            <InfoRow label="Remarks" value={ticket.remarks} last />
          ) : null}
        </Section>

        {/* ---------------- Violator ---------------- */}
        <Section icon="person-outline" title="Violator">
          <InfoRow label="Full name" value={violatorName || "N/A"} />
          <InfoRow
            label="License number"
            value={ticket.violator?.license || "N/A"}
            mono
          />
          <InfoRow
            label="License expiry"
            value={
              ticket.violator?.expiry
                ? new Date(ticket.violator.expiry).toLocaleDateString()
                : "N/A"
            }
            last
          />
        </Section>

        {/* ---------------- Vehicle ---------------- */}
        <Section icon="car-outline" title="Vehicle">
          <InfoRow label="Plate number" value={plateNumber} mono />
          <InfoRow label="Owner" value={ticket.vehicle?.owner || "N/A"} />
          <InfoRow
            label="Make and model"
            value={
              `${ticket.vehicle?.make || ""} ${ticket.vehicle?.model || ""}`.trim() ||
              "N/A"
            }
            last
          />
        </Section>

        {/* ---------------- Enforcer ---------------- */}
        <Section icon="shield-outline" title="Enforcer">
          <InfoRow label="Name" value={getEnforcerName()} />
          <InfoRow label="Email" value={ticket.enforcer?.email || "N/A"} last />
        </Section>
      </View>

      {/* ---------------- QR modal ---------------- */}
      <Modal
        visible={showQRModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowQRModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContainer}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>QR code</Text>
              <TouchableOpacity
                onPress={() => setShowQRModal(false)}
                style={styles.modalClose}
                hitSlop={8}
              >
                <Ionicons name="close" size={20} color={TEXT} />
              </TouchableOpacity>
            </View>

            <ScrollView
              style={styles.modalScroll}
              contentContainerStyle={styles.modalScrollContent}
              showsVerticalScrollIndicator
              keyboardShouldPersistTaps="handled"
            >
              {!isOfflineTicket && ticket.ticket_id ? (
                <QRGenerator
                  ticketId={Number(ticket.ticket_id)}
                  ticketNumber={ticket.ticket_number || ""}
                  onQRGenerated={handleQRGenerated}
                />
              ) : null}

              <View style={styles.qrContainer}>
                {qrCodeImage ? (
                  <View style={styles.qrImageContainer}>
                    <View style={styles.qrFrame}>
                      <QRCode
                        value={getQRCodeValue()}
                        size={200}
                        color={NAVY}
                        backgroundColor="white"
                      />
                    </View>
                    <Text style={styles.qrTicketNumber}>
                      {ticket.ticket_number || ticket.local_id || "N/A"}
                    </Text>
                    <Text style={styles.qrLabel}>
                      Scan to view ticket online
                    </Text>
                  </View>
                ) : isOfflineTicket ? (
                  <View style={styles.qrPlaceholder}>
                    <View style={styles.qrPlaceholderIcon}>
                      <Ionicons name="qr-code-outline" size={40} color={MUTED} />
                    </View>
                    <Text style={styles.qrPlaceholderText}>
                      QR code not available for offline tickets
                    </Text>
                  </View>
                ) : (
                  <View style={styles.qrPlaceholder}>
                    <View style={styles.qrPlaceholderIcon}>
                      <Ionicons name="qr-code-outline" size={40} color={MUTED} />
                    </View>
                    <Text style={styles.qrPlaceholderText}>
                      No QR code generated yet
                    </Text>
                    <Text style={styles.qrPlaceholderSubtext}>
                      Tap "Generate & Save QR Code" above
                    </Text>
                  </View>
                )}
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity
                style={styles.modalButton}
                onPress={() => setShowQRModal(false)}
              >
                <Text style={styles.modalButtonText}>Close</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: BG },
  scrollContent: { paddingBottom: 40 },

  /* Header (unchanged design) */
  header: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 16,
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

  body: { paddingHorizontal: 16, paddingTop: 16 },

  /* Error */
  errorContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: BG,
    padding: 24,
  },
  errorIcon: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: "#FCE0DD",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  errorText: { fontSize: 18, fontWeight: "800", color: TEXT, letterSpacing: -0.3 },
  errorSubtext: {
    fontSize: 14,
    color: MUTED,
    textAlign: "center",
    marginTop: 6,
    lineHeight: 20,
  },

  /* Ticket stub */
  stub: {
    backgroundColor: SURFACE,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: LINE,
    marginBottom: 12,
    ...SHADOW,
  },
  stubStrip: {
    overflow: "hidden",
    borderTopLeftRadius: 23,
    borderTopRightRadius: 23,
  },
  hazardStrip: { flexDirection: "row", height: 7, overflow: "hidden" },
  hazardBar: { width: 14, height: 7, transform: [{ skewX: "-35deg" }] },
  stubTop: { padding: 18, paddingBottom: 14 },
  stubTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  ticketNumber: {
    flex: 1,
    fontSize: 14,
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
  fineLabel: { fontSize: 13, color: MUTED },
  fineAmount: {
    fontSize: 48,
    lineHeight: 54,
    fontWeight: "900",
    color: TEXT,
    letterSpacing: -2,
  },

  /* Perforation between the two halves of the stub */
  perforation: { height: 24, justifyContent: "center" },
  perfLine: {
    height: 0,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "#C9CEDA",
    borderRadius: 1,
    marginHorizontal: 20,
  },
  notch: {
    position: "absolute",
    top: 0,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: BG,
  },
  notchLeft: { left: -13 },
  notchRight: { right: -13 },

  stubBottom: {
    flexDirection: "row",
    alignItems: "center",
    padding: 18,
    paddingTop: 14,
  },
  plate: {
    backgroundColor: "#FAFAF5",
    borderWidth: 1.5,
    borderColor: TEXT,
    borderRadius: 8,
    paddingVertical: 5,
    paddingHorizontal: 12,
    marginRight: 12,
  },
  plateText: {
    fontSize: 18,
    fontWeight: "800",
    color: TEXT,
    letterSpacing: 2,
    fontFamily: MONO,
  },
  stubName: { flex: 1, fontSize: 15, fontWeight: "700", color: "#3A4153" },

  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: ACCENT_TINT,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 12,
    gap: 10,
  },
  offlineBannerText: { flex: 1, fontSize: 13, color: ACCENT, fontWeight: "600" },

  /* Actions */
  actionRow: { flexDirection: "row", gap: 10, marginBottom: 12 },
  actionButton: {
    flex: 1,
    height: 76,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 22,
    ...SHADOW,
  },
  actionButtonText: { fontSize: 13, fontWeight: "700", color: TEXT },
  printButton: { backgroundColor: ON_YELLOW, borderColor: ON_YELLOW },
  printButtonText: { color: "#FFFFFF" },
  actionButtonDisabled: { opacity: 0.6 },

  /* Readiness */
  readyRow: { flexDirection: "row", gap: 10, marginBottom: 12 },
  readyCard: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: LINE,
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 10,
  },
  readyText: { flex: 1 },
  readyLabel: { fontSize: 12, color: MUTED },
  readyValue: { fontSize: 13, fontWeight: "700", marginTop: 1 },
  readyAction: { fontSize: 13, fontWeight: "800", color: ACCENT },

  /* Info sections */
  section: {
    backgroundColor: SURFACE,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: LINE,
    padding: 16,
    marginBottom: 12,
    ...SHADOW,
  },
  sectionHeader: { flexDirection: "row", alignItems: "center", marginBottom: 8 },
  sectionIcon: {
    width: 32,
    height: 32,
    borderRadius: 11,
    backgroundColor: ACCENT_TINT,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 10,
  },
  sectionTitle: { fontSize: 16, fontWeight: "800", color: TEXT, letterSpacing: -0.3 },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingVertical: 11,
    gap: 16,
  },
  infoRowDivider: { borderBottomWidth: 1, borderBottomColor: LINE },
  infoLabel: { fontSize: 14, color: MUTED, width: "36%" },
  infoValue: {
    flex: 1,
    fontSize: 14,
    color: TEXT,
    fontWeight: "600",
    textAlign: "right",
  },
  infoValueMono: { fontFamily: MONO, letterSpacing: 0.5 },

  /* Violations */
  violationItem: { paddingVertical: 12 },
  violationDivider: { borderBottomWidth: 1, borderBottomColor: LINE },
  violationHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
  },
  violationName: {
    flex: 1,
    fontSize: 15,
    fontWeight: "700",
    color: TEXT,
    lineHeight: 20,
  },
  violationFine: { fontSize: 15, fontWeight: "800", color: TEXT },
  violationDesc: { fontSize: 13, color: MUTED, marginTop: 4, lineHeight: 18 },
  noViolationsText: {
    fontSize: 14,
    color: MUTED,
    textAlign: "center",
    paddingVertical: 12,
  },
  totalContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 4,
    paddingTop: 12,
    borderTopWidth: 2,
    borderTopColor: TEXT,
  },
  totalLabel: { fontSize: 15, fontWeight: "700", color: TEXT },
  totalAmount: {
    fontSize: 22,
    fontWeight: "900",
    color: TEXT,
    letterSpacing: -0.6,
  },

  /* QR modal */
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(20, 23, 31, 0.55)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalContainer: {
    backgroundColor: SURFACE,
    borderRadius: 28,
    width: "90%",
    maxWidth: 400,
    maxHeight: "90%",
    overflow: "hidden",
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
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
  modalScroll: { flexGrow: 0, flexShrink: 1 },
  modalScrollContent: { padding: 20, paddingBottom: 12 },
  qrContainer: {
    alignItems: "center",
    justifyContent: "center",
    padding: 10,
    minHeight: 200,
  },
  qrImageContainer: { alignItems: "center" },
  qrFrame: {
    padding: 14,
    borderRadius: 22,
    borderWidth: 2,
    borderColor: SIGN_YELLOW,
    backgroundColor: "#FFFFFF",
  },
  qrLabel: { fontSize: 13, color: MUTED, marginTop: 4 },
  qrTicketNumber: {
    fontSize: 15,
    fontWeight: "800",
    color: TEXT,
    fontFamily: MONO,
    marginTop: 14,
  },
  qrPlaceholder: { alignItems: "center", padding: 20 },
  qrPlaceholderIcon: {
    width: 76,
    height: 76,
    borderRadius: 26,
    backgroundColor: RAISED,
    alignItems: "center",
    justifyContent: "center",
  },
  qrPlaceholderText: {
    fontSize: 15,
    fontWeight: "700",
    color: TEXT,
    marginTop: 14,
    textAlign: "center",
  },
  qrPlaceholderSubtext: {
    fontSize: 13,
    color: MUTED,
    marginTop: 4,
    textAlign: "center",
  },
  modalFooter: {
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderTopWidth: 1,
    borderTopColor: LINE,
  },
  modalButton: {
    backgroundColor: ON_YELLOW,
    paddingVertical: 14,
    borderRadius: 999,
    alignItems: "center",
  },
  modalButtonText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" },
});

export default TicketDetailScreen;