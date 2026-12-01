// rtmo-mobile/src/screens/FaceRegistrationScreen.tsx
import React, {
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo, { useNetInfo } from "@react-native-community/netinfo";
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Alert,
  Linking,
  Vibration,
  Animated,
  Dimensions,
  TouchableOpacity,
  Modal,
  Image,
  type LayoutChangeEvent,
} from "react-native";
import { Camera, useCameraPermission } from "react-native-vision-camera";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import {
  useFaceRecognition,
  POSE_YAW_RANGES,
} from "../hooks/useFaceRecognition";
import {
  registerFaceAngles,
  deletePerson,
  getFaceCount,
} from "../db/faceStore";
import type { FacePose } from "../types/face";
import { useAuth } from "../contexts/AuthContext";
import { uploadFaceRegistration, checkFaceDuplicate } from "../api/client";
import { getDeviceId } from "../services/DeviceIdService";
import { clearPendingFaceUpload } from "../db/pendingFaceUpload";
import { MODEL_VERSION } from "../ml/modelPath";

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

interface PoseStep {
  pose: FacePose;
  label: string;
  instruction: string;
  yawRange: [number, number];
}

const POSE_STEPS: PoseStep[] = [
  {
    pose: "front",
    label: "Front",
    instruction: "Look straight at the camera",
    yawRange: POSE_YAW_RANGES.front,
  },
  {
    pose: "left",
    label: "Left",
    instruction: "Slowly turn your head to the LEFT",
    yawRange: POSE_YAW_RANGES.left,
  },
  {
    pose: "right",
    label: "Right",
    instruction: "Slowly turn your head to the RIGHT",
    yawRange: POSE_YAW_RANGES.right,
  },
];

const CAPTURE_COOLDOWN_MS = 800;
// Bumped: embeddings are now produced by the aligned, higher-resolution
// pipeline, so the server can tell them apart from old registrations.
const APP_VERSION = "1.1.0";

const poseMidYaw = (p: FacePose) =>
  (POSE_YAW_RANGES[p][0] + POSE_YAW_RANGES[p][1]) / 2;

const { width: SCREEN_W } = Dimensions.get("window");
const OVAL_W = Math.min(SCREEN_W * 0.55, 220);
const OVAL_H = OVAL_W * 1.28;

// The oval is vertically centered with a small downward offset
// (to match where the visual oval sits inside the camera card).
// Everything is normalized 0..1 relative to the full frame.
// Used only until the camera card has been measured (see computeOvalBounds).
const OVAL_BOUNDS_FALLBACK = {
  x: 0.5 - OVAL_W / SCREEN_W / 2,
  y: 0.5 - OVAL_H / (OVAL_H * 1.7) / 2,
  w: OVAL_W / SCREEN_W,
  h: OVAL_H / (OVAL_H * 1.7),
};

// Mirrors the layout in styles.ovalArea: the oval + yaw meter are one
// centered column inside the camera card, with 44px of bottom padding.
const OVAL_AREA_BOTTOM_PADDING = 44;
const METER_BLOCK_H = 50; // marginTop 18 + track 6 + label + spacing
// Gate a little wider than the drawn oval so a slightly off-center face
// isn't rejected while the user is still settling into position.
const OVAL_GATE_TOLERANCE = 1.15;

/** Frames to average per pose. */
const SAMPLES_PER_POSE = 3;

function computeOvalBounds(cardW: number, cardH: number) {
  const blockH = OVAL_H + METER_BLOCK_H;
  const top = (cardH - OVAL_AREA_BOTTOM_PADDING - blockH) / 2;
  const centerY = (top + OVAL_H / 2) / cardH;
  const w = Math.min(1, (OVAL_W / cardW) * OVAL_GATE_TOLERANCE);
  const h = Math.min(1, (OVAL_H / cardH) * OVAL_GATE_TOLERANCE);
  return { x: 0.5 - w / 2, y: centerY - h / 2, w, h };
}

const QUALITY_HINTS: Record<string, string> = {
  too_dark: "Too dark. Face a light source",
  too_bright: "Too bright. Avoid direct light",
  blurry: "Image is blurry. Hold still",
  inconsistent: "Hold your head steady",
  eyes_closed: "Keep your eyes open",
  head_tilted: "Keep your head upright",
  head_pitched: "Look level at the camera",
};

interface CapturedPose {
  embedding: Float32Array;
  image: string;
}

/**
 * Dev builds only: one readable line with the duplicate-check scores.
 *
 * The server only sends scores when
 *   FACE_DUP_DEBUG=true         (check passed / review)
 *   FACE_DUP_EXPOSE_MATCH=true  (blocked)
 * are set in its .env. Turn both off in production.
 */
