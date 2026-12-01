// rtmo-mobile/src/hooks/useFaceRecognition.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { scheduleOnRN } from "react-native-worklets";
import { useSharedValue } from "react-native-reanimated";
import { useCameraDevice, useFrameOutput } from "react-native-vision-camera";
import {
  useFaceDetector,
  type FaceDetectorOptions,
} from "react-native-vision-camera-face-detector";
import { useResizer } from "react-native-vision-camera-resizer";
import * as FileSystem from "expo-file-system/legacy";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";

import {
  preprocess,
  embedFace,
  cosineSimilarity,
  FACE_EMBEDDING_CONFIG,
} from "../ml/faceEmbedding";
import { assessCropQuality, type QualityReason } from "../ml/faceQuality";
import { encodePngRgb } from "../ml/pngEncoder";
import {
  findBestMatch,
  findBestMatchForPose,
  averageEmbeddings,
} from "../db/faceStore";
import { uint8ToBase64, base64ToUint8 } from "../ml/base64";
import {
  cropFaceToUint8,
  extractEyePoints,
  FACE_CROP_CONFIG,
} from "../ml/faceAlignment";
import type { FacePose, MatchResult } from "../types/face";

type Mode = "register" | "recognize";

interface OvalBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface UseFaceRecognitionOptions {
  mode: Mode;
  onCaptured?: (embedding: Float32Array, imageBase64: string) => void;
  onMatch?: (result: MatchResult | null) => void;
  onRecognized?: (result: MatchResult | null, imageBase64: string) => void;
  onNoFaceFound?: () => void;
  minIntervalMs?: number;
  autoScan?: boolean;
  targetPose?: FacePose | null;
  onPoseChange?: (pose: FacePose | "none") => void;
  currentUserId?: string;
  threshold?: number;
  paused?: boolean;
  captureHold?: boolean;
  matchPose?: FacePose | null;
  ovalBounds?: OvalBounds;
  onFaceOutsideOval?: () => void;
  samplesPerPose?: number;
  onSampleProgress?: (
    pose: FacePose,
    collected: number,
    total: number,
  ) => void;
  onSampleRejected?: (reason: QualityReason | "inconsistent") => void;
  /** Register mode: the face is in the right pose but not good enough to capture. */
  onFaceNotReady?: (reason: EnrollmentProblem) => void;
  onFaceReset?: () => void;
  onFrameError?: (message: string) => void;
  shouldEncodeImage?: () => boolean;
  holdMs?: number;
  onHoldProgress?: (fraction: number) => void;
}

interface EnrollSample {
  embedding: Float32Array;
  crop: Uint8Array;
  sharpness: number;
}

const SAMPLE_CONSISTENCY_MIN = 0.6;

// Recognition scans continuously, so it keeps the fast detector.
const RECOGNIZE_DETECTION_OPTIONS: FaceDetectorOptions = {
  performanceMode: "fast",
  runLandmarks: FACE_CROP_CONFIG.useLandmarkAlignment,
  runContours: false,
  runClassifications: false,
  minFaceSize: 0.35,
  trackingEnabled: false,
};

// Registration captures only a few frames, so use the accurate detector:
// steadier yaw/roll/landmarks, plus eye-open probabilities for quality gates.
const REGISTER_DETECTION_OPTIONS: FaceDetectorOptions = {
  performanceMode: "accurate",
  runLandmarks: FACE_CROP_CONFIG.useLandmarkAlignment,
  runContours: false,
  runClassifications: true,
  minFaceSize: 0.35,
  trackingEnabled: false,
};

// 640x480 (was 320x240): the face crop is cut from this buffer, and at
// 320x240 a face is often only ~100px wide before being resampled to 112.
const RESIZE_WIDTH = 640;
const RESIZE_HEIGHT = 480;
const EXPECTED_FRAME_BYTES = RESIZE_WIDTH * RESIZE_HEIGHT * 3;

const FACE_LOST_GRACE_MS = 500;
const FRAME_DIAGONAL = Math.hypot(RESIZE_WIDTH, RESIZE_HEIGHT);
const NEW_FACE_JUMP_PX = FRAME_DIAGONAL * 0.35;
const POSE_DWELL_MS = 350;
const OUTSIDE_RESET_STREAK = 3;
const OFF_POSE_RESET_STREAK = 3;
const yieldToUI = (): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

const BUSY_TIMEOUT_MS = 15000;

