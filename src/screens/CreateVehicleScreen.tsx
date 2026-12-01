// rtmo-mobile/src/screens/CreateVehicleScreen.tsx
import React, { useState, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  TouchableWithoutFeedback,
} from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { createVehicle } from "../api/client";
import Input from "../components/Input";
import Button from "../components/Button";
import { insertPendingVehicle } from "../db/queries";
import { useOffline } from "../contexts/OfflineContext";
import { fireVehicleCreated } from "../services/VehicleBridge";
import type { Vehicle } from "../types/api";

interface VehicleFormState {
  platenumber: string;
  owner: string;
  address: string;
  make: string;
  model: string;
  color: string;
  marking: string;
}

/* ------------------------------------------------------------------ */
/* Form section card with an icon badge                                */
/* ------------------------------------------------------------------ */

interface FormSectionProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  children?: React.ReactNode;
}

const FormSection: React.FC<FormSectionProps> = ({ icon, title, children }) => (
  <View style={styles.formCard}>
    <View style={styles.sectionHeader}>
      <View style={styles.sectionIcon}>
        <Ionicons name={icon} size={16} color="#F0B429" />
      </View>
      <Text style={styles.sectionTitle}>{title}</Text>
    </View>
    {children}
  </View>
);

const CreateVehicleScreen: React.FC = () => {
  const { isOfflineMode, isOnline, isServerReachable } = useOffline();
  const isActuallyOnline = isOnline && isServerReachable && !isOfflineMode;

  const [loading, setLoading] = useState(false);

  const [formData, setFormData] = useState<VehicleFormState>({
    platenumber: "",
    owner: "",
    address: "",
    make: "",
    model: "",
    color: "",
    marking: "",
  });

  const handleSubmit = async (): Promise<void> => {
    if (!formData.platenumber || !formData.owner) {
      Alert.alert("Error", "Please fill in plate number and owner name");
      return;
    }

    setLoading(true);
    try {
      if (!isActuallyOnline) {
        const localId = await insertPendingVehicle({
          platenumber: formData.platenumber,
          owner: formData.owner,
          address: formData.address,
          make: formData.make,
          model: formData.model,
          color: formData.color,
          marking: formData.marking,
        });

        const createdVehicle: Vehicle = {
          vehicle_id: `local:${localId}`,
          local_id: localId,
          isOffline: true,
          platenumber: formData.platenumber,
          owner: formData.owner,
          make: formData.make,
          model: formData.model,
          color: formData.color,
        };

        Alert.alert(
          "Saved Offline",
          `Vehicle saved to offline database.\nLocal ID: ${localId}`,
          [
            {
              text: "OK",
              onPress: () => {
                fireVehicleCreated(createdVehicle);
                router.back();
              },
            },
          ],
        );
        return;
      }

      const response = await createVehicle(
        formData as unknown as Record<string, unknown>,
      );
      Alert.alert("Success", "Vehicle created successfully!", [
        {
          text: "OK",
          onPress: () => {
            if (response?.data?.vehicle)
              fireVehicleCreated(response.data.vehicle);
            router.back();
          },
        },
      ]);
    } catch (error: any) {
      console.error("Error:", error?.response?.data);
      Alert.alert(
        "Connection Error",
        "Failed to reach server. Save this vehicle offline?",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Save Offline",
            onPress: async () => {
              const localId = await insertPendingVehicle({
                platenumber: formData.platenumber,
                owner: formData.owner,
                address: formData.address,
                make: formData.make,
                model: formData.model,
                color: formData.color,
                marking: formData.marking,
              });
              const createdVehicle: Vehicle = {
                vehicle_id: `local:${localId}`,
                local_id: localId,
                isOffline: true,
                platenumber: formData.platenumber,
                owner: formData.owner,
              };
              fireVehicleCreated(createdVehicle);
              router.back();
            },
          },
        ],
      );
    } finally {
      setLoading(false);
    }
  };

  // ---- Keyboard-aware action bar ----
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  useEffect(() => {
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvt, () => setKeyboardVisible(true));
    const hideSub = Keyboard.addListener(hideEvt, () => setKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const requiredLeft = [formData.platenumber, formData.owner].filter(
    (v) => !v.trim(),
  ).length;

  return (
    <KeyboardAvoidingView
      style={styles.keyboardContainer}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      keyboardVerticalOffset={Platform.OS === "ios" ? 100 : 0}
    >
      <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
        <ScrollView
          style={styles.container}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.header}>
            <Text style={styles.eyebrow}>RTMO</Text>
            <Text style={styles.headerTitle}>Create Vehicle</Text>
            <Text style={styles.headerSubtitle}>
              Register vehicle information
            </Text>
          </View>

          {isOfflineMode ? (
            <View style={styles.offlineBanner}>
              <Ionicons name="wifi-outline" size={18} color="#F0B429" />
              <Text style={styles.offlineBannerText}>
                Offline Mode - Vehicle saves to offline database
              </Text>
            </View>
          ) : null}

          {/* ================= REGISTRATION ================= */}
          <FormSection icon="car-sport-outline" title="Registration">
            <View style={styles.platePreviewWrap}>
              <View style={styles.plateBadge}>
                <Text
                  style={[
                    styles.plateText,
                    !formData.platenumber && styles.platePlaceholder,
                  ]}
                  numberOfLines={1}
                >
                  {formData.platenumber || "ABC-1234"}
                </Text>
              </View>
            </View>

            <Input
              label="Plate Number *"
              placeholder="e.g., ABC-1234"
              value={formData.platenumber}
              onChangeText={(text) =>
                setFormData({ ...formData, platenumber: text.toUpperCase() })
              }
              autoCapitalize="characters"
            />

            <Input
              label="Owner Name *"
              placeholder="Full name of vehicle owner"
              value={formData.owner}
              onChangeText={(text) => setFormData({ ...formData, owner: text })}
            />

            <Input
              label="Owner Address"
              placeholder="Address of vehicle owner"
              value={formData.address}
              onChangeText={(text) =>
                setFormData({ ...formData, address: text })
              }
              multiline
            />
          </FormSection>

          {/* ================= DETAILS ================= */}
          <FormSection icon="options-outline" title="Vehicle details">
            <View style={styles.row}>
              <View style={styles.rowItem}>
                <Input
                  label="Make (Brand)"
                  placeholder="e.g., Toyota"
                  value={formData.make}
                  onChangeText={(text) =>
                    setFormData({ ...formData, make: text })
                  }
                />
              </View>
              <View style={styles.rowItem}>
                <Input
                  label="Model"
                  placeholder="e.g., Vios"
                  value={formData.model}
                  onChangeText={(text) =>
                    setFormData({ ...formData, model: text })
                  }
                />
              </View>
            </View>

            <Input
              label="Color"
              placeholder="e.g., Red, Black, White"
              value={formData.color}
              onChangeText={(text) => setFormData({ ...formData, color: text })}
            />

            <Input
              label="Markings (Optional)"
              placeholder="Special markings or stickers"
              value={formData.marking}
              onChangeText={(text) =>
                setFormData({ ...formData, marking: text })
              }
            />
          </FormSection>
        </ScrollView>
      </TouchableWithoutFeedback>

      {/* ================= STICKY ACTION BAR ================= */}
      {!keyboardVisible ? (
        <View style={styles.actionBar}>
          <View style={styles.actionInfo}>
            <Text style={styles.actionStatus}>
              {requiredLeft > 0
                ? `${requiredLeft} required field${requiredLeft > 1 ? "s" : ""} left`
                : "Ready to save"}
            </Text>
            <Text style={styles.actionSub} numberOfLines={1}>
              {isActuallyOnline ? "Saves to server" : "Saves to offline database"}
            </Text>
          </View>
          <View style={styles.actionButtonWrap}>
            <Button
              title={isActuallyOnline ? "Create vehicle" : "Save offline"}
              onPress={handleSubmit}
              loading={loading}
              style={styles.submitButton}
            />
          </View>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  keyboardContainer: { flex: 1, backgroundColor: "#F5F6F8" },
  container: { flex: 1, backgroundColor: "#F5F6F8" },
  scrollContent: { paddingBottom: 24 },

  /* ---------- Header (unchanged) ---------- */
  header: {
    paddingHorizontal: 20,
    paddingTop: 20,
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

  /* ---------- Offline banner ---------- */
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

  /* ---------- Section cards ---------- */
  formCard: {
    backgroundColor: "#ffffff",
    marginHorizontal: 16,
    marginTop: 12,
    padding: 20,
    borderRadius: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 3,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 16,
  },
  sectionIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#16233F",
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: { fontSize: 16, fontWeight: "700", color: "#16233F" },

  /* ---------- Plate preview ---------- */
  platePreviewWrap: { alignItems: "center", marginBottom: 20 },
  plateBadge: {
    minWidth: 160,
    alignItems: "center",
    backgroundColor: "#ffffff",
    borderWidth: 2,
    borderColor: "#16233F",
    borderRadius: 8,
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  plateText: {
    fontSize: 24,
    fontWeight: "800",
    letterSpacing: 3,
    color: "#16233F",
  },
  platePlaceholder: { color: "#C3CAD9" },

  /* ---------- Rows ---------- */
  row: { flexDirection: "row", gap: 12 },
  rowItem: { flex: 1 },

  /* ---------- Sticky action bar ---------- */
  actionBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: Platform.OS === "ios" ? 24 : 12,
    backgroundColor: "#ffffff",
    borderTopWidth: 1,
    borderTopColor: "#E9ECF2",
  },
  actionInfo: { flex: 1 },
  actionStatus: { fontSize: 14, fontWeight: "700", color: "#16233F" },
  actionSub: { fontSize: 12, color: "#64748B", marginTop: 2 },
  actionButtonWrap: { minWidth: 160 },
  submitButton: { backgroundColor: "#1E8449" },
});

export default CreateVehicleScreen;