// rtmo-mobile/src/screens/RecognizeFaceScreen.tsx
import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Linking,
  Alert,
  ActivityIndicator,
  Dimensions,
  Vibration,
  type LayoutChangeEvent,
} from "react-native";
import {
  Camera,
  useCameraPermission,
} from "react-native-vision-camera";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import { useFaceRecognition } from "../hooks/useFaceRecognition";
import { getFaceCount } from "../db/faceStore";
import type { MatchResult, FacePose } from "../types/face";
import { fireFaceVerify } from "../services/FaceVerifyBridge";
import { useAuth } from "../contexts/AuthContext";
import { useOffline } from "../contexts/OfflineContext";
import { BiometricService } from "../services/BiometricService";
import {
  AttendanceBiometricFailureTracker,
  AUTO_SWITCH_THRESHOLD,
} from "../services/AttendanceBiometricFailureTracker";
import { timeIn, timeOut } from "../api/client";
import { saveImageToFileSystem } from "../services/offlineStorage";
import { insertPendingAttendance } from "../db/queries";

/* ------------------------------------------------------------------ */
/* Props                                                               */
/* ------------------------------------------------------------------ */

interface RecognizeFaceScreenProps {
  returnTo?: string;
  type?: "in" | "out";
  locationStr?: string;
}

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const NAVY = "#16233F";
const YELLOW = "#FFC72C";
const GREEN = "#2FB36B";
const RED = "#E5483A";
const ORANGE = "#F28C28";
const MUTED = "#B4BED4";

const { width: SCREEN_W } = Dimensions.get("window");
const FRAME_W = Math.min(SCREEN_W * 0.68, 280);
const FRAME_H = FRAME_W * 1.22;

// Used only until the oval has been measured on screen.
const OVAL_BOUNDS_FALLBACK = {
  x: 0.5 - FRAME_W / SCREEN_W / 2,
  y: 0.22,
  w: FRAME_W / SCREEN_W,
  h: 0.55,
};

// Gate slightly wider than the drawn oval so a face that is a little
// off-center isn't rejected while the user is settling into position.
const OVAL_GATE_TOLERANCE = 1.15;

/** Seconds the user must hold the pose before the scan starts. */
const HOLD_SECONDS = 3;
const HOLD_MS = HOLD_SECONDS * 1000;

// A pose only passes after this many matches in a row.
const REQUIRED_CONSECUTIVE_MATCHES = 2;
/** A single stray miss between two good frames is forgiven. */
const MISSES_BEFORE_RESET = 2;
/** Two matches within this window confirm a pose. */
const MATCH_CONFIRM_WINDOW_MS = 6000;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MISMATCH_DEBOUNCE_MS = 3000;
const QUALITY_HINT_MS = 1500;

const QUALITY_HINTS: Record<string, string> = {
  too_dark: "Too dark. Face a light source",
  too_bright: "Too bright. Avoid direct light",
  blurry: "Image is blurry. Hold still",
};

/** Each attempt has this long to pass. */
const ATTEMPT_LIMIT_MS = 10_000;
const ATTEMPT_LIMIT_SECONDS = ATTEMPT_LIMIT_MS / 1000;
/** 6 attempts x 10 s = 1 minute of face recognition in total. */
const MAX_ATTEMPTS = 6;

/** Scan interval — throttled for smoothness. See useFaceRecognition. */
const SCAN_INTERVAL_MS = 300;

interface PoseStep {
  pose: FacePose;
  title: string;
  subtitle: string;
  retryTitle: string;
  icon: keyof typeof Ionicons.glyphMap;
}

// FRONT-ONLY. Recognition only considers the front pose.
const ALL_STEPS: PoseStep[] = [
  {
    pose: "front",
    title: "Look straight ahead",
    subtitle: "Keep your face inside the oval",
    retryTitle: "Look straight ahead — we'll retry",
    icon: "person-outline",
  },
];

/* ------------------------------------------------------------------ */
/* Memoised camera                                                     */
/* ------------------------------------------------------------------ */

type CameraViewProps = Pick<
  React.ComponentProps<typeof Camera>,
  "device" | "isActive" | "outputs" | "constraints" | "onSessionConfigSelected"
>;