/**
 * Minimum idle time after a scan finishes before the next scan starts.
 * Prevents back-to-back embed calls on fast frame rates, which was
 * triggering ANR closures on mid-range devices.
 */
const SCAN_COOLDOWN_MS = 200;

// Yaw ranges per pose (degrees). The side poses used to be 25..60, but
// embeddings of near-profile faces are weak and vary a lot between captures.
// 20..40 is far more repeatable. Used by the registration screen too.
export const POSE_YAW_RANGES: Record<FacePose, [number, number]> = {
  front: [-15, 15],
  left: [20, 40],
  right: [-40, -20],
};
const FRONT_YAW_RANGE = POSE_YAW_RANGES.front;
const LEFT_YAW_RANGE = POSE_YAW_RANGES.left;
const RIGHT_YAW_RANGE = POSE_YAW_RANGES.right;

function getYawAngle(face: { yawAngle?: number; angleY?: number }): number {
  "worklet";
  return face.yawAngle ?? face.angleY ?? 0;
}

/**
 * The face detector reports boxes/landmarks in the UPRIGHT image (what the
 * user sees on screen), but frame.width/height can describe the UNROTATED
 * sensor buffer (landscape, e.g. 640x480) while the screen is portrait.
 * Using them as they are made every crop window land in the wrong place
 * (face in the upper right of the crop, black padding on the left) and
 * skewed the oval gate. The registration/recognition screens are portrait,
 * so the upright frame is the portrait one. Set to false for a landscape UI.
 */
const ASSUME_PORTRAIT_FRAME = true;

function uprightFrameW(w: number, h: number): number {
  "worklet";
  return ASSUME_PORTRAIT_FRAME ? Math.min(w, h) : w;
}

function uprightFrameH(w: number, h: number): number {
  "worklet";
  return ASSUME_PORTRAIT_FRAME ? Math.max(w, h) : h;
}

function classifyPose(yawDeg: number): FacePose | "none" {
  "worklet";
  if (yawDeg >= FRONT_YAW_RANGE[0] && yawDeg <= FRONT_YAW_RANGE[1]) {
    return "front";
  }
  if (yawDeg >= LEFT_YAW_RANGE[0] && yawDeg <= LEFT_YAW_RANGE[1]) {
    return "left";
  }
  if (yawDeg >= RIGHT_YAW_RANGE[0] && yawDeg <= RIGHT_YAW_RANGE[1]) {
    return "right";
  }
  return "none";
}

export type EnrollmentProblem = "eyes_closed" | "head_tilted" | "head_pitched";

const MAX_ENROLL_ROLL_DEG = 15;
const MAX_ENROLL_PITCH_DEG = 15;
const MIN_EYE_OPEN_PROB = 0.4;

/**
 * Is this face good enough to be enrolled? Stored embeddings are the
 * reference for every future comparison, so a closed-eye or tilted capture
 * hurts accuracy for the life of the registration.
 */
function enrollmentProblem(
  face: {
    rollAngle?: number;
    angleZ?: number;
    pitchAngle?: number;
    angleX?: number;
    leftEyeOpenProbability?: number;
    rightEyeOpenProbability?: number;
  },
  pose: FacePose,
): EnrollmentProblem | null {
  "worklet";
  const roll = face.rollAngle ?? face.angleZ ?? 0;
  const pitch = face.pitchAngle ?? face.angleX ?? 0;
  if (Math.abs(roll) > MAX_ENROLL_ROLL_DEG) return "head_tilted";
  if (Math.abs(pitch) > MAX_ENROLL_PITCH_DEG) return "head_pitched";

  // One eye is hidden on a turned head, so only check the front pose.
  if (pose === "front") {
    const l = face.leftEyeOpenProbability;
    const r = face.rightEyeOpenProbability;
    const lClosed = typeof l === "number" && l >= 0 && l < MIN_EYE_OPEN_PROB;
    const rClosed = typeof r === "number" && r >= 0 && r < MIN_EYE_OPEN_PROB;
    if (lClosed || rClosed) return "eyes_closed";
  }
  return null;
}

function faceCenterInsideOval(
  faceBounds: { x: number; y: number; width: number; height: number },
  frameW: number,
  frameH: number,
  oval: OvalBounds,
): boolean {
  "worklet";
  const cx = (faceBounds.x + faceBounds.width / 2) / frameW;
  const cy = (faceBounds.y + faceBounds.height / 2) / frameH;
  return (
    cx >= oval.x &&
    cx <= oval.x + oval.w &&
    cy >= oval.y &&
    cy <= oval.y + oval.h
  );
}

