// rtmo-mobile/src/screens/BluetoothPrintScreen.tsx
import React, { useState, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  RefreshControl,
  ActivityIndicator,
  FlatList,
  type ListRenderItemInfo,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useAuth } from "../contexts/AuthContext";
import BluetoothService from "../services/BluetoothService";
import { getTicket } from "../api/client";

interface DeviceEntry {
  device_name?: string;
  name?: string;
  inner_mac_address?: string;
  address?: string;
}

interface BluetoothPrintScreenProps {
  ticketId?: string | number;
}

const BluetoothPrintScreen: React.FC<BluetoothPrintScreenProps> = ({
  ticketId,
}) => {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [devices, setDevices] = useState<DeviceEntry[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [connectedDevice, setConnectedDevice] = useState<DeviceEntry | null>(
    null,
  );
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    initializeBluetooth();
    return () => {
      if (isConnected) BluetoothService.disconnectDevice();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const initializeBluetooth = async (): Promise<void> => {
    try {
      setLoading(true);
      const success = await BluetoothService.init();
      if (success) {
        if (BluetoothService.isPrinterConnected()) {
          setIsConnected(true);
          setConnectedDevice(BluetoothService.getConnectedDevice());
        }
        await scanForDevices();
      } else {
      }
    } catch (error: any) {
      console.error("Bluetooth init error:", error);
      Alert.alert(
        "Bluetooth Error",
        error?.message || "Failed to initialize Bluetooth.",
      );
    } finally {
      setLoading(false);
    }
  };

  const scanForDevices = async (): Promise<void> => {
    try {
      setScanning(true);
      const foundDevices = await BluetoothService.scanDevices();
      setDevices(foundDevices || []);
    } catch (error) {
      console.error("Scan error:", error);
      Alert.alert("Error", "Failed to scan for devices");
    } finally {
      setScanning(false);
    }
  };

  const connectDevice = async (deviceAddress: string): Promise<void> => {
    if (!deviceAddress || deviceAddress === "N/A") {
      Alert.alert("Error", "Invalid device address");
      return;
    }

    try {
      setLoading(true);
      const success = await BluetoothService.connectDevice(deviceAddress);
      if (success) {
        setIsConnected(true);
        setConnectedDevice(BluetoothService.getConnectedDevice());

        if (ticketId) {
          setTimeout(() => {
            handlePrintTicket();
          }, 1000);
        } else {
          Alert.alert("Connected", "Successfully connected to printer");
        }
      } else {
        Alert.alert("Connection Failed", "Failed to connect to printer");
      }
    } catch (error) {
      console.error("Connect error:", error);
      Alert.alert("Error", "Failed to connect to printer");
    } finally {
      setLoading(false);
    }
  };

  const disconnectDevice = async (): Promise<void> => {
    try {
      const success = await BluetoothService.disconnectDevice();
      if (success) {
        setIsConnected(false);
        setConnectedDevice(null);
      }
    } catch (error) {
      console.error("Disconnect error:", error);
    }
  };

  const handlePrintTicket = async (): Promise<void> => {
    if (!ticketId) {
      Alert.alert("Error", "No ticket selected");
      return;
    }

    if (!isConnected) {
      Alert.alert("Not Connected", "Please connect to a printer first");
      return;
    }

    try {
      setLoading(true);
      const response = await getTicket(ticketId);
      const ticket = response.data;

      if (!ticket) {
        Alert.alert("Error", "Ticket not found");
        return;
      }

      let violationsList: Array<{
        name: string;
        fine_amount: number;
      }> = [];

      if (ticket.violations && Array.isArray(ticket.violations)) {
        violationsList = ticket.violations.map((v) => ({
          name:
            v.violation_type?.violation_name ||
            v.violation_name ||
            v.name ||
            "Unknown",
          fine_amount: v.fine_amount || v.fine || 0,
        }));
      }

      const ticketNumber = ticket.ticket_number || ticket.local_id || "N/A";
      const enforcerName =
        `${user?.firstname || ""} ${user?.lastname || ""}`.trim() || "Unknown";

      const ticketData = {
        ticket_number: String(ticketNumber),
        violator_name:
          `${ticket.violator?.firstname || ""} ${ticket.violator?.lastname || ""
            }`.trim() || "Unknown",
        plate_number: ticket.vehicle?.platenumber || "N/A",
        violations: violationsList,
        total_fine:
          violationsList.reduce((sum, v) => sum + (v.fine_amount || 0), 0) || 0,
        location: ticket.location || "N/A",
        date: ticket.violation_datetime || new Date().toISOString(),
        enforcer_name: enforcerName,
        status: ticket.status || "ISSUED",
      };

      const printed = await BluetoothService.printTicket(ticketData);
      if (printed) {
        Alert.alert("Success", "Ticket printed successfully");
        await disconnectDevice();
        router.back();
      }
    } catch (error: any) {
      console.error("Print error:", error);
      Alert.alert("Error", "Failed to print ticket: " + error.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true);
    await scanForDevices();
    setRefreshing(false);
  };

  const renderDeviceItem = ({
    item,
  }: ListRenderItemInfo<DeviceEntry>): React.ReactElement => {
    const isDeviceConnected =
      connectedDevice?.inner_mac_address === item.inner_mac_address;
    const displayName = item.device_name || item.name || "Unknown Device";
    const address = item.inner_mac_address || item.address || "N/A";

    return (
      <TouchableOpacity
        style={[styles.deviceItem, isDeviceConnected && styles.deviceConnected]}
        onPress={() => connectDevice(address)}
        disabled={loading}
      >
        <View style={styles.deviceIcon}>
          <Ionicons
            name={isDeviceConnected ? "bluetooth" : "bluetooth-outline"}
            size={24}
            color={isDeviceConnected ? "#1E8449" : "#16233F"}
          />
        </View>
        <View style={styles.deviceInfo}>
          <Text style={styles.deviceName}>{displayName}</Text>
          <Text style={styles.deviceAddress}>Address: {address}</Text>
        </View>
        {isDeviceConnected ? (
          <View style={styles.connectedBadge}>
            <Ionicons name="checkmark-circle" size={18} color="#1E8449" />
            <Text style={styles.connectedText}>Connected</Text>
          </View>
        ) : null}
      </TouchableOpacity>
    );
  };

  const renderEmptyDevices = (): React.ReactElement => (
    <View style={styles.emptyDevices}>
      <Ionicons name="bluetooth-outline" size={48} color="#d1d5db" />
      <Text style={styles.emptyText}>No devices found</Text>
      <Text style={styles.emptySubtext}>
        Make sure your printer is powered on and in pairing mode
      </Text>
      <TouchableOpacity style={styles.scanButtonLarge} onPress={scanForDevices}>
        <Ionicons name="search-outline" size={20} color="#ffffff" />
        <Text style={styles.scanButtonLargeText}>Scan for Printers</Text>
      </TouchableOpacity>
    </View>
  );

  return (
    <View style={styles.container}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />

      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backButton}
          hitSlop={8}
        >
          <Ionicons name="chevron-back" size={20} color="#ffffff" />
        </TouchableOpacity>
        <View style={styles.headerTitleWrap}>
          <Text style={styles.eyebrow}>RTMO</Text>
          <Text style={styles.headerTitle}>Bluetooth Print</Text>
          <Text style={styles.headerSubtitle}>
            Connect a printer to print tickets
          </Text>
        </View>
      </View>

      {/* Printer status (overlaps header) */}
      <View style={styles.statusCard}>
        <View style={styles.statusRow}>
          <View
            style={[
              styles.statusIcon,
              { backgroundColor: isConnected ? "#E3F3E9" : "#E9ECF2" },
            ]}
          >
            <Ionicons
              name={isConnected ? "bluetooth" : "bluetooth-outline"}
              size={26}
              color={isConnected ? "#1E8449" : "#64748B"}
            />
          </View>
          <View style={styles.statusInfo}>
            <Text style={styles.statusLabel}>Printer Status</Text>
            <Text
              style={[
                styles.statusValue,
                { color: isConnected ? "#1E8449" : "#16233F" },
              ]}
            >
              {isConnected ? "Connected" : "Not Connected"}
            </Text>
            {isConnected && connectedDevice ? (
              <Text style={styles.statusDevice}>
                Device: {connectedDevice.device_name || "Unknown"}
              </Text>
            ) : null}
          </View>
          {isConnected ? (
            <TouchableOpacity
              onPress={disconnectDevice}
              style={styles.disconnectButton}
            >
              <Text style={styles.disconnectText}>Disconnect</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {/* Devices */}
      <View style={styles.deviceSection}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            Available Devices ({devices.length})
          </Text>
          <TouchableOpacity
            onPress={scanForDevices}
            disabled={scanning}
            style={styles.scanButton}
          >
            {scanning ? (
              <ActivityIndicator size="small" color="#16233F" />
            ) : (
              <>
                <Ionicons name="refresh-outline" size={16} color="#16233F" />
                <Text style={styles.scanText}>Refresh</Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {scanning ? (
          <View style={styles.scanningContainer}>
            <ActivityIndicator size="large" color="#16233F" />
            <Text style={styles.scanningText}>Scanning for devices...</Text>
            <Text style={styles.scanningSubtext}>
              Make sure your printer is powered on
            </Text>
          </View>
        ) : null}

        <FlatList
          data={devices}
          keyExtractor={(item, index) =>
            item.inner_mac_address || index.toString()
          }
          renderItem={renderDeviceItem}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor="#F0B429"
              colors={["#16233F"]}
            />
          }
          contentContainerStyle={[
            styles.deviceList,
            { paddingBottom: insets.bottom + 24 },
          ]}
          ListEmptyComponent={!scanning ? renderEmptyDevices : null}
        />
      </View>

      {loading ? (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator size="large" color="#ffffff" />
          <Text style={styles.loadingText}>
            {isConnected ? "Printing..." : "Connecting..."}
          </Text>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F5F6F8" },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 64,
    backgroundColor: "#16233F",
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleWrap: { flex: 1 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    color: "#F0B429",
    marginBottom: 4,
  },
  headerTitle: { fontSize: 24, fontWeight: "bold", color: "#ffffff" },
  headerSubtitle: { fontSize: 14, color: "#A9B3C9", marginTop: 4 },
  statusCard: {
    backgroundColor: "#ffffff",
    borderRadius: 18,
    marginHorizontal: 16,
    marginTop: -44,
    padding: 16,
    shadowColor: "#16233F",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.06,
    shadowRadius: 12,
    elevation: 3,
  },
  statusRow: { flexDirection: "row", alignItems: "center" },
  statusIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  statusInfo: { flex: 1 },
  statusLabel: { fontSize: 12, color: "#64748B" },
  statusValue: { fontSize: 16, fontWeight: "600" },
  statusDevice: { fontSize: 11, color: "#64748B", marginTop: 2 },
  disconnectButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: "#FBE7E9",
    borderRadius: 10,
  },
  disconnectText: {
    fontSize: 12,
    color: "#C8202F",
    fontWeight: "500",
  },
  deviceSection: { flex: 1, paddingHorizontal: 16, marginTop: 20 },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "600",
    color: "#16233F",
  },
  scanButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: "#E9ECF2",
    borderRadius: 20,
  },
  scanText: { fontSize: 14, color: "#16233F", fontWeight: "500" },
  scanningContainer: { alignItems: "center", paddingVertical: 40 },
  scanningText: { marginTop: 12, fontSize: 14, color: "#64748B" },
  scanningSubtext: { marginTop: 4, fontSize: 12, color: "#94A3B8" },
  deviceList: { paddingBottom: 20 },
  deviceItem: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    backgroundColor: "#ffffff",
    borderRadius: 16,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "transparent",
    shadowColor: "#16233F",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  deviceConnected: {
    borderColor: "#1E8449",
    backgroundColor: "#F1F9F4",
  },
  deviceIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: "#E9ECF2",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  deviceInfo: { flex: 1 },
  deviceName: {
    fontSize: 14,
    fontWeight: "500",
    color: "#1F2937",
  },
  deviceAddress: { fontSize: 11, color: "#64748B", marginTop: 1 },
  connectedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  connectedText: {
    fontSize: 12,
    color: "#1E8449",
    fontWeight: "500",
  },
  emptyDevices: { alignItems: "center", paddingVertical: 40 },
  emptyText: { fontSize: 16, fontWeight: "600", color: "#94A3B8", marginTop: 12 },
  emptySubtext: {
    fontSize: 13,
    color: "#CBD5E1",
    marginTop: 4,
    textAlign: "center",
  },
  scanButtonLarge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#16233F",
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 14,
    marginTop: 16,
    gap: 8,
  },
  scanButtonLargeText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "600",
  },
  loadingOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: { color: "#ffffff", marginTop: 12, fontSize: 16 },
});

export default BluetoothPrintScreen;