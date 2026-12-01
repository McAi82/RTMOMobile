// src/db/pendingFaceUpload.ts
//
// When the server upload fails at the end of enrollment, the encodings AND
// the face images used to exist only in component state, so a later retry
// had nothing to send. This persists the whole payload to a file in the
// app sandbox until it is uploaded.
//
// The payload is small (3 encodings + 3 112x112 JPEGs). It is deleted as
// soon as the upload succeeds.
import * as FileSystem from "expo-file-system/legacy";
import type { uploadFaceRegistration } from "../api/client";

export type FaceUploadPayload = Parameters<typeof uploadFaceRegistration>[0];

export type RetryResult =
  | "none"
  | "uploaded"
  | "already_registered"
  | "failed";

function pathFor(userId: string): string | null {
  const dir = FileSystem.documentDirectory;
  if (!dir) return null;
  const safe = userId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${dir}pending_face_upload_${safe}.json`;
}

export async function savePendingFaceUpload(
  userId: string,
  payload: FaceUploadPayload,
): Promise<void> {
  const path = pathFor(userId);
  if (!path) return;
  await FileSystem.writeAsStringAsync(path, JSON.stringify(payload));
}

export async function loadPendingFaceUpload(
  userId: string,
): Promise<FaceUploadPayload | null> {
  const path = pathFor(userId);
  if (!path) return null;
  try {
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return null;
    const raw = await FileSystem.readAsStringAsync(path);
    return JSON.parse(raw) as FaceUploadPayload;
  } catch {
    return null;
  }
}

export async function clearPendingFaceUpload(userId: string): Promise<void> {
  const path = pathFor(userId);
  if (!path) return;
  await FileSystem.deleteAsync(path, { idempotent: true });
}

/**
 * Try to upload a saved payload. Call this wherever you currently handle
 * `isFaceFlagPending()` (app start, or when connectivity returns).
 */
export async function retryPendingFaceUpload(
  userId: string,
  upload: (payload: FaceUploadPayload) => Promise<unknown>,
): Promise<RetryResult> {
  const payload = await loadPendingFaceUpload(userId);
  if (!payload) return "none";

  try {
    await upload(payload);
    await clearPendingFaceUpload(userId);
    return "uploaded";
  } catch (err: any) {
    const status = err?.response?.status;
    const code = err?.response?.data?.code;
    if (status === 409 && code === "FACE_ALREADY_REGISTERED") {
      await clearPendingFaceUpload(userId);
      return "already_registered";
    }
    return "failed";
  }
}