function faceCenterInsideEllipse(
  faceBounds: { x: number; y: number; width: number; height: number },
  frameW: number,
  frameH: number,
  oval: OvalBounds,
  wasInside: boolean,
): boolean {
  "worklet";
  const cx = (faceBounds.x + faceBounds.width / 2) / frameW;
  const cy = (faceBounds.y + faceBounds.height / 2) / frameH;
  const dx = (cx - (oval.x + oval.w / 2)) / (oval.w / 2);
  const dy = (cy - (oval.y + oval.h / 2)) / (oval.h / 2);
  const limit = wasInside ? 1.2 : 1.0;
  return dx * dx + dy * dy <= limit * limit;
}

/* ------------------------------------------------------------------ */
/* RGB → JPEG encoder                                                  */
/* ------------------------------------------------------------------ */

function buildBmpFromRgb(rgb: Uint8Array, side: number): Uint8Array {
  const rowSize = Math.floor((24 * side + 31) / 32) * 4;
  const pixelDataSize = rowSize * side;
  const fileSize = 54 + pixelDataSize;
  const out = new Uint8Array(fileSize);
  const view = new DataView(out.buffer);

  out[0] = 0x42;
  out[1] = 0x4d;
  view.setUint32(2, fileSize, true);
  view.setUint32(6, 0, true);
  view.setUint32(10, 54, true);

  view.setUint32(14, 40, true);
  view.setInt32(18, side, true);
  view.setInt32(22, side, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(30, 0, true);
  view.setUint32(34, pixelDataSize, true);
  view.setInt32(38, 2835, true);
  view.setInt32(42, 2835, true);
  view.setUint32(46, 0, true);
  view.setUint32(50, 0, true);

  let p = 54;
  for (let y = side - 1; y >= 0; y--) {
    for (let x = 0; x < side; x++) {
      const i = (y * side + x) * 3;
      out[p++] = rgb[i + 2];
      out[p++] = rgb[i + 1];
      out[p++] = rgb[i];
    }
    for (let pad = side * 3; pad < rowSize; pad++) out[p++] = 0;
  }

  return out;
}

async function rgbBytesToJpegBase64(
  rgb: Uint8Array,
  side: number,
): Promise<string | null> {
  try {
    if (!FileSystem.cacheDirectory) return null;

    const bmp = buildBmpFromRgb(rgb, side);
    const bmpB64 = uint8ToBase64(bmp);
    const bmpPath = `${FileSystem.cacheDirectory}face_${Date.now()}_${Math.random()
      .toString(36)
      .slice(2, 8)}.bmp`;

    await FileSystem.writeAsStringAsync(bmpPath, bmpB64, {
      encoding: FileSystem.EncodingType.Base64,
    });

    try {
      const jpeg = await manipulateAsync(bmpPath, [], {
        compress: 0.9,
        format: SaveFormat.JPEG,
        base64: true,
      });

      if (!jpeg.base64) return null;
      return jpeg.base64;
    } finally {
      FileSystem.deleteAsync(bmpPath, { idempotent: true }).catch(() => {});
    }
  } catch (err) {
    console.warn("[UFR] rgbBytesToJpegBase64 failed:", err);
    return null;
  }
}

async function encodeFaceImage(rgb: Uint8Array, side: number): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const jpeg = await rgbBytesToJpegBase64(rgb, side);
    if (jpeg && jpeg.startsWith("/9j/")) return jpeg;
  }
  console.warn("[UFR] JPEG conversion failed twice; using PNG fallback");
  return uint8ToBase64(encodePngRgb(rgb, side));
}

/* ------------------------------------------------------------------ */
/* Hook                                                                */
/* ------------------------------------------------------------------ */

