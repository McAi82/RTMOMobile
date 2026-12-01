// rtmo-mobile/src/db/faceStore.ts
import * as SQLite from "expo-sqlite";
import { cosineSimilarity, FACE_EMBEDDING_CONFIG } from "../ml/faceEmbedding";
import { MODEL_VERSION } from "../ml/modelPath";
import type { FacePose, MatchResult, RegisteredFace } from "../types/face";
import { getOfflineSetting, setOfflineSetting } from "./queries";

export type { FacePose, MatchResult, RegisteredFace };

const db = SQLite.openDatabaseSync("faces.db");

const EXPECTED_EMBEDDING_LENGTH = FACE_EMBEDDING_CONFIG.embeddingSize;
const ALL_POSES: readonly FacePose[] = ["front", "left", "right"];

/* ------------------------------------------------------------------ */
/* Thresholds                                                          */
/* ------------------------------------------------------------------ */

/**
 * Login thresholds (1:1 against the signed-in user's own templates).
 * PLACEHOLDERS: calibrate with the "[MATCH] pose=... best=..." dev log.
 */
export const POSE_MATCH_THRESHOLDS: Record<FacePose, number> = {
  front: 0.8,
  left: 0.7,
  right: 0.7,
};

/** Fallback for callers that match without a pose. */
export const DEFAULT_MATCH_THRESHOLD = 0.83;
export const DEFAULT_MATCH_MARGIN = 0.03;

/**
 * Duplicate detection is server-side only (POST /api/faces/check-duplicate).
 * Face registration requires an internet connection, so there is no local
 * threshold-based duplicate check.
 */

/** Sentinel returned by getFaceCount() when the SQLite query fails. */
export const FACE_COUNT_UNKNOWN = -1;

/**
 * Offline setting key used to remember that the server-side
 * `users.has_face_registered` flag still needs to be flipped to true.
 */
export const PENDING_FACE_FLAG_KEY = "face_flag_pending_v1";

/* ------------------------------------------------------------------ */
/* Internals                                                           */
/* ------------------------------------------------------------------ */

interface FaceRow {
  id: string;
  user_id: string | null;
  name: string;
  embedding: string;
  created_at: number;
  model_version: number;
}

type CachedFace = RegisteredFace & { userId: string | null };

let cache: CachedFace[] | null = null;

function invalidateCache(): void {
  cache = null;
}

function personKeyOf(id: string): string {
  const idx = id.indexOf(":");
  return idx === -1 ? id : id.slice(0, idx);
}

/** Pose from a row id, or null for legacy single-embedding rows ("front"). */
function poseOf(id: string): FacePose | null {
  const idx = id.indexOf(":");
  if (idx === -1) return null;
  const pose = id.slice(idx + 1);
  return pose === "front" || pose === "left" || pose === "right" ? pose : null;
}

function belongsTo(face: CachedFace, userId: string): boolean {
  return (
    face.userId === userId ||
    face.id === userId ||
    face.id.startsWith(`${userId}:`)
  );
}

const USER_CLAUSE = "(user_id = ? OR id = ? OR substr(id, 1, ?) = ?)";

function userParams(userId: string): (string | number)[] {
  const prefix = `${userId}:`;
  return [userId, userId, prefix.length, prefix];
}

function isUnitVector(v: ArrayLike<number>): boolean {
  let sumSq = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (!Number.isFinite(x)) return false;
    sumSq += x * x;
  }
  return Math.abs(sumSq - 1) < 0.02;
}

function validateLive(live: Float32Array, tag: string): boolean {
  if (live.length !== EXPECTED_EMBEDDING_LENGTH) {
    console.error(
      `[${tag}] live embedding wrong length: ${live.length} ` +
        `(expected ${EXPECTED_EMBEDDING_LENGTH})`,
    );
    return false;
  }
  if (!isUnitVector(live)) {
    console.error(`[${tag}] live embedding is degenerate or not L2-normalised`);
    return false;
  }
  return true;
}

function loadAll(): CachedFace[] {
  if (cache) return cache;
  ensureSchema();

  const rows = db.getAllSync<FaceRow>(
    "SELECT id, user_id, name, embedding, created_at, model_version FROM faces",
  );

  const faces: CachedFace[] = [];
  for (const row of rows) {
    if (row.model_version !== MODEL_VERSION) continue;
    try {
      const parsed = JSON.parse(row.embedding) as number[];
      if (
        !Array.isArray(parsed) ||
        parsed.length !== EXPECTED_EMBEDDING_LENGTH ||
        !isUnitVector(parsed)
      ) {
        console.warn(`[faceStore] skipping invalid embedding row ${row.id}`);
        continue;
      }
      faces.push({
        id: row.id,
        userId: row.user_id,
        name: row.name,
        embedding: new Float32Array(parsed),
        createdAt: row.created_at,
      });
    } catch {
      console.warn(`[faceStore] skipping unreadable embedding row ${row.id}`);
    }
  }
  cache = faces;
  return faces;
}

