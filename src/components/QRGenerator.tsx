// rtmo-mobile/src/components/QRGenerator.tsx
//
// QR Generator panel used inside the ticket detail QR modal. Renders a
// scannable URL QR and lets the enforcer save it to the server via
// POST /tickets/:id/save-qr.

import React, { useRef, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  StyleSheet,
  Platform,
} from "react-native";
import QRCode from "react-native-qrcode-svg";
import { Ionicons } from "@expo/vector-icons";
import { getTicket, default as api } from "../api/client";
import { buildTicketUrl } from "../config/env";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface QRGeneratorProps {
  ticketId: number | string;
  ticketNumber: string | null;
  onQRGenerated?: (base64: string) => void | Promise<void>;
}

/**
 * The QRCode component's imperative handle. Only `toDataURL` is part of
 * our contract here.
 */
interface QRCodeRef {
  toDataURL: (callback: (data: string) => void) => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const QRGenerator: React.FC<QRGeneratorProps> = ({
  ticketId,
  ticketNumber,
  onQRGenerated,
}) => {
  const [isGenerating, setIsGenerating] = useState(false);
  const svgRef = useRef<QRCodeRef | null>(null);

  // The QR we show is a URL — always camera-scannable
  const qrValue = buildTicketUrl(ticketNumber);

  const generateAndSaveQR = async (): Promise<void> => {
    if (!ticketId) {
      Alert.alert("Error", "No ticket ID provided");
      return;
    }

    setIsGenerating(true);

    try {
      console.log("📸 Getting ticket data for QR...");
      const response = await getTicket(ticketId);
      const ticket = response.data;

      if (!ticket) {
        Alert.alert("Error", "Ticket not found");
        setIsGenerating(false);
        return;
      }

      const qrUrl = buildTicketUrl(ticket.ticket_number);
      console.log("📸 QR URL:", qrUrl);

      if (!svgRef.current) {
        Alert.alert("Error", "QR Code reference not available");
        setIsGenerating(false);
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, 100));

      svgRef.current.toDataURL(async (base64Data: string) => {
        try {
          console.log("📸 Raw base64 length:", base64Data?.length || 0);

          if (!base64Data || base64Data.length < 100) {
            Alert.alert("Error", "Failed to generate QR code image");
            setIsGenerating(false);
            return;
          }

          let rawBase64 = base64Data;
          if (base64Data.includes(";base64,")) {
            rawBase64 = base64Data.split(",")[1];
          }
          rawBase64 = rawBase64.replace(/\s/g, "");

          console.log("📸 Clean QR data length:", rawBase64.length);

          try {
            const saveResponse = await api.post(
              `/tickets/${ticketId}/save-qr`,
              { qr_image: rawBase64 },
            );

            console.log("📥 Server response:", saveResponse.status);

            if (saveResponse.status === 200) {
              if (onQRGenerated) await onQRGenerated(rawBase64);
              Alert.alert("Success", "QR Code generated and saved!");
            } else {
              Alert.alert("Error", "Failed to save QR Code");
            }
          } catch (error: unknown) {
            const message =
              error instanceof Error ? error.message : "Unknown error";
            console.error("❌ Error saving QR:", error);
            Alert.alert("Error", "Failed to save QR Code: " + message);
          } finally {
            setIsGenerating(false);
          }
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : "Unknown error";
          console.error("❌ Error processing QR:", error);
          Alert.alert("Error", "Failed to process QR Code: " + message);
          setIsGenerating(false);
        }
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown error";
      Alert.alert("Error", "Failed to generate QR Code: " + message);
      setIsGenerating(false);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Generate QR Code</Text>
      <Text style={styles.subtitle}>
        Scanning this QR opens the ticket in a browser
      </Text>

      <View style={styles.qrWrapper}>
        <QRCode
          value={qrValue}
          size={200}
          color="black"
          backgroundColor="white"
          getRef={(c) => {
            svgRef.current = c as QRCodeRef | null;
          }}
        />
      </View>

      <Text style={styles.urlPreview} numberOfLines={2}>
        {qrValue}
      </Text>

      <TouchableOpacity
        style={[styles.button, isGenerating && styles.buttonDisabled]}
        onPress={generateAndSaveQR}
        disabled={isGenerating}
      >
        {isGenerating ? (
          <ActivityIndicator size="small" color="#ffffff" />
        ) : (
          <>
            <Ionicons name="save-outline" size={20} color="#ffffff" />
            <Text style={styles.buttonText}>Generate & Save QR Code</Text>
          </>
        )}
      </TouchableOpacity>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    paddingVertical: 16,
  },
  title: {
    fontSize: 16,
    fontWeight: "bold",
    color: "#16233F",
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 13,
    color: "#64748B",
    marginBottom: 16,
    textAlign: "center",
  },
  qrWrapper: {
    padding: 12,
    backgroundColor: "#ffffff",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E9ECF2",
    marginBottom: 8,
  },
  urlPreview: {
    fontSize: 10,
    color: "#94A3B8",
    textAlign: "center",
    marginBottom: 16,
    paddingHorizontal: 12,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
  button: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1E8449",
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 8,
    gap: 8,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "600",
  },
});

export default QRGenerator;
