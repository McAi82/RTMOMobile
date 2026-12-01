// rtmo-mobile/src/screens/CreateViolatorScreen.tsx
import React, { useState, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  TouchableOpacity,
  Image,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  TouchableWithoutFeedback,
} from "react-native";
import DateTimePicker, {
  type DateTimePickerEvent,
} from "@react-native-community/datetimepicker";
import * as ImagePicker from "expo-image-picker";
import { router } from "expo-router";
import { createViolator } from "../api/client";
import Input from "../components/Input";
import Button from "../components/Button";
import CenteredSelect from "../components/CenteredSelect";
import { Ionicons } from "@expo/vector-icons";
import { insertPendingViolator } from "../db/queries";
import { useOffline } from "../contexts/OfflineContext";
import { fireViolatorCreated } from "../services/ViolatorBridge";
import type { Violator } from "../types/api";

interface ViolatorFormState {
  firstname: string;
  middlename: string;
  lastname: string;
  license: string;
  expiry: Date;
  birthday: Date;
  height: string;
  gender: string;
  prof_non_prof: string;
  nationality: string;
  weight: string;
  restriction: string;
  email: string;
  contact_number: string;
  address: string;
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

/* ------------------------------------------------------------------ */
/* Date field (same look and height as CenteredSelect)                 */
/* ------------------------------------------------------------------ */

interface DateFieldProps {
  label: string;
  value: Date;
  onPress: () => void;
}

const DateField: React.FC<DateFieldProps> = ({ label, value, onPress }) => {
  const valid = value instanceof Date && !isNaN(value.getTime());
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.label}>{label}</Text>
      <TouchableOpacity
        style={styles.dateButton}
        onPress={onPress}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        <Text
          style={[styles.dateText, !valid && styles.datePlaceholder]}
          numberOfLines={1}
        >
          {valid ? value.toLocaleDateString() : "Select date"}
        </Text>
        <Ionicons name="calendar-outline" size={18} color="#64748B" />
      </TouchableOpacity>
    </View>
  );
};