function insertRow(
  id: string,
  userId: string | null,
  name: string,
  embedding: Float32Array,
  createdAt: number,
): void {
  ensureSchema();
  db.runSync(
    `INSERT OR REPLACE INTO faces
       (id, user_id, name, embedding, created_at, model_version)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      id,
      userId,
      name,
      JSON.stringify(Array.from(embedding)),
      createdAt,
      MODEL_VERSION,
    ],
  );
}

function assertWritable(embedding: Float32Array, label: string): void {
  if (embedding.length !== EXPECTED_EMBEDDING_LENGTH) {
    throw new Error(
      `${label}: embedding length ${embedding.length} !== ${EXPECTED_EMBEDDING_LENGTH}`,
    );
  }
  if (!isUnitVector(embedding)) {
    throw new Error(`${label}: embedding is not a finite unit vector`);
  }
}

function insertPoses(
  personId: string,
  name: string,
  embeddings: Partial<Record<FacePose, Float32Array>>,
): void {
  const poses = ALL_POSES.filter((p) => embeddings[p] != null);
  if (poses.length === 0) {
    throw new Error("registerFaceAngles: no embeddings supplied");
  }
  for (const pose of poses) {
    assertWritable(embeddings[pose]!, `registerFaceAngles(${pose})`);
  }
  const now = Date.now();
  for (const pose of poses) {
    insertRow(`${personId}:${pose}`, personId, name, embeddings[pose]!, now);
  }
}

function deleteRowsFor(personId: string): void {
  const prefix = `${personId}:`;
  db.runSync("DELETE FROM faces WHERE id = ? OR substr(id, 1, ?) = ?", [
    personId,
    prefix.length,
    prefix,
  ]);
}

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

function addColumnIfMissing(ddl: string): void {
  try {
    db.execSync(ddl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/duplicate column/i.test(msg)) throw err;
  }
}

let schemaReady = false;

function ensureSchema(): void {
  if (schemaReady) return;
  initFaceStore();
}

export function initFaceStore(): void {
  db.execSync(`
    CREATE TABLE IF NOT EXISTS faces (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT,
      name TEXT NOT NULL,
      embedding TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      model_version INTEGER NOT NULL DEFAULT 1
    );
  `);
  addColumnIfMissing(`ALTER TABLE faces ADD COLUMN user_id TEXT`);
  addColumnIfMissing(
    `ALTER TABLE faces ADD COLUMN model_version INTEGER NOT NULL DEFAULT 1`,
  );
  db.execSync(`CREATE INDEX IF NOT EXISTS idx_faces_user ON faces(user_id)`);
  schemaReady = true;
  invalidateCache();
}

/* ------------------------------------------------------------------ */
/* Writes                                                              */
/* ------------------------------------------------------------------ */

export function registerFace(
  id: string,
  name: string,
  embedding: Float32Array,
  userId?: string,
): void {
  assertWritable(embedding, "registerFace");
  insertRow(id, userId ?? null, name, embedding, Date.now());
  invalidateCache();
}

export function registerFaceAngles(
  personId: string,
  name: string,
  embeddings: Partial<Record<FacePose, Float32Array>>,
): void {
  try {
    db.withTransactionSync(() => insertPoses(personId, name, embeddings));
  } finally {
    invalidateCache();
  }
}

export function overwritePerson(
  personId: string,
  name: string,
  embeddings: Partial<Record<FacePose, Float32Array>>,
): void {
  try {
    db.withTransactionSync(() => {
      deleteRowsFor(personId);
      insertPoses(personId, name, embeddings);
    });
  } finally {
    invalidateCache();
  }
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export function getAllFaces(userId?: string): RegisteredFace[] {
  const all = loadAll();
  return userId ? all.filter((f) => belongsTo(f, userId)) : all;
}

export function getFaceCount(userId?: string): number {
  try {
    const where = userId
      ? `WHERE model_version = ? AND ${USER_CLAUSE}`
      : "WHERE model_version = ?";
    const params = userId
      ? [MODEL_VERSION, ...userParams(userId)]
      : [MODEL_VERSION];
    const row = db.getFirstSync<{ c: number }>(
      `SELECT COUNT(*) AS c FROM faces ${where}`,
      params,
    );
    return row?.c ?? 0;
  } catch (err) {
    console.warn("[faceStore] getFaceCount query failed:", err);
    return FACE_COUNT_UNKNOWN;
  }
}

export function getStaleFaceCount(userId?: string): number {
  try {
    const where = userId
      ? `WHERE model_version <> ? AND ${USER_CLAUSE}`
      : "WHERE model_version <> ?";
    const params = userId
      ? [MODEL_VERSION, ...userParams(userId)]
      : [MODEL_VERSION];
    const row = db.getFirstSync<{ c: number }>(
      `SELECT COUNT(*) AS c FROM faces ${where}`,
      params,
    );
    return row?.c ?? 0;
  } catch {
    return 0;
  }
}

export function getRegisteredPoses(userId?: string): Set<FacePose> {
  const poses = new Set<FacePose>();
  for (const f of getAllFaces(userId)) {
    poses.add(poseOf(f.id) ?? "front");
  }
  return poses;
}

/* ------------------------------------------------------------------ */
/* Deletes                                                             */
/* ------------------------------------------------------------------ */

export function deleteFace(id: string): void {
  db.runSync("DELETE FROM faces WHERE id = ?", [id]);
  invalidateCache();
}

export function deletePerson(personId: string): void {
  deleteRowsFor(personId);
  invalidateCache();
}

export function clearAllFaces(): void {
  db.runSync("DELETE FROM faces");
  invalidateCache();
}

/* ------------------------------------------------------------------ */
/* Matching                                                            */
/* ------------------------------------------------------------------ */

export function findBestMatch(
  liveEmbedding: Float32Array,
  threshold: number = DEFAULT_MATCH_THRESHOLD,
  userId: string,
  margin: number = DEFAULT_MATCH_MARGIN,
): MatchResult | null {
  if (!userId) {
    console.error("[findBestMatch] userId is required");
    return null;
  }
  if (!validateLive(liveEmbedding, "findBestMatch")) return null;

  const faces = getAllFaces(userId);
  if (faces.length === 0) return null;

  const byPerson = new Map<
    string,
    { face: RegisteredFace; similarity: number }
  >();
  for (const face of faces) {
    const key = personKeyOf(face.id);
    const similarity = cosineSimilarity(liveEmbedding, face.embedding);
    const existing = byPerson.get(key);
    if (!existing || similarity > existing.similarity) {
      byPerson.set(key, { face, similarity });
    }
  }

  const ranked = Array.from(byPerson.values()).sort(
    (a, b) => b.similarity - a.similarity,
  );
  const best = ranked[0];
  const second = ranked[1];

  if (!best || best.similarity < threshold) return null;
  if (second && best.similarity - second.similarity < margin) return null;

  return { face: best.face, similarity: best.similarity };
}

export function findBestMatchForPose(
  liveEmbedding: Float32Array,
  pose: FacePose,
  threshold: number | undefined,
  userId: string,
): MatchResult | null {
  if (!userId) {
    console.error("[findBestMatchForPose] userId is required");
    return null;
  }
  if (!validateLive(liveEmbedding, "findBestMatchForPose")) return null;

  const limit = threshold ?? POSE_MATCH_THRESHOLDS[pose];

  let best: { face: RegisteredFace; similarity: number } | null = null;
  for (const face of getAllFaces(userId)) {
    const storedPose = poseOf(face.id) ?? "front";
    if (storedPose !== pose) continue;

    const similarity = cosineSimilarity(liveEmbedding, face.embedding);
    if (!best || similarity > best.similarity) best = { face, similarity };
  }

  if (__DEV__) {
    console.log(
      `[MATCH] pose=${pose} best=${best ? best.similarity.toFixed(3) : "none"} ` +
        `need>=${limit}`,
    );
  }
  if (!best || best.similarity < limit) return null;
  return { face: best.face, similarity: best.similarity };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function averageEmbeddings(
  embeddings: Float32Array[],
): Float32Array | null {
  const valid = embeddings.filter(
    (e) => e && e.length === EXPECTED_EMBEDDING_LENGTH,
  );
  if (valid.length === 0) return null;

  const out = new Float32Array(EXPECTED_EMBEDDING_LENGTH);
  for (const e of valid) {
    for (let i = 0; i < EXPECTED_EMBEDDING_LENGTH; i++) out[i] += e[i];
  }
  for (let i = 0; i < EXPECTED_EMBEDDING_LENGTH; i++) out[i] /= valid.length;

  let sumSq = 0;
  for (let i = 0; i < EXPECTED_EMBEDDING_LENGTH; i++) sumSq += out[i] * out[i];
  if (!Number.isFinite(sumSq) || sumSq <= 1e-8) return null;

  const norm = Math.sqrt(sumSq);
  for (let i = 0; i < EXPECTED_EMBEDDING_LENGTH; i++) out[i] /= norm;
  return out;
}

/* ------------------------------------------------------------------ */
/* Pending server-flag helpers                                         */
/* ------------------------------------------------------------------ */

export async function markFaceFlagPending(): Promise<void> {
  try {
    await setOfflineSetting(PENDING_FACE_FLAG_KEY, "true");
  } catch (err) {
    console.warn("[faceStore] markFaceFlagPending failed:", err);
  }
}

export async function isFaceFlagPending(): Promise<boolean> {
  try {
    const v = await getOfflineSetting(PENDING_FACE_FLAG_KEY, null);
    return v === "true";
  } catch {
    return false;
  }
}

export async function clearFaceFlagPending(): Promise<void> {
  try {
    await setOfflineSetting(PENDING_FACE_FLAG_KEY, "false");
  } catch (err) {
    console.warn("[faceStore] clearFaceFlagPending failed:", err);
  }
}