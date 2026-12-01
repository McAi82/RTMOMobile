// rtmo-mobile/src/screens/CameraCaptureScreen.tsx
import React, { useState, useRef, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  Image,
  Animated,
  Dimensions,
  Vibration,
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { manipulateAsync, FlipType, SaveFormat } from "expo-image-manipulator";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import { saveImageToFileSystem } from "../services/offlineStorage";
import { useAuth } from "../contexts/AuthContext";
import { useOffline } from "../contexts/OfflineContext";
import { timeIn, timeOut } from "../api/client";
import { insertPendingAttendance } from "../db/queries";

const NAVY = "#16233F";
const YELLOW = "#FFC72C";
const GREEN = "#2FB36B";
const MUTED = "#5B6784";
const WASH = "#F3F5FA";

const { width: SCREEN_W } = Dimensions.get("window");
const FRAME_W = Math.min(SCREEN_W * 0.68, 280);
const FRAME_H = FRAME_W * 1.22;

interface CameraCaptureScreenProps {
  type: "in" | "out";
  locationStr?: string | null;
  autoCapture?: boolean;
}

type CaptureStatus =
  | "ready"
  | "counting"
  | "capturing"
  | "captured"
  | "success"
  | "failed";

/* ------------------------------------------------------------------ */
/* Server error → user-facing message (shared with RecognizeFace)      */
/* ------------------------------------------------------------------ */

function attendanceBlockMessage(body: any): string | null {
  if (!body || !body.code) return null;

  const msg = body.message || "Cannot record attendance.";

  switch (body.code) {
    case "OUT_OF_RANGE":
      if (body.distance != null) {
        return (
          `You are ${body.distance}m from ${body.location?.name || "your duty location"}. ` +
          `You must be within ${body.radius}m to log attendance.`
        );
      }
      return msg;

    case "NO_SCHEDULE_TODAY":
      return "You don't have a schedule today. Only enforcers with a duty schedule can log attendance.";

    case "LOCATION_MISSING":
      return "We can't verify your location. Please turn on GPS and try again.";

    case "LOCATION_INVALID":
      return "Invalid GPS coordinates. Please try again.";

    case "TIME_IN_TOO_EARLY":
      if (body.minutes_until != null && body.minutes_until > 0) {
        return (
          body.message ||
          `Too early to time in. Please wait ${body.minutes_until} more minute${
            body.minutes_until === 1 ? "" : "s"
          }.`
        );
      }
      return msg;

    case "TIME_IN_TOO_LATE":
      return (
        body.message ||
        "Too late to time in. Your shift has already ended — please contact your supervisor."
      );

    case "TIME_OUT_BEFORE_SHIFT":
      return body.message || "You can't time out before your shift has started.";

    case "TIME_OUT_TOO_LATE":
      return (
        body.message ||
        "Too late to time out. Please contact your supervisor to correct this."
      );

    default:
      return msg;
  }
}

/* ------------------------------------------------------------------ */
/* Screen                                                              */
/* ------------------------------------------------------------------ */

const CameraCaptureScreen: React.FC<CameraCaptureScreenProps> = ({
  type,
  locationStr = null,
  autoCapture = false,
}) => {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { isOfflineMode, isOnline, isServerReachable } = useOffline();

  const [permission, requestPermission] = useCameraPermissions();
  const [cameraReady, setCameraReady] = useState(false);
  const [status, setStatus] = useState<CaptureStatus>("ready");
  const [isProcessing, setIsProcessing] = useState(false);

  const photoDataRef = useRef<{ uri: string | null; base64: string | null }>({
    uri: null,
    base64: null,
  });
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);

  const [countdown, setCountdown] = useState(0);
  const [isSaving, setIsSaving] = useState(false);

  const cameraRef = useRef<CameraView>(null);
  const countdownInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const autoCaptureStartedRef = useRef(false);

  const isActuallyOnline = isOnline && isServerReachable && !isOfflineMode;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.04,
          duration: 800,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 800,
          useNativeDriver: true,
        }),
      ]),
    ).start();
  }, [pulseAnim]);

  useEffect(() => {
    setStatus("ready");
    return () => {
      if (countdownInterval.current) clearInterval(countdownInterval.current);
    };
  }, []);

  useEffect(() => {
    if (!autoCapture) return;
    if (!cameraReady) return;
    if (autoCaptureStartedRef.current) return;
    if (status !== "ready") return;

    autoCaptureStartedRef.current = true;

    const t = setTimeout(() => {
      startCountdown();
    }, 400);

    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCapture, cameraReady, status]);

  const startCountdown = (): void => {
    if (status === "counting" || isProcessing) return;
    if (countdownInterval.current) return;

    setCountdown(3);
    setStatus("counting");
    Vibration.vibrate(100);

    countdownInterval.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          if (countdownInterval.current) {
            clearInterval(countdownInterval.current);
            countdownInterval.current = null;
          }
          capturePhoto();
          return 0;
        }
        Vibration.vibrate(50);
        return prev - 1;
      });
    }, 1000);
  };

  const capturePhoto = async (): Promise<void> => {
    if (!cameraRef.current || isProcessing) return;

    setIsProcessing(true);
    setStatus("capturing");

    try {
      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.7,
        base64: true,
      });

      if (!photo?.uri) throw new Error("No photo captured");

      let finalPhoto: { uri: string; base64?: string | null } = {
        uri: photo.uri,
        base64: photo.base64,
      };

      try {
        const flipped = await manipulateAsync(
          photo.uri,
          [{ flip: FlipType.Horizontal }],
          { compress: 0.7, format: SaveFormat.JPEG, base64: true },
        );
        finalPhoto = { uri: flipped.uri, base64: flipped.base64 };
      } catch (flipError: any) {
        console.warn("Image flip failed:", flipError.message);
      }

      photoDataRef.current = {
        uri: finalPhoto.uri,
        base64: finalPhoto.base64 ?? null,
      };
      setCapturedPhoto(finalPhoto.uri);
      setStatus("captured");
      Vibration.vibrate([100, 200, 100]);

      if (autoCapture) {
        setTimeout(() => {
          saveAttendance();
        }, 1500);
      }
    } catch (error: any) {
      Alert.alert(
        "Error",
        error.message || "Failed to capture photo. Please try again.",
      );
      resetCapture();
    } finally {
      setIsProcessing(false);
    }
  };

  const saveAttendance = async (): Promise<void> => {
    const photoUri = photoDataRef.current.uri;
    const photoBase64Data = photoDataRef.current.base64;

    if (!photoUri || !photoBase64Data) {
      Alert.alert("Error", "No photo captured. Please try again.");
      return;
    }

    if (!locationStr || !locationStr.includes(",")) {
      Alert.alert(
        "Location Required",
        "We couldn't get your GPS location. Turn on Location Services and try again.",
        [{ text: "OK", onPress: () => router.back() }],
      );
      return;
    }

    if (isSaving) return;
    setIsSaving(true);
    setIsProcessing(true);

    try {
      const imagePath = await saveImageToFileSystem(photoBase64Data, type);
      if (!imagePath) {
        Alert.alert("Error", "Failed to save photo locally");
        return;
      }

      let onlineSuccess = false;
      let onlineError = "";
      let blockedByServer = false;

      if (isActuallyOnline) {
        try {
          const response =
            type === "in"
              ? await timeIn(photoBase64Data, locationStr)
              : await timeOut(photoBase64Data, locationStr);

          if (
            response &&
            (response.status === 200 || response.status === 201)
          ) {
            onlineSuccess = true;
          } else {
            onlineError = (response as any)?.data?.message || "Server error";
          }
        } catch (err: any) {
          const status = err?.response?.status;
          const body = err?.response?.data;

          // ── Blocked by schedule / geofence / time window ──
          if (status === 422 && body?.code) {
            blockedByServer = true;
            const msg =
              attendanceBlockMessage(body) ||
              body.message ||
              "Cannot record attendance.";

            Alert.alert("Attendance Blocked", msg, [
              {
                text: "OK",
                onPress: () => {
                  resetCapture();
                  router.back();
                },
              },
            ]);
            return;
          }

          onlineError =
            err?.response?.data?.message || err?.message || "Network error";
        }
      }

      if (blockedByServer) {
        return;
      }

      if (onlineSuccess) {
        setStatus("success");
        Vibration.vibrate([100, 200, 100]);
        Alert.alert(
          "Success",
          `Attendance (${
            type === "in" ? "Time In" : "Time Out"
          }) recorded online!`,
          [
            {
              text: "OK",
              onPress: () => {
                resetCapture();
                router.back();
              },
            },
          ],
        );
        return;
      }

      await insertPendingAttendance({
        type,
        image_path: imagePath,
        location: locationStr,
        timestamp: new Date().toISOString(),
        enforcer_id: user?.user_id,
        enforcer_name: user ? `${user.firstname} ${user.lastname}` : "",
        face_verified: 1,
        face_confidence: 1.0,
      });

      setStatus("success");
      Vibration.vibrate([100, 200, 100]);

      Alert.alert(
        "Saved Offline",
        `Attendance (${
          type === "in" ? "Time In" : "Time Out"
        }) saved to offline database.${
          onlineError ? `\n\nReason: ${onlineError}` : ""
        }\n\nSync from Offline Database when you're online.`,
        [
          {
            text: "OK",
            onPress: () => {
              resetCapture();
              router.back();
            },
          },
        ],
      );
    } catch (err: any) {
      Alert.alert("Error", "Failed to save attendance: " + err.message);
      setStatus("failed");
    } finally {
      setIsSaving(false);
      setIsProcessing(false);
    }
  };

  const resetCapture = (): void => {
    photoDataRef.current = { uri: null, base64: null };
    setCapturedPhoto(null);
    setCountdown(0);
    setStatus("ready");
    setIsProcessing(false);
    setIsSaving(false);
    autoCaptureStartedRef.current = false;
    if (countdownInterval.current) {
      clearInterval(countdownInterval.current);
      countdownInterval.current = null;
    }
  };

  const handleCancel = (): void => {
    if (countdownInterval.current) clearInterval(countdownInterval.current);
    router.back();
  };

  /* ------------------------------------------------------------------ */
  /* Permission states                                                   */
  /* ------------------------------------------------------------------ */

  if (!permission) {
    return (
      <View style={styles.centerContainer}>
        <ActivityIndicator size="large" color={YELLOW} />
        <Text style={styles.loadingText}>Requesting camera permission…</Text>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.centerContainer}>
        <View style={styles.centerIcon}>
          <Ionicons name="camera-outline" size={34} color={YELLOW} />
        </View>
        <Text style={styles.centerTitle}>Camera permission required</Text>
        <Text style={styles.centerText}>
          Allow camera access to take your attendance photo.
        </Text>
        <TouchableOpacity
          style={styles.permissionButton}
          onPress={requestPermission}
        >
          <Text style={styles.permissionButtonText}>Grant Permission</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const typeLabel = type === "in" ? "Time In" : "Time Out";
  const busy = isProcessing || isSaving;

  /* ------------------------------------------------------------------ */
  /* Render                                                              */
  /* ------------------------------------------------------------------ */

  return (
    <View style={styles.container}>
      {!capturedPhoto ? (
        <>
          <CameraView
            ref={cameraRef}
            style={styles.camera}
            facing="front"
            onCameraReady={() => setCameraReady(true)}
          />

          <View style={styles.overlay}>
            <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
              <View style={styles.headerRow}>
                <TouchableOpacity
                  onPress={handleCancel}
                  style={styles.closeButton}
                  hitSlop={8}
                >
                  <Ionicons name="close" size={22} color="#ffffff" />
                </TouchableOpacity>
                <Text style={styles.headerTitle}>{typeLabel} Photo</Text>
                <View style={styles.headerRight} />
              </View>

              <View style={styles.stepPill}>
                <View style={styles.stepDot}>
                  <Ionicons name="checkmark" size={13} color={NAVY} />
                </View>
                <Text style={styles.stepPillText}>
                  Face verified · Step 2 of 2
                </Text>
              </View>

              {isOfflineMode ? (
                <View style={styles.offlineBanner}>
                  <Ionicons name="cloud-offline-outline" size={16} color="#7A5600" />
                  <Text style={styles.offlineBannerText}>
                    Offline mode. Saves locally and syncs later.
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={styles.frameWrap}>
              <Animated.View
                style={[
                  styles.faceFrame,
                  {
                    width: FRAME_W,
                    height: FRAME_H,
                    borderRadius: FRAME_W / 2,
                    transform: [{ scale: pulseAnim }],
                  },
                ]}
              />

              {status === "counting" ? (
                <View style={styles.countdownOverlay} pointerEvents="none">
                  <View style={styles.countdownCircle}>
                    <Text style={styles.countdownText}>{countdown}</Text>
                  </View>
                </View>
              ) : null}
            </View>

            <View style={[styles.sheet, { paddingBottom: insets.bottom + 22 }]}>
              <View style={styles.infoRow}>
                <View style={styles.infoIcon}>
                  <Ionicons
                    name={autoCapture ? "timer-outline" : "camera-outline"}
                    size={20}
                    color={YELLOW}
                  />
                </View>
                <Text style={styles.infoText}>
                  {autoCapture
                    ? "Face verified. Hold still, capturing shortly…"
                    : "Face verified. Take your attendance photo."}
                </Text>
              </View>

              <TouchableOpacity
                style={[
                  styles.captureButton,
                  (!cameraReady || isProcessing) &&
                    styles.captureButtonDisabled,
                ]}
                onPress={startCountdown}
                disabled={!cameraReady || isProcessing || status === "counting"}
                activeOpacity={0.85}
              >
                {isProcessing ? (
                  <ActivityIndicator size="small" color={NAVY} />
                ) : status === "counting" ? (
                  <Text style={styles.captureButtonText}>{countdown}</Text>
                ) : (
                  <>
                    <Ionicons name="camera" size={22} color={NAVY} />
                    <Text style={styles.captureButtonText}>{typeLabel}</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </>
      ) : (
        <View style={styles.previewContainer}>
          <Image source={{ uri: capturedPhoto }} style={styles.previewImage} />

          <View style={styles.previewOverlay}>
            <View
              style={[styles.previewTopRow, { paddingTop: insets.top + 12 }]}
            >
              <TouchableOpacity
                style={styles.closeButton}
                onPress={resetCapture}
                hitSlop={8}
              >
                <Ionicons name="close" size={22} color="#ffffff" />
              </TouchableOpacity>
            </View>

            <View
              style={[styles.previewSheet, { paddingBottom: insets.bottom + 24 }]}
            >
              <Text style={styles.previewTitle}>
                {autoCapture ? "Saving…" : "Review photo"}
              </Text>

              <View style={styles.verifiedRow}>
                <View style={styles.verifiedIcon}>
                  <Ionicons name="checkmark" size={26} color="#ffffff" />
                </View>
                <View style={styles.verifiedText}>
                  <Text style={styles.verifiedTitle}>Face verified</Text>
                  <Text style={styles.verifiedSub}>
                    {autoCapture
                      ? "Saving your attendance automatically"
                      : "Proceed to save your attendance"}
                  </Text>
                </View>
              </View>

              {!autoCapture ? (
                <View style={styles.previewActions}>
                  <TouchableOpacity
                    style={styles.retakeButton}
                    onPress={resetCapture}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="refresh-outline" size={20} color={NAVY} />
                    <Text style={styles.retakeButtonText}>Retake</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.saveButton, busy && styles.saveButtonDisabled]}
                    onPress={saveAttendance}
                    disabled={busy}
                    activeOpacity={0.85}
                  >
                    {busy ? (
                      <ActivityIndicator size="small" color="#ffffff" />
                    ) : (
                      <>
                        <Ionicons
                          name="checkmark-circle-outline"
                          size={20}
                          color="#ffffff"
                        />
                        <Text style={styles.saveButtonText}>
                          {isActuallyOnline && !isOfflineMode
                            ? "Save"
                            : "Save Offline"}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              ) : (
                <ActivityIndicator
                  size="large"
                  color={NAVY}
                  style={styles.autoSpinner}
                />
              )}
            </View>
          </View>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: NAVY },
  camera: { flex: 1 },

  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: NAVY,
    padding: 28,
  },
  loadingText: { color: "#B4BED4", marginTop: 12, fontSize: 14 },
  centerIcon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: "rgba(255,255,255,0.1)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
  },
  centerTitle: {
    color: "#ffffff",
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: -0.3,
    textAlign: "center",
    marginBottom: 8,
  },
  centerText: {
    color: "#B4BED4",
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
    marginBottom: 24,
  },
  permissionButton: {
    backgroundColor: YELLOW,
    paddingHorizontal: 28,
    paddingVertical: 14,
    borderRadius: 14,
  },
  permissionButtonText: { color: NAVY, fontSize: 15, fontWeight: "800" },

  overlay: { ...StyleSheet.absoluteFillObject },

  header: { paddingHorizontal: 18, paddingBottom: 8 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  closeButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(22,35,63,0.7)",
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    color: "#ffffff",
    fontSize: 17,
    fontWeight: "800",
    textShadowColor: "rgba(0,0,0,0.45)",
    textShadowRadius: 6,
  },
  headerRight: { width: 40 },

  stepPill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    backgroundColor: "rgba(22,35,63,0.8)",
    borderRadius: 999,
    paddingVertical: 5,
    paddingLeft: 5,
    paddingRight: 14,
    marginTop: 14,
  },
  stepDot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: GREEN,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 8,
  },
  stepPillText: { fontSize: 12, fontWeight: "600", color: "#ffffff" },

  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFF3CC",
    paddingHorizontal: 14,
    paddingVertical: 9,
    marginTop: 12,
    borderRadius: 12,
  },
  offlineBannerText: {
    flex: 1,
    marginLeft: 8,
    fontSize: 12,
    color: "#7A5600",
    fontWeight: "600",
  },

  frameWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
  faceFrame: {
    borderWidth: 4,
    borderColor: GREEN,
    backgroundColor: "rgba(255,255,255,0.03)",
  },
  countdownOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  countdownCircle: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: "rgba(22,35,63,0.85)",
    alignItems: "center",
    justifyContent: "center",
  },
  countdownText: { color: YELLOW, fontSize: 56, fontWeight: "800" },

  sheet: {
    backgroundColor: "rgba(22,35,63,0.96)",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 22,
    paddingTop: 22,
  },
  infoRow: { flexDirection: "row", alignItems: "center", marginBottom: 18 },
  infoIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.1)",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  infoText: { flex: 1, color: "#E3E8F3", fontSize: 14, lineHeight: 20 },
  captureButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: YELLOW,
    height: 56,
    borderRadius: 16,
  },
  captureButtonDisabled: { opacity: 0.5 },
  captureButtonText: {
    color: NAVY,
    fontSize: 17,
    fontWeight: "800",
    marginLeft: 8,
  },

  previewContainer: { flex: 1, backgroundColor: NAVY },
  previewImage: { flex: 1, resizeMode: "cover" },
  previewOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(22,35,63,0.25)",
    justifyContent: "space-between",
  },
  previewTopRow: { paddingHorizontal: 18, alignItems: "flex-end" },
  previewSheet: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    paddingHorizontal: 22,
    paddingTop: 26,
  },
  previewTitle: {
    color: NAVY,
    fontSize: 24,
    fontWeight: "800",
    letterSpacing: -0.4,
    marginBottom: 18,
  },
  verifiedRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: WASH,
    borderRadius: 16,
    padding: 14,
    marginBottom: 20,
  },
  verifiedIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: GREEN,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 14,
  },
  verifiedText: { flex: 1 },
  verifiedTitle: { color: NAVY, fontSize: 16, fontWeight: "800" },
  verifiedSub: { color: MUTED, fontSize: 13, marginTop: 2, lineHeight: 18 },
  previewActions: { flexDirection: "row" },
  retakeButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: WASH,
    height: 54,
    borderRadius: 14,
    marginRight: 12,
  },
  retakeButtonText: {
    color: NAVY,
    fontSize: 15,
    fontWeight: "700",
    marginLeft: 8,
  },
  saveButton: {
    flex: 1.5,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: NAVY,
    height: 54,
    borderRadius: 14,
  },
  saveButtonDisabled: { opacity: 0.5 },
  saveButtonText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "800",
    marginLeft: 8,
  },
  autoSpinner: { marginTop: 4 },
});

export default CameraCaptureScreen;