export function useFaceRecognition({
  mode,
  onCaptured,
  onMatch,
  onRecognized,
  onNoFaceFound,
  minIntervalMs = 250,
  autoScan = true,
  targetPose = null,
  onPoseChange,
  currentUserId,
  threshold,
  paused = false,
  captureHold = false,
  matchPose = null,
  ovalBounds,
  onFaceOutsideOval,
  samplesPerPose = 1,
  onSampleProgress,
  onSampleRejected,
  onFaceNotReady,
  onFaceReset,
  onFrameError,
  shouldEncodeImage,
  holdMs = 0,
  onHoldProgress,
}: UseFaceRecognitionOptions) {
  const device = useCameraDevice("front");
  const faceDetector = useFaceDetector(
    mode === "register"
      ? REGISTER_DETECTION_OPTIONS
      : RECOGNIZE_DETECTION_OPTIONS,
  );
  const { resizer } = useResizer({
    width: RESIZE_WIDTH,
    height: RESIZE_HEIGHT,
    channelOrder: "rgb",
    dataType: "uint8",
    pixelLayout: "interleaved",
    scaleMode: "contain",
  });

  const onCapturedRef = useRef(onCaptured);
  const onMatchRef = useRef(onMatch);
  const onRecognizedRef = useRef(onRecognized);
  const onNoFaceFoundRef = useRef(onNoFaceFound);
  const onPoseChangeRef = useRef(onPoseChange);
  const onFaceOutsideOvalRef = useRef(onFaceOutsideOval);
  const modeRef = useRef(mode);
  const currentUserIdRef = useRef(currentUserId);
  const thresholdRef = useRef(threshold);
  const matchPoseRef = useRef(matchPose);
  const targetPoseRef = useRef(targetPose);
  const samplesPerPoseRef = useRef(samplesPerPose);
  const onSampleProgressRef = useRef(onSampleProgress);
  const onSampleRejectedRef = useRef(onSampleRejected);
  const onFaceResetRef = useRef(onFaceReset);
  const onFaceNotReadyRef = useRef(onFaceNotReady);
  const onFrameErrorRef = useRef(onFrameError);
  const shouldEncodeImageRef = useRef(shouldEncodeImage);
  const onHoldProgressRef = useRef(onHoldProgress);
  const sampleBucketRef = useRef<{
    pose: FacePose | null;
    items: EnrollSample[];
  }>({ pose: targetPose, items: [] });

  onCapturedRef.current = onCaptured;
  onMatchRef.current = onMatch;
  onRecognizedRef.current = onRecognized;
  onNoFaceFoundRef.current = onNoFaceFound;
  onPoseChangeRef.current = onPoseChange;
  onFaceOutsideOvalRef.current = onFaceOutsideOval;
  modeRef.current = mode;
  currentUserIdRef.current = currentUserId;
  thresholdRef.current = threshold;
  matchPoseRef.current = matchPose;
  targetPoseRef.current = targetPose;
  samplesPerPoseRef.current = samplesPerPose;
  onSampleProgressRef.current = onSampleProgress;
  onSampleRejectedRef.current = onSampleRejected;
  onFaceResetRef.current = onFaceReset;
  onFaceNotReadyRef.current = onFaceNotReady;
  onFrameErrorRef.current = onFrameError;
  shouldEncodeImageRef.current = shouldEncodeImage;
  onHoldProgressRef.current = onHoldProgress;

  useEffect(() => {
    sampleBucketRef.current = { pose: targetPose, items: [] };
  }, [targetPose]);

  const lastRun = useSharedValue(0);
  const lastFaceCenter = useSharedValue<{ x: number; y: number } | null>(null);
  const lastFaceSeenAt = useSharedValue(0);

  const isBusy = useSharedValue(false);
  // Set when the screen unmounts so in-flight frames stop calling into JS
  // (scheduleOnRN during teardown is what hard-crashes libworklets).
  const isDisposed = useSharedValue(false);
  const mountedRef = useRef(true);
  // JS-side single-flight guard: never run two embeddings at once.
  const inFlightRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    isDisposed.value = false;
    return () => {
      mountedRef.current = false;
      isDisposed.value = true;
    };
  }, [isDisposed]);
  const busySince = useSharedValue(0);
  const badFrameReported = useSharedValue(false);
  const manualTriggerRequested = useSharedValue(false);
  const isPaused = useSharedValue(paused);
  useEffect(() => {
    isPaused.value = paused;
  }, [paused, isPaused]);

  const isCaptureHeld = useSharedValue(captureHold);
  useEffect(() => {
    isCaptureHeld.value = captureHold;
  }, [captureHold, isCaptureHeld]);

  const ovalSV = useSharedValue<OvalBounds | null>(ovalBounds ?? null);
  useEffect(() => {
    ovalSV.value = ovalBounds ?? null;
  }, [ovalBounds, ovalSV]);

  const recognizeHoldStart = useSharedValue(0);
  const lastHoldBucket = useSharedValue(-1);
  const insideLatched = useSharedValue(false);
  const outsideStreak = useSharedValue(0);
  const offPoseStreak = useSharedValue(0);
  const lastMatchPose = useSharedValue<FacePose | null>(null);
  const lastTargetPose = useSharedValue<FacePose | null>(null);
  const lastDetectedPose = useSharedValue<FacePose | "none">("none");
  const poseHoldStart = useSharedValue(0);

  const [isScanning, setIsScanning] = useState(false);

  const triggerCapture = useCallback(() => {
    manualTriggerRequested.value = true;
  }, [manualTriggerRequested]);

  const handleEmbedding = useCallback(
    async (faceCropB64: string) => {
      if (!mountedRef.current) {
        isBusy.value = false;
        return;
      }
      if (inFlightRef.current) return;
      inFlightRef.current = true;

      // Set the spinner from the JS side instead of the worklet. This
      // avoids scheduleOnRN calls during worklet teardown, which was
      // crashing libworklets with a null-pointer deref.
      if (modeRef.current === "recognize") {
        setIsScanning((prev) => (prev ? prev : true));
      }
      const t0 = Date.now();
      try {
        if (typeof faceCropB64 !== "string" || faceCropB64.length === 0) {
          throw new Error(
            `[UFR] handleEmbedding received invalid payload: ` +
              `type=${typeof faceCropB64}`,
          );
        }

        const size = FACE_EMBEDDING_CONFIG.inputSize;
        const faceCrop = base64ToUint8(faceCropB64);
        if (faceCrop.length !== size * size * 3) {
          throw new Error(
            `[UFR] decoded faceCrop wrong size: got ${faceCrop.length}, ` +
              `expected ${size * size * 3}`,
          );
        }

        const quality = assessCropQuality(faceCrop, size);
        if (__DEV__) {
          console.log(
            `[UFR] quality brightness=${quality.brightness.toFixed(0)} ` +
              `sharpness=${quality.sharpness.toFixed(1)} ok=${quality.ok}`,
          );
        }
        if (!quality.ok) {
          onSampleRejectedRef.current?.(quality.reason ?? "blurry");
          return;
        }

        await yieldToUI();
        if (!mountedRef.current) return;

        if (modeRef.current === "register") {
          const embedding = await embedFace(preprocess(faceCrop));
          await yieldToUI();
          if (!mountedRef.current) return;
          const pose = targetPoseRef.current;
          const total = pose ? Math.max(1, samplesPerPoseRef.current) : 1;

          let bucket = sampleBucketRef.current;
          if (bucket.pose !== pose) {
            bucket = { pose, items: [] };
            sampleBucketRef.current = bucket;
          }

          if (bucket.items.length > 0) {
            const mean = averageEmbeddings(bucket.items.map((s) => s.embedding));
            const sim = mean ? cosineSimilarity(embedding, mean) : 1;
            if (sim < SAMPLE_CONSISTENCY_MIN) {
              if (bucket.items.length < 2) {
                bucket.items = [];
              } else {
                onSampleRejectedRef.current?.("inconsistent");
                return;
              }
            }
          }

          bucket.items.push({
            embedding,
            crop: faceCrop,
            sharpness: quality.sharpness,
          });
          if (pose) {
            onSampleProgressRef.current?.(pose, bucket.items.length, total);
          }
          if (bucket.items.length < total) return;

          const items = bucket.items;
          sampleBucketRef.current = { pose, items: [] };

          const averaged = averageEmbeddings(items.map((s) => s.embedding));
          if (!averaged) {
            throw new Error("[UFR] could not average enrollment embeddings");
          }
          const sharpest = items.reduce((a, b) =>
            b.sharpness > a.sharpness ? b : a,
          );
          const image = await encodeFaceImage(sharpest.crop, size);
          onCapturedRef.current?.(averaged, image);
          return;
        }

        // ── recognize ──
        const userId = currentUserIdRef.current;
        if (!userId) {
          console.error("[UFR] recognize called without currentUserId");
          return;
        }

        const embedding = await embedFace(preprocess(faceCrop));
        await yieldToUI();
        if (!mountedRef.current) return;
        const requested = matchPoseRef.current;
        const match = requested
          ? findBestMatchForPose(
              embedding,
              requested,
              thresholdRef.current,
              userId,
            )
          : findBestMatch(embedding, thresholdRef.current, userId);

        const wantImage = shouldEncodeImageRef.current?.() ?? true;
        const image =
          match && wantImage ? await encodeFaceImage(faceCrop, size) : "";

        if (!mountedRef.current) return;
        onRecognizedRef.current?.(match, image);
        onMatchRef.current?.(match);
      } catch (err) {
        console.error("[UFR] embedding pipeline FAILED:", err);
        if (err instanceof Error) {
          console.error("[UFR] stack:", err.stack);
        }
      } finally {
        // Cooldown before releasing isBusy so the worklet doesn't
        // immediately re-arm the next scan.
        if (mountedRef.current) {
          await new Promise<void>((r) => setTimeout(r, SCAN_COOLDOWN_MS));
        }
        isBusy.value = false;
        inFlightRef.current = false;
        if (mountedRef.current) {
          setIsScanning((prev) => (prev ? false : prev));
        }
        if (__DEV__) {
          console.log(`[UFR] handleEmbedding done in ${Date.now() - t0}ms`);
        }
      }
    },
    [isBusy],
  );

  const handleBadFrame = useCallback(
    (frameW: number, frameH: number, bufferBytes: number) => {
      const message =
        `Unexpected camera frame: frame ${frameW}x${frameH}, resized buffer ` +
        `${bufferBytes} bytes (expected ${EXPECTED_FRAME_BYTES}).`;
      console.error("[UFR]", message);
      onFrameErrorRef.current?.(message);
    },
    [],
  );

  const handleNoFaceFound = useCallback(() => {
    setIsScanning((prev) => (prev ? false : prev));
    onNoFaceFoundRef.current?.();
  }, []);

  const handlePoseChange = useCallback((pose: FacePose | "none") => {
    onPoseChangeRef.current?.(pose);
  }, []);

  const handleFaceReset = useCallback((reason?: string) => {
    if (__DEV__) console.log("[UFR] face reset:", reason ?? "?");
    if (onFaceResetRef.current) {
      onFaceResetRef.current();
      return;
    }
    if (modeRef.current === "recognize") {
      onMatchRef.current?.(null);
    }
  }, []);

  const handleHoldProgress = useCallback((fraction: number) => {
    onHoldProgressRef.current?.(fraction);
  }, []);

  const handleOutsideOval = useCallback(() => {
    onFaceOutsideOvalRef.current?.();
  }, []);

  const handleFaceNotReady = useCallback((reason: EnrollmentProblem) => {
    onFaceNotReadyRef.current?.(reason);
  }, []);

  const frameOutput = useFrameOutput({
    pixelFormat: "yuv",
    dropFramesWhileBusy: true,
    targetResolution: { width: RESIZE_WIDTH, height: RESIZE_HEIGHT },
    onFrame(frame) {
      "worklet";
      try {
        if (resizer == null) return;
        if (isDisposed.value) return;
        if (isPaused.value) return;
        if (isBusy.value) {
          if (Date.now() - busySince.value < BUSY_TIMEOUT_MS) return;
          isBusy.value = false;
        }

        const oval = ovalSV.value;

        // Upright frame size: the coordinate space of the detector output.
        const frameW = uprightFrameW(frame.width, frame.height);
        const frameH = uprightFrameH(frame.width, frame.height);

        // ── REGISTER mode ──
        if (targetPose != null) {
          if (lastTargetPose.value !== targetPose) {
            lastTargetPose.value = targetPose;
            poseHoldStart.value = 0;
            lastDetectedPose.value = "none";
          }

          const now = Date.now();
          if (now - lastRun.value < minIntervalMs) return;
          lastRun.value = now;

          const faces = faceDetector.detectFaces(frame);

          if (faces.length === 0) {
            poseHoldStart.value = 0;
            if (lastDetectedPose.value !== "none") {
              lastDetectedPose.value = "none";
              scheduleOnRN(handlePoseChange, "none");
            }
            return;
          }

          const face = faces.reduce((a, b) =>
            a.bounds.width * a.bounds.height > b.bounds.width * b.bounds.height
              ? a
              : b,
          );

          // ── OVAL GATE (register) ──
          // Only the front step requires the face to stay centered. During
          // left/right steps the user is *supposed* to move off-center,
          // so the oval gate must not run.
          if (oval && targetPose === "front") {
            const inside = faceCenterInsideOval(
              face.bounds,
              frameW,
              frameH,
              oval,
            );
            if (!inside) {
              poseHoldStart.value = 0;
              if (lastDetectedPose.value !== "none") {
                lastDetectedPose.value = "none";
                scheduleOnRN(handlePoseChange, "none");
              }
              scheduleOnRN(handleOutsideOval);
              return;
            }
          }

          const detected = classifyPose(getYawAngle(face));

          // Right pose but a poor face (eyes closed, tilted, looking up or
          // down): don't start the dwell timer, tell the user why.
          if (detected === targetPose) {
            const problem = enrollmentProblem(face, targetPose);
            if (problem) {
              poseHoldStart.value = 0;
              if (lastDetectedPose.value !== "none") {
                lastDetectedPose.value = "none";
                scheduleOnRN(handlePoseChange, "none");
              }
              scheduleOnRN(handleFaceNotReady, problem);
              return;
            }
          }

          if (detected !== lastDetectedPose.value) {
            lastDetectedPose.value = detected;
            scheduleOnRN(handlePoseChange, detected);
            poseHoldStart.value = detected === targetPose ? now : 0;
          }

          if (detected !== targetPose || poseHoldStart.value === 0) {
            return;
          }

          if (now - poseHoldStart.value < POSE_DWELL_MS) {
            return;
          }

          if (isCaptureHeld.value) {
            return;
          }

          poseHoldStart.value = 0;
          lastDetectedPose.value = "none";

          const resized = resizer.resize(frame);
          let faceCrop: Uint8Array | null = null;
          try {
            const fullBuffer = new Uint8Array(resized.getPixelBuffer());
            if (fullBuffer.length !== EXPECTED_FRAME_BYTES) {
              if (!badFrameReported.value) {
                badFrameReported.value = true;
                scheduleOnRN(
                  handleBadFrame,
                  frame.width,
                  frame.height,
                  fullBuffer.length,
                );
              }
              return;
            }
            faceCrop = cropFaceToUint8(
              fullBuffer,
              RESIZE_WIDTH,
              RESIZE_HEIGHT,
              frameW,
              frameH,
              face.bounds,
              extractEyePoints(face, getYawAngle(face)),
              FACE_EMBEDDING_CONFIG.inputSize,
            );
          } finally {
            resized.dispose();
          }
          if (faceCrop == null) return;

          isBusy.value = true;
          busySince.value = Date.now();
          const faceCropB64 = uint8ToBase64(faceCrop);
          scheduleOnRN(handleEmbedding, faceCropB64);
          return;
        }

        // ── RECOGNIZE mode ──
        if (lastTargetPose.value !== null) {
          lastTargetPose.value = null;
          poseHoldStart.value = 0;
          lastDetectedPose.value = "none";
        }

        if (matchPose !== lastMatchPose.value) {
          lastMatchPose.value = matchPose;
          outsideStreak.value = 0;
          offPoseStreak.value = 0;
          if (recognizeHoldStart.value !== 0) {
            recognizeHoldStart.value = 0;
            scheduleOnRN(handleHoldProgress, 0);
          }
        }

        const manual = manualTriggerRequested.value;
        if (!autoScan && !manual) return;

        const now = Date.now();
        if (autoScan && !manual && now - lastRun.value < minIntervalMs) {
          return;
        }
        lastRun.value = now;

        const graceMs = Math.max(FACE_LOST_GRACE_MS, minIntervalMs * 3);

        const faces = faceDetector.detectFaces(frame);

        if (faces.length === 0) {
          if (manual) {
            manualTriggerRequested.value = false;
            scheduleOnRN(handleNoFaceFound);
            return;
          }

          if (
            lastFaceSeenAt.value !== 0 &&
            now - lastFaceSeenAt.value > graceMs
          ) {
            lastFaceSeenAt.value = 0;
            lastFaceCenter.value = null;
            if (recognizeHoldStart.value !== 0) {
              recognizeHoldStart.value = 0;
              scheduleOnRN(handleHoldProgress, 0);
            }
            scheduleOnRN(handleFaceReset, "face lost");
          }
          return;
        }

        const face = faces.reduce((a, b) =>
          a.bounds.width * a.bounds.height > b.bounds.width * b.bounds.height
            ? a
            : b,
        );

        // ── OVAL GATE (recognize) ──
        // Only the FRONT pose requires the face to stay inside the oval.
        // Left/right steps intentionally move the face off-center, so
        // running the oval gate there would block the pose.
        if (oval && matchPose === "front") {
          const inside = faceCenterInsideEllipse(
            face.bounds,
            frameW,
            frameH,
            oval,
            insideLatched.value,
          );
          insideLatched.value = inside;
          if (!inside) {
            outsideStreak.value += 1;
            if (outsideStreak.value >= OUTSIDE_RESET_STREAK) {
              if (recognizeHoldStart.value !== 0) {
                recognizeHoldStart.value = 0;
                scheduleOnRN(handleHoldProgress, 0);
              }
              lastFaceSeenAt.value = 0;
              lastFaceCenter.value = null;
              scheduleOnRN(handleFaceReset, "outside oval");
              scheduleOnRN(handleOutsideOval);
            }
            return;
          }
          outsideStreak.value = 0;
        }

        if (manual) {
          manualTriggerRequested.value = false;
          lastFaceCenter.value = {
            x: face.bounds.x + face.bounds.width / 2,
            y: face.bounds.y + face.bounds.height / 2,
          };
          lastFaceSeenAt.value = now;
        } else {
          const center = {
            x: face.bounds.x + face.bounds.width / 2,
            y: face.bounds.y + face.bounds.height / 2,
          };

          const prevCenter = lastFaceCenter.value;
          const gapSincePrevFace =
            lastFaceSeenAt.value === 0
              ? Infinity
              : now - lastFaceSeenAt.value;
          const jumped =
            prevCenter != null &&
            Math.hypot(center.x - prevCenter.x, center.y - prevCenter.y) >
              NEW_FACE_JUMP_PX;

          lastFaceCenter.value = center;
          lastFaceSeenAt.value = now;

          if (gapSincePrevFace === Infinity || jumped) {
            if (recognizeHoldStart.value !== 0) {
              recognizeHoldStart.value = 0;
              scheduleOnRN(handleHoldProgress, 0);
            }
            scheduleOnRN(handleFaceReset, jumped ? "face jumped" : "new face");
          }
        }

        if (matchPose != null && !manual) {
          const detectedNow = classifyPose(getYawAngle(face));
          if (detectedNow !== lastDetectedPose.value) {
            lastDetectedPose.value = detectedNow;
            scheduleOnRN(handlePoseChange, detectedNow);
          }
          if (detectedNow !== matchPose) {
            offPoseStreak.value += 1;
            if (
              offPoseStreak.value >= OFF_POSE_RESET_STREAK &&
              recognizeHoldStart.value !== 0
            ) {
              recognizeHoldStart.value = 0;
              scheduleOnRN(handleHoldProgress, 0);
            }
            return;
          }
          offPoseStreak.value = 0;
        }

        if (holdMs > 0 && matchPose != null && !manual) {
          if (recognizeHoldStart.value === 0) {
            recognizeHoldStart.value = now;
            lastHoldBucket.value = -1;
          }
          const held = now - recognizeHoldStart.value;
          const bucket = Math.min(
            Math.floor(held / 500),
            Math.ceil(holdMs / 500),
          );
          if (bucket !== lastHoldBucket.value) {
            lastHoldBucket.value = bucket;
            scheduleOnRN(
              handleHoldProgress,
              Math.max(0.01, Math.min(1, held / holdMs)),
            );
          }
          if (held < holdMs) return;
        }

        const resized = resizer.resize(frame);
        let faceCrop: Uint8Array | null = null;
        try {
          const fullBuffer = new Uint8Array(resized.getPixelBuffer());
          if (fullBuffer.length !== EXPECTED_FRAME_BYTES) {
            if (!badFrameReported.value) {
              badFrameReported.value = true;
              scheduleOnRN(
                handleBadFrame,
                frame.width,
                frame.height,
                fullBuffer.length,
              );
            }
            return;
          }
          faceCrop = cropFaceToUint8(
            fullBuffer,
            RESIZE_WIDTH,
            RESIZE_HEIGHT,
            frameW,
            frameH,
            face.bounds,
            extractEyePoints(face, getYawAngle(face)),
            FACE_EMBEDDING_CONFIG.inputSize,
          );
        } finally {
          resized.dispose();
        }
        if (faceCrop == null) return;

        isBusy.value = true;
        busySince.value = Date.now();
        const faceCropB64 = uint8ToBase64(faceCrop);
        scheduleOnRN(handleEmbedding, faceCropB64);
      } finally {
        frame.dispose();
      }
    },
  });

  return { device, frameOutput, triggerCapture, isScanning };
}