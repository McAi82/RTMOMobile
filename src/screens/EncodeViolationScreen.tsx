// rtmo-mobile/src/screens/EncodeViolationScreen.tsx
import React, {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useContext,
} from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  Alert,
  TouchableOpacity,
  Modal,
  FlatList,
  Platform,
  KeyboardAvoidingView,
  Keyboard,
  TouchableWithoutFeedback,
  ActivityIndicator,
  Image,
  type ListRenderItemInfo,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import DateTimePicker, {
  type DateTimePickerEvent,
} from "@react-native-community/datetimepicker";
import * as ImagePicker from "expo-image-picker";
import { router, useFocusEffect } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BottomTabBarHeightContext } from "@react-navigation/bottom-tabs";
import { useAuth } from "../contexts/AuthContext";
import { useOffline } from "../contexts/OfflineContext";
import {
  searchViolatorByLicense,
  searchVehicleByPlate,
  getViolations,
  createTicket,
  createViolator,
  createVehicle,
} from "../api/client";
import Input from "../components/Input";
import Button from "../components/Button";
import Card from "../components/Card";
import { Ionicons } from "@expo/vector-icons";
import {
  insertPendingTicket,
  insertPendingViolator,
  insertPendingVehicle,
  getPendingTickets,
  getCachedViolations,
  replaceCachedViolations,
  searchCachedViolatorByLicense,
  searchCachedVehicleByPlate,
} from "../db/queries";
import { makeLocalRef } from "../services/SyncEngine";
import PrefetchService from "../services/PrefetchService";
import { ViolatorListScreen } from "./ViolatorsScreen";
import type { Violator, Vehicle, ViolationType, Ticket } from "../types/api";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

type SectionMode = "existing" | "create";

interface NewViolatorForm {
  firstname: string;
  middlename: string;
  lastname: string;
  license: string;
  expiry: string;
  birthday: string;
  gender: string;
  nationality: string;
  height: string;
  weight: string;
  prof_non_prof: string;
  email: string;
  contact_number: string;
  address: string;
}

