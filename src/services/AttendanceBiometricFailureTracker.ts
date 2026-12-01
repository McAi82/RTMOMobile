// rtmo-mobile/src/services/AttendanceBiometricFailureTracker.ts
//
// Tracks face-verification failures during time-in / time-out.
//
// Design: fingerprint is a MOMENTARY FALLBACK, not a mode. It only
// fires inline inside RecognizeFaceScreen after AUTO_SWITCH_THRESHOLD
// consecutive mismatches, and it never persists.
//
// There is no "auto switched" flag. There is no persistent preference.
// The only state kept here is the current failure streak, which is
// cleared on any successful attendance.

import AsyncStorage from "@react-native-async-storage/async-storage";

const FAIL_KEY = "attendance_biometric_failure_count";

/** How many consecutive face failures trigger the fingerprint fallback. */
export const AUTO_SWITCH_THRESHOLD = 10;

export const AttendanceBiometricFailureTracker = {
  async getFailureCount(): Promise<number> {
    try {
      const raw = await AsyncStorage.getItem(FAIL_KEY);
      return raw ? parseInt(raw, 10) || 0 : 0;
    } catch {
      return 0;
    }
  },

  /** Wipe the failure streak. */
  async reset(): Promise<void> {
    try {
      await AsyncStorage.removeItem(FAIL_KEY);
    } catch {
      /* ignore */
    }
  },

  async recordFailure(): Promise<number> {
    const current = await this.getFailureCount();
    const next = current + 1;
    try {
      await AsyncStorage.setItem(FAIL_KEY, String(next));
    } catch {
      /* ignore */
    }
    return next;
  },

  /** True when the count has reached the threshold. */
  async shouldFallbackToFingerprint(knownCount?: number): Promise<boolean> {
    const count = knownCount ?? (await this.getFailureCount());
    return count >= AUTO_SWITCH_THRESHOLD;
  },

  /** Debug helper. */
  async clearAll(): Promise<void> {
    try {
      await AsyncStorage.removeItem(FAIL_KEY);
    } catch {
      /* ignore */
    }
  },
};

export default AttendanceBiometricFailureTracker;