// Screen state (countdown, hold progress, hints) changes several times a
// second. Memoising keeps those re-renders away from the native camera view.
const CameraView = React.memo(function CameraView(props: CameraViewProps) {
  return <Camera style={StyleSheet.absoluteFill} {...props} />;
});

/* ------------------------------------------------------------------ */
/* Full-screen state helper                                            */
/* ------------------------------------------------------------------ */

const CenterState: React.FC<{
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  message?: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ icon, title, message, actionLabel, onAction }) => (
  <View style={styles.center}>
    <View style={styles.centerIcon}>
      <Ionicons name={icon} size={34} color={YELLOW} />
    </View>
    <Text style={styles.centerTitle}>{title}</Text>
    {message ? <Text style={styles.centerText}>{message}</Text> : null}
    {actionLabel && onAction ? (
      <Pressable style={styles.centerButton} onPress={onAction}>
        <Text style={styles.centerButtonText}>{actionLabel}</Text>
      </Pressable>
    ) : null}
  </View>
);

/* ------------------------------------------------------------------ */
/* Server error → user-facing message                                  */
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
      return (
        "You don't have a schedule today. Only enforcers with a duty schedule can log attendance."
      );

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
      return (
        body.message ||
        "You can't time out before your shift has started."
      );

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
/* Main                                                                */
/* ------------------------------------------------------------------ */

