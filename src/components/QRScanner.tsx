// rtmo-mobile/src/components/QRScanner.tsx
//
// NOTE: This component is currently unused in the app. It is retained as
// TypeScript in case a "scan ticket QR" flow gets added later. If you're
// cleaning up, feel free to delete it.

import React, { useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity, Modal } from "react-native";
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
} from "expo-camera";
import { Ionicons } from "@expo/vector-icons";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface QRScannerProps {
  visible: boolean;
  onClose: () => void;
  onScan?: (ticketNumber: string, rawData: string) => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const QRScanner: React.FC<QRScannerProps> = ({ visible, onClose, onScan }) => {
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState(false);

  const handleBarCodeScanned = (result: BarcodeScanningResult): void => {
    if (scanned) return;
    setScanned(true);

    const rawData = result.data;
    // Extract ticket number from URL — assumes URL ends with the ticket
    // number, e.g. https://host/public-ticket/TKT-20260101-0001
    const ticketNumber = rawData.split("/").pop() ?? "";
    if (onScan) onScan(ticketNumber, rawData);
    onClose();
  };

  if (!permission) {
    return (
      <Modal visible={visible} transparent animationType="slide">
        <View style={styles.centerContainer}>
          <Text style={styles.loadingText}>
            Requesting camera permission...
          </Text>
        </View>
      </Modal>
    );
  }

  if (!permission.granted) {
    return (
      <Modal visible={visible} transparent animationType="slide">
        <View style={styles.centerContainer}>
          <Ionicons name="camera-off-outline" size={64} color="#C8202F" />
          <Text style={styles.errorText}>Camera permission required</Text>
          <TouchableOpacity
            style={styles.permissionButton}
            onPress={requestPermission}
          >
            <Text style={styles.permissionButtonText}>Grant Permission</Text>
          </TouchableOpacity>
        </View>
      </Modal>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide">
      <View style={styles.container}>
        <CameraView
          style={styles.camera}
          facing="back"
          onBarcodeScanned={scanned ? undefined : handleBarCodeScanned}
          barcodeScannerSettings={{
            barcodeTypes: ["qr"],
          }}
        />
        <View style={styles.overlay}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>Scan QR Code</Text>
            <TouchableOpacity onPress={onClose} style={styles.closeButton}>
              <Ionicons name="close" size={28} color="#ffffff" />
            </TouchableOpacity>
          </View>
          <View style={styles.scanArea}>
            <View style={styles.scanFrame} />
          </View>
          <View style={styles.footer}>
            <Text style={styles.footerText}>
              Position the QR code inside the frame
            </Text>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#000" },
  camera: { flex: 1 },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#000",
    padding: 24,
  },
  loadingText: { color: "#ffffff", marginTop: 12, fontSize: 14 },
  errorText: {
    color: "#C8202F",
    fontSize: 18,
    fontWeight: "bold",
    marginTop: 12,
    textAlign: "center",
  },
  permissionButton: {
    backgroundColor: "#16233F",
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 16,
  },
  permissionButtonText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "600",
  },
  overlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 48,
    paddingBottom: 16,
  },
  headerTitle: {
    color: "#ffffff",
    fontSize: 20,
    fontWeight: "bold",
  },
  closeButton: { padding: 8 },
  scanArea: { flex: 1, justifyContent: "center", alignItems: "center" },
  scanFrame: {
    width: 250,
    height: 250,
    borderWidth: 2,
    borderColor: "#F0B429",
    borderRadius: 12,
    backgroundColor: "rgba(0,0,0,0.2)",
  },
  footer: {
    paddingBottom: 60,
    alignItems: "center",
  },
  footerText: {
    color: "rgba(255,255,255,0.8)",
    fontSize: 14,
    textAlign: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
  },
});

export default QRScanner;
