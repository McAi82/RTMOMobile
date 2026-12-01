// rtmo-mobile/src/services/FaceVerifyBridge.ts
//
// One-shot callback bridge between RecognizeFaceScreen and the screen
// that pushed it (AttendanceScreen). Only ONE caller should exist.
// If you register twice, the last one wins — treat it as a bug.

import type { MatchResult } from "../types/face";

type VerifyCallback = (result: MatchResult | null) => void;

let callback: VerifyCallback | null = null;

export function setFaceVerifyCallback(fn: VerifyCallback): void {
  if (callback) {
    console.warn(
      "[FaceVerifyBridge] overwriting an existing callback — " +
        "only one screen should register this at a time.",
    );
  }
  callback = fn;
}

export function clearFaceVerifyCallback(): void {
  callback = null;
}

export function fireFaceVerify(result: MatchResult | null): void {
  if (!callback) {
    console.warn(
      "[FaceVerifyBridge] fireFaceVerify called with no callback registered",
    );
    return;
  }
  const fn = callback;
  callback = null; // one-shot: consume before invoking
  fn(result);
}