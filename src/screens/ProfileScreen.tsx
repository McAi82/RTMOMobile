// rtmo-mobile/src/screens/ProfileScreen.tsx
import React, { useState, useEffect, useCallback, useContext } from "react";
import { resetDeviceId } from "../services/DeviceIdService"; // if you want it
import {
  View,
  Text,
  Image,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  TextInput,
  Modal,
  RefreshControl,
  Platform,
  Switch,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BottomTabBarHeightContext } from "@react-navigation/bottom-tabs";
import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { router } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "../contexts/AuthContext";
import {
  getProfile,
  updateProfile,
  uploadProfileImage as uploadProfileImageApi,
  TOKEN_KEY,
} from "../api/client";
import { BiometricService } from "../services/BiometricService";
import type { User } from "../types/api";

const API_PROFILE_BASE_URL = process.env.EXPO_PUBLIC_API_PROFILE_BASE_URL || "";

interface InfoRowProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value?: string | null;
}

const InfoRow: React.FC<InfoRowProps> = ({ icon, label, value }) => (
  <View style={styles.infoRow}>
    <View style={styles.infoIconWrap}>
      <Ionicons name={icon} size={18} color="#16233F" />
    </View>
    <View style={{ flex: 1 }}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value || "—"}</Text>
    </View>
  </View>
);

const ProfileScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const tabBarHeight = useContext(BottomTabBarHeightContext) ?? 0;
  const { user: authUser, logout } = useAuth();

  const [user, setUser] = useState<User | null>(authUser || null);
  const [loading, setLoading] = useState(!authUser);
  const [refreshing, setRefreshing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [profileImageError, setProfileImageError] = useState(false);
  const [imageVersion, setImageVersion] = useState(0);

  const [editModal, setEditModal] = useState(false);
  const [editFirstname, setEditFirstname] = useState("");
  const [editLastname, setEditLastname] = useState("");
  const [saving, setSaving] = useState(false);

  // ---- Login biometric state ----------------------------------------
  const [biometricSupported, setBiometricSupported] = useState(false);
  const [biometricEnrolled, setBiometricEnrolled] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);

  // ---- Attendance biometric state -----------------------------------
  const [attendanceBiometricEnabled, setAttendanceBiometricEnabled] =
    useState(false);
  const [attendanceBiometricBusy, setAttendanceBiometricBusy] =
    useState(false);

  // ---- Load biometric capabilities on mount -------------------------
  useEffect(() => {
    (async () => {
      try {
        const { isSupported, isEnrolled } =
          await BiometricService.checkBiometricSupport();
        const enabled = await BiometricService.isBiometricEnabled();
        const attendanceEnabled =
          await BiometricService.isAttendanceBiometricEnabled();

        setBiometricSupported(isSupported);
        setBiometricEnrolled(isEnrolled);
        setBiometricEnabled(enabled);
        setAttendanceBiometricEnabled(attendanceEnabled);
      } catch (err) {
        console.warn("[Profile] biometric bootstrap failed:", err);
      }
    })();
  }, []);

  /* ---------------------- data fetch ---------------------- */

  const fetchProfile = useCallback(async (): Promise<void> => {
    if (!authUser) {
      setLoading(false);
      setRefreshing(false);
      return;
    }

    try {
      const res = await getProfile();
      const fresh = res.data;
      setUser(fresh);
      setEditFirstname(fresh.firstname || "");
      setEditLastname(fresh.lastname || "");
      setProfileImageError(false);
    } catch (err: any) {
      if (err.response?.status === 401) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      console.log(
        "Profile fetch error:",
        err.response?.status,
        err.response?.data,
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [authUser]);

  useEffect(() => {
    if (authUser) {
      setUser(authUser);
      setEditFirstname(authUser.firstname || "");
      setEditLastname(authUser.lastname || "");
      fetchProfile();
    } else {
      setLoading(false);
    }
  }, [authUser, fetchProfile]);

  const onRefresh = (): void => {
    setRefreshing(true);
    fetchProfile();
  };

  /* ---------------------- avatar ---------------------- */

  const pickFromGallery = async (): Promise<void> => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") {
      Alert.alert(
        "Permission needed",
        "Allow gallery access to change your photo.",
      );
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    if (!result.canceled && result.assets[0]) {
      await normalizeAndUpload(result.assets[0]);
    }
  };

  const takePhoto = async (): Promise<void> => {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("Permission needed", "Allow camera access.");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    if (!result.canceled && result.assets[0]) {
      await normalizeAndUpload(result.assets[0]);
    }
  };

  const showImageOptions = (): void => {
    Alert.alert("Change Profile Photo", "Choose a source", [
      { text: "Take Photo", onPress: takePhoto },
      { text: "Choose from Gallery", onPress: pickFromGallery },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const normalizeAndUpload = async (
    asset: ImagePicker.ImagePickerAsset,
  ): Promise<void> => {
    try {
      const manip = await manipulateAsync(asset.uri, [], {
        compress: 0.85,
        format: SaveFormat.JPEG,
      });
      await uploadPhoto({
        ...asset,
        uri: manip.uri,
        mimeType: "image/jpeg",
        fileName: `profile_${Date.now()}.jpg`,
      });
    } catch (err: any) {
      console.warn("Image normalization failed, uploading original:", err);
      await uploadPhoto(asset);
    }
  };

  const uploadPhoto = async (
    asset: ImagePicker.ImagePickerAsset,
  ): Promise<void> => {
    setUploading(true);
    try {
      const res = await uploadProfileImageApi({
        uri: asset.uri,
        fileName: asset.fileName ?? `profile_${Date.now()}.jpg`,
        mimeType: asset.mimeType ?? "image/jpeg",
      });
      const fresh = (res.data as any)?.user ?? user;

      setUser(fresh);
      setProfileImageError(false);
      setImageVersion((v) => v + 1);
      Alert.alert("Success", "Profile photo updated.");
    } catch (err: any) {
      console.log("Upload error:", err.response?.status, err.response?.data);
      Alert.alert(
        "Upload failed",
        err.response?.data?.message || "Please try again.",
      );
    } finally {
      setUploading(false);
    }
  };

  /* ---------------------- edit details ---------------------- */

  const saveDetails = async (): Promise<void> => {
    if (!editFirstname.trim() || !editLastname.trim()) {
      Alert.alert("Validation", "First and last name are required.");
      return;
    }
    setSaving(true);
    try {
      const res = await updateProfile({
        firstname: editFirstname.trim(),
        lastname: editLastname.trim(),
      });
      setUser((res.data as any)?.user ?? user);
      setEditModal(false);
      Alert.alert("Saved", "Your details were updated.");
    } catch (err: any) {
      console.log("Save error:", err.response?.status, err.response?.data);
      Alert.alert("Save failed", err.response?.data?.message || "Try again.");
    } finally {
      setSaving(false);
    }
  };

  /* ---------------------- login biometric toggle ---------------------- */

  const handleEnableBiometric = async (): Promise<void> => {
    if (biometricBusy) return;
    setBiometricBusy(true);

    try {
      const ok = await BiometricService.authenticate(
        "Confirm your fingerprint to enable fingerprint login",
      );

      if (!ok) {
        return;
      }

      await BiometricService.setBiometricEnabled(true);

      const currentToken = await AsyncStorage.getItem(TOKEN_KEY);
      if (currentToken) {
        await BiometricService.storeToken(currentToken, user?.email);
      }

      setBiometricEnabled(true);
      Alert.alert(
        "Fingerprint Login Enabled",
        "You can now log in with your fingerprint next time you open the app.",
      );
    } catch (err: any) {
      console.warn("[Profile] enable biometric failed:", err);
      Alert.alert(
        "Could Not Enable",
        err?.message || "Something went wrong. Please try again.",
      );
    } finally {
      setBiometricBusy(false);
    }
  };

  const handleDisableBiometric = (): void => {
    Alert.alert(
      "Disable Fingerprint Login?",
      "You'll need to enter your email and password next time you log in.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Disable",
          style: "destructive",
          onPress: async () => {
            setBiometricBusy(true);
            try {
              await BiometricService.setBiometricEnabled(false);
              setBiometricEnabled(false);
              Alert.alert(
                "Fingerprint Login Disabled",
                "Your saved session has been removed.",
              );
            } catch (err: any) {
              Alert.alert(
                "Could Not Disable",
                err?.message || "Something went wrong.",
              );
            } finally {
              setBiometricBusy(false);
            }
          },
        },
      ],
    );
  };

  const handleToggleBiometric = async (value: boolean): Promise<void> => {
    if (value) {
      await handleEnableBiometric();
    } else {
      handleDisableBiometric();
    }
  };

  /* ---------------------- attendance biometric toggle ---------------------- */

  const handleToggleAttendanceBiometric = async (
    value: boolean,
  ): Promise<void> => {
    if (attendanceBiometricBusy) return;

    if (!value) {
      // Disabling is instant — no auth needed.
      setAttendanceBiometricEnabled(false);
      await BiometricService.setAttendanceBiometricEnabled(false);
      return;
    }

    setAttendanceBiometricBusy(true);
    try {
      // Require a successful fingerprint scan before turning it on,
      // so the user can't enable it accidentally.
      const ok = await BiometricService.authenticate(
        "Confirm your fingerprint to enable attendance verification",
      );

      if (!ok) return;

      await BiometricService.setAttendanceBiometricEnabled(true);
      setAttendanceBiometricEnabled(true);
      Alert.alert(
        "Fingerprint for Attendance Enabled",
        "You'll be asked for your fingerprint when timing in or out.",
      );
    } catch (err: any) {
      console.warn("[Profile] enable attendance biometric failed:", err);
      Alert.alert(
        "Could Not Enable",
        err?.message || "Something went wrong. Please try again.",
      );
    } finally {
      setAttendanceBiometricBusy(false);
    }
  };

  /* ---------------------- logout ---------------------- */

  const handleLogout = (): void => {
    Alert.alert("Logout", "Are you sure you want to log out?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Logout",
        style: "destructive",
        onPress: async () => {
          const failsafe = setTimeout(() => {
            console.warn("[Profile] logout timed out — forcing UI reset");
          }, 5000);

          try {
            await logout();
          } catch (e) {
            console.error("[Profile] logout threw:", e);
          } finally {
            clearTimeout(failsafe);
          }
        },
      },
    ]);
  };

  /* ---------------------- avatar render ---------------------- */

  const renderAvatar = (): React.ReactElement => {
    const hasImage = user?.profile_image_url && !profileImageError;
    const uri = `${API_PROFILE_BASE_URL}${user?.profile_image_url}?v=${imageVersion}`;
    return (
      <TouchableOpacity
        onPress={showImageOptions}
        activeOpacity={0.8}
        disabled={uploading}
      >
        <View style={styles.avatarWrapper}>
          {hasImage ? (
            <Image
              key={uri}
              source={{ uri }}
              style={styles.avatar}
              onLoad={() => setProfileImageError(false)}
              onError={() => setProfileImageError(true)}
            />
          ) : (
            <View style={[styles.avatar, styles.avatarPlaceholder]}>
              <Ionicons name="person-outline" size={44} color="#A9B3C9" />
            </View>
          )}

          {uploading ? (
            <View style={styles.avatarOverlay}>
              <ActivityIndicator color="#fff" size="large" />
            </View>
          ) : null}

          <View style={styles.cameraBadge}>
            <Ionicons name="camera" size={16} color="#fff" />
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size="large" color="#16233F" />
        <Text style={{ marginTop: 12, color: "#64748B" }}>
          Loading profile…
        </Text>
      </View>
    );
  }

  const fullName =
    `${user?.firstname || ""} ${user?.lastname || ""}`.trim() || "Unnamed User";

  const showBiometricRow = biometricSupported && biometricEnrolled;


  const handleResetDev = (): void => {
    Alert.alert(
      "Reset Dev State",
      "Wipes the biometric failure counter, auto-switch flag, and stored device ID. Face DB is untouched.\n\nUse this only in development.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Wipe",
          style: "destructive",
          onPress: async () => {
            try {
              await AsyncStorage.multiRemove([
                "attendance_biometric_failure_count",
                "attendance_biometric_auto_switched",
              ]);
              await resetDeviceId();
              Alert.alert("Done", "Dev state cleared.");
            } catch (e: any) {
              Alert.alert("Error", e?.message || "Failed to wipe.");
            }
          },
        },
      ],
    );
  };

  return (
    <View style={styles.root}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
      <ScrollView
        style={styles.container}
        contentContainerStyle={{
          paddingBottom: Math.max(tabBarHeight, insets.bottom) + 32,
        }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="#F0B429"
            colors={["#16233F"]}
          />
        }
      >
        {/* ---------- Header ---------- */}
        <View style={styles.header}>
          <View style={styles.headerRow}>
            <TouchableOpacity
              onPress={() => router.back()}
              style={styles.headerBtn}
              hitSlop={8}
            >
              <Ionicons name="chevron-back" size={20} color="#ffffff" />
            </TouchableOpacity>
            <View style={styles.headerTitleWrap}>
              <Text style={styles.eyebrow}>RTMO</Text>
              <Text style={styles.headerTitle}>My Profile</Text>
              <Text style={styles.headerSubtitle}>
                Manage your account and security
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => setEditModal(true)}
              style={styles.headerBtn}
              hitSlop={8}
            >
              <Ionicons name="create-outline" size={20} color="#ffffff" />
            </TouchableOpacity>
          </View>
        </View>

        {/* ---------- Identity card (overlaps header) ---------- */}
        <View style={styles.identityCard}>
          {renderAvatar()}
          <Text style={styles.userName}>{fullName}</Text>
          <View style={styles.roleBadge}>
            <Text style={styles.roleBadgeText}>
              {(user?.role || "user").toUpperCase()}
            </Text>
          </View>
          {user?.email ? (
            <Text style={styles.userEmail} numberOfLines={1}>
              {user.email}
            </Text>
          ) : null}

          <TouchableOpacity
            style={styles.changePhotoBtn}
            onPress={showImageOptions}
            disabled={uploading}
            activeOpacity={0.8}
          >
            <Ionicons name="camera-outline" size={16} color="#16233F" />
            <Text style={styles.changePhotoText}>
              {uploading ? "Uploading…" : "Change Photo"}
            </Text>
          </TouchableOpacity>
        </View>

        {/* ---------- Account ---------- */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Account Details</Text>
            <TouchableOpacity
              onPress={() => setEditModal(true)}
              style={styles.editPill}
            >
              <Ionicons name="create-outline" size={14} color="#16233F" />
              <Text style={styles.editPillText}>Edit</Text>
            </TouchableOpacity>
          </View>

          <InfoRow icon="mail-outline" label="Email" value={user?.email} />
          <InfoRow icon="shield-outline" label="Role" value={user?.role} />
          <InfoRow
            icon="finger-print-outline"
            label="Face Registered"
            value={user?.has_face_registered ? "Yes" : "No"}
          />
          <InfoRow
            icon="phone-portrait-outline"
            label="Mobile Access"
            value={user?.has_mobile_access ? "Enabled" : "Disabled"}
          />
        </View>

        {/* ---------- Security ---------- */}
        <View style={styles.card}>
          <Text style={[styles.cardTitle, { marginBottom: 6 }]}>Security</Text>

          {showBiometricRow ? (
            <>
              <View style={styles.toggleRow}>
                <View style={styles.toggleLeft}>
                  <View style={styles.toggleIcon}>
                    <Ionicons name="finger-print" size={20} color="#16233F" />
                  </View>
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={styles.toggleTitle}>Fingerprint Login</Text>
                    <Text style={styles.toggleSubtitle}>
                      {biometricEnabled
                        ? "Enabled — you can log in with your fingerprint"
                        : "Disabled — sign in with your password"}
                    </Text>
                  </View>
                </View>
                {biometricBusy ? (
                  <ActivityIndicator color="#16233F" />
                ) : (
                  <Switch
                    value={biometricEnabled}
                    onValueChange={handleToggleBiometric}
                    trackColor={{ false: "#D5D9E2", true: "#F0B429" }}
                    thumbColor="#FFFFFF"
                    ios_backgroundColor="#D5D9E2"
                  />
                )}
              </View>

              <View style={[styles.toggleRow, styles.toggleRowDivider]}>
                <View style={styles.toggleLeft}>
                  <View style={styles.toggleIcon}>
                    <Ionicons name="finger-print" size={20} color="#16233F" />
                  </View>
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={styles.toggleTitle}>
                      Fingerprint for Attendance
                    </Text>
                    <Text style={styles.toggleSubtitle}>
                      {attendanceBiometricEnabled
                        ? "Enabled — fingerprint required when timing in/out"
                        : "Disabled — face verification only"}
                    </Text>
                  </View>
                </View>
                {attendanceBiometricBusy ? (
                  <ActivityIndicator color="#16233F" />
                ) : (
                  <Switch
                    value={attendanceBiometricEnabled}
                    onValueChange={handleToggleAttendanceBiometric}
                    trackColor={{ false: "#D5D9E2", true: "#F0B429" }}
                    thumbColor="#FFFFFF"
                    ios_backgroundColor="#D5D9E2"
                  />
                )}
              </View>
            </>
          ) : (
            <View style={styles.toggleRow}>
              <View style={styles.toggleLeft}>
                <View style={[styles.toggleIcon, { backgroundColor: "#F1F3F7" }]}>
                  <Ionicons
                    name="finger-print-outline"
                    size={20}
                    color="#94A3B8"
                  />
                </View>
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <Text style={[styles.toggleTitle, { color: "#94A3B8" }]}>
                    Fingerprint
                  </Text>
                  <Text style={styles.toggleSubtitle}>
                    Not available on this device
                  </Text>
                </View>
              </View>
            </View>
          )}
        </View>

        {/* ---------- Actions ---------- */}
        <View style={styles.card}>
          <Text style={[styles.cardTitle, { marginBottom: 6 }]}>Actions</Text>

          <TouchableOpacity
            style={styles.actionRow}
            onPress={() => router.push("/face-registration")}
            activeOpacity={0.7}
          >
            <View style={styles.actionIcon}>
              <Ionicons name="scan-outline" size={18} color="#16233F" />
            </View>
            <Text style={styles.actionText}>Face Registration</Text>
            <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
          </TouchableOpacity>

          {/* <TouchableOpacity */}
            {/* style={styles.actionRow}
            onPress={handleResetDev}
            activeOpacity={0.7}
          >
            <View style={[styles.actionIcon, styles.actionIconDanger]}>
              <Ionicons name="trash-outline" size={18} color="#C8202F" />
            </View>
            <Text style={[styles.actionText, { color: "#C8202F" }]}>
              Reset Dev State
            </Text>
            <Ionicons name="chevron-forward" size={18} color="#94A3B8" /> */}
          {/* </TouchableOpacity> */}
        </View>

        <TouchableOpacity
          style={styles.logoutBtn}
          onPress={handleLogout}
          activeOpacity={0.8}
        >
          <Ionicons name="log-out-outline" size={20} color="#C8202F" />
          <Text style={styles.logoutText}>Logout</Text>
        </TouchableOpacity>
      </ScrollView>

      {/* ---------- Edit modal ---------- */}
      <Modal
        visible={editModal}
        animationType="slide"
        transparent
        onRequestClose={() => setEditModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Edit Details</Text>

            <Text style={styles.inputLabel}>First Name</Text>
            <TextInput
              style={styles.input}
              value={editFirstname}
              onChangeText={setEditFirstname}
              placeholder="First name"
              placeholderTextColor="#94A3B8"
            />

            <Text style={styles.inputLabel}>Last Name</Text>
            <TextInput
              style={styles.input}
              value={editLastname}
              onChangeText={setEditLastname}
              placeholder="Last name"
              placeholderTextColor="#94A3B8"
            />

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => setEditModal(false)}
                disabled={saving}
              >
                <Text style={styles.modalBtnCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnSave]}
                onPress={saveDetails}
                disabled={saving}
              >
                {saving ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.modalBtnSaveText}>Save</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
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
  root: { flex: 1, backgroundColor: "#F5F6F8" },
  container: { flex: 1, backgroundColor: "#F5F6F8" },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F5F6F8",
  },

  /* Header */
  header: {
    paddingTop: 20,
    paddingHorizontal: 20,
    paddingBottom: 72,
    backgroundColor: "#16233F",
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
  },
  headerRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headerBtn: {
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

  /* Identity */
  identityCard: {
    ...CARD,
    marginTop: -48,
    alignItems: "center",
    paddingTop: 20,
    paddingBottom: 20,
    paddingHorizontal: 20,
    marginBottom: 14,
  },
  avatarWrapper: { width: 96, height: 96 },
  avatar: {
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: 3,
    borderColor: "#F0B429",
    backgroundColor: "#16233F",
  },
  avatarPlaceholder: { alignItems: "center", justifyContent: "center" },
  avatarOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 48,
    backgroundColor: "rgba(0,0,0,0.45)",
    alignItems: "center",
    justifyContent: "center",
  },
  cameraBadge: {
    position: "absolute",
    right: -2,
    bottom: -2,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "#16233F",
    borderWidth: 2,
    borderColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  userName: {
    fontSize: 20,
    fontWeight: "700",
    color: "#16233F",
    marginTop: 14,
    textAlign: "center",
  },
  roleBadge: {
    backgroundColor: "#FBF1DC",
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 20,
    marginTop: 8,
  },
  roleBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1,
    color: "#92600A",
  },
  userEmail: { fontSize: 13, color: "#64748B", marginTop: 8 },
  changePhotoBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#E9ECF2",
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 20,
    marginTop: 16,
  },
  changePhotoText: { fontSize: 13, fontWeight: "600", color: "#16233F" },

  /* Cards */
  card: { ...CARD, padding: 18, marginBottom: 14 },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  cardTitle: { fontSize: 16, fontWeight: "700", color: "#16233F" },
  editPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#E9ECF2",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
  },
  editPillText: { fontSize: 12, fontWeight: "600", color: "#16233F" },

  /* Info rows */
  infoRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
  },
  infoIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: "#E9ECF2",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  infoLabel: { fontSize: 11, color: "#94A3B8", fontWeight: "500" },
  infoValue: {
    fontSize: 14,
    fontWeight: "600",
    color: "#16233F",
    marginTop: 2,
  },

  /* Toggles */
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
  },
  toggleRowDivider: { borderTopWidth: 1, borderTopColor: "#F1F3F7" },
  toggleLeft: { flexDirection: "row", alignItems: "center", flex: 1 },
  toggleIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: "#E9ECF2",
    alignItems: "center",
    justifyContent: "center",
  },
  toggleTitle: { fontSize: 14, fontWeight: "600", color: "#16233F" },
  toggleSubtitle: { fontSize: 12, color: "#64748B", marginTop: 2 },

  /* Actions */
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    gap: 12,
  },
  actionIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: "#E9ECF2",
    alignItems: "center",
    justifyContent: "center",
  },
  actionIconDanger: { backgroundColor: "#FBE7E9" },
  actionText: { flex: 1, fontSize: 14, fontWeight: "600", color: "#16233F" },
  logoutBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginHorizontal: 16,
    backgroundColor: "#FBE7E9",
    paddingVertical: 14,
    borderRadius: 14,
  },
  logoutText: { fontSize: 15, fontWeight: "700", color: "#C8202F" },

  /* Edit modal */
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  modalCard: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    paddingBottom: 32,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "bold",
    color: "#16233F",
    marginBottom: 16,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: "#64748B",
    marginBottom: 6,
    marginTop: 10,
  },
  input: {
    backgroundColor: "#F5F6F8",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === "ios" ? 14 : 10,
    fontSize: 15,
    color: "#16233F",
  },
  modalActions: { flexDirection: "row", gap: 12, marginTop: 24 },
  modalBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 14,
    borderRadius: 12,
  },
  modalBtnCancel: { backgroundColor: "#E9ECF2" },
  modalBtnCancelText: { color: "#16233F", fontSize: 14, fontWeight: "600" },
  modalBtnSave: { backgroundColor: "#16233F" },
  modalBtnSaveText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
});

export default ProfileScreen;