function logDuplicateScores(
  stage: string,
  outcome: "ok" | "review" | "blocked",
  body: any,
) {
  if (!__DEV__) return;
  const info = body?.debug ?? body?.matched ?? null;
  const tag = `[FaceReg][${stage}] ${outcome.toUpperCase()}`;
  if (!info) {
    console.log(
      `${tag}: server sent no scores (set FACE_DUP_DEBUG=true and FACE_DUP_EXPOSE_MATCH=true on the server)`,
    );
    return;
  }
  const s = info.scores ?? {};
  const f = (v: unknown) => (typeof v === "number" ? v.toFixed(4) : "-");
  const overall = info.mean ?? info.similarity;
  console.log(
    `${tag} front=${f(s.front)} left=${f(s.left)} right=${f(s.right)} ` +
      `overall=${f(overall)} poses_passed=${info.poses_passed ?? "-"}` +
      (info.thresholds ? ` thresholds=${JSON.stringify(info.thresholds)}` : ""),
  );
}

interface DuplicateInfo {
  personId: string;
  // Only present when the server has face.duplicate.expose_match_details on.
  name: string | null;
  similarity: number | null;
  matchedPose: FacePose | null;
  isHardMatch: boolean;
}

/* ------------------------------------------------------------------ */
/* Memoised camera                                                     */
/* ------------------------------------------------------------------ */

type CameraViewProps = Pick<
  React.ComponentProps<typeof Camera>,
  "device" | "isActive" | "outputs" | "constraints" | "onSessionConfigSelected"
>;

// Registration state changes constantly (hints, progress, yaw meter).
// Memoising keeps those re-renders away from the native camera view.
const CameraView = React.memo(function CameraView(props: CameraViewProps) {
  return <Camera style={StyleSheet.absoluteFill} {...props} />;
});

/* ------------------------------------------------------------------ */
/* Screen                                                              */
/* ------------------------------------------------------------------ */

const FaceRegistrationScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const { hasPermission, requestPermission } = useCameraPermission();
  const [permissionDenied, setPermissionDenied] = useState(false);

  const { user, refreshUser, setNeedsFaceRegistration } = useAuth();

  // ── ONLINE-ONLY GUARD ──
  // `null` means NetInfo hasn't decided yet; treat that as online so we don't
  // flash an offline warning on mount. Only an explicit `false` counts.
  const netInfo = useNetInfo();
  const isOffline =
    netInfo.isConnected === false || netInfo.isInternetReachable === false;
  const [isCameraActive, setIsCameraActive] = useState(false);
  // Set right before we navigate away: stops frame processing and the
  // camera first so no frame is mid-flight while the screen unmounts.
  const [isLeaving, setIsLeaving] = useState(false);

  const leaveTo = useCallback((go: () => void) => {
    setIsLeaving(true);
    setTimeout(go, 60);
  }, []);

  // ── REGISTER-ONCE GUARD ──
  // If the user already registered their face (server says yes), we
  // don't even open the camera. Show a "blocked" screen instead.
  const alreadyRegistered = !!user?.has_face_registered;

  useEffect(() => {
    if (hasPermission) return;
    (async () => {
      const granted = await requestPermission();
      if (!granted) setPermissionDenied(true);
    })();
  }, [hasPermission, requestPermission]);

  // Alert once each time the connection drops while this screen is open.
  const wasOfflineRef = useRef(false);
  useEffect(() => {
    if (isOffline && !wasOfflineRef.current) {
      Vibration.vibrate(120);
      Alert.alert(
        "No internet connection",
        "Face registration needs an internet connection and can't be done offline. Registration is paused until you're back online.",
      );
    }
    wasOfflineRef.current = isOffline;
  }, [isOffline]);

  const [stepIndex, setStepIndex] = useState(0);
  const [captured, setCaptured] = useState<
    Partial<Record<FacePose, CapturedPose>>
  >({});
  const [detectedPose, setDetectedPose] = useState<FacePose | "none">("none");
  const [detectedYaw, setDetectedYaw] = useState<number>(0);
  const [saving, setSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState<string | null>(null);
  const [outsideOval, setOutsideOval] = useState(false);
  const [cardSize, setCardSize] = useState<{ w: number; h: number } | null>(
    null,
  );
  const [sampleProgress, setSampleProgress] = useState<{
    pose: FacePose;
    collected: number;
    total: number;
  } | null>(null);
  const [qualityHint, setQualityHint] = useState<string | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outsideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ovalBounds = useMemo(
    () =>
      cardSize
        ? computeOvalBounds(cardSize.w, cardSize.h)
        : OVAL_BOUNDS_FALLBACK,
    [cardSize],
  );

  const handleCardLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setCardSize((prev) =>
      prev && Math.abs(prev.w - width) < 1 && Math.abs(prev.h - height) < 1
        ? prev
        : { w: width, h: height },
    );
  }, []);

  useEffect(
    () => () => {
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      if (outsideTimerRef.current) clearTimeout(outsideTimerRef.current);
    },
    [],
  );

  const [duplicate, setDuplicate] = useState<DuplicateInfo | null>(null);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);

  const lastCaptureAtRef = useRef(0);
  const autoSaveFiredRef = useRef(false);

  const currentStep = POSE_STEPS[stepIndex];
  const allCaptured = stepIndex >= POSE_STEPS.length;

  /* ---------------------- animations ---------------------- */

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const pulseActive = !allCaptured && detectedPose === currentStep?.pose;
  useEffect(() => {
    if (!pulseActive) {
      pulseAnim.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.04,
          duration: 700,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 700,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulseActive, pulseAnim]);

  /* ---------------------- face recognition ---------------------- */

  const { device, frameOutput } = useFaceRecognition({
    mode: "register",
    targetPose: allCaptured ? null : currentStep!.pose,
    ovalBounds,
    // Stop capturing while the duplicate modal is up, the save is running,
    // or the device is offline.
    paused: showDuplicateModal || saving || isLeaving || isOffline,
    onFrameError: (message) => {
      Alert.alert(
        "Camera not supported",
        "This device's camera produced an unexpected image format, so your face can't be captured reliably. Please contact support.\n\n" +
          message,
      );
    },
    samplesPerPose: SAMPLES_PER_POSE,
    onSampleProgress: (pose, collected, total) => {
      setSampleProgress({ pose, collected, total });
    },
    onSampleRejected: (reason) => {
      setQualityHint(QUALITY_HINTS[reason] ?? "Hold still");
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      hintTimerRef.current = setTimeout(() => setQualityHint(null), 1500);
    },
    onFaceNotReady: (reason) => {
      setQualityHint(QUALITY_HINTS[reason] ?? "Hold still");
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      hintTimerRef.current = setTimeout(() => setQualityHint(null), 1500);
    },
    onFaceOutsideOval: () => {
      setOutsideOval(true);
      if (outsideTimerRef.current) clearTimeout(outsideTimerRef.current);
      outsideTimerRef.current = setTimeout(() => setOutsideOval(false), 400);
    },
    onPoseChange: (pose) => {
      setDetectedPose(pose);
      if (pose === "none") setDetectedYaw(0);
      else setDetectedYaw(poseMidYaw(pose));
    },
    onCaptured: (embedding, imageBase64) => {
      setSampleProgress(null);
      setQualityHint(null);
      const now = Date.now();
      if (now - lastCaptureAtRef.current < CAPTURE_COOLDOWN_MS) return;
      lastCaptureAtRef.current = now;

      const pose = POSE_STEPS[stepIndex]?.pose;
      if (!pose) return;

      const nextCaptured: Partial<Record<FacePose, CapturedPose>> = {
        ...captured,
        [pose]: { embedding, image: imageBase64 },
      };

      setCaptured(nextCaptured);
      setDetectedPose("none");
      setDetectedYaw(0);
      Vibration.vibrate(80);
      setStepIndex((i) => i + 1);
    },
  });

  /* ---------------------- persist helpers ---------------------- */

  const persistFaceAndAcknowledgeAfterOverwrite = useCallback(
    async () => {
    setSaveProgress("Finalizing…");
    setNeedsFaceRegistration(false);

    if (user?.user_id) {
      AsyncStorage.setItem(
        `@device_face_registered_${user.user_id}`,
        "true",
      ).catch(() => {});
    }

    Vibration.vibrate([0, 120, 80, 160]);

    Alert.alert(
      "Registration Complete",
      "Face registered. You can now time in and out.",
      [
        {
          text: "Continue",
          onPress: () => leaveTo(() => router.replace("/dashboard")),
        },
      ],
    );
    },
    [user, setNeedsFaceRegistration, leaveTo],
  );

  /* ---------------------- autosave ---------------------- */

  const persistFaceAndAcknowledge = useCallback(async () => {
    const { front, left, right } = captured;
    if (!front || !left || !right) return;

    // Hard stop: re-check the connection right now (the hook value can lag).
    // Nothing is saved or queued while offline.
    const net = await NetInfo.fetch();
    if (net.isConnected === false || net.isInternetReachable === false) {
      Alert.alert(
        "No internet connection",
        "Face registration can't be done offline. Please connect to the internet, then tap Retry.",
      );
      return;
    }

    setSaving(true);
    setSaveProgress("Checking existing registrations…");

    const personId = String(user?.user_id ?? `local-${Date.now()}`);
    const displayName =
      `${user?.firstname || ""} ${user?.lastname || ""}`.trim() || "Enforcer";

    // Registration is ONLINE-ONLY. The server is the single source of truth
    // for "is this face already registered to another account", so if we
    // can't reach it we stop here. Nothing is saved on the phone and nothing
    // is queued; the user taps Retry once they have a connection.
    const stopWithError = (err: any, what: string) => {
      setSaving(false);
      setSaveProgress(null);
      const offline = !err?.response;
      Alert.alert(
        offline ? "Internet connection required" : "Registration failed",
        offline
          ? `Face registration needs an internet connection so your face can be checked against existing accounts. Please connect and tap Retry.\n\n(${what})`
          : `The server could not complete your registration (${err?.response?.status ?? "error"}). Please tap Retry, or contact an administrator if it keeps happening.`,
      );
    };

    const showDuplicate = (body: any) => {
      setSaving(false);
      setSaveProgress(null);
      setDuplicate({
        personId: String(body?.matched?.user_id ?? "server"),
        name: body?.matched?.name ?? null,
        similarity:
          body?.matched?.similarity != null
            ? Number(body.matched.similarity)
            : null,
        matchedPose: (body?.matched?.pose as FacePose) ?? null,
        isHardMatch: true,
      });
      setShowDuplicateModal(true);
    };

    try {
      const deviceId = await getDeviceId();

      /* 1. Duplicate pre-check (required) */
      try {
        const dupRes = await checkFaceDuplicate({
          front_encoding: Array.from(front.embedding),
          left_encoding: Array.from(left.embedding),
          right_encoding: Array.from(right.embedding),
          device_id: deviceId,
        });
        logDuplicateScores(
          "check",
          dupRes.data?.review ? "review" : "ok",
          dupRes.data,
        );
      } catch (checkErr: any) {
        const body = checkErr?.response?.data;
        if (
          checkErr?.response?.status === 409 &&
          body?.code === "FACE_DUPLICATE"
        ) {
          logDuplicateScores("check", "blocked", body);
          showDuplicate(body);
          return;
        }
        stopWithError(checkErr, "duplicate check");
        return;
      }

      /* 2. Save locally, then upload (required) */
      const hadLocalBefore = getFaceCount(personId) > 0;
      const rollbackLocal = () => {
        if (hadLocalBefore) return;
        try {
          deletePerson(personId);
        } catch (rollbackErr) {
          console.warn("[FaceReg] local rollback failed:", rollbackErr);
        }
      };

      registerFaceAngles(personId, displayName, {
        front: front.embedding,
        left: left.embedding,
        right: right.embedding,
      });

      setSaveProgress("Uploading to server…");
      try {
        await uploadFaceRegistration({
          front_encoding: Array.from(front.embedding),
          left_encoding: Array.from(left.embedding),
          right_encoding: Array.from(right.embedding),
          front_image: front.image,
          left_image: left.image,
          right_image: right.image,
          device_id: deviceId,
          app_version: APP_VERSION,
          model_version: MODEL_VERSION,
        });
      } catch (err: any) {
        const status = err?.response?.status;
        const body = err?.response?.data;
        rollbackLocal();

        if (status === 409 && body?.code === "FACE_DUPLICATE") {
          logDuplicateScores("upload", "blocked", body);
          clearPendingFaceUpload(personId).catch(() => {});
          showDuplicate(body);
          return;
        }

        if (status === 409 && body?.code === "FACE_ALREADY_REGISTERED") {
          setSaving(false);
          setSaveProgress(null);
          Alert.alert(
            "Face Already Registered",
            "Your account already has a face registration. Only one face registration is allowed. Please contact an administrator if you need to reset it.",
            [
              {
                text: "OK",
                onPress: () => leaveTo(() => router.replace("/dashboard")),
              },
            ],
          );
          return;
        }

        stopWithError(err, "upload");
        return;
      }

      clearPendingFaceUpload(personId).catch(() => {});
      try {
        await refreshUser();
      } catch (refreshErr) {
        // The upload succeeded; a failed refresh must not undo it.
        console.warn("[FaceReg] refreshUser failed:", refreshErr);
      }

      await persistFaceAndAcknowledgeAfterOverwrite();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save face.";
      Alert.alert("Error", msg);
      setSaving(false);
      setSaveProgress(null);
    }
  }, [
    captured,
    user,
    persistFaceAndAcknowledgeAfterOverwrite,
    refreshUser,
    leaveTo,
  ]);

  useEffect(() => {
    if (!allCaptured) return;
    if (autoSaveFiredRef.current) return;
    autoSaveFiredRef.current = true;

    const t = setTimeout(() => {
      persistFaceAndAcknowledge();
    }, 350);
    return () => clearTimeout(t);
  }, [allCaptured, persistFaceAndAcknowledge]);

  /* ---------------------- secondary actions ---------------------- */

  const handleRetake = useCallback(() => {
    const prevIndex = Math.max(0, stepIndex - 1);
    const prevPose = POSE_STEPS[prevIndex]?.pose;
    setStepIndex(prevIndex);
    if (prevPose) {
      setCaptured((c) => {
        const next = { ...c };
        delete next[prevPose];
        return next;
      });
    }
    setSampleProgress(null);
    setQualityHint(null);
    autoSaveFiredRef.current = false;
  }, [stepIndex]);

  const handleStartOver = useCallback(() => {
    setStepIndex(0);
    setCaptured({});
    setSampleProgress(null);
    setQualityHint(null);
    lastCaptureAtRef.current = 0;
    autoSaveFiredRef.current = false;
    setSaveProgress(null);
    setSaving(false);
    setDuplicate(null);
    setShowDuplicateModal(false);
  }, []);

  /* ---------------------- duplicate alert ---------------------- */

  const handleCancelDuplicate = useCallback(() => {
    setShowDuplicateModal(false);
    setDuplicate(null);
    handleStartOver();
  }, [handleStartOver]);

  /* ---------------------- derived UI state ---------------------- */

  const faceDetected = detectedPose !== "none";
  const poseMatches = !allCaptured && detectedPose === currentStep?.pose;

  const ovalState: "idle" | "detected" | "matched" | "outside" = outsideOval
    ? "outside"
    : poseMatches
      ? "matched"
      : faceDetected
        ? "detected"
        : "idle";

  const ovalBorderColor =
    ovalState === "outside"
      ? "#E5483A"
      : ovalState === "matched"
        ? "#1E8449"
        : ovalState === "detected"
          ? "#F0B429"
          : "rgba(255,255,255,0.35)";

  const statusText = useMemo(() => {
    if (isOffline) return "No internet. Registration paused";
    if (allCaptured) return "All angles captured";
    if (saving) return saveProgress ?? "Saving…";
    if (qualityHint) return qualityHint;
    if (outsideOval) return "Center your face inside the oval";

    const progress =
      sampleProgress && sampleProgress.pose === currentStep?.pose
        ? ` (${sampleProgress.collected}/${sampleProgress.total})`
        : "";
    if (poseMatches) return `Hold still…${progress}`;
    if (progress) return `${currentStep!.instruction}${progress}`;
    if (faceDetected) return currentStep!.instruction;
    return "Position your face inside the oval";
  }, [
    isOffline,
    allCaptured,
    saving,
    saveProgress,
    qualityHint,
    outsideOval,
    sampleProgress,
    poseMatches,
    faceDetected,
    currentStep,
  ]);

  // Fresh arrays every render make the camera reconfigure its session each
  // time state changes, which is a major source of lag and crashes.
  const cameraOutputs = useMemo(() => [frameOutput], [frameOutput]);
  const cameraConstraints = useMemo(() => [{ fps: 10 }], []);
  const handleSessionConfigSelected = useCallback(
    () => setIsCameraActive(true),
    [],
  );

  /* ---------------------- EARLY RETURNS ---------------------- */

  // ── REGISTER-ONCE GUARD ──
  // User already has a face registered — block immediately.
  if (alreadyRegistered) {
    return (
      <View style={styles.center}>
        <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
        <View style={styles.blockedIcon}>
          <Ionicons name="shield-checkmark" size={48} color="#1E8449" />
        </View>
        <Text style={styles.blockedTitle}>Face Already Registered</Text>
        <Text style={styles.blockedText}>
          Your account already has a face registration.{" "}
          Only one face registration is allowed per account.
        </Text>
        <Text style={styles.blockedHint}>
          If you need to update your face, please contact an administrator.
        </Text>
        <Pressable
          style={styles.blockedButton}
          onPress={() => router.replace("/dashboard")}
        >
          <Text style={styles.blockedButtonText}>Back to Dashboard</Text>
        </Pressable>
      </View>
    );
  }

  if (!hasPermission) {
    return (
      <View style={styles.center}>
        <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
        <Ionicons name="camera-outline" size={56} color="#16233F" />
        <Text style={styles.centerText}>
          {permissionDenied
            ? "Camera permission was denied."
            : "Requesting camera permission…"}
        </Text>
        {permissionDenied ? (
          <Pressable
            style={styles.settingsButton}
            onPress={() => Linking.openSettings()}
          >
            <Text style={styles.settingsButtonText}>Open Settings</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  if (!device) {
    return (
      <View style={styles.center}>
        <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />
        <Text style={styles.centerText}>No camera found</Text>
      </View>
    );
  }

  /* ---------------------- render ---------------------- */

  return (
    <View style={styles.container}>
      <StatusBar style="dark" backgroundColor="#F5F6F8" translucent={false} />

      <View style={styles.header}>
        <View style={styles.headerTitleWrap}>
          <Text style={styles.eyebrow}>RTMO</Text>
          <Text style={styles.headerTitle}>Face Registration</Text>
          <Text style={styles.headerSubtitle}>
            Capture three angles of your face
          </Text>
        </View>
        <Pressable
          onPress={() => leaveTo(() => router.back())}
          style={styles.closeButton}
          hitSlop={10}
          accessibilityLabel="Cancel registration"
        >
          <Ionicons name="close" size={20} color="#fff" />
        </Pressable>
      </View>

      {isOffline ? (
        <View style={styles.offlineBanner}>
          <Ionicons name="cloud-offline" size={18} color="#fff" />
          <Text style={styles.offlineBannerText}>
            You're offline. Face registration can't continue without internet.
          </Text>
        </View>
      ) : null}

      <View style={styles.cameraCard} onLayout={handleCardLayout}>
        <CameraView
          device={device}
          isActive={isCameraActive && !isLeaving && !isOffline}
          onSessionConfigSelected={handleSessionConfigSelected}
          outputs={cameraOutputs}
          constraints={cameraConstraints}
        />

        <View style={styles.ovalArea} pointerEvents="none">
          <Animated.View
            style={[
              styles.oval,
              {
                borderColor: ovalBorderColor,
                transform: [{ scale: poseMatches ? pulseAnim : 1 }],
              },
            ]}
          >
            <Ionicons
              name="person-outline"
              size={80}
              color={`${ovalBorderColor}40`}
            />
          </Animated.View>

          {!allCaptured ? (
            <YawMeter yaw={detectedYaw} targetRange={currentStep!.yawRange} />
          ) : null}
        </View>

        <View style={styles.statusBanner} pointerEvents="none">
          <View
            style={[
              styles.statusDot,
              {
                backgroundColor:
                  ovalState === "outside"
                    ? "#E5483A"
                    : ovalState === "matched"
                      ? "#7BC79E"
                      : ovalState === "detected"
                        ? "#F0B429"
                        : "#94A3B8",
              },
            ]}
          />
          <Text style={styles.statusText}>{statusText}</Text>
        </View>
      </View>

      <View style={[styles.bottomArea, { paddingBottom: insets.bottom + 16 }]}>
        <PoseProgress
          steps={POSE_STEPS}
          captured={captured}
          currentIndex={stepIndex}
        />

        {__DEV__ ? <DevCropPreview captured={captured} /> : null}

        {(stepIndex > 0 && !allCaptured) || (allCaptured && !saving) ? (
          <View style={styles.actionRow}>
            {stepIndex > 0 && !allCaptured ? (
              <Pressable
                onPress={handleRetake}
                style={[styles.btn, styles.btnSecondary]}
                disabled={saving}
              >
                <Ionicons name="arrow-undo" size={16} color="#16233F" />
                <Text style={styles.btnText}>Retake</Text>
              </Pressable>
            ) : null}

            {allCaptured && !saving && !showDuplicateModal ? (
              <Pressable
                onPress={persistFaceAndAcknowledge}
                disabled={isOffline}
                style={[
                  styles.btn,
                  styles.btnSecondary,
                  isOffline && styles.btnDisabled,
                ]}
              >
                <Ionicons name="cloud-upload" size={16} color="#16233F" />
                <Text style={styles.btnText}>Retry</Text>
              </Pressable>
            ) : null}

            {allCaptured && !saving && !showDuplicateModal ? (
              <Pressable
                onPress={handleStartOver}
                style={[styles.btn, styles.btnSecondary]}
              >
                <Ionicons name="refresh" size={16} color="#16233F" />
                <Text style={styles.btnText}>Start over</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Duplicate modal (alert-style, no takeover) */}
      <Modal
        visible={showDuplicateModal}
        transparent
        animationType="fade"
        presentationStyle="overFullScreen"
        onRequestClose={handleCancelDuplicate}
      >
        <View style={styles.dupModalOverlay}>
          <View style={styles.dupModalCard}>
            <View style={styles.dupIconWrap}>
              <Ionicons name="alert-circle" size={34} color="#C2321F" />
            </View>

            <Text style={styles.dupTitle}>Face Already Registered</Text>

            {duplicate?.name ? (
              <Text style={styles.dupBody}>
                This face matches{" "}
                <Text style={styles.dupName}>{duplicate.name}</Text>
                {duplicate.similarity != null
                  ? ` (${(duplicate.similarity * 100).toFixed(1)}% match)`
                  : ""}{" "}
                who is already registered.
              </Text>
            ) : (
              <Text style={styles.dupBody}>
                This face is already registered to another account.
              </Text>
            )}

            <Text style={styles.dupHint}>
              If you believe this is an error, please contact an administrator.
              Only an administrator can reset or transfer a registered face.
            </Text>

            <View style={styles.dupActions}>
              <TouchableOpacity
                style={[styles.dupBtn, styles.dupCancelBtn]}
                onPress={handleCancelDuplicate}
              >
                <Text style={styles.dupCancelText}>OK</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

/* ------------------------------------------------------------------ */
/* Yaw meter                                                           */
/* ------------------------------------------------------------------ */

interface YawMeterProps {
  yaw: number;
  targetRange: [number, number];
}

const YawMeter: React.FC<YawMeterProps> = ({ yaw, targetRange }) => {
  const clamp = (v: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, v));
  const toFrac = (deg: number) => clamp((deg + 60) / 120, 0, 1);
  const inBand = yaw >= targetRange[0] && yaw <= targetRange[1];
  const bandLeft = toFrac(targetRange[0]);
  const bandRight = toFrac(targetRange[1]);
  const indicatorLeft = toFrac(yaw);

  return (
    <View style={styles.meterWrapper}>
      <View style={styles.meterTrack}>
        <View
          style={[
            styles.meterBand,
            {
              left: `${bandLeft * 100}%`,
              width: `${(bandRight - bandLeft) * 100}%`,
            },
          ]}
        />
        <View
          style={[
            styles.meterIndicator,
            {
              left: `${indicatorLeft * 100}%`,
              backgroundColor: inBand ? "#7BC79E" : "#F0B429",
            },
          ]}
        />
      </View>
      <Text style={styles.meterLabel}>
        {inBand ? "In range" : "Turn further"}
      </Text>
    </View>
  );
};

/* ------------------------------------------------------------------ */
/* Pose progress                                                       */
/* ------------------------------------------------------------------ */

/* Dev builds only: the exact crops the model sees (faces must be upright). */
const DevCropPreview: React.FC<{
  captured: Partial<Record<FacePose, CapturedPose>>;
}> = ({ captured }) => {
  const poses = (["front", "left", "right"] as FacePose[]).filter(
    (p) => captured[p] != null,
  );
  if (poses.length === 0) return null;
  return (
    <View style={styles.devPreviewRow}>
      {poses.map((p) => {
        const img = captured[p]!.image;
        const mime = img.startsWith("/9j/") ? "jpeg" : "png";
        return (
          <View key={p} style={styles.devPreviewItem}>
            <Image
              source={{ uri: `data:image/${mime};base64,${img}` }}
              style={styles.devPreviewImg}
            />
            <Text style={styles.devPreviewLabel}>{p}</Text>
          </View>
        );
      })}
    </View>
  );
};

interface PoseProgressProps {
  steps: PoseStep[];
  captured: Partial<Record<FacePose, CapturedPose>>;
  currentIndex: number;
}

const PoseProgress: React.FC<PoseProgressProps> = ({
  steps,
  captured,
  currentIndex,
}) => (
  <View style={styles.progressRow}>
    {steps.map((step, i) => {
      const done = captured[step.pose] != null;
      const active = i === currentIndex && !done;
      return (
        <View key={step.pose} style={styles.progressItem}>
          <View
            style={[
              styles.progressCircle,
              done && styles.progressCircleDone,
              active && styles.progressCircleActive,
            ]}
          >
            {done ? (
              <Ionicons name="checkmark" size={18} color="#fff" />
            ) : (
              <Text
                style={[
                  styles.progressNumber,
                  active && styles.progressNumberActive,
                ]}
              >
                {i + 1}
              </Text>
            )}
          </View>
          <Text
            style={[
              styles.progressLabel,
              active && styles.progressLabelActive,
            ]}
          >
            {step.label}
          </Text>
        </View>
      );
    })}
  </View>
);

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F5F6F8" },
  center: {
    flex: 1,
    backgroundColor: "#F5F6F8",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  centerText: {
    color: "#16233F",
    textAlign: "center",
    fontSize: 15,
    maxWidth: 280,
  },
  settingsButton: {
    marginTop: 8,
    backgroundColor: "#16233F",
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 24,
  },
  settingsButtonText: { color: "#fff", fontWeight: "600" },

  /* Blocked state */
  blockedIcon: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: "#E5F2EA",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  blockedTitle: {
    fontSize: 22,
    fontWeight: "800",
    color: "#16233F",
    textAlign: "center",
    marginTop: 8,
  },
  blockedText: {
    fontSize: 14,
    color: "#64748B",
    textAlign: "center",
    lineHeight: 20,
    maxWidth: 300,
  },
  blockedHint: {
    fontSize: 12,
    color: "#94A3B8",
    textAlign: "center",
    maxWidth: 300,
    marginTop: 4,
  },
  blockedButton: {
    marginTop: 20,
    backgroundColor: "#16233F",
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 28,
  },
  blockedButtonText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "700",
  },

  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingTop: 20,
    paddingHorizontal: 20,
    paddingBottom: 52,
    backgroundColor: "#16233F",
    borderBottomLeftRadius: 28,
    borderBottomRightRadius: 28,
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
  closeButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(255,255,255,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },

  cameraCard: {
    flex: 1,
    marginTop: -32,
    marginHorizontal: 16,
    borderRadius: 24,
    overflow: "hidden",
    backgroundColor: "#000",
    shadowColor: "#16233F",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 12,
    elevation: 4,
  },

  ovalArea: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: 44,
  },
  oval: {
    width: OVAL_W,
    height: OVAL_H,
    borderRadius: OVAL_W / 2,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.03)",
  },

  meterWrapper: { marginTop: 18, width: OVAL_W, alignItems: "center" },
  meterTrack: {
    width: "100%",
    height: 6,
    borderRadius: 3,
    backgroundColor: "rgba(255,255,255,0.15)",
    overflow: "visible",
    position: "relative",
  },
  meterBand: {
    position: "absolute",
    top: 0,
    bottom: 0,
    backgroundColor: "rgba(123,199,158,0.45)",
    borderRadius: 3,
  },
  meterIndicator: {
    position: "absolute",
    top: -4,
    width: 14,
    height: 14,
    borderRadius: 7,
    marginLeft: -7,
    borderWidth: 2,
    borderColor: "#fff",
  },
  meterLabel: {
    marginTop: 10,
    color: "rgba(255,255,255,0.75)",
    fontSize: 12,
    letterSpacing: 0.4,
  },

  statusBanner: {
    position: "absolute",
    bottom: 14,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 24,
    backgroundColor: "rgba(0,0,0,0.6)",
    gap: 8,
    maxWidth: SCREEN_W * 0.8,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "500",
    flexShrink: 1,
  },

  bottomArea: {
    alignItems: "center",
    paddingHorizontal: 24,
    paddingTop: 16,
    gap: 14,
  },
  actionRow: {
    flexDirection: "row",
    gap: 12,
    justifyContent: "center",
  },

  progressRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    width: "100%",
    maxWidth: 340,
  },
  progressItem: { alignItems: "center", flex: 1 },
  progressCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 2,
    borderColor: "#CBD5E1",
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
  },
  progressCircleActive: {
    borderColor: "#F0B429",
    backgroundColor: "#FBF1DC",
  },
  progressCircleDone: {
    borderColor: "#1E8449",
    backgroundColor: "#1E8449",
  },
  progressNumber: { color: "#94A3B8", fontSize: 15, fontWeight: "700" },
  progressNumberActive: { color: "#92600A" },
  progressLabel: {
    marginTop: 6,
    fontSize: 12,
    color: "#94A3B8",
    fontWeight: "600",
  },
  progressLabelActive: { color: "#16233F" },

  devPreviewRow: { flexDirection: "row", gap: 8, justifyContent: "center" },
  devPreviewItem: { alignItems: "center" },
  devPreviewImg: { width: 56, height: 56, borderRadius: 6 },
  devPreviewLabel: { fontSize: 10, color: "#94A3B8", marginTop: 2 },

  btn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 22,
    borderRadius: 14,
  },
  btnSecondary: { backgroundColor: "#E9ECF2" },
  btnText: { color: "#16233F", fontSize: 14, fontWeight: "600" },
  btnDisabled: { opacity: 0.4 },

  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 44,
    marginHorizontal: 16,
    marginBottom: -32,
    zIndex: 2,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: "#C2321F",
  },
  offlineBannerText: { flex: 1, color: "#fff", fontSize: 13, fontWeight: "600" },

  dupModalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  dupModalCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 24,
    padding: 24,
    width: "100%",
    maxWidth: 380,
    alignItems: "center",
  },
  dupIconWrap: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "#FCE0DD",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  dupTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: "#14171F",
    textAlign: "center",
    marginBottom: 10,
  },
  dupBody: {
    fontSize: 14,
    color: "#3A4153",
    textAlign: "center",
    lineHeight: 20,
  },
  dupName: { fontWeight: "800", color: "#14171F" },
  dupHint: {
    fontSize: 12,
    color: "#5F6779",
    textAlign: "center",
    marginTop: 14,
    lineHeight: 17,
  },
  dupActions: {
    flexDirection: "row",
    gap: 12,
    marginTop: 22,
    width: "100%",
  },
  dupBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
  },
  dupCancelBtn: { backgroundColor: "#E4E7EE" },
  dupCancelText: {
    color: "#14171F",
    fontSize: 14,
    fontWeight: "700",
  },
});

export default FaceRegistrationScreen;