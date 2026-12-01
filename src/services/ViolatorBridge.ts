// rtmo-mobile/src/services/ViolatorBridge.ts
import type { Violator } from "../types/api";

type ViolatorCallback = (violator: Violator) => void;

let callback: ViolatorCallback | null = null;

export function setViolatorCallback(fn: ViolatorCallback): void {
  // 🔧 FIX: warn on overwrite so leaks surface during dev
  if (callback) {
    console.warn(
      "[ViolatorBridge] overwriting an existing callback — a previous " +
        "screen forgot to clear it on unmount.",
    );
  }
  callback = fn;
}

export function clearViolatorCallback(): void {
  callback = null;
}

export function fireViolatorCreated(violator: Violator): void {
  if (callback) {
    const fn = callback;
    callback = null; // one-shot
    fn(violator);
  }
}