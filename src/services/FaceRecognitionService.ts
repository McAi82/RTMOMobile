// rtmo-mobile/src/services/FaceRecognitionService.ts
//
// Local-only face recognition. No network calls. Uses on-device
// MobileFaceNet via faceStore (SQLite).
//
// Public API kept compatible with the old HTTP-based version so that
// call sites elsewhere (AuthContext, AttendanceScreen, DashboardScreen,
// FaceRegistrationScreen) don't have to change.

import {
  initFaceStore,
  findBestMatch,
  getAllFaces,
  deletePerson,
  deleteFace,
  clearAllFaces as dbClearAll,
  registerFaceAngles,
  getFaceCount,
  getStaleFaceCount,
  overwritePerson,
  FACE_COUNT_UNKNOWN,
  type MatchResult,
} from "../db/faceStore";
import { MODEL_VERSION } from "../ml/modelPath";
import { getMyFaceRegistration } from "../api/client";
import type { FaceRegistrationResult, RegisteredFace } from "../types/face";

export type SyncResult =
  | "synced"
  | "none_on_server"
  | "server_stale"
  | "error";

export type LocalFaceStatus = "ok" | "stale" | "none" | "error";

/** Accepts { front_encoding }, { data: {...} } or { registration: {...} }. */
function pickRegistration(body: any): {
  front: unknown;
  left: unknown;
  right: unknown;
  modelVersion: unknown;
} {
  const r =
    body?.data?.registration ?? body?.registration ?? body?.data ?? body;
  return {
    front: r?.front_encoding,
    left: r?.left_encoding,
    right: r?.right_encoding,
    modelVersion: r?.model_version,
  };
}

