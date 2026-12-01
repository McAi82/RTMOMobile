// rtmo-mobile/src/services/BiometricService.ts
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import AsyncStorage from "@react-native-async-storage/async-storage";

const BIOMETRIC_ENABLED_KEY = "biometric_enabled";
const ATTENDANCE_BIOMETRIC_KEY = "attendance_biometric_enabled";
const SECURE_TOKEN_KEY = "rtmo_biometric_token";
const SECURE_EMAIL_KEY = "rtmo_biometric_email";

/**
 * SecureStore options.
 *
 * We deliberately do NOT set `requireAuthentication: true`. Doing so
 * causes SecureStore.setItemAsync() to demand a fresh biometric prompt
 * at write time — and on iOS the biometric context has often already
 * closed by the time we call it (right after BiometricService.authenticate
 * resolves), which makes the write fail silently.
 *
 * The biometric gate is enforced at the JS level: loginWithStoredToken()
 * is only ever called after BiometricService.authenticate() returns true.
 * The token itself is still protected by the OS keychain (device passcode
 * + app sandbox), which is vastly better than AsyncStorage.
 */
const SECURE_OPTIONS: SecureStore.SecureStoreOptions = {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    requireAuthentication: false,
};

export interface BiometricSupport {
    isSupported: boolean;
    isEnrolled: boolean;
    biometricType: string;
}

export const BiometricService = {
    // ----------------------------------------------------------------
    // Hardware / enrollment detection
    // ----------------------------------------------------------------

    async checkBiometricSupport(): Promise<BiometricSupport> {
        const hasHardware = await LocalAuthentication.hasHardwareAsync();
        if (!hasHardware) {
            return { isSupported: false, isEnrolled: false, biometricType: "none" };
        }

        const isEnrolled = await LocalAuthentication.isEnrolledAsync();
        if (!isEnrolled) {
            return { isSupported: true, isEnrolled: false, biometricType: "none" };
        }

        // 🔧 Always label this "Fingerprint" in the UI. On iPhones with
        // Face ID enrolled, the OS would report FACIAL_RECOGNITION, but the
        // user-facing flow we describe is fingerprint-based, so we override
        // the label here. The actual prompt still uses whatever the device
        // has enrolled.
        return {
            isSupported: true,
            isEnrolled: true,
            biometricType: "Fingerprint",
        };
    },

    // ----------------------------------------------------------------
    // Prompt the OS
    // ----------------------------------------------------------------

    async authenticate(promptMessage = "Login to RTMO"): Promise<boolean> {
        try {
            const result = await LocalAuthentication.authenticateAsync({
                promptMessage,
                fallbackLabel: "Use Passcode",
                disableDeviceFallback: false,
                cancelLabel: "Cancel",
            });
            console.log(
                "[Biometric] authenticate result:",
                JSON.stringify(result),
            );
            return result.success;
        } catch (err) {
            console.warn("[Biometric] authenticate failed:", err);
            return false;
        }
    },

    // ----------------------------------------------------------------
    // Login biometric preference
    // ----------------------------------------------------------------

    async setBiometricEnabled(enabled: boolean): Promise<void> {
        await AsyncStorage.setItem(
            BIOMETRIC_ENABLED_KEY,
            enabled ? "true" : "false",
        );
        if (!enabled) {
            // Disabling biometrics should also wipe the stored token so a
            // stale token can't be read later.
            await this.clearStoredToken();
        }
    },

    async isBiometricEnabled(): Promise<boolean> {
        const value = await AsyncStorage.getItem(BIOMETRIC_ENABLED_KEY);
        return value === "true";
    },

    // ----------------------------------------------------------------
    // Attendance biometric preference
    //
    // Separate from the login biometric on purpose: a user might want
    // fingerprint for attendance but not for login, or vice versa. This
    // flag doesn't touch SecureStore at all — it's a pure yes/no gate.
    // ----------------------------------------------------------------

    async setAttendanceBiometricEnabled(enabled: boolean): Promise<void> {
        await AsyncStorage.setItem(
            ATTENDANCE_BIOMETRIC_KEY,
            enabled ? "true" : "false",
        );
    },

    async isAttendanceBiometricEnabled(): Promise<boolean> {
        const value = await AsyncStorage.getItem(ATTENDANCE_BIOMETRIC_KEY);
        return value === "true";
    },

    // ----------------------------------------------------------------
    // Secure token storage
    // ----------------------------------------------------------------

    async storeToken(token: string, email?: string): Promise<void> {
        try {
            console.log("[Biometric] storeToken called, token len:", token?.length);
            await SecureStore.setItemAsync(SECURE_TOKEN_KEY, token, SECURE_OPTIONS);
            if (email) {
                await SecureStore.setItemAsync(
                    SECURE_EMAIL_KEY,
                    email,
                    SECURE_OPTIONS,
                );
            }
            const check = await SecureStore.getItemAsync(
                SECURE_TOKEN_KEY,
                SECURE_OPTIONS,
            );
            console.log(
                "[Biometric] storeToken verify:",
                check ? `OK (len=${check.length})` : "MISSING AFTER WRITE",
            );
        } catch (err) {
            console.error("[Biometric] storeToken FAILED:", err);
        }
    },

    async getStoredToken(): Promise<string | null> {
        try {
            const t = await SecureStore.getItemAsync(
                SECURE_TOKEN_KEY,
                SECURE_OPTIONS,
            );
            console.log(
                "[Biometric] getStoredToken:",
                t ? `found (len=${t.length})` : "null",
            );
            return t;
        } catch (err) {
            console.warn("[Biometric] Failed to read token:", err);
            return null;
        }
    },

    async getStoredEmail(): Promise<string | null> {
        try {
            return await SecureStore.getItemAsync(SECURE_EMAIL_KEY, SECURE_OPTIONS);
        } catch {
            return null;
        }
    },

    async clearStoredToken(): Promise<void> {
        try {
            await SecureStore.deleteItemAsync(SECURE_TOKEN_KEY);
            await SecureStore.deleteItemAsync(SECURE_EMAIL_KEY);
        } catch (err) {
            console.warn("[Biometric] Failed to clear token:", err);
        }
    },

    /**
     * Called during logout. Wipes the stored token but leaves the
     * "enabled" preferences alone — the user's intent to use biometrics
     * survives across sessions.
     */
    async clearSession(): Promise<void> {
        await this.clearStoredToken();
    },
};

export default BiometricService;