const RecognizeFaceScreen: React.FC<RecognizeFaceScreenProps> = ({
  returnTo,
  type = "in",
  locationStr = "",
}) => {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { isOfflineMode, isOnline, isServerReachable } = useOffline();
  const { hasPermission, requestPermission } = useCameraPermission();

  const [permissionDenied, setPermissionDenied] = useState(false);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Once the flow is over we stop frame processing + the camera BEFORE
  // navigating away, so no frame is mid-flight while the screen tears down.
  const [isFinished, setIsFinished] = useState(false);

  useEffect(() => {
    if (hasPermission) return;
    (async () => {
      const granted = await requestPermission();
      if (!granted) setPermissionDenied(true);
    })();
  }, [hasPermission, requestPermission]);

  const currentUserId =
    user?.user_id != null ? String(user.user_id) : undefined;

  const [noFacesRegistered, setNoFacesRegistered] = useState(false);

  useEffect(() => {
    if (!currentUserId) return;
    const count = getFaceCount(currentUserId);
    setNoFacesRegistered(count === 0);
  }, [currentUserId]);

  // Front-only.
  const steps = useMemo<PoseStep[]>(() => ALL_STEPS, []);
  const currentStep = steps[0];

  const [matches, setMatches] = useState<Record<string, MatchResult>>({});
  const [mismatch, setMismatch] = useState(false);
  const [outsideOval, setOutsideOval] = useState(false);
  const [qualityHint, setQualityHint] = useState<string | null>(null);
  const qualityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outsideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (qualityTimerRef.current) clearTimeout(qualityTimerRef.current);
      if (outsideTimerRef.current) clearTimeout(outsideTimerRef.current);
    },
    [],
  );

  const capturedImageRef = useRef<string | null>(null);

  const hasDispatchedRef = useRef(false);
  const lastMismatchAtRef = useRef(0);
  const consecutiveMatchesRef = useRef(0);
  const missStreakRef = useRef(0);
  const lastMatchAtRef = useRef(0);

  const [layout, setLayout] = useState<{
    container: Rect | null;
    wrap: Rect | null;
    frame: Rect | null;
  }>({ container: null, wrap: null, frame: null });

  const updateLayout = (
    key: "container" | "wrap" | "frame",
    e: LayoutChangeEvent,
  ) => {
    const { x, y, width, height } = e.nativeEvent.layout;
    const next: Rect = { x, y, w: width, h: height };
    setLayout((prev) => {
      const old = prev[key];
      if (
        old &&
        Math.abs(old.x - next.x) < 1 &&
        Math.abs(old.y - next.y) < 1 &&
        Math.abs(old.w - next.w) < 1 &&
        Math.abs(old.h - next.h) < 1
      ) {
        return prev;
      }
      return { ...prev, [key]: next };
    });
  };

  const ovalBounds = useMemo(() => {
    const { container, wrap, frame } = layout;
    if (!container || !wrap || !frame) return OVAL_BOUNDS_FALLBACK;
    const left = wrap.x + frame.x;
    const top = wrap.y + frame.y;
    const cx = (left + frame.w / 2) / container.w;
    const cy = (top + frame.h / 2) / container.h;
    const w = Math.min(1, (frame.w / container.w) * OVAL_GATE_TOLERANCE);
    const h = Math.min(1, (frame.h / container.h) * OVAL_GATE_TOLERANCE);
    return { x: cx - w / 2, y: cy - h / 2, w, h };
  }, [layout]);

  const [failureCount, setFailureCount] = useState(0);
  const [showFailBadge, setShowFailBadge] = useState(false);

  // Attempt tracking — single source of truth.
  const [attemptsUsed, setAttemptsUsed] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(ATTEMPT_LIMIT_SECONDS);
  const attemptsUsedRef = useRef(0);
  const attemptStartedAtRef = useRef(0);
  const attemptTimeoutRef = useRef<() => void>(() => {});
  const lastShownSecondsRef = useRef(ATTEMPT_LIMIT_SECONDS);

  useEffect(() => {
    hasDispatchedRef.current = false;
    lastMismatchAtRef.current = 0;
    capturedImageRef.current = null;
    consecutiveMatchesRef.current = 0;

    (async () => {
      try {
        const count =
          await AttendanceBiometricFailureTracker.getFailureCount();
        setFailureCount(count);
        if (count > 0) setShowFailBadge(true);
      } catch {
        /* ignore */
      }
    })();
  }, []);

  /* ---------------- Submission ---------------- */

  const submitAttendance = async (
    imageBase64: string,
    allMatches: Record<string, MatchResult>,
  ): Promise<void> => {
    if (!locationStr || !locationStr.includes(",")) {
      Alert.alert(
        "Location Required",
        "We couldn't get your GPS location. Turn on Location Services and try again.",
        [{ text: "OK", onPress: () => router.back() }],
        { cancelable: false },
      );
      return;
    }

    const isActuallyOnline =
      isOnline && isServerReachable && !isOfflineMode;

    const sims = Object.values(allMatches).map((m) => m.similarity);
    const confidence = sims.length > 0 ? Math.min(...sims) : 0;

    const enforcerName = user ? `${user.firstname} ${user.lastname}` : "";

    if (isActuallyOnline) {
      try {
        const response =
          type === "in"
            ? await timeIn(imageBase64, locationStr)
            : await timeOut(imageBase64, locationStr);

        if (response?.status === 200 || response?.status === 201) {
          Vibration.vibrate([0, 120, 80, 160]);

          Alert.alert(
            "Success",
            `Attendance (${type === "in" ? "Time In" : "Time Out"}) recorded successfully.`,
            [
              {
                text: "OK",
                onPress: () => router.replace("/attendance"),
              },
            ],
          );
          return;
        }
      } catch (err: any) {
        const status = err?.response?.status;
        const body = err?.response?.data;

        if (status === 422 && body?.code) {
          const msg =
            attendanceBlockMessage(body) ||
            body.message ||
            "Cannot record attendance.";

          setIsPaused(true);
          Alert.alert("Attendance Blocked", msg, [
            {
              text: "OK",
              onPress: () => {
                setIsPaused(false);
                router.replace("/attendance");
              },
            },
          ]);
          return;
        }

        console.warn(
          "[RecognizeFace] server submission failed, going offline:",
          err?.message,
        );
      }
    }

    try {
      const imagePath = await saveImageToFileSystem(imageBase64, type);
      if (!imagePath) {
        throw new Error("Failed to save photo locally");
      }

      await insertPendingAttendance({
        type,
        image_path: imagePath,
        location: locationStr,
        timestamp: new Date().toISOString(),
        enforcer_id: user?.user_id,
        enforcer_name: enforcerName,
        face_verified: 1,
        face_confidence: confidence,
      });

      Vibration.vibrate([0, 120, 80, 160]);

      Alert.alert(
        "Saved Offline",
        `Attendance (${type === "in" ? "Time In" : "Time Out"}) saved to offline database.\n\nSync from the Offline Database screen when you're online.`,
        [
          {
            text: "OK",
            onPress: () => router.replace("/attendance"),
          },
        ],
      );
    } catch (err: any) {
      Alert.alert(
        "Error",
        "Could not save attendance: " + (err?.message || "unknown error"),
      );
    }
  };

  /* ---------------- Final success ---------------- */

  const completeVerification = async (
    finalMatches: Record<string, MatchResult>,
  ): Promise<void> => {
    if (hasDispatchedRef.current) return;
    hasDispatchedRef.current = true;
    setIsFinished(true);

    try {
      await AttendanceBiometricFailureTracker.reset();
    } catch {
      /* ignore */
    }

    Vibration.vibrate([0, 100, 80, 100]);

    const image = capturedImageRef.current;
    const representative =
      finalMatches.front ?? Object.values(finalMatches)[0] ?? null;

    if (returnTo === "Attendance") {
      if (!image) {
        Alert.alert(
          "Error",
          "Verification succeeded but no photo was captured. Please try again.",
          [{ text: "OK", onPress: () => router.back() }],
        );
        return;
      }

      setIsSubmitting(true);
      try {
        await submitAttendance(image, finalMatches);
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (returnTo) {
      fireFaceVerify(representative);
    }
    router.back();
  };

  /* ---------------- Failure tracking ---------------- */

  const recordAttendanceFailure = async (): Promise<void> => {
    try {
      const count = await AttendanceBiometricFailureTracker.recordFailure();
      setFailureCount(count);
      setShowFailBadge(true);

      const shouldFallback =
        await AttendanceBiometricFailureTracker.shouldFallbackToFingerprint(
          count,
        );
      if (!shouldFallback) return;

      setIsPaused(true);

      await AttendanceBiometricFailureTracker.reset();
      setFailureCount(0);

      let fpOk = false;
      try {
        fpOk = await BiometricService.authenticate(
          "Face verification is struggling. Use your fingerprint to continue.",
        );
      } catch (err) {
        console.warn("[RecognizeFace] fingerprint fallback failed:", err);
      }

      if (!fpOk) {
        setIsPaused(false);
        return;
      }

      hasDispatchedRef.current = true;

      setTimeout(() => {
        router.back();
        setTimeout(() => {
          router.push({
            pathname: "/camera-capture",
            params: {
              type,
              locationStr,
              autoCapture: "true",
            },
          });
        }, 150);
      }, 300);
    } catch (err) {
      console.warn("[RecognizeFace] failure tracking failed:", err);
      setIsPaused(false);
    }
  };

  const handleStepMismatch = (): void => {
    setMismatch(true);
    Vibration.vibrate(80);

    if (returnTo === "Attendance") {
      const now = Date.now();
      if (now - lastMismatchAtRef.current > MISMATCH_DEBOUNCE_MS) {
        lastMismatchAtRef.current = now;
        recordAttendanceFailure();
      }
    }

    setTimeout(() => setMismatch(false), 1200);
  };

  /* ---------------- Timed attempts ---------------- */

  const handleFingerprintAfterExhausted = async (): Promise<void> => {
    let ok = false;
    try {
      ok = await BiometricService.authenticate(
        "Face verification failed. Use your fingerprint to continue.",
      );
    } catch (err) {
      console.warn("[RecognizeFace] fingerprint fallback failed:", err);
    }

    if (!ok) {
      router.back();
      return;
    }

    try {
      await AttendanceBiometricFailureTracker.reset();
    } catch {
      /* ignore */
    }

    setTimeout(() => {
      router.back();
      setTimeout(() => {
        router.push({
          pathname: "/camera-capture",
          params: { type, locationStr, autoCapture: "true" },
        });
      }, 150);
    }, 300);
  };

  const handleAttemptsExhausted = (): void => {
    hasDispatchedRef.current = true;
    setIsPaused(true);

    const message =
      `You used all ${MAX_ATTEMPTS} attempts ` +
      `(${(MAX_ATTEMPTS * ATTEMPT_LIMIT_MS) / 1000} seconds).`;

    if (returnTo === "Attendance") {
      Alert.alert(
        "Face verification failed",
        `${message}\n\nUse your fingerprint to continue.`,
        [
          { text: "Close", style: "cancel", onPress: () => router.back() },
          {
            text: "Use fingerprint",
            onPress: () => {
              void handleFingerprintAfterExhausted();
            },
          },
        ],
        { cancelable: false },
      );
      return;
    }

    if (returnTo) fireFaceVerify(null);
    Alert.alert(
      "Face verification failed",
      message,
      [{ text: "OK", onPress: () => router.back() }],
      { cancelable: false },
    );
  };

  const handleAttemptTimeout = (): void => {
    if (hasDispatchedRef.current) return;

    const used = attemptsUsedRef.current + 1;
    attemptsUsedRef.current = used;
    setAttemptsUsed(used);

    consecutiveMatchesRef.current = 0;
    missStreakRef.current = 0;
    capturedImageRef.current = null;
    setMatches({});
    setMismatch(false);

    // Fresh countdown for the next attempt.
    attemptStartedAtRef.current = Date.now();
    lastShownSecondsRef.current = ATTEMPT_LIMIT_SECONDS;
    setSecondsLeft(ATTEMPT_LIMIT_SECONDS);

    Vibration.vibrate(80);

    if (used >= MAX_ATTEMPTS) {
      handleAttemptsExhausted();
      return;
    }
  };
  attemptTimeoutRef.current = handleAttemptTimeout;

  /* ---------------- Face recognition ---------------- */

  const [holdFraction, setHoldFraction] = useState(0);

  const { device, frameOutput, isScanning } = useFaceRecognition({
    mode: "recognize",
    autoScan: true,
    minIntervalMs: SCAN_INTERVAL_MS,
    currentUserId,
    paused: isPaused || isSubmitting || isFinished,
    onFrameError: (message) => {
      Alert.alert(
        "Camera not supported",
        "This device's camera produced an unexpected image format, so your face can't be captured reliably. Please contact support.\n\n" +
          message,
      );
    },
    matchPose: "front",
    shouldEncodeImage: () => !capturedImageRef.current,
    holdMs: HOLD_MS,
    onHoldProgress: setHoldFraction,
    ovalBounds,
    onFaceReset: () => {
      missStreakRef.current = 0;
      setMismatch(false);
    },
    onFaceOutsideOval: () => {
      setOutsideOval(true);
      if (outsideTimerRef.current) clearTimeout(outsideTimerRef.current);
      outsideTimerRef.current = setTimeout(() => setOutsideOval(false), 400);
    },
    onMatch: (result) => {
      if (hasDispatchedRef.current) return;
      if (!currentStep) return;

      if (result) {
        missStreakRef.current = 0;
        const matchedAt = Date.now();
        const sinceLast = matchedAt - lastMatchAtRef.current;
        if (sinceLast > MATCH_CONFIRM_WINDOW_MS) {
          consecutiveMatchesRef.current = 0;
        }
        lastMatchAtRef.current = matchedAt;
        consecutiveMatchesRef.current += 1;
        if (__DEV__) {
          console.log(
            `[REC] front match ` +
              `${consecutiveMatchesRef.current}/${REQUIRED_CONSECUTIVE_MATCHES} ` +
              `(${sinceLast > 1e6 ? "first" : sinceLast + "ms since last"})`,
          );
        }
        if (consecutiveMatchesRef.current < REQUIRED_CONSECUTIVE_MATCHES) {
          return;
        }
        consecutiveMatchesRef.current = 0;
        Vibration.vibrate(60);

        const nextMatches = { ...matches, front: result };
        setMatches(nextMatches);
        setMismatch(false);

        // Front-only: success ends the flow.
        completeVerification(nextMatches);
        return;
      }

      missStreakRef.current += 1;
      if (__DEV__) {
        console.log(
          `[REC] front miss ${missStreakRef.current}/${MISSES_BEFORE_RESET}`,
        );
      }
      if (missStreakRef.current < MISSES_BEFORE_RESET) return;
      missStreakRef.current = 0;
      consecutiveMatchesRef.current = 0;
      handleStepMismatch();
    },
    onNoFaceFound: () => {
      if (hasDispatchedRef.current) return;
    },
    onSampleRejected: (reason) => {
      setQualityHint(QUALITY_HINTS[reason] ?? "Hold still");
      if (qualityTimerRef.current) clearTimeout(qualityTimerRef.current);
      qualityTimerRef.current = setTimeout(
        () => setQualityHint(null),
        QUALITY_HINT_MS,
      );
    },
    onRecognized: (result, imageBase64) => {
      if (!result || !imageBase64) return;
      if (!capturedImageRef.current) {
        capturedImageRef.current = imageBase64;
      }
    },
  });

  const cameraOutputs = useMemo(() => [frameOutput], [frameOutput]);
  // 10 fps is plenty; the recognizer can't keep up with 15 on
  // mid-range devices and the extra frames just starve the UI thread.
  const cameraConstraints = useMemo(() => [{ fps: 10 }], []);
  const handleSessionConfigSelected = useCallback(
    () => setIsCameraActive(true),
    [],
  );

  // Attempt window. Only re-render when the displayed second changes.
  useEffect(() => {
    if (!isCameraActive || isPaused || isSubmitting) return;
    if (noFacesRegistered || steps.length === 0) return;
    if (hasDispatchedRef.current) return;

    attemptStartedAtRef.current = Date.now();
    lastShownSecondsRef.current = ATTEMPT_LIMIT_SECONDS;
    setSecondsLeft(ATTEMPT_LIMIT_SECONDS);

    const id = setInterval(() => {
      if (hasDispatchedRef.current) return;
      const remaining = Math.max(
        0,
        ATTEMPT_LIMIT_MS - (Date.now() - attemptStartedAtRef.current),
      );
      const next = Math.ceil(remaining / 1000);

      if (next !== lastShownSecondsRef.current) {
        lastShownSecondsRef.current = next;
        setSecondsLeft(next);
      }

      if (remaining <= 0) {
        clearInterval(id);
        attemptTimeoutRef.current();
      }
    }, 250);

    return () => clearInterval(id);
  }, [
    isCameraActive,
    isPaused,
    isSubmitting,
    noFacesRegistered,
    steps.length,
    attemptsUsed,
  ]);

  /* ---------------- Camera lifecycle ---------------- */

  const handleClose = (): void => {
    if (!hasDispatchedRef.current) {
      hasDispatchedRef.current = true;
      if (returnTo && returnTo !== "Attendance") {
        fireFaceVerify(null);
      }
    }
    setIsFinished(true);
    setTimeout(() => router.back(), 60);
  };

  /* ---------------- Early returns ---------------- */

  if (!hasPermission) {
    return (
      <CenterState
        icon="camera-outline"
        title={
          permissionDenied
            ? "Camera permission denied"
            : "Requesting camera access"
        }
        message={
          permissionDenied
            ? "Turn on camera access in Settings to verify your face."
            : "Allow camera access when prompted."
        }
        actionLabel={permissionDenied ? "Open Settings" : undefined}
        onAction={permissionDenied ? () => Linking.openSettings() : undefined}
      />
    );
  }

  if (!device) {
    return (
      <CenterState
        icon="videocam-off-outline"
        title="No camera found"
        message="This device doesn't have a camera available."
      />
    );
  }

  if (!currentUserId) {
    return (
      <CenterState
        icon="person-circle-outline"
        title="Sign in required"
        message="Sign in to verify your face."
        actionLabel="Go Back"
        onAction={() => router.back()}
      />
    );
  }

  if (noFacesRegistered) {
    return (
      <CenterState
        icon="person-add-outline"
        title="No faces registered"
        message="Register your face on this device before you can verify."
        actionLabel="Register a Face"
        onAction={() => router.replace("/face-registration")}
      />
    );
  }

  /* ---------------- Derived ---------------- */

  const remainingBeforeSwitch = Math.max(
    0,
    AUTO_SWITCH_THRESHOLD - failureCount,
  );
  const progressPct = Math.min(
    100,
    (failureCount / AUTO_SWITCH_THRESHOLD) * 100,
  );

  const isAttendanceFlow = returnTo === "Attendance";

  const frameColor = outsideOval
    ? RED
    : mismatch
      ? RED
      : isScanning
        ? YELLOW
        : "rgba(255,255,255,0.55)";

  const stepTitle = isSubmitting
    ? "Saving attendance…"
    : outsideOval
      ? "Center your face inside the oval"
      : mismatch
        ? currentStep?.retryTitle ?? currentStep?.title ?? "Try again"
        : currentStep?.title ?? "Verifying…";
  const holding = holdFraction > 0 && holdFraction < 1;
  const stepSubtitle = isSubmitting
    ? "Please hold on"
    : holding && !mismatch && !outsideOval
      ? `Hold still… ${Math.max(1, Math.ceil((1 - holdFraction) * HOLD_SECONDS))}`
      : qualityHint
      ? qualityHint
      : outsideOval
      ? "Move your face into the visible oval to continue"
      : mismatch
        ? "Adjust your head position and hold still"
        : currentStep?.subtitle ?? "Hold still and look at the camera";
  const stepIcon: keyof typeof Ionicons.glyphMap = outsideOval
    ? "scan-outline"
    : currentStep?.icon ?? "person-outline";

  /* ---------------- Render ---------------- */

  return (
    <View
      style={styles.container}
      onLayout={(e) => updateLayout("container", e)}
    >
      <CameraView
        device={device}
        isActive={isCameraActive && !isFinished}
        onSessionConfigSelected={handleSessionConfigSelected}
        outputs={cameraOutputs}
        constraints={cameraConstraints}
      />

      {!isCameraActive ? (
        <View style={styles.initializingOverlay} pointerEvents="none">
          <ActivityIndicator size="large" color={YELLOW} />
          <Text style={styles.initializingText}>Initializing camera…</Text>
        </View>
      ) : null}

      {isPaused || isSubmitting ? (
        <View style={styles.pausedOverlay} pointerEvents="none">
          <View style={styles.pausedCard}>
            <ActivityIndicator size="large" color={NAVY} />
            <Text style={styles.pausedText}>
              {isSubmitting ? "Saving attendance…" : "Please wait…"}
            </Text>
          </View>
        </View>
      ) : null}

      <View style={styles.overlay}>
        <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
          <View style={styles.headerRow}>
            <Pressable
              onPress={handleClose}
              style={styles.closeButton}
              hitSlop={8}
            >
              <Ionicons name="close" size={22} color="#ffffff" />
            </Pressable>

            <Text style={styles.headerTitle}>Face Verification</Text>

            <View style={styles.headerRight}>
              {isAttendanceFlow && showFailBadge ? (
                <View style={styles.headerBadge}>
                  <Text style={styles.headerBadgeText}>
                    {failureCount}/{AUTO_SWITCH_THRESHOLD}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>

          {isAttendanceFlow ? (
            <View style={styles.stepPill}>
              <View style={styles.stepDot}>
                <Text style={styles.stepDotText}>1</Text>
              </View>
              <Text style={styles.stepPillText}>
                Verify your face to continue
              </Text>
            </View>
          ) : null}
        </View>

        <View
          style={styles.frameWrap}
          onLayout={(e) => updateLayout("wrap", e)}
        >
          <View
            onLayout={(e) => updateLayout("frame", e)}
            style={[
              styles.faceFrame,
              {
                width: FRAME_W,
                height: FRAME_H,
                borderRadius: FRAME_W / 2,
                borderColor: frameColor,
              },
            ]}
          />
        </View>

        <View style={[styles.sheet, { paddingBottom: insets.bottom + 22 }]}>
          <View style={styles.statusRow}>
            <View
              style={[
                styles.statusIcon,
                mismatch && styles.statusIconMismatch,
                outsideOval && styles.statusIconMismatch,
                !mismatch && !outsideOval && isScanning && styles.statusIconScanning,
              ]}
            >
              {outsideOval ? (
                <Ionicons name="scan-outline" size={22} color="#ffffff" />
              ) : mismatch ? (
                <Ionicons name="refresh" size={22} color="#ffffff" />
              ) : isScanning || isSubmitting ? (
                <ActivityIndicator size="small" color={YELLOW} />
              ) : (
                <Ionicons name={stepIcon} size={22} color={YELLOW} />
              )}
            </View>
            <View style={styles.statusText}>
              <Text style={styles.statusTitle}>{stepTitle}</Text>
              <Text style={styles.statusDetail}>{stepSubtitle}</Text>
            </View>
          </View>

          <View style={styles.progressRow}>
            <Text style={styles.progressText}>
              Attempt {Math.min(attemptsUsed + 1, MAX_ATTEMPTS)} of{" "}
              {MAX_ATTEMPTS}
              {"  |  "}
              {secondsLeft}s left
            </Text>
          </View>

          {isAttendanceFlow && showFailBadge ? (
            <View style={styles.failTrackerWrap}>
              <View style={styles.failTrackerRow}>
                <Text style={styles.failTrackerLabel}>
                  {failureCount} failed attempt
                  {failureCount === 1 ? "" : "s"}
                </Text>
                <Text style={styles.failTrackerRemaining}>
                  {remainingBeforeSwitch > 0
                    ? `${remainingBeforeSwitch} left`
                    : "Switching…"}
                </Text>
              </View>

              <View style={styles.failTrackerBar}>
                <View
                  style={[
                    styles.failTrackerFill,
                    {
                      width: `${progressPct}%`,
                      backgroundColor:
                        progressPct >= 70
                          ? RED
                          : progressPct >= 40
                            ? ORANGE
                            : YELLOW,
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
};

/* ------------------------------------------------------------------ */
/* Styles                                                              */
/* ------------------------------------------------------------------ */

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: NAVY },

  center: {
    flex: 1,
    backgroundColor: NAVY,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
  },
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
    color: MUTED,
    textAlign: "center",
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 24,
  },
  centerButton: {
    backgroundColor: YELLOW,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 28,
  },
  centerButtonText: { color: NAVY, fontWeight: "800", fontSize: 15 },

  initializingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: NAVY,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
  },
  initializingText: { color: MUTED, fontSize: 14, marginTop: 12 },

  pausedOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(22,35,63,0.6)",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  pausedCard: {
    backgroundColor: "#ffffff",
    borderRadius: 20,
    paddingVertical: 24,
    paddingHorizontal: 32,
    alignItems: "center",
  },
  pausedText: {
    color: NAVY,
    marginTop: 12,
    fontSize: 14,
    fontWeight: "600",
  },

  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "space-between",
  },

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
  headerRight: { width: 40, alignItems: "flex-end" },
  headerBadge: {
    backgroundColor: "rgba(22,35,63,0.8)",
    borderWidth: 1,
    borderColor: YELLOW,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
  },
  headerBadgeText: { color: YELLOW, fontSize: 11, fontWeight: "800" },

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
    backgroundColor: YELLOW,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 8,
  },
  stepDotText: { fontSize: 12, fontWeight: "800", color: NAVY },
  stepPillText: { fontSize: 12, fontWeight: "600", color: "#ffffff" },

  frameWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
  faceFrame: {
    borderWidth: 4,
    backgroundColor: "rgba(255,255,255,0.03)",
  },

  sheet: {
    backgroundColor: "rgba(22,35,63,0.96)",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 22,
    paddingTop: 22,
  },
  statusRow: { flexDirection: "row", alignItems: "center" },
  statusIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "rgba(255,255,255,0.1)",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 14,
  },
  statusIconMismatch: { backgroundColor: RED },
  statusIconScanning: { backgroundColor: "rgba(240,180,41,0.15)" },
  statusText: { flex: 1 },
  statusTitle: { color: "#ffffff", fontSize: 17, fontWeight: "800" },
  statusDetail: { color: MUTED, fontSize: 13, marginTop: 2 },

  progressRow: {
    marginTop: 14,
    alignItems: "center",
  },
  progressText: {
    color: MUTED,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.4,
  },

  failTrackerWrap: {
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.12)",
  },
  failTrackerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
  },
  failTrackerLabel: {
    flex: 1,
    color: YELLOW,
    fontSize: 13,
    fontWeight: "700",
  },
  failTrackerRemaining: {
    color: MUTED,
    fontSize: 12,
    fontWeight: "600",
  },
  failTrackerBar: {
    width: "100%",
    height: 6,
    backgroundColor: "rgba(255,255,255,0.15)",
    borderRadius: 3,
    overflow: "hidden",
  },
  failTrackerFill: { height: "100%", borderRadius: 3 },
});

export default RecognizeFaceScreen;