const CreateViolatorScreen: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [showBirthdayPicker, setShowBirthdayPicker] = useState(false);
  const [showExpiryPicker, setShowExpiryPicker] = useState(false);
  const [profilePhoto, setProfilePhoto] =
    useState<ImagePicker.ImagePickerAsset | null>(null);
  const [profilePhotoUri, setProfilePhotoUri] = useState<string | null>(null);
  const [licenseError, setLicenseError] = useState("");
  const { isOfflineMode, isOnline, isServerReachable } = useOffline();

  const isActuallyOnline = isOnline && isServerReachable && !isOfflineMode;

  const [formData, setFormData] = useState<ViolatorFormState>({
    firstname: "",
    middlename: "",
    lastname: "",
    license: "",
    expiry: new Date(),
    birthday: new Date(),
    height: "",
    gender: "Male",
    prof_non_prof: "Professional",
    nationality: "Filipino",
    weight: "",
    restriction: "",
    email: "",
    contact_number: "",
    address: "",
  });

  const formatDateToSQL = (date: Date): string | null => {
    if (!date || !(date instanceof Date) || isNaN(date.getTime())) return null;
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  const genderOptions = [
    { label: "Male", value: "Male" },
    { label: "Female", value: "Female" },
    { label: "Other", value: "Other" },
  ];

  const licenseTypeOptions = [
    { label: "Professional", value: "Professional" },
    { label: "Non-Professional", value: "Non-Professional" },
  ];

  const validateLicense = (
    text: string,
  ): { valid: boolean; value: string; error: string } => {
    const cleaned = text.replace(/\s/g, "").toUpperCase();
    const pattern = /^[A-Z][0-9]*$/;

    if (cleaned.length === 0) {
      return { valid: true, value: cleaned, error: "" };
    }

    if (cleaned.length === 1 && /[A-Z]/.test(cleaned)) {
      return { valid: true, value: cleaned, error: "" };
    }

    if (pattern.test(cleaned)) {
      return { valid: true, value: cleaned, error: "" };
    }

    return {
      valid: false,
      value: cleaned,
      error: "License have 1 or more letter cannot accepted",
    };
  };

  const handleLicenseChange = (text: string): void => {
    const result = validateLicense(text);
    setFormData({ ...formData, license: result.value });

    if (!result.valid && text.length > 1) setLicenseError(result.error);
    else setLicenseError("");
  };

  const takePhoto = async (): Promise<void> => {
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== "granted") {
        Alert.alert(
          "Permission Required",
          "Camera permission is needed to take photo",
        );
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        quality: 0.8,
        base64: true,
      });

      if (!result.canceled && result.assets && result.assets[0]) {
        const photo = result.assets[0];
        setProfilePhotoUri(photo.uri);
        setProfilePhoto(photo);
      }
    } catch (error) {
      console.error("Camera error:", error);
      Alert.alert("Error", "Failed to open camera");
    }
  };

  const chooseFromGallery = async (): Promise<void> => {
    try {
      const { status } =
        await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== "granted") {
        Alert.alert("Permission Required", "Gallery permission is needed");
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        quality: 0.8,
        base64: true,
      });

      if (!result.canceled && result.assets && result.assets[0]) {
        const photo = result.assets[0];
        setProfilePhotoUri(photo.uri);
        setProfilePhoto(photo);
      }
    } catch (error) {
      console.error("Gallery error:", error);
      Alert.alert("Error", "Failed to open gallery");
    }
  };

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  // PH mobile: 09XXXXXXXXX or +639XXXXXXXXX
  const PH_MOBILE_RE = /^(09|\+639)\d{9}$/;

  const handleSubmit = async (): Promise<void> => {
    if (
      !formData.firstname ||
      !formData.lastname ||
      !formData.license ||
      !formData.contact_number.trim() ||
      !formData.address.trim()
    ) {
      Alert.alert("Error", "Please fill in all required fields");
      return;
    }

    const validation = validateLicense(formData.license);
    if (!validation.valid) {
      Alert.alert("Invalid License Format", validation.error);
      return;
    }

    const email = formData.email.trim();
    const contact = formData.contact_number.replace(/[\s-]/g, "");
    const address = formData.address.trim();

    if (!contact || !PH_MOBILE_RE.test(contact)) {
      Alert.alert(
        "Invalid Contact Number",
        "Contact number is required. Use a mobile number like 09123456789 or +639123456789.",
      );
      return;
    }
    if (address.length < 5) {
      Alert.alert(
        "Invalid Address",
        "Address is required (at least 5 characters).",
      );
      return;
    }
    if (email && !EMAIL_RE.test(email)) {
      Alert.alert("Invalid Email", "Please enter a valid email address.");
      return;
    }
    setLoading(true);
    try {
      const dataToSend = {
        ...formData,
        email,
        contact_number: contact,
        address,
        expiry: formatDateToSQL(formData.expiry),
        birthday: formatDateToSQL(formData.birthday),
      };

      if (!isActuallyOnline) {
        const localId = await insertPendingViolator({
          firstname: formData.firstname,
          middlename: formData.middlename,
          lastname: formData.lastname,
          license: formData.license,
          expiry: dataToSend.expiry,
          birthday: dataToSend.birthday,
          gender: formData.gender,
          nationality: formData.nationality,
          height: formData.height,
          weight: formData.weight,
          prof_non_prof: formData.prof_non_prof,
          restriction: formData.restriction,
          email,
          contact_number: contact,
          address,
          profile_photo_base64: profilePhoto?.base64 || null,
        });

        const createdViolator: Violator = {
          violator_id: `local:${localId}`,
          local_id: localId,
          isOffline: true,
          firstname: formData.firstname,
          middlename: formData.middlename,
          lastname: formData.lastname,
          license: formData.license,
          expiry: dataToSend.expiry || "",
          birthday: dataToSend.birthday || "",
          gender: formData.gender,
          nationality: formData.nationality,
          email,
          contact_number: contact,
          address,
        };

        Alert.alert(
          "Saved Offline",
          `Violator saved to offline database.\nLocal ID: ${localId}\n\nSync from Offline Database when you're online.`,
          [
            {
              text: "OK",
              onPress: () => {
                fireViolatorCreated(createdViolator);
                router.back();
              },
            },
          ],
        );
        return;
      }

      if (profilePhoto && profilePhoto.base64) {
        const fd = new FormData();
        Object.keys(dataToSend).forEach((key) => {
          const value = (dataToSend as any)[key];
          if (value !== null && value !== undefined) {
            fd.append(key, String(value));
          }
        });
        if (profilePhotoUri) {
          const filename = profilePhotoUri.split("/").pop() || "photo.jpg";
          const match = /\.(\w+)$/.exec(filename);
          const type = match ? `image/${match[1]}` : "image/jpeg";
          fd.append("profile_photo", {
            uri: profilePhotoUri,
            name: filename,
            type,
          } as unknown as Blob);
        }
        const response = await createViolator(fd);
        Alert.alert("Success", "Violator created successfully!", [
          {
            text: "OK",
            onPress: () => {
              if (response?.data?.violator)
                fireViolatorCreated(response.data.violator);
              router.back();
            },
          },
        ]);
      } else {
        const response = await createViolator(
          dataToSend as unknown as Record<string, unknown>,
        );
        Alert.alert("Success", "Violator created successfully!", [
          {
            text: "OK",
            onPress: () => {
              if (response?.data?.violator)
                fireViolatorCreated(response.data.violator);
              router.back();
            },
          },
        ]);
      }
    } catch (error: any) {
      console.error("Error:", error?.response?.data);
      Alert.alert(
        "Connection Error",
        "Failed to reach server. Save this violator offline?",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Save Offline",
            onPress: async () => {
              const localId = await insertPendingViolator({
                firstname: formData.firstname,
                middlename: formData.middlename,
                lastname: formData.lastname,
                license: formData.license,
                expiry: formatDateToSQL(formData.expiry),
                birthday: formatDateToSQL(formData.birthday),
                gender: formData.gender,
                nationality: formData.nationality,
                height: formData.height,
                weight: formData.weight,
                prof_non_prof: formData.prof_non_prof,
                restriction: formData.restriction,
                email,
                contact_number: contact,
                address,
                profile_photo_base64: profilePhoto?.base64 || null,
              });
              const createdViolator: Violator = {
                violator_id: `local:${localId}`,
                local_id: localId,
                isOffline: true,
                firstname: formData.firstname,
                middlename: formData.middlename,
                lastname: formData.lastname,
                license: formData.license,
                expiry: formatDateToSQL(formData.expiry) || "",
                birthday: formatDateToSQL(formData.birthday) || "",
                gender: formData.gender,
                nationality: formData.nationality,
                email,
                contact_number: contact,
                address,
              };
              fireViolatorCreated(createdViolator);
              router.back();
            },
          },
        ],
      );
    } finally {
      setLoading(false);
    }
  };

  const onBirthdayChange = (
    event: DateTimePickerEvent,
    selectedDate?: Date,
  ): void => {
    setShowBirthdayPicker(false);
    if (selectedDate && !isNaN(selectedDate.getTime())) {
      setFormData({ ...formData, birthday: selectedDate });
    }
  };

  const onExpiryChange = (
    event: DateTimePickerEvent,
    selectedDate?: Date,
  ): void => {
    setShowExpiryPicker(false);
    if (selectedDate && !isNaN(selectedDate.getTime())) {
      setFormData({ ...formData, expiry: selectedDate });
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

  const showPhotoOptions = (): void => {
    Alert.alert("Add Photo", "Choose an option", [
      { text: "Take Photo", onPress: takePhoto },
      { text: "Choose from Gallery", onPress: chooseFromGallery },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const requiredLeft = [
    formData.firstname,
    formData.lastname,
    formData.license,
    formData.contact_number,
    formData.address,
  ].filter((v) => !v.trim()).length;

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
            <Text style={styles.headerTitle}>Create Violator</Text>
            <Text style={styles.headerSubtitle}>
              Enter driver's license information
            </Text>
          </View>

          {isOfflineMode ? (
            <View style={styles.offlineBanner}>
              <Ionicons name="wifi-outline" size={18} color="#F0B429" />
              <Text style={styles.offlineBannerText}>
                Offline Mode - Violator saves to offline database
              </Text>
            </View>
          ) : null}

          {/* ================= PERSONAL ================= */}
          <FormSection icon="person-outline" title="Personal information">
            <View style={styles.photoBlock}>
              <TouchableOpacity
                onPress={showPhotoOptions}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={
                  profilePhotoUri ? "Change profile photo" : "Add profile photo"
                }
              >
                {profilePhotoUri ? (
                  <Image
                    source={{ uri: profilePhotoUri }}
                    style={styles.profilePhoto}
                  />
                ) : (
                  <View style={styles.photoPlaceholder}>
                    <Ionicons name="person" size={44} color="#C3CAD9" />
                  </View>
                )}
                <View style={styles.photoBadge}>
                  <Ionicons name="camera" size={16} color="#16233F" />
                </View>
              </TouchableOpacity>

              <Text style={styles.photoCaption}>
                {profilePhotoUri ? "Tap to change photo" : "Add a photo (optional)"}
              </Text>

              {profilePhotoUri ? (
                <TouchableOpacity
                  style={styles.removePhotoButton}
                  onPress={() => {
                    setProfilePhoto(null);
                    setProfilePhotoUri(null);
                  }}
                >
                  <Text style={styles.removePhotoText}>Remove photo</Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <Input
              label="First Name *"
              placeholder="Enter first name"
              value={formData.firstname}
              onChangeText={(text) =>
                setFormData({ ...formData, firstname: text })
              }
            />

            <Input
              label="Middle Name"
              placeholder="Enter middle name (optional)"
              value={formData.middlename}
              onChangeText={(text) =>
                setFormData({ ...formData, middlename: text })
              }
            />

            <Input
              label="Last Name *"
              placeholder="Enter last name"
              value={formData.lastname}
              onChangeText={(text) =>
                setFormData({ ...formData, lastname: text })
              }
            />

            <View style={styles.row}>
              <View style={styles.rowItem}>
                <CenteredSelect
                  label="Gender"
                  title="Select gender"
                  value={formData.gender}
                  onChange={(value) =>
                    setFormData({ ...formData, gender: value })
                  }
                  options={genderOptions}
                />
              </View>
              <View style={styles.rowItem}>
                <DateField
                  label="Birthday *"
                  value={formData.birthday}
                  onPress={() => setShowBirthdayPicker(true)}
                />
              </View>
            </View>

            {showBirthdayPicker ? (
              <DateTimePicker
                value={
                  formData.birthday instanceof Date &&
                    !isNaN(formData.birthday.getTime())
                    ? formData.birthday
                    : new Date()
                }
                mode="date"
                display="default"
                onChange={onBirthdayChange}
              />
            ) : null}
          </FormSection>

          {/* ================= PHYSICAL ================= */}
          <FormSection icon="body-outline" title="Physical details">
            <View style={styles.row}>
              <View style={styles.rowItem}>
                <Input
                  label="Height (cm)"
                  placeholder="e.g., 170"
                  value={formData.height}
                  onChangeText={(text) =>
                    setFormData({ ...formData, height: text })
                  }
                  keyboardType="numeric"
                />
              </View>
              <View style={styles.rowItem}>
                <Input
                  label="Weight (kg)"
                  placeholder="e.g., 65"
                  value={formData.weight}
                  onChangeText={(text) =>
                    setFormData({ ...formData, weight: text })
                  }
                  keyboardType="numeric"
                />
              </View>
            </View>

            <Input
              label="Nationality"
              placeholder="Nationality"
              value={formData.nationality}
              onChangeText={(text) =>
                setFormData({ ...formData, nationality: text })
              }
            />
          </FormSection>

          {/* ================= CONTACT ================= */}
          <FormSection icon="call-outline" title="Contact information">
            <Input
              label="Email"
              placeholder="e.g., juan@email.com"
              value={formData.email}
              onChangeText={(text) => setFormData({ ...formData, email: text })}
              keyboardType="email-address"
              autoCapitalize="none"
            />

            <Input
              label="Contact Number *"
              placeholder="e.g., 09123456789"
              value={formData.contact_number}
              onChangeText={(text) =>
                setFormData({ ...formData, contact_number: text })
              }
              keyboardType="phone-pad"
            />

            <Input
              label="Address *"
              placeholder="Street, Barangay, City"
              value={formData.address}
              onChangeText={(text) =>
                setFormData({ ...formData, address: text })
              }
              multiline
            />
          </FormSection>

          {/* ================= LICENSE ================= */}
          <FormSection icon="card-outline" title="License information">
            <Input
              label="License Number *"
              placeholder="e.g., A1234"
              value={formData.license}
              onChangeText={handleLicenseChange}
              autoCapitalize="characters"
              error={licenseError}
            />

            {licenseError ? (
              <Text style={styles.helperError}>{licenseError}</Text>
            ) : (
              <Text style={styles.helperText}>
                Format: 1 letter + numbers (e.g., A1234, B5678)
              </Text>
            )}

            <CenteredSelect
              label="License Type"
              title="Select license type"
              value={formData.prof_non_prof}
              onChange={(value) =>
                setFormData({ ...formData, prof_non_prof: value })
              }
              options={licenseTypeOptions}
            />

            <Input
              label="Restriction Code"
              placeholder="e.g., A, B, B1, B2"
              value={formData.restriction}
              onChangeText={(text) =>
                setFormData({ ...formData, restriction: text })
              }
              autoCapitalize="characters"
            />

            <DateField
              label="License Expiry *"
              value={formData.expiry}
              onPress={() => setShowExpiryPicker(true)}
            />

            {showExpiryPicker ? (
              <DateTimePicker
                value={
                  formData.expiry instanceof Date &&
                    !isNaN(formData.expiry.getTime())
                    ? formData.expiry
                    : new Date()
                }
                mode="date"
                display="default"
                onChange={onExpiryChange}
              />
            ) : null}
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
              title={isActuallyOnline ? "Create violator" : "Save offline"}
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

  /* ---------- Rows ---------- */
  row: { flexDirection: "row", gap: 12 },
  rowItem: { flex: 1 },

  /* ---------- Photo ---------- */
  photoBlock: { alignItems: "center", marginBottom: 20 },
  profilePhoto: {
    width: 104,
    height: 104,
    borderRadius: 52,
    borderWidth: 2,
    borderColor: "#E9ECF2",
  },
  photoPlaceholder: {
    width: 104,
    height: 104,
    borderRadius: 52,
    borderWidth: 2,
    borderColor: "#E9ECF2",
    borderStyle: "dashed",
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#F5F6F8",
  },
  photoBadge: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "#F0B429",
    borderWidth: 3,
    borderColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  photoCaption: { fontSize: 12, color: "#64748B", marginTop: 10 },
  removePhotoButton: { paddingVertical: 6, paddingHorizontal: 12 },
  removePhotoText: { fontSize: 12, fontWeight: "600", color: "#C8202F" },

  /* ---------- Fields ---------- */
  label: {
    fontSize: 14,
    fontWeight: "500",
    marginBottom: 6,
    color: "#374151",
  },
  fieldWrap: { marginBottom: 16 },
  dateButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 48,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 10,
    backgroundColor: "#ffffff",
  },
  dateText: { flex: 1, fontSize: 15, color: "#1F2937", marginRight: 8 },
  datePlaceholder: { color: "#94A3B8" },
  helperText: {
    fontSize: 12,
    color: "#64748B",
    marginTop: -10,
    marginBottom: 16,
  },
  helperError: {
    fontSize: 12,
    color: "#C8202F",
    marginTop: -10,
    marginBottom: 16,
  },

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

export default CreateViolatorScreen;