/** Encodings may arrive as arrays or as JSON strings. */
function parseEncoding(v: unknown): number[] | undefined {
  if (Array.isArray(v)) return v as number[];
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? (parsed as number[]) : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface RegisteredFaceSummary {
  userId: string;
  confidence: number;
  userData: { name: string };
  registeredAt: number;
}

export interface VerifyEmbeddingResult {
  success: boolean;
  match: boolean;
  confidence: number;
  userId?: string;
  userData?: { name: string } | null;
  message: string;
  matches?: Array<{ user_id: string; confidence: number }>;
}

class FaceRecognitionService {
  private isInitialized = false;
  private _initPromise: Promise<boolean> | null = null;

  /**
   * Idempotent init. Safe to call from anywhere — caching the in-flight
   * promise prevents concurrent screen mounts from racing to create the
   * faces table.
   */
  async ensureInitialized(): Promise<boolean> {
    if (this.isInitialized) return true;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      try {
        initFaceStore();
        this.isInitialized = true;
        return true;
      } finally {
        this._initPromise = null;
      }
    })();

    return this._initPromise;
  }

  async initialize(): Promise<boolean> {
    return this.ensureInitialized();
  }

  /**
   * Verify a live embedding against every locally-registered face.
   * The caller is responsible for producing the embedding — usually via
   * useFaceRecognition's onMatch callback, which calls findBestMatch
   * directly. This method exists for call sites that only have an
   * embedding in hand.
   */
  async verifyEmbedding(
    liveEmbedding: Float32Array,
    userId: string | number,
    threshold = 0.65,
  ): Promise<VerifyEmbeddingResult> {
    await this.ensureInitialized();
    const match: MatchResult | null = findBestMatch(
      liveEmbedding,
      threshold,
      String(userId),
    );

    if (!match) {
      return {
        success: true,
        match: false,
        confidence: 0,
        message: "No match found",
      };
    }

    return {
      success: true,
      match: true,
      confidence: match.similarity,
      userId: match.face.id,
      userData: { name: match.face.name },
      message: `Matched ${match.face.name}`,
      matches: [{ user_id: match.face.id, confidence: match.similarity }],
    };
  }

  /**
   * Register a single embedding. For multi-pose registration, screens
   * should call registerFaceAngles from db/faceStore directly (see
   * FaceRegistrationScreen). This method is retained for parity with the
   * previous service shape, and is used by anything that still calls it.
   */
  async registerFace(
    userId: string | number,
    _imageUri: string,
    userData: { name?: string } = {},
    embedding: Float32Array | null = null,
  ): Promise<FaceRegistrationResult> {
    await this.ensureInitialized();

    if (!embedding) {
      return {
        success: false,
        message:
          "No embedding provided. FaceRecognitionService.registerFace now requires a precomputed embedding from the on-device model (use useFaceRecognition + registerFaceAngles for multi-pose registration).",
      };
    }

    registerFaceAngles(String(userId), userData.name || "Unknown", {
      front: embedding,
    });

    return {
      success: true,
      message: "Registered locally",
      encoding: null,
    };
  }

  getRegisteredFaces(): RegisteredFaceSummary[] {
    const faces: RegisteredFace[] = getAllFaces();
    return faces.map((f) => ({
      userId: f.id,
      confidence: 1,
      userData: { name: f.name },
      registeredAt: f.createdAt,
    }));
  }

  /** Pass the signed-in user's id so other accounts' faces don't count. */
  hasAnyRegisteredFace(userId?: string | number): boolean {
    const n = getFaceCount(userId != null ? String(userId) : undefined);
    return n > 0;
  }

  getRegisteredFaceCount(userId?: string | number): number {
    return getFaceCount(userId != null ? String(userId) : undefined);
  }

  /** Why the device check fails, for diagnostics and UI. */
  getLocalFaceStatus(userId: string | number): LocalFaceStatus {
    const id = String(userId);
    const fresh = getFaceCount(id);
    if (fresh === FACE_COUNT_UNKNOWN) return "error";
    if (fresh > 0) return "ok";
    return getStaleFaceCount(id) > 0 ? "stale" : "none";
  }

  async deleteFaceRegistration(userId: string | number): Promise<boolean> {
    await this.ensureInitialized();
    deletePerson(String(userId));
    return true;
  }

  async deleteSingleFace(id: string): Promise<boolean> {
    await this.ensureInitialized();
    deleteFace(id);
    return true;
  }

  async clearAllFaces(): Promise<boolean> {
    await this.ensureInitialized();
    dbClearAll();
    return true;
  }

  /**
   * Download the signed-in user's own face templates from the server and
   * store them locally, replacing any existing rows for that user.
   *
   * Templates whose model_version differs from this build's MODEL_VERSION
   * (or that carry none) are rejected: they were made by a different crop
   * pipeline and would never match live faces.
   */
  async syncMyFaceFromServer(
    userId: string | number,
    name: string,
  ): Promise<SyncResult> {
    await this.ensureInitialized();
    try {
      const res = await getMyFaceRegistration();
      const { front, left, right, modelVersion } = pickRegistration(res.data);

      const f = parseEncoding(front);
      const l = parseEncoding(left);
      const r = parseEncoding(right);

      if (__DEV__) {
        console.log(
          "[FRS] my-registration keys:",
          Object.keys(res.data ?? {}),
          "front len:",
          f?.length ?? "none",
          "model_version:",
          modelVersion,
        );
      }

      if (!f?.length) return "none_on_server";
      if (Number(modelVersion) !== MODEL_VERSION) return "server_stale";

      const toVec = (a?: number[]) =>
        a?.length ? new Float32Array(a) : undefined;

      overwritePerson(String(userId), name, {
        front: toVec(f),
        left: toVec(l),
        right: toVec(r),
      });
      return "synced";
    } catch (e) {
      console.warn("[FRS] syncMyFaceFromServer failed:", e);
      return "error";
    }
  }

  /** Kept for call-site compatibility; use syncMyFaceFromServer. */
  async syncEncodingsFromServer(): Promise<boolean> {
    return false;
  }
}

export default new FaceRecognitionService();