interface NewVehicleForm {
  platenumber: string;
  owner: string;
  address: string;
  make: string;
  model: string;
  color: string;
  marking: string;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const peso = (n: unknown): string =>
  `₱${(parseFloat(String(n ?? 0)) || 0).toLocaleString()}`;

const getInitials = (first?: string, last?: string): string => {
  const a = (first || "").trim().charAt(0);
  const b = (last || "").trim().charAt(0);
  return (a + b).toUpperCase() || "?";
};

const toISODate = (d: Date): string => {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PH_MOBILE_RE = /^(09|\+639)\d{9}$/;

const validateLicense = (
  text: string,
): { valid: boolean; value: string; error: string } => {
  const cleaned = text.replace(/\s/g, "").toUpperCase();
  if (cleaned.length === 0 || /^[A-Z][0-9]*$/.test(cleaned)) {
    return { valid: true, value: cleaned, error: "" };
  }
  return {
    valid: false,
    value: cleaned,
    error: "License have 1 or more letter cannot accepted",
  };
};

const emptyViolator = (): NewViolatorForm => ({
  firstname: "",
  middlename: "",
  lastname: "",
  license: "",
  expiry: "",
  birthday: "",
  gender: "Male",
  nationality: "Filipino",
  height: "",
  weight: "",
  prof_non_prof: "Professional",
  email: "",
  contact_number: "",
  address: "",
});

const emptyVehicle = (): NewVehicleForm => ({
  platenumber: "",
  owner: "",
  address: "",
  make: "",
  model: "",
  color: "",
  marking: "",
});

/* ------------------------------------------------------------------ */
/* Progress strip                                                      */
/* ------------------------------------------------------------------ */

interface ProgressStripProps {
  steps: boolean[];
}

const ProgressStrip: React.FC<ProgressStripProps> = ({ steps }) => {
  const doneCount = steps.filter(Boolean).length;
  return (
    <View style={styles.progressWrap}>
      <View style={styles.progressTrack}>
        {steps.map((done, i) => (
          <View
            key={i}
            style={[styles.progressSegment, done && styles.progressSegmentDone]}
          />
        ))}
      </View>
      <Text style={styles.progressText}>
        {doneCount} of {steps.length} complete
      </Text>
    </View>
  );
};

/* ------------------------------------------------------------------ */
/* Section card                                                        */
/* ------------------------------------------------------------------ */

interface SectionCardProps {
  index: string;
  title: string;
  subtitle?: string;
  done?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  children?: React.ReactNode;
}

const SectionCard: React.FC<SectionCardProps> = ({
  index,
  title,
  subtitle,
  done = false,
  expanded = true,
  onToggle,
  children,
}) => {
  const header = (
    <View style={styles.sectionHeaderLeft}>
      <View
        style={[
          styles.sectionIndexBubble,
          done && styles.sectionIndexBubbleDone,
        ]}
      >
        {done ? (
          <Ionicons name="checkmark" size={16} color="#ffffff" />
        ) : (
          <Text style={styles.sectionIndexText}>{index}</Text>
        )}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.sectionHeaderTitle}>{title}</Text>
        {subtitle ? (
          <Text
            style={[
              styles.sectionHeaderSubtitle,
              done && styles.sectionHeaderSubtitleDone,
            ]}
            numberOfLines={1}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
    </View>
  );

  return (
    <Card style={styles.card}>
      {onToggle ? (
        <TouchableOpacity
          onPress={onToggle}
          activeOpacity={0.7}
          style={styles.sectionHeader}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`${title} — ${expanded ? "tap to collapse" : "tap to expand"}`}
        >
          {header}
          <Ionicons
            name={expanded ? "chevron-up" : "chevron-down"}
            size={20}
            color="#16233F"
          />
        </TouchableOpacity>
      ) : (
        <View style={styles.sectionHeader}>{header}</View>
      )}
      {expanded ? <View style={styles.sectionBody}>{children}</View> : null}
    </Card>
  );
};

/* ------------------------------------------------------------------ */
/* Small controls                                                      */
/* ------------------------------------------------------------------ */

interface DateFieldProps {
  label: string;
  value: string;
  onChange: (iso: string) => void;
  placeholder?: string;
  minimumDate?: Date;
  maximumDate?: Date;
  initialDate?: Date;
}

const DateField: React.FC<DateFieldProps> = ({
  label,
  value,
  onChange,
  placeholder = "Select date",
  minimumDate,
  maximumDate,
  initialDate,
}) => {
  const [open, setOpen] = useState(false);
  const parsed = value ? new Date(`${value}T00:00:00`) : null;
  const valid = !!parsed && !isNaN(parsed.getTime());
  const display = valid
    ? parsed!.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "";

  return (
    <View style={styles.dateFieldWrap}>
      <Text style={styles.label}>{label}</Text>
      <TouchableOpacity
        style={styles.dateField}
        activeOpacity={0.7}
        onPress={() => setOpen((o) => !o)}
      >
        <Ionicons name="calendar-outline" size={18} color="#16233F" />
        <Text
          style={display ? styles.dateFieldText : styles.dateFieldPlaceholder}
          numberOfLines={1}
        >
          {display || placeholder}
        </Text>
        {valid ? (
          <TouchableOpacity
            onPress={() => {
              onChange("");
              setOpen(false);
            }}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          >
            <Ionicons name="close-circle" size={18} color="#94A3B8" />
          </TouchableOpacity>
        ) : null}
      </TouchableOpacity>

      {open ? (
        <>
          <DateTimePicker
            value={valid ? parsed! : initialDate ?? new Date()}
            mode="date"
            display={Platform.OS === "ios" ? "spinner" : "default"}
            minimumDate={minimumDate}
            maximumDate={maximumDate}
            onChange={(event, picked) => {
              if (Platform.OS !== "ios") setOpen(false);
              if (event?.type === "dismissed") {
                setOpen(false);
                return;
              }
              if (picked) onChange(toISODate(picked));
            }}
          />
          {Platform.OS === "ios" ? (
            <TouchableOpacity
              style={styles.pickerDone}
              onPress={() => setOpen(false)}
            >
              <Text style={styles.pickerDoneText}>Done</Text>
            </TouchableOpacity>
          ) : null}
        </>
      ) : null}
    </View>
  );
};

interface ChipSelectProps {
  label: string;
  options: string[];
  value: string;
  onChange: (v: string) => void;
}

const ChipSelect: React.FC<ChipSelectProps> = ({
  label,
  options,
  value,
  onChange,
}) => (
  <View style={styles.dateFieldWrap}>
    <Text style={styles.label}>{label}</Text>
    <View style={styles.chipRow}>
      {options.map((opt) => {
        const active = value === opt;
        return (
          <TouchableOpacity
            key={opt}
            style={[styles.chip, active && styles.chipActive]}
            onPress={() => onChange(opt)}
            activeOpacity={0.8}
          >
            <Text style={[styles.chipText, active && styles.chipTextActive]}>
              {opt}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  </View>
);

interface InlineModeToggleProps {
  mode: SectionMode;
  onChange: (mode: SectionMode) => void;
  disabled?: boolean;
  labels?: { existing: string; create: string };
}

const InlineModeToggle: React.FC<InlineModeToggleProps> = ({
  mode,
  onChange,
  disabled,
  labels,
}) => (
  <View style={styles.inlineToggle}>
    <TouchableOpacity
      style={[
        styles.inlineToggleOption,
        mode === "existing" && styles.inlineToggleOptionActive,
      ]}
      onPress={() => !disabled && onChange("existing")}
      activeOpacity={0.8}
      disabled={disabled}
    >
      <Ionicons
        name="search"
        size={13}
        color={mode === "existing" ? "#ffffff" : "#16233F"}
      />
      <Text
        style={[
          styles.inlineToggleText,
          mode === "existing" && styles.inlineToggleTextActive,
        ]}
      >
        {labels?.existing ?? "Search existing"}
      </Text>
    </TouchableOpacity>

    <TouchableOpacity
      style={[
        styles.inlineToggleOption,
        mode === "create" && styles.inlineToggleOptionActive,
      ]}
      onPress={() => !disabled && onChange("create")}
      activeOpacity={0.8}
      disabled={disabled}
    >
      <Ionicons
        name="add-circle"
        size={13}
        color={mode === "create" ? "#ffffff" : "#16233F"}
      />
      <Text
        style={[
          styles.inlineToggleText,
          mode === "create" && styles.inlineToggleTextActive,
        ]}
      >
        {labels?.create ?? "Create new"}
      </Text>
    </TouchableOpacity>
  </View>
);

/* ------------------------------------------------------------------ */
/* Screen                                                              */
/* ------------------------------------------------------------------ */

const EncodeViolationScreen: React.FC = () => {
  const { user } = useAuth();
  const { isOfflineMode, isOnline, isServerReachable, toggleOfflineMode } =
    useOffline();

  const [violatorMode, setViolatorMode] = useState<SectionMode>("existing");
  const [vehicleMode, setVehicleMode] = useState<SectionMode>("existing");

  const [loading, setLoading] = useState(false);
  const [violations, setViolations] = useState<ViolationType[]>([]);
  const [pendingTickets, setPendingTickets] = useState<Ticket[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingViolations, setIsLoadingViolations] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [licenseSearch, setLicenseSearch] = useState("");
  const [violator, setViolator] = useState<Violator | null>(null);
  const [plateSearch, setPlateSearch] = useState("");
  const [vehicle, setVehicle] = useState<Vehicle | null>(null);
  const [selectedViolations, setSelectedViolations] = useState<ViolationType[]>(
    [],
  );
  const [showViolationModal, setShowViolationModal] = useState(false);
  const [showViolatorPicker, setShowViolatorPicker] = useState(false);
  const [location, setLocation] = useState("");
  const [violationDate, setViolationDate] = useState(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [remarks, setRemarks] = useState("");

  const [showViolatorSection, setShowViolatorSection] = useState(true);
  const [showVehicleSection, setShowVehicleSection] = useState(true);

  const [newViolator, setNewViolator] = useState<NewViolatorForm>(
    emptyViolator(),
  );
  const [newVehicle, setNewVehicle] = useState<NewVehicleForm>(emptyVehicle());
  const [profilePhoto, setProfilePhoto] =
    useState<ImagePicker.ImagePickerAsset | null>(null);
  const [profilePhotoUri, setProfilePhotoUri] = useState<string | null>(null);
  const [licenseError, setLicenseError] = useState("");

  const [violationQuery, setViolationQuery] = useState("");
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  const insets = useSafeAreaInsets();
  const tabBarHeight = useContext(BottomTabBarHeightContext) ?? 0;
  const bottomOffset = keyboardVisible
    ? 0
    : Math.max(0, tabBarHeight - insets.bottom);

  const isActuallyOnline = isOnline && isServerReachable && !isOfflineMode;

  useFocusEffect(
    React.useCallback(() => {
      loadPendingTickets();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  useEffect(() => {
    loadViolations();
    loadPendingTickets();
  }, []);

  useEffect(() => {
    const showEvt =
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt =
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const showSub = Keyboard.addListener(showEvt, () =>
      setKeyboardVisible(true),
    );
    const hideSub = Keyboard.addListener(hideEvt, () =>
      setKeyboardVisible(false),
    );

    const t = setTimeout(() => {
      setKeyboardVisible(Keyboard.isVisible());
    }, 300);

    return () => {
      clearTimeout(t);
      showSub.remove();
      hideSub.remove();
      setKeyboardVisible(false);
    };
  }, []);

  const loadViolations = async (): Promise<void> => {
    setIsLoadingViolations(true);
    setLoadError(null);

    try {
      const cached = await getCachedViolations();
      if (cached && cached.length > 0) {
        setViolations(cached as unknown as ViolationType[]);
        setIsLoadingViolations(false);

        if (isActuallyOnline) {
          PrefetchService.prefetchAll().catch(() => {});
        }
        return;
      }

      if (isActuallyOnline) {
        try {
          const response = await getViolations({ all: 1 });
          let list = response?.data as unknown as
            | ViolationType[]
            | { data: ViolationType[] };
          if (list && (list as any).data) list = (list as any).data;

          if (Array.isArray(list) && list.length > 0) {
            setViolations(list);
            await replaceCachedViolations(list as any);
            return;
          }
          setLoadError("No violations found in the system.");
          return;
        } catch (err: any) {
          setLoadError(
            err?.response?.data?.message || "Failed to load violations",
          );
          return;
        }
      }

      setLoadError(
        "No cached violations. Please go online once to load them.",
      );
    } finally {
      setIsLoadingViolations(false);
    }
  };

  const loadPendingTickets = async (): Promise<void> => {
    try {
      const pending = await getPendingTickets("all");
      setPendingTickets(pending as unknown as Ticket[]);
    } catch (err) {
      console.warn("loadPendingTickets failed", err);
    }
  };

  const searchViolator = async (): Promise<void> => {
    if (!licenseSearch) return Alert.alert("Error", "Enter license number");
    setIsSearching(true);
    try {
      if (isActuallyOnline) {
        const response = await searchViolatorByLicense(licenseSearch);
        const list = response?.data || [];
        if (list.length > 0) {
          setViolator(list[0]);
          Alert.alert("Success", "Violator found!");
        } else {
          Alert.alert(
            "Not Found",
            'No violator found. Switch to "Create new" to add one.',
          );
          setViolator(null);
        }
      } else {
        const cached = await searchCachedViolatorByLicense(licenseSearch);
        if (cached.length > 0) {
          const v = cached[0];
          setViolator({
            violator_id: makeLocalRef(`cached:${v.violator_id}`),
            isCached: true,
            firstname: v.firstname || "",
            lastname: v.lastname || "",
            license: v.license || "",
            expiry: v.expiry || "",
            birthday: v.birthday || "",
          });
          Alert.alert("Found (Cached)", "Violator found in offline cache.");
        } else {
          Alert.alert(
            "Not Found Offline",
            "This violator isn't in the offline cache. Switch to \"Create new\".",
          );
        }
      }
    } catch {
      Alert.alert("Error", "Failed to search violator.");
    } finally {
      setIsSearching(false);
    }
  };

  const searchVehicle = async (): Promise<void> => {
    if (!plateSearch) return Alert.alert("Error", "Enter plate number");
    setIsSearching(true);
    try {
      if (isActuallyOnline) {
        const response = await searchVehicleByPlate(plateSearch);
        const list = response?.data || [];
        if (list.length > 0) {
          setVehicle(list[0]);
          Alert.alert("Success", "Vehicle found!");
        } else {
          Alert.alert(
            "Not Found",
            'No vehicle found. Switch to "Create new" to add one.',
          );
          setVehicle(null);
        }
      } else {
        const cached = await searchCachedVehicleByPlate(plateSearch);
        if (cached.length > 0) {
          const v = cached[0];
          setVehicle({
            vehicle_id: makeLocalRef(`cached:${v.vehicle_id}`),
            isCached: true,
            platenumber: v.platenumber || "",
            owner: v.owner || "",
            make: v.make || "",
            model: v.model || "",
            color: v.color || "",
          });
          Alert.alert("Found (Cached)", "Vehicle found in offline cache.");
        } else {
          Alert.alert(
            "Not Found Offline",
            "This vehicle isn't in the offline cache. Switch to \"Create new\".",
          );
        }
      }
    } catch {
      Alert.alert("Error", "Failed to search vehicle.");
    } finally {
      setIsSearching(false);
    }
  };

  const handlePickViolator = useCallback((picked: Violator): void => {
    setViolator(picked);
    setLicenseSearch(picked.license || "");
    setShowViolatorPicker(false);
  }, []);

  const toggleViolation = (v: ViolationType): void => {
    if (!v) return;
    const exists = selectedViolations.find(
      (x) => x.violation_id === v.violation_id,
    );
    if (exists) {
      setSelectedViolations(
        selectedViolations.filter((x) => x.violation_id !== v.violation_id),
      );
    } else {
      setSelectedViolations([...selectedViolations, v]);
    }
  };

  const removeViolation = (id: number): void =>
    setSelectedViolations(
      selectedViolations.filter((v) => v.violation_id !== id),
    );

  const getTotalFine = (): number =>
    selectedViolations.reduce(
      (sum, v) => sum + (parseFloat(String(v?.fine_amount)) || 0),
      0,
    );

  const formatDateTimeToSQL = (date: Date): string => {
    if (!date || isNaN(date.getTime()))
      return new Date().toISOString().replace("T", " ").substring(0, 19);
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    const ss = String(date.getSeconds()).padStart(2, "0");
    return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
  };

  const onDateChange = (
    event: DateTimePickerEvent,
    selectedDate?: Date,
  ): void => {
    const wasDate = showDatePicker;
    setShowDatePicker(false);
    setShowTimePicker(false);
    if (event?.type === "set" && selectedDate) {
      const newDate = new Date(violationDate);
      if (wasDate) {
        newDate.setFullYear(selectedDate.getFullYear());
        newDate.setMonth(selectedDate.getMonth());
        newDate.setDate(selectedDate.getDate());
      } else {
        newDate.setHours(selectedDate.getHours());
        newDate.setMinutes(selectedDate.getMinutes());
      }
      setViolationDate(newDate);
    }
  };

  const handleLicenseChange = (text: string): void => {
    const result = validateLicense(text);
    setNewViolator((p) => ({ ...p, license: result.value }));
    setLicenseError(!result.valid && text.length > 1 ? result.error : "");
  };

  const clearViolatorExtras = (): void => {
    setProfilePhoto(null);
    setProfilePhotoUri(null);
    setLicenseError("");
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
        setProfilePhotoUri(result.assets[0].uri);
        setProfilePhoto(result.assets[0]);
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
        setProfilePhotoUri(result.assets[0].uri);
        setProfilePhoto(result.assets[0]);
      }
    } catch (error) {
      console.error("Gallery error:", error);
      Alert.alert("Error", "Failed to open gallery");
    }
  };

  const showPhotoOptions = (): void => {
    Alert.alert("Add Photo", "Choose an option", [
      { text: "Take Photo", onPress: takePhoto },
      { text: "Choose from Gallery", onPress: chooseFromGallery },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const ensureViolator = async (): Promise<number | string> => {
    const license = newViolator.license.trim().toUpperCase();
    const payload = {
      firstname: newViolator.firstname.trim(),
      middlename: newViolator.middlename.trim() || "",
      lastname: newViolator.lastname.trim(),
      license,
      expiry: newViolator.expiry || null,
      birthday: newViolator.birthday || null,
      gender: newViolator.gender || "Male",
      nationality: newViolator.nationality || "Filipino",
      height: newViolator.height.trim(),
      weight: newViolator.weight.trim(),
      prof_non_prof: newViolator.prof_non_prof || "Professional",
      email: newViolator.email.trim(),
      contact_number: newViolator.contact_number.replace(/[\s-]/g, ""),
      address: newViolator.address.trim(),
    };

    if (isActuallyOnline) {
      try {
        let response: Awaited<ReturnType<typeof createViolator>>;
        if (profilePhoto?.base64 && profilePhotoUri) {
          const fd = new FormData();
          Object.entries(payload).forEach(([key, value]) => {
            if (value !== null && value !== undefined) {
              fd.append(key, String(value));
            }
          });
          const filename = profilePhotoUri.split("/").pop() || "photo.jpg";
          const match = /\.(\w+)$/.exec(filename);
          const type = match ? `image/${match[1]}` : "image/jpeg";
          fd.append("profile_photo", {
            uri: profilePhotoUri,
            name: filename,
            type,
          } as unknown as Blob);
          response = await createViolator(fd);
        } else {
          response = await createViolator(payload);
        }
        const body = response?.data ?? {};
        const serverViolator = body?.violator ?? body?.data ?? null;

        if (serverViolator?.violator_id) {
          return serverViolator.violator_id;
        }
      } catch (err: any) {
        if (err?.response?.status && err.response.status !== 200) {
          const detail =
            err?.response?.data?.message ||
            "Failed to create violator on server.";
          throw new Error(detail);
        }
      }
    }

    const localId = await insertPendingViolator({
      ...payload,
      profile_photo_base64: profilePhoto?.base64 || null,
    });
    return makeLocalRef(localId);
  };

  const ensureVehicle = async (): Promise<number | string> => {
    const payload = {
      platenumber: newVehicle.platenumber.trim().toUpperCase(),
      owner: newVehicle.owner.trim(),
      address: newVehicle.address.trim() || undefined,
      make: newVehicle.make.trim() || undefined,
      model: newVehicle.model.trim() || undefined,
      color: newVehicle.color.trim() || undefined,
      marking: newVehicle.marking.trim() || undefined,
    };

    if (isActuallyOnline) {
      try {
        const response = await createVehicle(payload);
        const body = response?.data ?? {};
        const serverVehicle = body?.vehicle ?? body?.data ?? null;
        if (serverVehicle?.vehicle_id) {
          return serverVehicle.vehicle_id;
        }
      } catch (err: any) {
        if (err?.response?.status && err.response.status !== 200) {
          const detail =
            err?.response?.data?.message ||
            "Failed to create vehicle on server.";
          throw new Error(detail);
        }
      }
    }

    const localId = await insertPendingVehicle({
      platenumber: payload.platenumber,
      owner: payload.owner,
      address: payload.address || null,
      make: payload.make || null,
      model: payload.model || null,
      color: payload.color || null,
      marking: payload.marking || null,
    });
    return makeLocalRef(localId);
  };

  const handleSubmit = async (): Promise<void> => {
    if (selectedViolations.length === 0)
      return Alert.alert("Error", "Select at least one violation");
    if (!location) return Alert.alert("Error", "Enter location");

    if (violatorMode === "existing" && !violator) {
      return Alert.alert("Error", "Select or search the violator first.");
    }
    if (vehicleMode === "existing" && !vehicle) {
      return Alert.alert("Error", "Select or search the vehicle first.");
    }
    if (violatorMode === "create") {
      if (!newViolator.firstname.trim() || !newViolator.lastname.trim()) {
        return Alert.alert(
          "Error",
          "Enter the violator's first and last name.",
        );
      }
      if (!newViolator.license.trim()) {
        return Alert.alert("Error", "Enter the violator's license number.");
      }
      if (!newViolator.expiry) {
        return Alert.alert("Error", "Enter the license expiry date.");
      }
      if (!newViolator.birthday) {
        return Alert.alert("Error", "Enter the violator's birthday.");
      }
      const licenseCheck = validateLicense(newViolator.license);
      if (!licenseCheck.valid) {
        return Alert.alert("Invalid License Format", licenseCheck.error);
      }
      const contact = newViolator.contact_number.replace(/[\s-]/g, "");
      if (!contact || !PH_MOBILE_RE.test(contact)) {
        return Alert.alert(
          "Invalid Contact Number",
          "Contact number is required. Use a mobile number like 09123456789 or +639123456789.",
        );
      }
      if (newViolator.address.trim().length < 5) {
        return Alert.alert(
          "Invalid Address",
          "Address is required (at least 5 characters).",
        );
      }
      const email = newViolator.email.trim();
      if (email && !EMAIL_RE.test(email)) {
        return Alert.alert(
          "Invalid Email",
          "Please enter a valid email address.",
        );
      }
    }
    if (vehicleMode === "create") {
      if (!newVehicle.platenumber.trim()) {
        return Alert.alert("Error", "Enter the vehicle's plate number.");
      }
      if (!newVehicle.owner.trim()) {
        return Alert.alert("Error", "Enter the vehicle's owner name.");
      }
    }

    setLoading(true);
    try {
      const violationIds = selectedViolations.map((v) => v.violation_id);
      const violationNames = selectedViolations.map(
        (v) => v.violation_name || "Unknown",
      );
      const totalFine = getTotalFine();
      const violationDatetime = formatDateTimeToSQL(violationDate);

      let resolvedViolatorId: number | string;
      let resolvedViolatorName: string;

      if (violatorMode === "existing") {
        resolvedViolatorId =
          violator!.isCached || violator!.local_id
            ? makeLocalRef(
                violator!.local_id || `cache-${violator!.violator_id}`,
              )
            : violator!.violator_id;
        resolvedViolatorName =
          `${violator!.firstname || ""} ${violator!.lastname || ""}`.trim();
      } else {
        try {
          resolvedViolatorId = await ensureViolator();
        } catch (err: any) {
          Alert.alert(
            "Cannot create violator",
            err?.message || "Please try again.",
          );
          setLoading(false);
          return;
        }
        resolvedViolatorName =
          `${newViolator.firstname.trim()} ${newViolator.lastname.trim()}`.trim();
      }

      let resolvedVehicleId: number | string;
      let resolvedPlate: string;

      if (vehicleMode === "existing") {
        resolvedVehicleId =
          vehicle!.isCached || vehicle!.local_id
            ? makeLocalRef(vehicle!.local_id || `cache-${vehicle!.vehicle_id}`)
            : vehicle!.vehicle_id;
        resolvedPlate = vehicle!.platenumber || "";
      } else {
        try {
          resolvedVehicleId = await ensureVehicle();
        } catch (err: any) {
          Alert.alert(
            "Cannot create vehicle",
            err?.message || "Please try again.",
          );
          setLoading(false);
          return;
        }
        resolvedPlate = newVehicle.platenumber.trim().toUpperCase();
      }

      const ticketPayload = {
        ticket_number: null,
        violator_id: resolvedViolatorId,
        vehicle_id: resolvedVehicleId,
        violation_ids: violationIds,
        violation_names: violationNames,
        location,
        latitude: null,
        longitude: null,
        violation_datetime: violationDatetime,
        remarks,
        total_fine: totalFine,
        violator_name: resolvedViolatorName,
        plate_number: resolvedPlate,
        enforcer_id: user?.user_id,
        enforcer_name: user ? `${user.firstname} ${user.lastname}` : "",
        is_offline: true,
      };

      const hasLocalViolator =
        typeof resolvedViolatorId === "string" &&
        resolvedViolatorId.startsWith("local:");
      const hasLocalVehicle =
        typeof resolvedVehicleId === "string" &&
        resolvedVehicleId.startsWith("local:");

      if (!isActuallyOnline || hasLocalViolator || hasLocalVehicle) {
        const localId = await insertPendingTicket(ticketPayload as any);
        await loadPendingTickets();
        Alert.alert(
          "Saved Offline",
          `Ticket saved to offline database.\nLocal ID: ${localId}\n\nOpen Offline Database to sync when you're online.`,
          [{ text: "OK", onPress: resetForm }],
        );
        return;
      }

      try {
        const response = await createTicket({
          violator_id: resolvedViolatorId,
          vehicle_id: resolvedVehicleId,
          violation_ids: violationIds,
          location,
          violation_datetime: violationDatetime,
          remarks,
        });

        if (response?.status === 201) {
          const issuedTicket = response?.data?.ticket;
          const issuedTicketNumber =
            issuedTicket?.ticket_number || String(issuedTicket?.ticket_id ?? "");
          const issuedTicketId = issuedTicket?.ticket_id;

          await loadPendingTickets();

          Alert.alert(
            "Ticket Issued",
            `Ticket #${issuedTicketNumber || "N/A"} created.\nTotal: ₱${totalFine.toLocaleString()}\n\nPrint a receipt for the violator?`,
            [
              {
                text: "Not now",
                style: "cancel",
                onPress: resetForm,
              },
              {
                text: "Print receipt",
                onPress: () => {
                  resetForm();
                  if (issuedTicketId != null) {
                    router.push({
                      pathname: "/bluetooth-print",
                      params: {
                        ticketId: String(issuedTicketId),
                        autoPrint: "true",
                      },
                    });
                  } else {
                    Alert.alert(
                      "Print unavailable",
                      "The server didn't return a ticket ID, so the receipt can't be printed yet. You can print it later from My Tickets.",
                    );
                  }
                },
              },
            ],
            { cancelable: false },
          );
          return;
        }
      } catch (err) {
        console.error("createTicket failed", err);
        Alert.alert(
          "Connection Error",
          "Failed to reach server. Save this ticket offline?",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Save Offline",
              onPress: async () => {
                await insertPendingTicket(ticketPayload as any);
                await loadPendingTickets();
                Alert.alert(
                  "Saved Offline",
                  "Ticket saved to offline database.",
                );
                resetForm();
              },
            },
          ],
        );
      }
    } catch (err: any) {
      Alert.alert("Error", err?.message || "Failed to save ticket");
    } finally {
      setLoading(false);
    }
  };

  const resetForm = (): void => {
    setViolator(null);
    setVehicle(null);
    setSelectedViolations([]);
    setLocation("");
    setRemarks("");
    setLicenseSearch("");
    setPlateSearch("");
    setViolationDate(new Date());
    setShowViolatorSection(true);
    setShowVehicleSection(true);
    setNewViolator(emptyViolator());
    clearViolatorExtras();
    setNewVehicle(emptyVehicle());
    setViolatorMode("existing");
    setVehicleMode("existing");
  };

  const renderViolationItem = ({
    item,
  }: ListRenderItemInfo<ViolationType>): React.ReactElement => {
    const isSelected = !!selectedViolations.find(
      (v) => v.violation_id === item.violation_id,
    );
    return (
      <TouchableOpacity
        style={[styles.modalItem, isSelected && styles.modalItemSelected]}
        onPress={() => toggleViolation(item)}
        activeOpacity={0.7}
      >
        <View style={[styles.checkbox, isSelected && styles.checkboxChecked]}>
          {isSelected ? (
            <Ionicons name="checkmark" size={16} color="#ffffff" />
          ) : null}
        </View>
        <Text style={styles.modalItemName}>
          {item.violation_name || "Unknown"}
        </Text>
        <Text style={styles.modalItemFine}>{peso(item.fine_amount)}</Text>
      </TouchableOpacity>
    );
  };

  const viewPendingTickets = (): void => {
    if (pendingTickets.length === 0)
      return Alert.alert("None", "No pending tickets.");
    const list = pendingTickets
      .map(
        (t, i) =>
          `${i + 1}. ${t.violator_name || "Unknown"} - ${
            t.plate_number || "N/A"
          } - ₱${(t.total_fine || 0).toLocaleString()} [${
            t.sync_status || "pending"
          }]`,
      )
      .join("\n");
    Alert.alert(`Pending Tickets (${pendingTickets.length})`, list, [
      {
        text: "Open Offline Database",
        onPress: () => router.push("/offline-database"),
      },
      { text: "Close", style: "cancel" },
    ]);
  };

  const pendingOnly = pendingTickets.filter((t) => t.sync_status === "pending");
  const failedOnly = pendingTickets.filter((t) => t.sync_status === "failed");

  const violatorDone =
    violatorMode === "existing"
      ? !!violator
      : !!newViolator.firstname.trim() &&
        !!newViolator.lastname.trim() &&
        !!newViolator.license.trim() &&
        !!newViolator.expiry &&
        !!newViolator.birthday &&
        !!newViolator.contact_number.trim() &&
        !!newViolator.address.trim();

  const vehicleDone =
    vehicleMode === "existing"
      ? !!vehicle
      : !!newVehicle.platenumber.trim() && !!newVehicle.owner.trim();

  const violationsDone = selectedViolations.length > 0;
  const detailsDone = !!location;

  const missingSteps: string[] = [];
  if (!violatorDone) missingSteps.push("violator");
  if (!vehicleDone) missingSteps.push("vehicle");
  if (!violationsDone) missingSteps.push("violation");
  if (!detailsDone) missingSteps.push("location");

  const canSubmit = missingSteps.length === 0;

  const filteredViolations = useMemo(() => {
    const q = violationQuery.trim().toLowerCase();
    if (!q) return violations;
    return violations.filter((v) =>
      (v.violation_name || "").toLowerCase().includes(q),
    );
  }, [violations, violationQuery]);

  const closeViolationModal = useCallback((): void => {
    setShowViolationModal(false);
    setViolationQuery("");
    setKeyboardVisible(false);
    Keyboard.dismiss();
  }, []);

  const violatorSubtitle =
    violatorMode === "existing"
      ? violator
        ? `${violator.firstname || ""} ${violator.lastname || ""}`.trim() ||
          violator.license ||
          "Selected"
        : "Search by license number"
      : newViolator.firstname || newViolator.lastname
        ? `${newViolator.firstname} ${newViolator.lastname}`.trim()
        : "Fill in the violator details";

  const vehicleSubtitle =
    vehicleMode === "existing"
      ? vehicle
        ? `${vehicle.platenumber || ""}`.trim() || "Selected"
        : "Search by plate number"
      : newVehicle.platenumber || "Fill in the vehicle details";

  const violationsSubtitle = violationsDone
    ? `${selectedViolations.length} selected`
    : "Select at least one";

  const detailsSubtitle = location || "Where and when it happened";

  return (
    <View style={styles.safeArea}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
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
              <Text style={styles.headerTitle}>Encode Violation</Text>
              <Text style={styles.headerSubtitle}>
                {isOfflineMode ? "Saving offline" : "Issue a new traffic ticket"}
              </Text>
            </View>

            <ProgressStrip
              steps={[violatorDone, vehicleDone, violationsDone, detailsDone]}
            />

            {isOfflineMode ? (
              <View style={styles.offlineBanner}>
                <Ionicons name="wifi-outline" size={18} color="#F0B429" />
                <Text style={styles.offlineBannerText}>
                  Offline Mode - Everything saves to offline database
                </Text>
              </View>
            ) : null}

            {pendingOnly.length > 0 || failedOnly.length > 0 ? (
              <TouchableOpacity
                style={styles.pendingBanner}
                onPress={viewPendingTickets}
              >
                <Ionicons name="server-outline" size={18} color="#16233F" />
                <Text style={styles.pendingBannerText}>
                  {pendingOnly.length} pending
                  {failedOnly.length > 0
                    ? `, ${failedOnly.length} failed`
                    : ""}{" "}
                  offline ticket(s)
                </Text>
                <Ionicons name="chevron-forward" size={18} color="#16233F" />
              </TouchableOpacity>
            ) : null}

            <SectionCard
              index="1"
              title="Violator"
              subtitle={violatorSubtitle}
              done={violatorDone}
              expanded={showViolatorSection}
              onToggle={() => setShowViolatorSection((s) => !s)}
            >
              <InlineModeToggle
                mode={violatorMode}
                onChange={(m) => {
                  setViolatorMode(m);
                  if (m === "existing") {
                    setNewViolator(emptyViolator());
                    clearViolatorExtras();
                  }
                  if (m === "create") setViolator(null);
                }}
                disabled={loading}
              />

              {violatorMode === "existing" ? (
                <>
                  <View style={styles.searchRow}>
                    <TextInput
                      style={styles.searchField}
                      placeholder="License number"
                      placeholderTextColor="#94A3B8"
                      value={licenseSearch}
                      onChangeText={setLicenseSearch}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      returnKeyType="search"
                      onSubmitEditing={searchViolator}
                    />
                    <TouchableOpacity
                      style={styles.searchButton}
                      onPress={searchViolator}
                      disabled={isSearching}
                    >
                      {isSearching ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <Ionicons name="search" size={22} color="#ffffff" />
                      )}
                    </TouchableOpacity>
                  </View>

                  {isActuallyOnline ? (
                    <TouchableOpacity
                      style={styles.browseViolatorsButton}
                      onPress={() => {
                        Keyboard.dismiss();
                        setShowViolatorPicker(true);
                      }}
                      disabled={loading}
                      accessibilityRole="button"
                      accessibilityLabel="Browse all violators"
                    >
                      <Ionicons
                        name="people-outline"
                        size={18}
                        color="#16233F"
                      />
                      <Text style={styles.browseViolatorsText}>
                        Browse all violators
                      </Text>
                      <Ionicons
                        name="chevron-forward"
                        size={18}
                        color="#94A3B8"
                      />
                    </TouchableOpacity>
                  ) : null}

                  {violator ? (
                    <View style={styles.resultCard}>
                      <View style={styles.avatar}>
                        <Text style={styles.avatarText}>
                          {getInitials(violator.firstname, violator.lastname)}
                        </Text>
                      </View>
                      <View style={styles.resultInfo}>
                        <Text style={styles.resultName} numberOfLines={2}>
                          {`${violator.firstname || ""} ${
                            violator.lastname || ""
                          }`.trim() || "Unnamed violator"}
                        </Text>
                        <View style={styles.resultMetaRow}>
                          <Ionicons
                            name="card-outline"
                            size={14}
                            color="#64748B"
                          />
                          <Text style={styles.resultDetail}>
                            {violator.license || "N/A"}
                          </Text>
                        </View>
                        {violator.isCached ? (
                          <View style={styles.cachedTag}>
                            <Ionicons
                              name="server-outline"
                              size={11}
                              color="#92600A"
                            />
                            <Text style={styles.cachedTagText}>Cached</Text>
                          </View>
                        ) : null}
                      </View>
                      <TouchableOpacity
                        onPress={() => setViolator(null)}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                      >
                        <Ionicons
                          name="close-circle"
                          size={24}
                          color="#94A3B8"
                        />
                      </TouchableOpacity>
                    </View>
                  ) : null}
                </>
              ) : (
                <View style={styles.inlineForm}>
                  <Text style={styles.formGroupTitle}>Personal information</Text>

                  <View style={styles.photoBlock}>
                    <TouchableOpacity
                      onPress={showPhotoOptions}
                      activeOpacity={0.8}
                      accessibilityRole="button"
                      accessibilityLabel={
                        profilePhotoUri
                          ? "Change profile photo"
                          : "Add profile photo"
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
                      {profilePhotoUri
                        ? "Tap to change photo"
                        : "Add a photo (optional)"}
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

                  <View style={styles.rowTwo}>
                    <View style={styles.rowHalf}>
                      <Input
                        label="First name *"
                        autoCapitalize="words"
                        placeholder="First name"
                        value={newViolator.firstname}
                        onChangeText={(t) =>
                          setNewViolator((p) => ({ ...p, firstname: t }))
                        }
                      />
                    </View>
                    <View style={styles.rowHalf}>
                      <Input
                        label="Middle name"
                        autoCapitalize="words"
                        placeholder="Middle name"
                        value={newViolator.middlename}
                        onChangeText={(t) =>
                          setNewViolator((p) => ({ ...p, middlename: t }))
                        }
                      />
                    </View>
                  </View>

                  <Input
                    label="Last name *"
                    autoCapitalize="words"
                    placeholder="Last name"
                    value={newViolator.lastname}
                    onChangeText={(t) =>
                      setNewViolator((p) => ({ ...p, lastname: t }))
                    }
                  />

                  <View style={styles.rowTwo}>
                    <View style={styles.rowHalf}>
                      <DateField
                        label="Birthday *"
                        placeholder="Pick date"
                        value={newViolator.birthday}
                        initialDate={new Date(1990, 0, 1)}
                        maximumDate={new Date()}
                        onChange={(iso) =>
                          setNewViolator((p) => ({ ...p, birthday: iso }))
                        }
                      />
                    </View>
                    <View style={styles.rowHalf}>
                      <ChipSelect
                        label="Gender"
                        options={["Male", "Female", "Other"]}
                        value={newViolator.gender}
                        onChange={(g) =>
                          setNewViolator((p) => ({ ...p, gender: g }))
                        }
                      />
                    </View>
                  </View>

                  <Text style={styles.formGroupTitle}>Physical details</Text>

                  <View style={styles.rowTwo}>
                    <View style={styles.rowHalf}>
                      <Input
                        label="Height (cm)"
                        placeholder="e.g., 170"
                        value={newViolator.height}
                        keyboardType="numeric"
                        onChangeText={(t) =>
                          setNewViolator((p) => ({ ...p, height: t }))
                        }
                      />
                    </View>
                    <View style={styles.rowHalf}>
                      <Input
                        label="Weight (kg)"
                        placeholder="e.g., 65"
                        value={newViolator.weight}
                        keyboardType="numeric"
                        onChangeText={(t) =>
                          setNewViolator((p) => ({ ...p, weight: t }))
                        }
                      />
                    </View>
                  </View>

                  <Input
                    label="Nationality"
                    autoCapitalize="words"
                    placeholder="Filipino"
                    value={newViolator.nationality}
                    onChangeText={(t) =>
                      setNewViolator((p) => ({ ...p, nationality: t }))
                    }
                  />

                  <Text style={styles.formGroupTitle}>Contact information</Text>

                  <Input
                    label="Email"
                    placeholder="e.g., juan@email.com"
                    value={newViolator.email}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    onChangeText={(t) =>
                      setNewViolator((p) => ({ ...p, email: t }))
                    }
                  />

                  <Input
                    label="Contact number *"
                    placeholder="e.g., 09123456789"
                    value={newViolator.contact_number}
                    keyboardType="phone-pad"
                    onChangeText={(t) =>
                      setNewViolator((p) => ({ ...p, contact_number: t }))
                    }
                  />

                  <Input
                    label="Address *"
                    placeholder="Street, Barangay, City"
                    value={newViolator.address}
                    multiline
                    onChangeText={(t) =>
                      setNewViolator((p) => ({ ...p, address: t }))
                    }
                  />

                  <Text style={styles.formGroupTitle}>License information</Text>

                  <Input
                    label="License number *"
                    placeholder="e.g., A1234"
                    value={newViolator.license}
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

                  <ChipSelect
                    label="License type"
                    options={["Professional", "Non-Professional"]}
                    value={newViolator.prof_non_prof}
                    onChange={(v) =>
                      setNewViolator((p) => ({ ...p, prof_non_prof: v }))
                    }
                  />

                  <DateField
                    label="License expiry *"
                    placeholder="Pick date"
                    value={newViolator.expiry}
                    initialDate={new Date()}
                    onChange={(iso) =>
                      setNewViolator((p) => ({ ...p, expiry: iso }))
                    }
                  />

                  <Text style={styles.formHint}>
                    If a violator with this license already exists on the
                    server, the existing record will be reused.
                  </Text>
                </View>
              )}
            </SectionCard>

            <SectionCard
              index="2"
              title="Vehicle"
              subtitle={vehicleSubtitle}
              done={vehicleDone}
              expanded={showVehicleSection}
              onToggle={() => setShowVehicleSection((s) => !s)}
            >
              <InlineModeToggle
                mode={vehicleMode}
                onChange={(m) => {
                  setVehicleMode(m);
                  if (m === "existing") setNewVehicle(emptyVehicle());
                  if (m === "create") setVehicle(null);
                }}
                disabled={loading}
              />

              {vehicleMode === "existing" ? (
                <>
                  <View style={styles.searchRow}>
                    <TextInput
                      style={styles.searchField}
                      placeholder="Plate number"
                      placeholderTextColor="#94A3B8"
                      value={plateSearch}
                      onChangeText={setPlateSearch}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      returnKeyType="search"
                      onSubmitEditing={searchVehicle}
                    />
                    <TouchableOpacity
                      style={styles.searchButton}
                      onPress={searchVehicle}
                      disabled={isSearching}
                    >
                      {isSearching ? (
                        <ActivityIndicator size="small" color="#ffffff" />
                      ) : (
                        <Ionicons name="search" size={22} color="#ffffff" />
                      )}
                    </TouchableOpacity>
                  </View>

                  {vehicle ? (
                    <View
                      style={[styles.resultCard, styles.resultCardColumn]}
                    >
                      <View style={styles.vehicleTopRow}>
                        <View style={styles.plateBadge}>
                          <Text style={styles.plateText}>
                            {vehicle.platenumber || "N/A"}
                          </Text>
                        </View>
                        <TouchableOpacity
                          onPress={() => setVehicle(null)}
                          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                        >
                          <Ionicons
                            name="close-circle"
                            size={24}
                            color="#94A3B8"
                          />
                        </TouchableOpacity>
                      </View>
                      <Text style={styles.resultName}>
                        {vehicle.owner || "No owner on record"}
                      </Text>
                      <Text style={styles.resultDetail}>
                        {[vehicle.make, vehicle.model]
                          .filter(Boolean)
                          .join(" ") || "No make or model"}
                        {vehicle.color ? ` (${vehicle.color})` : ""}
                      </Text>
                      {vehicle.isCached ? (
                        <View style={styles.cachedTag}>
                          <Ionicons
                            name="server-outline"
                            size={11}
                            color="#92600A"
                          />
                          <Text style={styles.cachedTagText}>Cached</Text>
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </>
              ) : (
                <View style={styles.inlineForm}>
                  <View style={styles.rowTwo}>
                    <View style={styles.rowHalf}>
                      <Input
                        label="Plate number *"
                        placeholder="e.g., ABC-1234"
                        value={newVehicle.platenumber}
                        onChangeText={(t) =>
                          setNewVehicle((p) => ({
                            ...p,
                            platenumber: t.toUpperCase(),
                          }))
                        }
                        autoCapitalize="characters"
                      />
                    </View>
                    <View style={styles.rowHalf}>
                      <Input
                        label="Color"
                        autoCapitalize="words"
                        placeholder="e.g., White"
                        value={newVehicle.color}
                        onChangeText={(t) =>
                          setNewVehicle((p) => ({ ...p, color: t }))
                        }
                      />
                    </View>
                  </View>

                  <Input
                    label="Owner *"
                    autoCapitalize="words"
                    placeholder="Full name of owner"
                    value={newVehicle.owner}
                    onChangeText={(t) =>
                      setNewVehicle((p) => ({ ...p, owner: t }))
                    }
                  />

                  <Input
                    label="Address"
                    autoCapitalize="words"
                    placeholder="Owner address"
                    value={newVehicle.address}
                    onChangeText={(t) =>
                      setNewVehicle((p) => ({ ...p, address: t }))
                    }
                  />

                  <View style={styles.rowTwo}>
                    <View style={styles.rowHalf}>
                      <Input
                        label="Make"
                        autoCapitalize="words"
                        placeholder="e.g., Toyota"
                        value={newVehicle.make}
                        onChangeText={(t) =>
                          setNewVehicle((p) => ({ ...p, make: t }))
                        }
                      />
                    </View>
                    <View style={styles.rowHalf}>
                      <Input
                        label="Model"
                        autoCapitalize="words"
                        placeholder="e.g., Vios"
                        value={newVehicle.model}
                        onChangeText={(t) =>
                          setNewVehicle((p) => ({ ...p, model: t }))
                        }
                      />
                    </View>
                  </View>

                  <Input
                    label="Markings"
                    autoCapitalize="words"
                    placeholder="Special markings / stickers"
                    value={newVehicle.marking}
                    onChangeText={(t) =>
                      setNewVehicle((p) => ({ ...p, marking: t }))
                    }
                  />

                  <Text style={styles.formHint}>
                    If a vehicle with this plate already exists on the server,
                    the existing record will be reused.
                  </Text>
                </View>
              )}
            </SectionCard>

            <SectionCard
              index="3"
              title="Violations"
              subtitle={violationsSubtitle}
              done={violationsDone}
            >
              {selectedViolations.length > 0 ? (
                <View style={styles.selectedList}>
                  {selectedViolations.map((v, i) => (
                    <View
                      key={v.violation_id}
                      style={[
                        styles.selectedRow,
                        i === selectedViolations.length - 1 &&
                          styles.selectedRowLast,
                      ]}
                    >
                      <Text style={styles.selectedName} numberOfLines={2}>
                        {v.violation_name || "Unknown"}
                      </Text>
                      <Text style={styles.selectedFine}>
                        {peso(v.fine_amount)}
                      </Text>
                      <TouchableOpacity
                        onPress={() => removeViolation(v.violation_id)}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                      >
                        <Ionicons name="close" size={18} color="#64748B" />
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              ) : null}

              {isLoadingViolations ? (
                <View style={styles.loadingContainer}>
                  <ActivityIndicator size="large" color="#16233F" />
                  <Text style={styles.loadingText}>Loading violations...</Text>
                </View>
              ) : loadError ? (
                <View style={styles.errorContainer}>
                  <Ionicons
                    name="alert-circle-outline"
                    size={36}
                    color="#C8202F"
                  />
                  <Text style={styles.errorText}>{loadError}</Text>
                  <TouchableOpacity
                    style={styles.retryButton}
                    onPress={loadViolations}
                  >
                    <Ionicons
                      name="refresh-outline"
                      size={18}
                      color="#ffffff"
                    />
                    <Text style={styles.retryButtonText}>Retry</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <TouchableOpacity
                  style={styles.selectViolationButton}
                  onPress={() => setShowViolationModal(true)}
                >
                  <Ionicons
                    name="add-circle-outline"
                    size={22}
                    color="#16233F"
                  />
                  <Text style={styles.selectViolationText}>
                    {violationsDone
                      ? "Add or remove violations"
                      : "Select violations"}
                  </Text>
                  <Text style={styles.selectViolationCount}>
                    {violations.length} available
                  </Text>
                </TouchableOpacity>
              )}
            </SectionCard>

            <SectionCard
              index="4"
              title="Location and time"
              subtitle={detailsSubtitle}
              done={detailsDone}
            >
              <Input
                label="Location"
                autoCapitalize="words"
                placeholder="Where did the violation occur?"
                value={location}
                onChangeText={setLocation}
              />

              <Text style={styles.label}>Date & Time</Text>
              <View style={styles.datetimeRow}>
                <TouchableOpacity
                  style={styles.datetimeButton}
                  onPress={() => {
                    setShowDatePicker(true);
                    setShowTimePicker(false);
                  }}
                >
                  <Ionicons
                    name="calendar-outline"
                    size={18}
                    color="#16233F"
                  />
                  <Text style={styles.datetimeText}>
                    {violationDate.toLocaleDateString()}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.datetimeButton}
                  onPress={() => {
                    setShowTimePicker(true);
                    setShowDatePicker(false);
                  }}
                >
                  <Ionicons name="time-outline" size={18} color="#16233F" />
                  <Text style={styles.datetimeText}>
                    {violationDate.toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </Text>
                </TouchableOpacity>
              </View>

              {showDatePicker ? (
                <DateTimePicker
                  value={violationDate}
                  mode="date"
                  display="default"
                  onChange={onDateChange}
                />
              ) : null}

              {showTimePicker ? (
                <DateTimePicker
                  value={violationDate}
                  mode="time"
                  display="default"
                  onChange={onDateChange}
                />
              ) : null}

              <Input
                label="Remarks (Optional)"
                placeholder="Additional notes"
                value={remarks}
                onChangeText={setRemarks}
                multiline
              />
            </SectionCard>

            <View style={{ height: keyboardVisible ? 16 : 24 }} />
          </ScrollView>
        </TouchableWithoutFeedback>

        <View
          style={[
            styles.actionBar,
            keyboardVisible && styles.actionBarCompact,
            { paddingBottom: (keyboardVisible ? 8 : 12) + bottomOffset },
          ]}
        >
          <View style={styles.actionTotal}>
            <Text style={styles.actionTotalLabel}>Total fine</Text>
            <Text style={styles.actionTotalAmount}>
              {peso(getTotalFine())}
            </Text>
            {!canSubmit ? (
              <Text style={styles.actionHint} numberOfLines={1}>
                Missing: {missingSteps.join(", ")}
              </Text>
            ) : (
              <Text style={styles.actionHintReady} numberOfLines={1}>
                {violatorMode === "create" || vehicleMode === "create"
                  ? "Will create missing records first"
                  : "Ready to submit"}
              </Text>
            )}
          </View>
          <View style={styles.actionButtonWrap}>
            <Button
              title={
                isActuallyOnline
                  ? loading
                    ? "Issuing…"
                    : "Issue ticket"
                  : loading
                    ? "Saving…"
                    : "Save offline"
              }
              onPress={handleSubmit}
              loading={loading}
              style={[
                styles.submitButton,
                !canSubmit && styles.submitButtonDisabled,
              ]}
              disabled={!canSubmit || loading}
            />
          </View>
        </View>
      </KeyboardAvoidingView>

      <Modal
        visible={showViolatorPicker}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setShowViolatorPicker(false)}
      >
        <View style={styles.pickerContainer}>
          <StatusBar style="light" backgroundColor="#F5F6F8" translucent={false} />
          <ViolatorListScreen
            eyebrow="RTMO"
            title="Violators"
            subtitle="Tap a violator to select"
            emptyText="No violators found"
            onPressViolator={handlePickViolator}
          />
        </View>
      </Modal>

      <Modal
        visible={showViolationModal}
        transparent
        animationType="fade"
        onRequestClose={closeViolationModal}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <TouchableWithoutFeedback onPress={closeViolationModal}>
            <View style={styles.modalBackdrop} />
          </TouchableWithoutFeedback>

          <View style={styles.modalContainer}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Select violations</Text>
                <Text style={styles.modalSubtitle}>
                  {selectedViolations.length} selected
                  {selectedViolations.length > 0
                    ? `, ${peso(getTotalFine())}`
                    : ""}
                </Text>
              </View>
              <TouchableOpacity
                onPress={closeViolationModal}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Ionicons name="close" size={24} color="#1F2937" />
              </TouchableOpacity>
            </View>

            {violations.length > 0 ? (
              <View style={styles.modalSearch}>
                <Ionicons name="search" size={18} color="#64748B" />
                <TextInput
                  style={styles.modalSearchInput}
                  placeholder="Search violations"
                  placeholderTextColor="#94A3B8"
                  value={violationQuery}
                  onChangeText={setViolationQuery}
                  autoCorrect={false}
                  returnKeyType="search"
                />
                {violationQuery ? (
                  <TouchableOpacity onPress={() => setViolationQuery("")}>
                    <Ionicons
                      name="close-circle"
                      size={18}
                      color="#94A3B8"
                    />
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : null}

            {violations.length === 0 ? (
              <View style={styles.emptyViolations}>
                <Ionicons
                  name="alert-circle-outline"
                  size={44}
                  color="#9ca3af"
                />
                <Text style={styles.emptyViolationsTitle}>
                  No Violations Available
                </Text>
                <Text style={styles.emptyViolationsText}>
                  {isOfflineMode
                    ? "Please go online and refresh to load violations."
                    : "No violations found in the system."}
                </Text>
                <TouchableOpacity
                  style={styles.goOnlineButton}
                  onPress={() => {
                    closeViolationModal();
                    if (isOfflineMode) toggleOfflineMode();
                    else loadViolations();
                  }}
                >
                  <Text style={styles.goOnlineButtonText}>
                    {isOfflineMode ? "Switch to Online" : "Refresh"}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <FlatList
                data={filteredViolations}
                keyExtractor={(item) =>
                  item?.violation_id?.toString() || Math.random().toString()
                }
                renderItem={renderViolationItem}
                style={styles.modalList}
                keyboardShouldPersistTaps="handled"
                ListEmptyComponent={
                  <View style={styles.noMatches}>
                    <Text style={styles.emptyViolationsText}>
                      No violations match “{violationQuery.trim()}”.
                    </Text>
                  </View>
                }
              />
            )}

            <View style={styles.modalFooter}>
              <Button
                title={`Done (${selectedViolations.length} selected)`}
                onPress={closeViolationModal}
                style={styles.modalDoneButton}
              />
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: "#F5F6F8" },
  keyboardContainer: { flex: 1, backgroundColor: "#F5F6F8" },
  container: { flex: 1, backgroundColor: "#F5F6F8" },
  scrollContent: { paddingBottom: 24 },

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

  progressWrap: { paddingHorizontal: 20, paddingTop: 16 },
  progressTrack: { flexDirection: "row", gap: 6 },
  progressSegment: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#D5DAE4",
  },
  progressSegmentDone: { backgroundColor: "#1E8449" },
  progressText: { fontSize: 12, color: "#64748B", marginTop: 6 },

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
  pendingBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E9ECF2",
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: 10,
    gap: 8,
  },
  pendingBannerText: {
    flex: 1,
    fontSize: 12,
    color: "#16233F",
    fontWeight: "500",
  },
  card: { marginHorizontal: 16, marginTop: 12 },

  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 4,
  },
  sectionHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    gap: 12,
  },
  sectionIndexBubble: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#16233F",
    alignItems: "center",
    justifyContent: "center",
  },
  sectionIndexBubbleDone: { backgroundColor: "#1E8449" },
  sectionIndexText: { color: "#F0B429", fontSize: 13, fontWeight: "700" },
  sectionHeaderTitle: { fontSize: 15, fontWeight: "700", color: "#1F2937" },
  sectionHeaderSubtitle: { fontSize: 12, color: "#64748B", marginTop: 1 },
  sectionHeaderSubtitleDone: { color: "#1E8449", fontWeight: "500" },
  sectionBody: { marginTop: 14 },

  inlineToggle: {
    flexDirection: "row",
    backgroundColor: "#F1F3F7",
    borderRadius: 10,
    padding: 3,
    gap: 3,
    marginBottom: 14,
  },
  inlineToggleOption: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingVertical: 8,
    borderRadius: 8,
  },
  inlineToggleOptionActive: { backgroundColor: "#16233F" },
  inlineToggleText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#16233F",
  },
  inlineToggleTextActive: { color: "#ffffff" },

  searchRow: {
    flexDirection: "row",
    alignItems: "stretch",
    height: 48,
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 10,
    backgroundColor: "#ffffff",
    overflow: "hidden",
  },
  searchField: {
    flex: 1,
    paddingHorizontal: 14,
    fontSize: 15,
    color: "#1F2937",
  },
  searchButton: {
    width: 52,
    backgroundColor: "#16233F",
    justifyContent: "center",
    alignItems: "center",
  },

  browseViolatorsButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#E9ECF2",
    backgroundColor: "#ffffff",
  },
  browseViolatorsText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: "#16233F",
  },

  resultCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#F5F6F8",
    padding: 12,
    borderRadius: 12,
    marginTop: 12,
    borderLeftWidth: 4,
    borderLeftColor: "#1E8449",
  },
  resultCardColumn: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 4,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#16233F",
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { color: "#F0B429", fontSize: 16, fontWeight: "700" },
  resultInfo: { flex: 1 },
  resultName: { fontSize: 16, fontWeight: "600", color: "#16233F" },
  resultMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  resultDetail: { fontSize: 14, color: "#3B5170" },
  vehicleTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  plateBadge: {
    backgroundColor: "#ffffff",
    borderWidth: 2,
    borderColor: "#16233F",
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  plateText: {
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: 2,
    color: "#16233F",
  },
  cachedTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 6,
    backgroundColor: "#FBF1DC",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    alignSelf: "flex-start",
  },
  cachedTagText: { fontSize: 10, color: "#92600A", fontWeight: "600" },

  inlineForm: { gap: 4 },
  formGroupTitle: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
    color: "#64748B",
    marginTop: 8,
    marginBottom: 12,
  },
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
  rowTwo: { flexDirection: "row", gap: 10 },
  rowHalf: { flex: 1 },
  dateFieldWrap: { marginBottom: 16 },
  dateField: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 10,
    paddingHorizontal: 12,
    backgroundColor: "#ffffff",
  },
  dateFieldText: { flex: 1, fontSize: 15, color: "#1F2937" },
  dateFieldPlaceholder: { flex: 1, fontSize: 15, color: "#94A3B8" },
  pickerDone: {
    alignSelf: "flex-end",
    marginTop: 4,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  pickerDoneText: { color: "#16233F", fontSize: 15, fontWeight: "700" },
  chipRow: { flexDirection: "row", gap: 8 },
  chip: {
    flex: 1,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 10,
    backgroundColor: "#ffffff",
  },
  chipActive: { backgroundColor: "#16233F", borderColor: "#16233F" },
  chipText: { fontSize: 14, fontWeight: "600", color: "#16233F" },
  chipTextActive: { color: "#ffffff" },
  formHint: {
    fontSize: 11,
    color: "#94A3B8",
    marginTop: 4,
    fontStyle: "italic",
  },

  selectedList: {
    borderWidth: 1,
    borderColor: "#E9ECF2",
    borderRadius: 12,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  selectedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#E9ECF2",
  },
  selectedRowLast: { borderBottomWidth: 0 },
  selectedName: { flex: 1, fontSize: 14, color: "#1F2937" },
  selectedFine: { fontSize: 14, fontWeight: "700", color: "#16233F" },
  selectViolationButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: "#16233F",
    borderStyle: "dashed",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    backgroundColor: "#F5F6F8",
  },
  selectViolationText: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    color: "#16233F",
  },
  selectViolationCount: { fontSize: 12, color: "#64748B" },
  loadingContainer: { padding: 20, alignItems: "center" },
  loadingText: { fontSize: 14, color: "#64748B", marginTop: 12 },
  errorContainer: {
    padding: 20,
    alignItems: "center",
    backgroundColor: "#FBE7E9",
    borderRadius: 10,
  },
  errorText: {
    fontSize: 14,
    color: "#C8202F",
    textAlign: "center",
    marginTop: 8,
  },
  retryButton: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#16233F",
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    marginTop: 12,
    gap: 8,
  },
  retryButtonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },

  label: {
    fontSize: 14,
    fontWeight: "500",
    marginBottom: 6,
    color: "#374151",
  },
  datetimeRow: { flexDirection: "row", gap: 12, marginBottom: 16 },
  datetimeButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: "#d1d5db",
    borderRadius: 10,
    paddingVertical: 12,
    backgroundColor: "#ffffff",
  },
  datetimeText: { fontSize: 14, fontWeight: "500", color: "#1F2937" },

  actionBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingHorizontal: 16,
    paddingTop: 10,
    backgroundColor: "#ffffff",
    borderTopWidth: 1,
    borderTopColor: "#E9ECF2",
  },
  actionBarCompact: { paddingTop: 8 },
  actionTotal: { flex: 1 },
  actionTotalLabel: { fontSize: 12, color: "#64748B" },
  actionTotalAmount: { fontSize: 22, fontWeight: "700", color: "#16233F" },
  actionHint: { fontSize: 12, color: "#C8202F", marginTop: 2 },
  actionHintReady: { fontSize: 12, color: "#1E8449", marginTop: 2 },
  actionButtonWrap: { minWidth: 150 },
  submitButton: { backgroundColor: "#1E8449" },
  submitButtonDisabled: { backgroundColor: "#A8C9B4" },

  pickerContainer: { flex: 1, backgroundColor: "#F5F6F8" },

  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(22,35,63,0.55)",
  },
  modalBackdrop: { ...StyleSheet.absoluteFillObject },
  modalContainer: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    width: "90%",
    maxHeight: "80%",
    overflow: "hidden",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 12,
  },
  modalTitle: { fontSize: 18, fontWeight: "700", color: "#16233F" },
  modalSubtitle: { fontSize: 12, color: "#64748B", marginTop: 2 },
  modalSearch: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    backgroundColor: "#F5F6F8",
    borderRadius: 10,
  },
  modalSearchInput: {
    flex: 1,
    paddingVertical: 10,
    fontSize: 14,
    color: "#1F2937",
  },
  modalList: { flexGrow: 0, flexShrink: 1 },
  modalItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#F5F6F8",
  },
  modalItemSelected: { backgroundColor: "#E9ECF2" },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: "#B8C0D0",
    alignItems: "center",
    justifyContent: "center",
  },
  checkboxChecked: { backgroundColor: "#16233F", borderColor: "#16233F" },
  modalItemName: { flex: 1, fontSize: 14, color: "#1F2937" },
  modalItemFine: { fontSize: 14, fontWeight: "700", color: "#16233F" },
  noMatches: { padding: 32, alignItems: "center" },
  modalFooter: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderTopColor: "#E9ECF2",
  },
  modalDoneButton: { backgroundColor: "#16233F" },
  emptyViolations: { padding: 40, alignItems: "center" },
  emptyViolationsTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: "#1F2937",
    marginTop: 12,
  },
  emptyViolationsText: {
    fontSize: 14,
    color: "#64748B",
    textAlign: "center",
    marginTop: 8,
  },
  goOnlineButton: {
    marginTop: 16,
    paddingHorizontal: 20,
    paddingVertical: 10,
    backgroundColor: "#16233F",
    borderRadius: 8,
  },
  goOnlineButtonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },
});

export default EncodeViolationScreen;